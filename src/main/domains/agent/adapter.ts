/**
 * @description 适配器连接池：外部 coding agent 的 ACP 适配器进程生命周期与 JSON-RPC 请求层。
 * 按 agent 单链（一 agent 一适配器进程），按需 spawn、死链懒重建、分层超时、权限自动应答；
 * 下行消息中的会话流式更新经 hooks 回调上抛（编排层负责转播），进程失效经 hooks 通知清会话。
 */

import type { AdapterLink, Pending } from '@main/domains/agent/types'
import type { AgentPermissionOption, AgentPermissionRequest } from '@shared/types'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { agentMissingReason, resolveAgentSpawn } from '@main/domains/agent/registry'
import { CONNECT_TIMEOUT_MS, GENERAL_TIMEOUT_MS, svcLog } from '@main/domains/agent/types'

/**
 * @description 适配器池对外回调：进程/链路事件影响会话与空闲回收时的编排入口。
 */
export interface AdapterPoolHooks {
  /** 适配器进程退出/错误后清掉该 agent 的全部会话引用（面板下次 prompt 报过期） */
  onDropAgentSessions: (agentId: string) => void
  /** session/update 通知（流式更新原样上抛，转播组装在编排层） */
  onSessionUpdate: (params: Record<string, unknown>) => void
  /** session/request_permission 请求（返回 false 时立即取消）。 */
  onPermissionRequest: (request: AgentPermissionRequest) => boolean
  /** 单次权限请求已结束。 */
  onPermissionResolved: (requestId: string, sessionId: string) => void
  /** 适配器活动（新链建立）；编排层借此重排空闲回收计时 */
  onActivity: () => void
}

/**
 * @description 独立适配器进程的 initialize 握手（等待 initialize 响应或进程退出/超时）。
 * @param child 正在执行握手的适配器子进程。
 * @param agentId 被测 agent 标识，用于在 stderr 为空时给出该 agent 的排障提示。
 * @remarks 失败错误携带诊断上下文：超时附 stderr 尾部（引擎路径错等根因所在），提前退出附退出码。
 */
export function handshake(child: ChildProcessWithoutNullStreams, agentId: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let stderrTail = ''
    child.stderr.on('data', (d: Buffer) => {
      stderrTail = (stderrTail + d.toString('utf8')).slice(-500)
    })
    const timer = setTimeout(() => {
      const tail = stderrTail.trim()
      const hint = tail
        ? `，适配器输出尾部：${tail}`
        : agentId === 'codex'
          ? '，适配器无任何输出。已知冲突：Codex 桌面应用正在运行时其引擎会占用会话存储，关闭后重试'
          : '，适配器无任何输出（stderr 为空），请检查引擎命令与安装完整性'
      reject(new Error(`握手超时（30s）${hint}`))
    }, 30_000)
    // spawn 失败（ENOENT/EACCES/损坏 exe）异步 emit error；无监听会升级为主进程未捕获异常
    child.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    const rl = createInterface({ input: child.stdout })
    rl.on('line', (raw) => {
      const line = raw.endsWith('\r')
        ? raw.slice(0, -1)
        : raw
      if (!line.trim())
        return
      try {
        const msg = JSON.parse(line) as Record<string, unknown>
        if (msg.id !== undefined && 'result' in msg) {
          clearTimeout(timer)
          resolve()
        }
      }
      catch {
        /* 非 JSON 行（适配器日志）忽略 */
      }
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      const tail = stderrTail.trim()
      reject(new Error(`适配器进程提前退出（code=${code}）${tail
        ? `：${tail}`
        : ''}`))
    })
    if (!child.stdin)
      return reject(new Error('stdin 不可用'))
    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: 1,
          clientCapabilities: {},
          clientInfo: { name: 'PaperBrain', version: '0.1.0' },
        },
      })}\n`,
    )
  })
}

export class AdapterPool {
  private links = new Map<string, AdapterLink>()
  private killing = new Set<string>()
  private pendingPermissions = new Map<string, { agentId: string, rpcId: string | number, link: AdapterLink, request: AgentPermissionRequest }>()
  private nextPermissionId = 1

  /**
   * @description 构造适配器连接池。
   * @param dataDir 适配器工作目录。
   * @param overrideDir 用户手动指定的引擎目录解析器。
   * @param hooks 连接池生命周期回调。
   */
  constructor(
    private dataDir: string,
    /** 用户手动指定的引擎目录（缺省 = 自动探测） */
    private overrideDir: (agentId: string) => string | undefined,
    private hooks: AdapterPoolHooks,
  ) {}

  /**
   * @description 某链的子进程 pid（日志定位用；未运行返回 "?"）。
   */
  pidOf(agentId: string): string {
    return String(this.links.get(agentId)?.child.pid ?? '?')
  }

  /**
   * @description 按需拉起该 agent 的适配器并完成 initialize 握手；进程失联/死链/握手失败后下次调用自动重建。
   * @param agentId agent 清单 id（决定 spawn 描述与权限策略）。
   * @returns 该 agent 的连接句柄（ready 兑现后可发请求）。
   * @remarks 复用前校验子进程仍存活；握手失败即毁链重建；initialize 若声明 authMethods 则按需 authenticate。
   */
  async ensureAdapter(agentId: string): Promise<AdapterLink> {
    const existing = this.links.get(agentId)
    if (existing && this.isLinkAlive(existing))
      return existing.ready.then(() => existing)
    if (existing)
      this.killAdapter(agentId) // 死链/坏链：清掉再重建
    const spawnDesc = resolveAgentSpawn(agentId, this.overrideDir(agentId))
    if (!spawnDesc)
      throw new Error(agentMissingReason(agentId))
    this.killing.delete(agentId)
    const child = spawn(spawnDesc.command, spawnDesc.args, {
      cwd: this.dataDir,
      env: {
        ...process.env,
        ...spawnDesc.env,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    const link: AdapterLink = {
      child,
      ready: Promise.resolve(),
      nextReqId: 1,
      pending: new Map(),
      stderrTail: '',
      capabilities: {},
    }
    this.links.set(agentId, link)
    svcLog.info(`适配器启动 agent=${agentId} pid=${child.pid}`)
    child.stderr?.on('data', (d: Buffer) => {
      link.stderrTail = (link.stderrTail + String(d)).slice(-500)
      svcLog.warn(`[${agentId}] ${String(d).trim()}`)
    })
    // stdin 写入失败的异步 error（EPIPE 等）不能成为未捕获异常
    child.stdin?.on('error', (error) => {
      svcLog.warn(`适配器 stdin 失败 agent=${agentId}: ${error instanceof Error
        ? error.message
        : String(error)}`)
    })
    const failAll = (reason: string): void => {
      for (const [, p] of link.pending) {
        if (p.timer)
          clearTimeout(p.timer)
        p.reject(new Error(reason))
      }
      link.pending.clear()
      this.finishPermissionsForLink(link)
    }
    child.on('error', (err) => {
      if (this.links.get(agentId) !== link)
        return
      const tail = link.stderrTail.trim()
      svcLog.warn(`适配器进程错误 agent=${agentId}：${err.message}${tail
        ? `；stderr=${tail}`
        : ''}`)
      this.links.delete(agentId)
      failAll(`适配器进程错误：${err.message}${tail
        ? `；stderr=${tail}`
        : ''}`)
      this.hooks.onDropAgentSessions(agentId)
    })
    child.on('exit', (code) => {
      if (this.links.get(agentId) !== link)
        return
      const tail = link.stderrTail.trim()
      svcLog.warn(`适配器退出 agent=${agentId} code=${code} killing=${this.killing.has(agentId)}`)
      this.links.delete(agentId)
      failAll(`适配器进程已退出（code=${code}）${tail
        ? `：${tail}`
        : ''}`)
      this.hooks.onDropAgentSessions(agentId)
    })
    const rl = createInterface({ input: child.stdout })
    rl.on('line', (raw) => {
      const line = raw.endsWith('\r')
        ? raw.slice(0, -1)
        : raw
      if (!line.trim())
        return
      let msg: Record<string, unknown>
      try {
        msg = JSON.parse(line) as Record<string, unknown>
      }
      catch {
        svcLog.warn(`非JSON行: ${line.slice(0, 200)}`)
        return
      }
      this.handleAdapterMessage(agentId, msg)
    })
    const initStartedAt = Date.now()
    link.ready = this.request(agentId, 'initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'PaperBrain', version: '0.1.0' },
    })
      .then(async (res) => {
        link.capabilities = (res ?? {}) as Record<string, unknown>
        svcLog.info(`适配器 initialize 完成 agent=${agentId} pid=${child.pid ?? '?'} 耗时=${Date.now() - initStartedAt}ms`)
        const authMethods = (res as { authMethods?: Array<{ id?: unknown }> } | undefined)?.authMethods
        const methodId = Array.isArray(authMethods) && authMethods.length > 0
          ? String(authMethods[0]?.id ?? '')
          : ''
        if (methodId) {
          try {
            await this.request(agentId, 'authenticate', { methodId })
          }
          catch (err) {
            svcLog.warn(`适配器 authenticate 失败 agent=${agentId}：${err instanceof Error
              ? err.message
              : String(err)}`)
          }
        }
      })
      .catch((err) => {
        this.killAdapter(agentId) // 握手失败即毁链，下次重建
        throw err
      })
    this.hooks.onActivity()
    return link.ready.then(() => link)
  }

  /**
   * @description 发起 JSON-RPC 请求到指定 agent 的适配器（带分层超时；进程失效/写失败/超时统一 reject）。
   * @param opts.sessionId 归属会话（session/prompt 记录，便于取消时精确结算）。
   * @param opts.timeoutMs 覆盖默认超时（缺省按方法分层：建连短超时、生成长超时）。
   * @remarks 建连阶段（initialize/session/new）失败即毁链；错误信息带阶段/pid/耗时/stderr 尾部。
   */
  request(
    agentId: string,
    method: string,
    params: unknown,
    opts?: { sessionId?: string, timeoutMs?: number },
  ): Promise<unknown> {
    const link = this.links.get(agentId)
    if (!link)
      return Promise.reject(new Error('适配器未运行'))
    if (!this.isLinkAlive(link)) {
      this.killAdapter(agentId)
      return Promise.reject(new Error(`适配器不可用（${requestStage(method)}前进程已失效）`))
    }
    const id = link.nextReqId++
    const startedAt = Date.now()
    const timeoutMs = opts?.timeoutMs ?? timeoutFor(method)
    const p: Pending = {
      resolve: () => undefined,
      reject: () => undefined,
      method,
      startedAt,
      sessionId: opts?.sessionId,
      timer: null,
    }
    if (timeoutMs > 0) {
      p.timer = setTimeout(() => {
        link.pending.delete(id)
        const elapsed = Date.now() - startedAt
        const tail = link.stderrTail.trim()
        p.reject(
          new Error(
            `${method} 超时（阶段=${requestStage(method)}，pid=${link.child.pid ?? '?'}，耗时=${elapsed}ms${tail
              ? `，stderr=${tail}`
              : ''}）`,
          ),
        )
        if (isConnectMethod(method))
          this.killAdapter(agentId) // 建连超时即毁链，避免坏连接常驻
      }, timeoutMs)
      p.timer.unref()
    }
    const promise = new Promise<unknown>((resolve, reject) => {
      p.resolve = resolve
      p.reject = reject
    })
    link.pending.set(id, p)
    if (!this.write(agentId, { jsonrpc: '2.0', id, method, params })) {
      link.pending.delete(id)
      if (p.timer)
        clearTimeout(p.timer)
      if (isConnectMethod(method))
        this.killAdapter(agentId)
      return Promise.reject(new Error(`${method} 发送失败（阶段=${requestStage(method)}，适配器 stdin 不可写）`))
    }
    return promise
  }

  /**
   * @description 发送无 id 通知到指定 agent 的适配器。
   */
  notify(agentId: string, method: string, params: unknown): void {
    this.write(agentId, { jsonrpc: '2.0', method, params })
  }

  /**
   * @description 结算该会话在途的 session/prompt 请求（取消时避免停止后仍长时间「思考中」）。
   */
  settlePrompt(sessionId: string, result: { stopReason: string }): void {
    for (const link of this.links.values()) {
      for (const [id, p] of [...link.pending]) {
        if (p.sessionId === sessionId && p.method === 'session/prompt') {
          link.pending.delete(id)
          if (p.timer)
            clearTimeout(p.timer)
          p.resolve(result)
        }
      }
    }
  }

  /**
   * @description 回传用户对 ACP 单次操作权限请求的选择。
   * @param requestId PaperBrain 内部请求标识。
   * @param optionId Agent 提供的 optionId；null 表示取消。
   * @returns 请求已成功回传时为 true。
   */
  resolvePermission(requestId: string, optionId: string | null): boolean {
    const pending = this.pendingPermissions.get(requestId)
    if (!pending) {
      svcLog.warn(`权限请求已失效 requestId=${requestId} optionId=${optionId ?? 'cancelled'}`)
      return false
    }
    if (optionId !== null && !pending.request.options.some(option => option.optionId === optionId)) {
      svcLog.warn(`权限选项不匹配 agent=${pending.agentId} sessionId=${pending.request.sessionId} requestId=${requestId} optionId=${optionId}`)
      throw new Error('权限选项不属于该请求')
    }
    const isCurrentLink = this.links.get(pending.agentId) === pending.link
    const sent = isCurrentLink && this.write(pending.agentId, {
      jsonrpc: '2.0',
      id: pending.rpcId,
      result: optionId === null
        ? {
            outcome: { outcome: 'cancelled' },
          }
        : {
            outcome: { outcome: 'selected', optionId },
          },
    })
    if (!sent) {
      svcLog.warn(`权限请求回传失败 agent=${pending.agentId} sessionId=${pending.request.sessionId} requestId=${requestId} optionId=${optionId ?? 'cancelled'}`)
      return false
    }
    this.pendingPermissions.delete(requestId)
    svcLog.info(`权限请求已回传 agent=${pending.agentId} sessionId=${pending.request.sessionId} requestId=${requestId} outcome=${optionId === null
      ? 'cancelled'
      : 'selected'} optionId=${optionId ?? '-'}`)
    this.hooks.onPermissionResolved(requestId, pending.request.sessionId)
    return true
  }

  /**
   * @description 取消指定 ACP 会话仍在等待的权限请求。
   * @param sessionId ACP 会话标识。
   */
  cancelPermissionRequests(sessionId: string): void {
    for (const [requestId, pending] of [...this.pendingPermissions]) {
      if (pending.request.sessionId === sessionId)
        this.resolvePermission(requestId, null)
    }
  }

  /**
   * @description 杀该 agent 适配器进程树（child.kill 只杀直接子进程，引擎为其孙进程会成孤儿）；同时 reject 在途请求。
   */
  killAdapter(agentId: string): void {
    const link = this.links.get(agentId)
    if (!link || link.child.pid == null)
      return
    this.killing.add(agentId)
    this.links.delete(agentId)
    this.finishPermissionsForLink(link)
    for (const [, p] of link.pending) {
      if (p.timer)
        clearTimeout(p.timer)
      p.reject(new Error('适配器已销毁'))
    }
    link.pending.clear()
    // 进程树清场：spawn 失败（taskkill 不可用等）不能成为 uncaught exception（同 probe.ts 清场守卫）
    spawn('taskkill', [
      '/F',
      '/T',
      '/PID',
      String(link.child.pid),
    ], { windowsHide: true }).on('error', (e: Error) => {
      svcLog.warn(`适配器进程树清场失败 agent=${agentId} pid=${link.child.pid}: ${e.message}`)
    })
    svcLog.info(`结束适配器进程 agent=${agentId} pid=${link.child.pid}`)
  }

  /**
   * @description 结束全部适配器（应用退出/空闲回收）。
   */
  killAll(): void {
    for (const id of [
      ...this.links.keys(),
    ]) this.killAdapter(id)
  }

  /**
   * @description 连接是否仍配有活进程（未被杀、未退出、stdin 可写）。
   */
  private isLinkAlive(link: AdapterLink): boolean {
    const c = link.child
    return !c.killed && c.exitCode === null && c.signalCode === null && !!c.stdin && !c.stdin.destroyed
  }

  /**
   * @description 分发适配器下行消息：响应回 pending；会话更新/权限请求就地处理；其余 client 请求回错让其自愈。
   */
  private handleAdapterMessage(agentId: string, msg: Record<string, unknown>): void {
    const id = msg.id as number | string | undefined
    if (id !== undefined && ('result' in msg || 'error' in msg)) {
      const link = this.links.get(agentId)
      const p = link?.pending.get(Number(id))
      if (!p)
        return
      link!.pending.delete(Number(id))
      if (p.timer)
        clearTimeout(p.timer)
      if ('error' in msg)
        p.reject(new Error(JSON.stringify(msg.error)))
      else p.resolve(msg.result)
      return
    }
    const method = msg.method as string | undefined
    if (!method)
      return
    const params = (msg.params ?? {}) as Record<string, unknown>
    if (method === 'session/update') {
      this.hooks.onSessionUpdate(params)
      return
    }
    if (method === 'session/request_permission') {
      this.requestPermission(agentId, id, params)
      return
    }
    // read-only 约束下 agent 不应请求 fs/terminal 能力；误请求一律回错让其自愈
    if (id !== undefined) {
      this.write(agentId, {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `client 不支持 ${method}` },
      })
    }
  }

  /**
   * @description 暂存 ACP 权限请求并交由持有会话的聊天入口处理。
   * @param agentId 请求所属 Agent。
   * @param rpcId ACP JSON-RPC 请求标识。
   * @param params Agent 提供的操作详情与授权选项。
   */
  private requestPermission(agentId: string, rpcId: string | number | undefined, params: Record<string, unknown>): void {
    if (rpcId === undefined)
      return
    const sessionId = String(params.sessionId ?? '')
    const rawToolCall = (params.toolCall ?? {}) as Record<string, unknown>
    const options = Array.isArray(params.options)
      ? params.options
          .filter((option): option is Record<string, unknown> => typeof option === 'object' && option !== null)
          .filter(option => typeof option.optionId === 'string' && typeof option.name === 'string')
          .map((option): AgentPermissionOption => ({
            optionId: option.optionId as string,
            name: option.name as string,
            kind: String(option.kind ?? ''),
          }))
      : []
    if (!sessionId || options.length === 0) {
      svcLog.warn(`ACP 权限请求数据无效 agent=${agentId} rpcId=${rpcId} sessionId=${sessionId || '?'} optionCount=${options.length}`)
      this.write(agentId, {
        jsonrpc: '2.0',
        id: rpcId,
        result: {
          outcome: { outcome: 'cancelled' },
        },
      })
      return
    }
    const requestId = `permission-${this.nextPermissionId++}`
    const request: AgentPermissionRequest = {
      requestId,
      sessionId,
      toolCall: {
        ...(rawToolCall.toolCallId == null
          ? {}
          : {
              toolCallId: String(rawToolCall.toolCallId),
            }),
        ...(rawToolCall.title == null
          ? {}
          : {
              title: String(rawToolCall.title),
            }),
        ...(rawToolCall.name == null
          ? {}
          : {
              name: String(rawToolCall.name),
            }),
        ...(rawToolCall.kind == null
          ? {}
          : {
              kind: String(rawToolCall.kind),
            }),
        ...(rawToolCall.status == null
          ? {}
          : {
              status: String(rawToolCall.status),
            }),
        ...(rawToolCall.rawInput === undefined
          ? {}
          : { rawInput: rawToolCall.rawInput }),
      },
      options,
    }
    const link = this.links.get(agentId)
    if (!link) {
      svcLog.warn(`ACP 权限请求没有活动适配器 agent=${agentId} sessionId=${sessionId} requestId=${requestId}`)
      this.write(agentId, {
        jsonrpc: '2.0',
        id: rpcId,
        result: {
          outcome: { outcome: 'cancelled' },
        },
      })
      return
    }
    this.pendingPermissions.set(requestId, { agentId, rpcId, link, request })
    svcLog.info(`ACP 权限请求到达 agent=${agentId} sessionId=${sessionId} requestId=${requestId} tool=${request.toolCall.name ?? request.toolCall.title ?? '?'} optionCount=${options.length}`)
    try {
      if (!this.hooks.onPermissionRequest(request)) {
        svcLog.warn(`ACP 权限请求没有关联聊天会话 agent=${agentId} sessionId=${sessionId} requestId=${requestId}`)
        this.resolvePermission(requestId, null)
      }
    }
    catch (err) {
      svcLog.warn(`权限请求转发失败 agent=${agentId}：${err instanceof Error
        ? err.message
        : String(err)}`)
      this.resolvePermission(requestId, null)
    }
  }

  /**
   * @description 清理某适配器链路上未完成的权限请求。
   * @param link 退出或被销毁的适配器链路。
   */
  private finishPermissionsForLink(link: AdapterLink): void {
    for (const [requestId, pending] of [...this.pendingPermissions]) {
      if (pending.link !== link)
        continue
      this.pendingPermissions.delete(requestId)
      this.hooks.onPermissionResolved(requestId, pending.request.sessionId)
    }
  }

  /**
   * @description 写一行 JSON 到适配器 stdin（newline-delimited，UTF-8 单行无裸换行）；返回是否写入成功。
   */
  private write(agentId: string, msg: Record<string, unknown>): boolean {
    const child = this.links.get(agentId)?.child
    if (!child?.stdin || child.stdin.destroyed || !child.stdin.writable)
      return false
    try {
      child.stdin.write(`${JSON.stringify(msg)}\n`)
      return true
    }
    catch (err) {
      svcLog.warn(`适配器写入失败 agent=${agentId}：${err instanceof Error
        ? err.message
        : String(err)}`)
      return false
    }
  }
}

/**
 * @description 建连阶段方法（短超时）：initialize 与 session/new。
 */
function isConnectMethod(method: string): boolean {
  return method === 'initialize' || method === 'session/new'
}

/**
 * @description 方法超时：建连短超时；生成回合（session/prompt）不设超时（返回 0 = 不挂计时器，
 *  回合收敛靠 stopReason 结算 / 用户取消 / 适配器退出 failAll）；其余常规请求走一般超时。
 */
function timeoutFor(method: string): number {
  if (isConnectMethod(method))
    return CONNECT_TIMEOUT_MS
  return method === 'session/prompt'
    ? 0
    : GENERAL_TIMEOUT_MS
}

/**
 * @description 方法 → 人类可读阶段名（错误信息定位用）。
 */
function requestStage(method: string): string {
  if (method === 'initialize')
    return 'initialize 握手'
  if (method === 'session/new')
    return '建立会话'
  if (method === 'session/resume')
    return '恢复会话'
  if (method === 'session/load')
    return '载入会话'
  if (method === 'authenticate')
    return '鉴权'
  if (method === 'session/prompt')
    return '生成'
  return method
}
