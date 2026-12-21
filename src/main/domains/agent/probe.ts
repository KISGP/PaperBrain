/**
 * @description 探测与引擎：面板可用性清单（快探/deep 实跑三态）、连接测试、手动引擎目录验证、版本探测。
 * 探测结果落本机缓存 cache.json 跨重启复用；测试连接与常驻面板进程相互独立（零模型调用）。
 */

import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process'
import { handshake } from '@main/domains/agent/adapter'
import { agentMissingReason, AGENTS, type AgentSpawn, dshVersion, resolveAgentSpawn } from '@main/domains/agent/registry'
import { type AgentConf, type AgentInfo, type AgentProbeEntry, type AgentTestResult } from '@main/domains/agent/types'
import { readCacheSection, writeCacheSection } from '@main/infra/cache'
import { app } from 'electron'
import log from 'electron-log/main'

const probeLog = log.scope('agent')

export class ProbeService {
  /** 测试连接成功后缓存的引擎版本（agentId → 版本串；内存级，重启归零） */
  private engineVersions = new Map<string, string>()

  /**
   * @description 构造探测服务。
   * @param dataDir 适配器工作目录。
   * @param getSettings 当前设置读取器。
   */
  constructor(
    private dataDir: string,
    private getSettings: () => Record<string, unknown>,
  ) {}

  /**
   * @description agent 启用态：settings.agentConfig[id].enabled，缺省视为启用（未配置 = 开）。
   */
  isEnabled(agentId: string): boolean {
    const conf = this.getSettings().agentConfig as Record<string, AgentConf> | undefined
    return conf?.[agentId]?.enabled !== false
  }

  /**
   * @description 用户手动指定的引擎目录（未配置返回 undefined）。
   */
  overrideDir(agentId: string): string | undefined {
    const conf = this.getSettings().agentConfig as Record<string, AgentConf> | undefined
    const dir = conf?.[agentId]?.engineDir
    return dir && dir.trim()
      ? dir.trim()
      : undefined
  }

  /**
   * @description 面板可用性列表：逐 agent 探测启动能力（deep 探测结果落本机缓存 cache.json，跨重启复用）。
   * @param deep true = 对定位成功的 agent 实跑引擎 --version 判定三态（可用/装了但坏/未装），设置页诊断用。
   *             false = 仅 existsSync 快探（阅读窗面板开合用，零进程开销），broken 不判定、版本透出测试连接缓存。
   * @param refresh true = 忽略缓存强制重探（「重新检测」与改引擎目录后调用）；仅 deep 时有意义。
   */
  async listAgents(deep?: boolean, refresh?: boolean): Promise<AgentInfo[]> {
    if (deep && !refresh) {
      const cached = await this.readValidProbeCache()
      if (cached)
        return cached.map(e => this.toAgentInfo(e))
    }
    const out: AgentInfo[] = []
    for (const def of AGENTS) {
      const overrideDir = this.overrideDir(def.id)
      const spawnDesc = resolveAgentSpawn(def.id, overrideDir)
      if (!spawnDesc) {
        out.push({
          id: def.id,
          name: def.name,
          available: false,
          enabled: this.isEnabled(def.id),
          reason: overrideDir
            ? `所选目录未找到 ${def.name} 启动入口：${overrideDir}`
            : agentMissingReason(def.id),
          enginePath: overrideDir,
          engineDirHint: def.engineDirHint,
        })
        continue
      }
      let broken = false
      let engineVersion = this.engineVersions.get(def.id)
      if (deep) {
        const version = await this.agentEngineVersion(def.id, spawnDesc)
        broken = version === '未知版本'
        engineVersion = version
      }
      out.push({
        id: def.id,
        name: def.name,
        available: true,
        enabled: this.isEnabled(def.id),
        broken: broken || undefined,
        source: spawnDesc.source,
        engineVersion,
        enginePath: spawnDesc.enginePath,
        engineDirHint: def.engineDirHint,
      })
    }
    if (deep)
      await this.writeProbeCache(out)
    return out
  }

  /**
   * @description 读取仍有效的探测缓存：appVersion 与当前一致且覆盖当前全部 agent 才命中。
   */
  private async readValidProbeCache(): Promise<AgentProbeEntry[] | null> {
    const cache = await readCacheSection<{ appVersion?: string, agents?: AgentProbeEntry[] }>('agentProbe')
    if (!cache || cache.appVersion !== app.getVersion() || !Array.isArray(cache.agents))
      return null
    const ids = new Set(cache.agents.map(e => e.id))
    return AGENTS.every(a => ids.has(a.id))
      ? cache.agents
      : null
  }

  /**
   * @description 落盘本次 deep 探测结果（仅探测字段，enabled/name 不存）。
   */
  private async writeProbeCache(infos: AgentInfo[]): Promise<void> {
    try {
      await writeCacheSection('agentProbe', {
        appVersion: app.getVersion(),
        fetchedAt: new Date().toISOString(),
        agents: infos.map(i => ({
          id: i.id,
          available: i.available,
          broken: i.broken,
          source: i.source,
          reason: i.reason,
          engineVersion: i.engineVersion,
          enginePath: i.enginePath,
        })),
      })
    }
    catch (err) {
      probeLog.warn(`写入 agent 探测缓存失败: ${String((err as Error)?.message ?? err)}`)
    }
  }

  /**
   * @description 缓存条目 → 面板条目：enabled 实时读 settings，版本优先取测试连接的内存缓存。
   */
  private toAgentInfo(e: AgentProbeEntry): AgentInfo {
    const def = AGENTS.find(a => a.id === e.id)
    return {
      id: e.id,
      name: def?.name ?? e.id,
      available: e.available,
      enabled: this.isEnabled(e.id),
      broken: e.broken,
      source: e.source,
      reason: e.reason,
      engineVersion: this.engineVersions.get(e.id) ?? e.engineVersion,
      enginePath: e.enginePath,
      engineDirHint: def?.engineDirHint,
    }
  }

  /**
   * @description 连接测试：spawn 该 agent 的适配器/ACP 服务器 → initialize 握手 → 立即结束适配器进程。全程无模型调用，零 token 消耗；测试进程独立于批注面板常驻进程。结果（含失败原因与适配器 stderr）全量落日志。
   */
  async testConnection(agentId: string): Promise<AgentTestResult> {
    const t0 = Date.now()
    try {
      const spawnDesc = resolveAgentSpawn(agentId, this.overrideDir(agentId))
      if (!spawnDesc)
        throw new Error(agentMissingReason(agentId))
      const version = await this.agentEngineVersion(agentId, spawnDesc)
      const child: ChildProcessWithoutNullStreams = spawn(spawnDesc.command, spawnDesc.args, {
        cwd: this.dataDir,
        env: {
          ...process.env,
          ...spawnDesc.env,
        },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })
      probeLog.info(`连接测试开始 agent=${agentId} pid=${child.pid}`)
      // 临时适配器的 stderr 全量入日志：失败根因（引擎路径错/内部标志缺失等）都在这里
      child.stderr.on('data', (d: Buffer) => probeLog.warn(`[test:${agentId}] ${String(d).trim()}`))
      try {
        await handshake(child, agentId)
        this.engineVersions.set(agentId, version)
        const result: AgentTestResult = { ok: true, elapsedMs: Date.now() - t0, engineVersion: version || undefined }
        probeLog.info(`连接测试成功 agent=${agentId} 耗时=${result.elapsedMs}ms 版本=${version}`)
        return result
      }
      finally {
        // 进程树清场：spawn 失败（taskkill 不可用等）不能成为 uncaught exception
        spawn('taskkill', [
          '/F',
          '/T',
          '/PID',
          String(child.pid),
        ], { windowsHide: true }).on(
          'error',
          (e: Error) => probeLog.warn(`连接测试清场失败 agent=${agentId}: ${e.message}`),
        )
      }
    }
    catch (err) {
      const msg = err instanceof Error
        ? err.message
        : String(err)
      const elapsedMs = Date.now() - t0
      probeLog.warn(`连接测试失败 agent=${agentId} 耗时=${elapsedMs}ms 原因=${msg}`)
      return { ok: false, elapsedMs, error: msg }
    }
  }

  /**
   * @description 手动引擎目录落库前验证：按目标 Agent 的已知布局定位入口并检查可运行性。
   * @param dir 用户选择的候选引擎目录。
   * @param agentId 目标 agent；未提供时验证 Codex。
   * @returns 命中的引擎完整路径与版本；任一环节失败返回 error（设置页拒绝落库）。
   */
  async verifyEngineDir(dir: string, agentId = 'codex'): Promise<{ ok: boolean, enginePath?: string, engineVersion?: string, error?: string }> {
    const spawnDesc = resolveAgentSpawn(agentId, dir, true)
    if (!spawnDesc) {
      const def = AGENTS.find(agent => agent.id === agentId)
      const name = def?.name ?? 'Agent'
      return {
        ok: false,
        error: def?.engineDirHint
          ? `所选目录下未找到 ${name} 启动入口。`
          : `${name} 当前不支持手动选择引擎目录。`,
      }
    }
    const version = await this.agentEngineVersion(agentId, spawnDesc)
    if (version === '未知版本') {
      return {
        ok: false,
        error:
          agentId === 'zcode'
            ? '引擎文件无法运行（node zcode.cjs --version 无输出）'
            : agentId === 'codex'
              ? '引擎文件无法执行（codex --version 无输出）'
              : '引擎入口无法运行（--version 无输出）',
      }
    }
    return { ok: true, enginePath: spawnDesc.enginePath, engineVersion: version }
  }

  /**
   * @description 引擎版本：dsh 读桌面应用包版本；js 入口（.js/.cjs）经 node 直跑 --version，原生 exe 直跑。
   */
  private async agentEngineVersion(id: string, spawnDesc: AgentSpawn): Promise<string> {
    if (id === 'dsh')
      return dshVersion(spawnDesc.enginePath)
    return this.probeEngineVersion(spawnDesc.enginePath, !/\.exe$/i.test(spawnDesc.enginePath))
  }

  /**
   * @description 引擎版本探测：exe 直跑或经 node 跑 js 入口的 --version（轻量进程，毫秒级）；失败不阻断测试但记日志（路径/权限类根因）。
   */
  private async probeEngineVersion(enginePath: string, viaNode = false): Promise<string> {
    return new Promise((resolve) => {
      const child = spawn(viaNode ? process.execPath : enginePath, viaNode
        ? [enginePath, '--version']
        : ['--version'], {
        env: viaNode
          ? { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
          : process.env,
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
        timeout: 8000,
      })
      let out = ''
      child.stdout?.on('data', (d: Buffer) => (out += d.toString('utf8')))
      child.on('close', () => resolve(out.trim() || '未知版本'))
      child.on('error', (err) => {
        probeLog.warn(`引擎版本探测失败 path=${enginePath}：${err.message}`)
        resolve('未知版本')
      })
    })
  }
}
