import type { ZoteroConnectorBindFailure } from '@shared/zotero'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { Core, Emitter } from '../../infra/core'
import { randomUUID } from 'node:crypto'
// Zotero Connector loopback HTTP 服务。
import {
  createServer,

} from 'node:http'
import { basename, extname, join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import {
  matchArxivIdInText,
  normalizeArxivId,
  normalizeDoi,
} from '@shared/arxiv/domain'
import { sanitizeFileBase } from '@shared/lib/sanitize'
import { ZOTERO_CONNECTOR_BIND_FAILURE_EVENT } from '@shared/zotero'
import log from 'electron-log/main'
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  openSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'fs-extra'
import { attachmentsRoot, resolveFolder } from '../../infra/paths'
import * as attachments from '../attachments'
import * as papers from '../papers'

const HOST = '127.0.0.1'
const PORT = 23119
const PORT_RETRY_DELAY_MS = 5000
const MAX_PORT_RETRIES = 3
const MAX_JSON_BYTES = 10 * 1024 * 1024
const MAX_ATTACHMENT_BYTES = 200 * 1024 * 1024
/**
 * @description Connector 附件无新数据告警阈值。
 */
const ATTACHMENT_IDLE_TIMEOUT_MS = 5 * 60 * 1000
const logger = log.scope('zotero-connector')

interface SavedAttachment {
  id: string
  title: string
  contentType: string
  progress: number
  done: boolean
  receivedBytes: number
  lastDataAt: number
  idleTimer: ReturnType<typeof setTimeout> | null
  idleWarningLogged: boolean
}
interface SavedItem {
  paperId: string
  title: string
  url: string
  snapshot: boolean
  itemType: string
  attachments: SavedAttachment[]
}
interface SaveSession {
  items: Map<string, SavedItem>
  createdAt: number
  done: boolean
}

/**
 * @description 运行 Zotero Connector 协议服务并把保存结果写入 PaperBrain。
 * @param core PaperBrain 存储上下文。
 * @param emit 主进程事件广播器。
 * @param onPaperChanged 新增或更新附件后触发论文附件与 PDF 分析刷新。
 */
export class ConnectorService {
  private server: Server | null = null
  private starting: Promise<Error | null> | null = null
  private stopping: Promise<void> | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private round: symbol | null = null
  private bindFailure: ZoteroConnectorBindFailure | null = null
  private readonly sessions = new Map<string, SaveSession>()

  /**
   * @description 构造 Connector 服务。
   * @param core 存储上下文。
   * @param emit 事件广播器。
   * @param onPaperChanged 新增或更新附件后的刷新回调。
   */
  constructor(
    private readonly core: Core,
    private readonly emit: Emitter,
    private readonly onPaperChanged: (paperId: string) => void,
  ) {}

  /**
   * @description 查询服务是否正在接受连接。
   * @returns 服务监听状态。
   */
  isRunning(): boolean {
    return this.server?.listening ?? false
  }

  /**
   * @description 查询主窗就绪后需要补发的监听失败状态。
   */
  getBindFailure(): ZoteroConnectorBindFailure | null {
    return this.bindFailure
  }

  /**
   * @description 启用或停用服务；从关闭切换到启用时开始新一轮监听。
   * @param enabled 是否启用服务。
   * @returns 当前监听状态及本次启用遇到的绑定错误。
   */
  async setEnabled(
    enabled: boolean,
  ): Promise<{ running: boolean, error?: string }> {
    if (!enabled) {
      await this.dispose()
      return {
        running: this.isRunning(),
      }
    }
    if (this.round) {
      return {
        running: this.isRunning(),
      }
    }
    const round = Symbol('zotero-connector-listen-round')
    this.round = round
    return this.attemptListen(round, 0)
  }

  /**
   * @description 停止服务并释放服务器资源。
   * @returns 停止完成后兑现。
   */
  async dispose(): Promise<void> {
    this.round = null
    if (this.retryTimer)
      clearTimeout(this.retryTimer)
    this.retryTimer = null
    this.updateBindFailure(null)
    this.stopping ??= (async () => {
      await this.starting
      for (const session of this.sessions.values())
        this.clearSessionAttachmentTimers(session)
      this.sessions.clear()
      const server = this.server
      this.server = null
      if (!server?.listening)
        return
      await new Promise<void>((resolve) => {
        server.close((error) => {
          if (error)
            logger.error(`关闭 HTTP 服务失败: ${error.message}`)
          resolve()
        })
        server.closeAllConnections?.()
      })
    })().finally(() => {
      this.stopping = null
    })
    await this.stopping
  }

  /**
   * @description 为待上传附件记录一次五分钟无数据告警。
   * @param sessionId Connector 保存会话标识。
   * @param item 会话中的论文。
   * @param attachment 会话中的待上传附件。
   */
  private armAttachmentIdleWarning(
    sessionId: string,
    item: SavedItem,
    attachment: SavedAttachment,
  ): void {
    if (
      attachment.contentType.split(';')[0].trim().toLowerCase()
      !== 'application/pdf'
    ) {
      return
    }
    if (attachment.idleTimer || attachment.done || attachment.idleWarningLogged)
      return
    const remaining
      = ATTACHMENT_IDLE_TIMEOUT_MS - (Date.now() - attachment.lastDataAt)
    attachment.idleTimer = setTimeout(() => {
      attachment.idleTimer = null
      if (attachment.done || attachment.idleWarningLogged)
        return
      const idleMs = Date.now() - attachment.lastDataAt
      if (idleMs < ATTACHMENT_IDLE_TIMEOUT_MS) {
        this.armAttachmentIdleWarning(sessionId, item, attachment)
        return
      }
      attachment.idleWarningLogged = true
      logger.warn(
        `附件 5 分钟未收到数据或传输停滞: paper=${item.paperId} session=${JSON.stringify(sessionId)} title=${JSON.stringify(item.title)} attachment=${JSON.stringify(attachment.title)} received=${attachment.receivedBytes}B`,
      )
    }, Math.max(1, remaining))
  }

  /**
   * @description 清除会话中所有附件的无数据告警计时器。
   * @param session Connector 保存会话。
   */
  private clearSessionAttachmentTimers(session: SaveSession): void {
    for (const item of session.items.values()) {
      for (const attachment of item.attachments) {
        if (attachment.idleTimer)
          clearTimeout(attachment.idleTimer)
        attachment.idleTimer = null
      }
    }
  }

  /**
   * @description 创建 HTTP 服务并绑定本地地址。
   * @returns 绑定错误；监听成功时为空。
   */
  private listen(): Promise<Error | null> {
    const server = createServer(
      (request, response) => void this.handle(request, response),
    )
    this.server = server
    return new Promise<Error | null>((resolve) => {
      let onError: (error: Error) => void
      const onListening = (): void => {
        server.off('error', onError)
        server.on('error', error => logger.error(`HTTP 服务错误: ${error.message}`))
        resolve(null)
      }
      onError = (error: Error): void => {
        server.off('error', onError)
        server.off('listening', onListening)
        this.server = null
        resolve(error)
      }
      server.once('error', onError)
      server.once('listening', onListening)
      try {
        server.listen(PORT, HOST)
      }
      catch (error) {
        onError(
          error instanceof Error
            ? error
            : new Error(String(error)),
        )
      }
    })
  }

  /**
   * @description 执行本轮监听并在端口冲突时安排下一次重试。
   * @param round 本轮启用标识；切换开关或退出后失效。
   * @param retries 本次为第几次重试；首次监听为零。
   * @returns 本次监听结果；已取消时不报告绑定错误。
   */
  private async attemptListen(round: symbol, retries: number): Promise<{ running: boolean, error?: string }> {
    // 关闭过程中可能仍在等待上一轮绑定；释放服务器后才能开始下一轮。
    if (this.stopping)
      await this.stopping
    if (this.round !== round)
      return { running: false }

    this.starting = this.listen()
    const error = await this.starting
    this.starting = null
    if (this.round !== round)
      return { running: false }
    if (!error) {
      this.updateBindFailure(null)
      return { running: true }
    }

    const code = (error as NodeJS.ErrnoException).code ?? null
    const isConflict = code === 'EADDRINUSE'
    const canRetry = isConflict && retries < MAX_PORT_RETRIES
    const attempt = retries === 0
      ? '首次监听'
      : `监听重试 ${retries}/${MAX_PORT_RETRIES}`
    const detail = `${attempt}失败${canRetry ? '，将重试' : '，已结束本轮'}: ${error.message}`
    if (canRetry) {
      logger.warn(detail)
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null
        void this.attemptListen(round, retries + 1)
      }, PORT_RETRY_DELAY_MS)
    }
    else {
      logger.error(detail)
    }

    if (retries === 0 || !canRetry) {
      this.updateBindFailure({
        address: HOST,
        port: PORT,
        code,
        isWindows: process.platform === 'win32',
        retry: canRetry
          ? {
              state: 'scheduled',
              delayMs: PORT_RETRY_DELAY_MS,
              limit: MAX_PORT_RETRIES,
            }
          : {
              state: isConflict
                ? 'exhausted'
                : 'skipped',
            },
      })
    }
    return { running: false, error: error.message }
  }

  /**
   * @description 缓存并发布监听失败提示；清除后不再补发。
   */
  private updateBindFailure(failure: ZoteroConnectorBindFailure | null): void {
    if (this.bindFailure === failure)
      return
    this.bindFailure = failure
    this.emit(ZOTERO_CONNECTOR_BIND_FAILURE_EVENT, failure)
  }

  /**
   * @description 校验来源并分发 Connector HTTP 请求。
   * @param request HTTP 请求。
   * @param response HTTP 响应。
   */
  private async handle(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    this.setHeaders(request, response)
    const host = String(request.headers.host ?? '').toLowerCase()
    const origin = String(request.headers.origin ?? '')
    if (
      !/^127\.0\.0\.1(?::23119)?$/.test(host)
      && !/^localhost(?::23119)?$/.test(host)
    ) {
      this.reply(response, 400, 'Invalid Host header')
      return
    }
    if (origin && !/^(?:moz|chrome|safari-web)-extension:\/\//i.test(origin)) {
      this.reply(response, 403, 'Request not allowed')
      return
    }
    if (request.method === 'OPTIONS') {
      response.writeHead(204).end()
      return
    }
    const url = new URL(request.url ?? '/', `http://127.0.0.1:${PORT}`)
    try {
      if (url.pathname === '/connector/ping' && request.method === 'GET') {
        response
          .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
          .end('Zotero Connector Server is Available')
      }
      else if (
        url.pathname === '/connector/ping'
        && request.method === 'POST'
      ) {
        await this.readJson(request)
        this.reply(response, 200, {
          prefs: {
            automaticSnapshots: false,
            downloadAssociatedFiles: true,
            supportsAttachmentUpload: true,
            supportsTagsAutocomplete: false,
            canUserAddNote: false,
            reportActiveURL: false,
          },
        })
      }
      else if (
        url.pathname === '/connector/saveItems'
        && request.method === 'POST'
      ) {
        await this.saveItems(request, response)
      }
      else if (
        url.pathname === '/connector/saveAttachment'
        && request.method === 'POST'
      ) {
        await this.saveAttachment(request, response, url)
      }
      else if (
        url.pathname === '/connector/saveStandaloneAttachment'
        && request.method === 'POST'
      ) {
        await this.saveStandaloneAttachment(request, response, url)
      }
      else if (
        [
          '/connector/saveSnapshot',
          '/connector/saveSingleFile',
          '/connector/savePage',
        ].includes(url.pathname)
        && request.method === 'POST'
      ) {
        await this.saveSnapshot(request, response, url.pathname)
      }
      else if (
        url.pathname === '/connector/updateSession'
        && request.method === 'POST'
      ) {
        await this.updateSession(request, response)
      }
      else if (
        url.pathname === '/connector/hasAttachmentResolvers'
        && request.method === 'POST'
      ) {
        await this.readJson(request)
        this.reply(response, 200, false)
      }
      else if (
        url.pathname === '/connector/saveAttachmentFromResolver'
        && request.method === 'POST'
      ) {
        await this.readJson(request)
        this.reply(response, 400, { error: 'NO_ATTACHMENT_RESOLVERS' })
      }
      else if (
        url.pathname === '/connector/delaySync'
        && request.method === 'POST'
      ) {
        request.resume()
        response.writeHead(204).end()
      }
      else if (
        url.pathname === '/connector/sessionProgress'
        && request.method === 'POST'
      ) {
        const body = await this.readJson(request)
        const session = this.sessions.get(
          String(body.sessionID ?? body.sessionId ?? ''),
        )
        this.reply(
          response,
          session ? 200 : 400,
          session
            ? this.progressPayload(session)
            : { error: 'SESSION_NOT_FOUND' },
        )
      }
      else if (
        url.pathname === '/connector/attachmentProgress'
        && request.method === 'POST'
      ) {
        const body = await this.readJson(request)
        const session = this.sessions.get(
          String(body.sessionID ?? body.sessionId ?? ''),
        )
        this.reply(
          response,
          session ? 200 : 400,
          session
            ? this.progressPayload(session)
            : { error: 'SESSION_NOT_FOUND' },
        )
      }
      else if (
        url.pathname === '/connector/detect'
        && request.method === 'POST'
      ) {
        const body = await this.readJson(request)
        this.reply(
          response,
          body.uri || body.url
            ? 200
            : 400,
          body.uri || body.url
            ? []
            : { error: 'URI_NOT_PROVIDED' },
        )
      }
      else if (
        url.pathname === '/connector/selectItems'
        && request.method === 'POST'
      ) {
        const body = await this.readJson(request)
        this.reply(response, 200, Array.isArray(body.items)
          ? body.items
          : [])
      }
      else if (
        url.pathname === '/connector/getSelectedCollection'
        && request.method === 'POST'
      ) {
        this.reply(response, 200, {
          libraryID: 1,
          libraryName: 'PaperBrain',
          libraryEditable: true,
          filesEditable: true,
          editable: true,
          id: null,
          name: 'PaperBrain',
          targets: [
            {
              id: 'L1',
              name: 'PaperBrain',
              level: 0,
              filesEditable: true,
            },
          ],
        })
      }
      else if (
        url.pathname === '/connector/getTranslators'
        && request.method === 'POST'
      ) {
        this.reply(response, 200, [])
      }
      else if (
        url.pathname === '/connector/proxies'
        && request.method === 'POST'
      ) {
        this.reply(response, 200, [])
      }
      else {
        this.reply(response, 404, 'No endpoint found')
      }
    }
    catch (error) {
      const message = String((error as Error)?.message ?? error)
      logger.error(`${request.method} ${url.pathname} failed: ${message}`)
      this.reply(response, 500, { error: message })
    }
  }

  /**
   * @description 添加 Connector 所需的 CORS 与协议响应头。
   * @param request HTTP 请求。
   * @param response HTTP 响应。
   */
  private setHeaders(request: IncomingMessage, response: ServerResponse): void {
    const origin = String(request.headers.origin ?? '')
    if (origin && /^(?:moz|chrome|safari-web)-extension:\/\//i.test(origin)) {
      response.setHeader('Access-Control-Allow-Origin', origin)
      response.setHeader('Vary', 'Origin')
    }
    response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    response.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, X-Metadata, X-Zotero-Connector-API-Version, Zotero-Allowed-Request',
    )
    response.setHeader('X-Zotero-Version', '0.1.0-paperbrain')
    response.setHeader('X-Zotero-Connector-API-Version', '2')
    response.setHeader('Zotero-Allowed-Request', '1')
  }

  /**
   * @description 读取有上限的 JSON 请求体。
   * @param request HTTP 请求。
   * @returns 解码后的对象。
   */
  private async readJson(
    request: IncomingMessage,
  ): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of request) {
      const data = Buffer.isBuffer(chunk)
        ? chunk
        : Buffer.from(chunk as Buffer)
      size += data.length
      if (size > MAX_JSON_BYTES)
        throw new Error('Connector 请求体过大')
      chunks.push(data)
    }
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      throw new Error('Connector 请求格式无效')
    return parsed as Record<string, unknown>
  }

  /**
   * @description 生成 Connector 会话中的文献与附件进度载荷。
   * @param session Connector 保存会话。
   * @returns 协议要求的 items 与 done 字段。
   */
  private progressPayload(session: SaveSession): Record<string, unknown> {
    return {
      items: [
        ...session.items.entries(),
      ].map(([id, item]) => ({
        id,
        title: item.title,
        itemType: item.itemType,
        attachments: item.attachments.map(attachment => ({
          id: attachment.id,
          title: attachment.title,
          contentType: attachment.contentType,
          mimeType: attachment.contentType,
          progress: attachment.progress,
        })),
      })),
      done: session.done,
    }
  }

  /**
   * @description 将 Connector 文献元数据写入 PaperBrain 并建立会话映射。
   * @param request HTTP 请求。
   * @param response HTTP 响应。
   */
  private async saveItems(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const body = await this.readJson(request)
    const items = Array.isArray(body.items)
      ? (body.items as Array<Record<string, unknown>>)
      : []
    if (!items.length) {
      logger.warn('题录导入失败: reason=NO_ITEMS')
      this.reply(response, 400, { error: 'NO_ITEMS' })
      return
    }
    for (const [id, session] of this.sessions) {
      if (Date.now() - session.createdAt > 60 * 60 * 1000) {
        this.clearSessionAttachmentTimers(session)
        this.sessions.delete(id)
      }
    }
    const sessionId = String(body.sessionID ?? body.sessionId ?? randomUUID())
    if (this.sessions.has(sessionId)) {
      logger.warn(`题录导入失败: session=${JSON.stringify(sessionId)} reason=SESSION_EXISTS`)
      this.reply(response, 409, { error: 'SESSION_EXISTS' })
      return
    }
    const session: SaveSession = {
      items: new Map(),
      createdAt: Date.now(),
      done: false,
    }
    const output: Array<Record<string, unknown>> = []
    let pendingAttachments = 0
    try {
      for (let index = 0; index < items.length; index++) {
        const item = items[index]
        const authors = Array.isArray(item.creators)
          ? item.creators
              .map((creator) => {
                const value = creator as Record<string, unknown>
                return String(
                  value.name
                  ?? [value.firstName, value.lastName].filter(Boolean).join(' '),
                ).trim()
              })
              .filter(Boolean)
          : []
        const date = String(item.date ?? '').match(
          /(\d{4})(?:[-/](\d{1,2}))?(?:[-/](\d{1,2}))?/,
        )
        const url = String(item.url ?? body.uri ?? body.url ?? '').slice(0, 2048)
        const labeledArxiv = matchArxivIdInText(
          [item.extra, item.archiveLocation]
            .filter(value => typeof value === 'string')
            .join('\n'),
        )
        const arxivMatch = url.match(
          /arxiv\.org\/(?:abs|pdf)\/(\d{4}\.\d{4,5}(?:v\d+)?)/i,
        )
        const metadata = {
          title: String(item.title ?? item.bookTitle ?? '未命名文献').slice(
            0,
            500,
          ),
          authors,
          year: date
            ? Number(date[1])
            : null,
          month: date?.[2]
            ? Number(date[2])
            : null,
          day: date?.[3]
            ? Number(date[3])
            : null,
          venue: String(
            item.publicationTitle
            ?? item.conferenceName
            ?? item.proceedingsTitle
            ?? '',
          ).slice(0, 300),
          abstract: String(item.abstractNote ?? '').slice(0, 10_000),
          doi: normalizeDoi(String(item.DOI ?? item.doi ?? '').slice(0, 500)),
          arxiv_id:
            labeledArxiv ?? (arxivMatch
              ? normalizeArxivId(arxivMatch[1])
              : ''),
          url,
          volume: String(item.volume ?? '').slice(0, 100),
          issue: String(item.issue ?? '').slice(0, 100),
          pages: String(item.pages ?? '').slice(0, 100),
        }
        let paperId = ''
        let added: ReturnType<typeof papers.addPaper>
        try {
          added = papers.addPaper(this.core, metadata)
        }
        catch (error) {
          logger.error(
            `题录导入失败: session=${JSON.stringify(sessionId)} title=${JSON.stringify(metadata.title)}: ${String((error as Error)?.message ?? error)}`,
          )
          throw error
        }
        if (added && typeof added === 'object' && 'paper' in added) {
          paperId = String(
            (added as { paper?: { id?: string } }).paper?.id ?? '',
          )
        }
        else if (added && typeof added === 'object' && 'paperId' in added) {
          paperId = String((added as { paperId?: string }).paperId ?? '')
        }
        if (!paperId) {
          const error = new Error(`无法保存 Connector 文献：${metadata.title}`)
          logger.error(
            `题录导入失败: session=${JSON.stringify(sessionId)} title=${JSON.stringify(metadata.title)}: ${error.message}`,
          )
          throw error
        }
        const connectorId = String(item.id ?? index + 1)
        const attachments: SavedAttachment[] = Array.isArray(item.attachments)
          ? item.attachments.map((attachment, attachmentIndex) => {
              const value = attachment as Record<string, unknown>
              const contentType = String(
                value.mimeType ?? value.contentType ?? 'application/pdf',
              )
              pendingAttachments++
              return {
                id: `${sessionId}_${index}_${attachmentIndex}`,
                title: String(value.title ?? 'Attachment'),
                contentType,
                progress: 0,
                done: false,
                receivedBytes: 0,
                lastDataAt: session.createdAt,
                idleTimer: null,
                idleWarningLogged: false,
              }
            })
          : []
        session.items.set(connectorId, {
          paperId,
          title: metadata.title,
          url: metadata.url,
          snapshot:
            item.itemType === 'webpage'
            || (Array.isArray(item.attachments)
              && item.attachments.some(
                attachment =>
                  String(
                    (attachment as Record<string, unknown>).mimeType ?? '',
                  ).toLowerCase() === 'text/html',
              )),
          itemType: String(item.itemType ?? 'journalArticle'),
          attachments,
        })
        output.push({
          id: connectorId,
          title: metadata.title,
          itemType: String(item.itemType ?? 'journalArticle'),
          attachments: attachments.map(({ id, title, contentType }) => ({
            id,
            title,
            mimeType: contentType,
            contentType,
          })),
        })
        try {
          if (Array.isArray(item.tags))
            this.mergeTags(paperId, item.tags)
        }
        catch (error) {
          logger.error(
            `题录导入失败: paper=${paperId} session=${JSON.stringify(sessionId)} title=${JSON.stringify(metadata.title)}: ${String((error as Error)?.message ?? error)}`,
          )
          throw error
        }
        logger.info(
          `题录导入成功: paper=${paperId} session=${JSON.stringify(sessionId)} title=${JSON.stringify(metadata.title)} attachments=${attachments.length}`,
        )
      }
    }
    finally {
      session.done = pendingAttachments === 0
      this.sessions.set(sessionId, session)
      for (const item of session.items.values()) {
        for (const attachment of item.attachments) {
          attachment.lastDataAt = Date.now()
          this.armAttachmentIdleWarning(sessionId, item, attachment)
        }
      }
      if (session.items.size > 0)
        this.emit('server-changed', null)
    }
    this.reply(response, 201, {
      sessionID: sessionId,
      items: output,
      singleFile: false,
    })
  }

  /**
   * @description 将 Connector 会话标签并入论文标签。
   * @param request Connector 会话更新请求。
   * @param response HTTP 响应。
   */
  private async updateSession(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const body = await this.readJson(request)
    const sessionId = String(body.sessionID ?? body.sessionId ?? '')
    const session = this.sessions.get(sessionId)
    if (!session) {
      logger.warn(
        `Connector 会话更新失败: session=${JSON.stringify(sessionId)} reason=SESSION_NOT_FOUND`,
      )
      this.reply(response, 400, { error: 'SESSION_NOT_FOUND' })
      return
    }
    const tags = Array.isArray(body.tags)
      ? body.tags
      : typeof body.tags === 'string'
        ? body.tags.split(',')
        : []
    for (const item of session.items.values())
      this.mergeTags(item.paperId, tags)
    this.emit('server-changed', null)
    this.reply(response, 200, {})
  }

  /**
   * @description 合并标签并保留论文已有关联。
   * @param paperId PaperBrain 论文 id。
   * @param rawTags Connector 标签数组。
   */
  private mergeTags(paperId: string, rawTags: unknown[]): void {
    const paper = papers.getPaper(this.core.handle, paperId)
    const existing = Array.isArray(paper?.tagIds)
      ? (paper.tagIds as string[])
      : []
    const ids = [...existing]
    for (const raw of rawTags) {
      const label
        = typeof raw === 'string'
          ? raw
          : String((raw as Record<string, unknown>)?.tag ?? '')
      if (!label.trim())
        continue
      const tag = papers.addTag(this.core.handle, label.trim()) as {
        id?: string
      }
      if (tag.id && !ids.includes(tag.id))
        ids.push(tag.id)
    }
    if (ids.length !== existing.length)
      papers.updatePaperFields(this.core, paperId, { tags: ids })
  }

  /**
   * @description 流式保存 Connector 上传的附件并登记为论文附件。
   * @param request HTTP 请求。
   * @param response HTTP 响应。
   * @param url Connector 请求 URL。
   */
  private async saveAttachment(
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
  ): Promise<void> {
    const metadata = this.headerJson(request, 'x-metadata')
    const sessionId
      = url.searchParams.get('sessionID')
        ?? url.searchParams.get('sessionId')
        ?? String(metadata.sessionID ?? metadata.sessionId ?? '')
    const session = this.sessions.get(sessionId)
    if (!session) {
      logger.warn(
        `附件上传失败: session=${JSON.stringify(sessionId)} reason=SESSION_NOT_FOUND`,
      )
      this.reply(response, 400, { error: 'SESSION_NOT_FOUND' })
      return
    }
    const itemId
      = url.searchParams.get('parentItemID')
        ?? url.searchParams.get('itemID')
        ?? String(metadata.parentItemID ?? metadata.parentItemId ?? '')
    const item = itemId
      ? session.items.get(itemId)
      : session.items.size === 1
        ? session.items.values().next().value
        : undefined
    if (!item) {
      logger.warn(
        `附件上传失败: session=${JSON.stringify(sessionId)} item=${JSON.stringify(itemId)} reason=ITEM_NOT_FOUND`,
      )
      this.reply(response, 400, { error: 'ITEM_NOT_FOUND' })
      return
    }
    const contentType = String(
      request.headers['content-type']
      ?? metadata.contentType
      ?? 'application/octet-stream',
    ).split(';')[0]
    const sourceName
      = url.searchParams.get('filename')
        ?? url.searchParams.get('name')
        ?? String(metadata.filename ?? metadata.title ?? 'attachment')
    const cleanName = safeFileName(withExtension(sourceName, contentType))
    const attachmentId = String(metadata.id ?? url.searchParams.get('id') ?? '')
    const upload
      = item.attachments.find(attachment => attachment.id === attachmentId)
        ?? item.attachments.find(attachment => !attachment.done)
    const trackedUpload = upload ?? {
      id: attachmentId || randomUUID(),
      title: cleanName,
      contentType,
      progress: 0,
      done: false,
      receivedBytes: 0,
      lastDataAt: Date.now(),
      idleTimer: null,
      idleWarningLogged: false,
    }
    trackedUpload.receivedBytes = 0
    trackedUpload.lastDataAt = Date.now()
    trackedUpload.idleWarningLogged = false
    this.armAttachmentIdleWarning(sessionId, item, trackedUpload)
    const startedAt = Date.now()
    const total = Number(request.headers['content-length'] ?? 0) || 0
    logger.info(
      `附件上传开始: paper=${item.paperId} session=${JSON.stringify(sessionId)} title=${JSON.stringify(item.title)} file=${JSON.stringify(cleanName)} total=${total || '?'}B`,
    )
    const isSnapshot = item.snapshot && contentType.toLowerCase() === 'text/html'
    const attachmentDir = isSnapshot
      ? join(
          resolveFolder(this.core, item.paperId),
          'Zotero',
          'webpage-snapshot',
        )
      : resolveFolder(this.core, item.paperId)
    let target = ''
    let temp = ''
    let targetCreated = false
    let bytes = 0
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        bytes += chunk.length
        trackedUpload.receivedBytes = bytes
        trackedUpload.lastDataAt = Date.now()
        callback(
          bytes > MAX_ATTACHMENT_BYTES
            ? new Error('Connector 附件超过 200 MB 限制')
            : null,
          chunk,
        )
      },
    })
    try {
      mkdirSync(attachmentDir, { recursive: true })
      target = uniqueTarget(attachmentDir, cleanName)
      temp = join(
        attachmentDir,
        `.${basename(target)}-${randomUUID()}.tmp`,
      )
      await pipeline(request, limit, createWriteStream(temp, { flags: 'wx' }))
      renameSync(temp, target)
      targetCreated = true
      const fileName = isSnapshot
        ? `Zotero/webpage-snapshot/${basename(target)}`
        : basename(target)
      attachments.insertAttachment(
        this.core.handle,
        item.paperId,
        extname(target).slice(1).toLowerCase(),
        fileName,
      )
      if (upload) {
        if (upload.idleTimer)
          clearTimeout(upload.idleTimer)
        upload.idleTimer = null
        upload.progress = 100
        upload.done = true
      }
      session.done = [
        ...session.items.values(),
      ].every(saved =>
        saved.attachments.every(attachment => attachment.done),
      )
      this.onPaperChanged(item.paperId)
      if (trackedUpload.idleTimer)
        clearTimeout(trackedUpload.idleTimer)
      trackedUpload.idleTimer = null
      logger.info(
        `附件上传成功: paper=${item.paperId} session=${JSON.stringify(sessionId)} title=${JSON.stringify(item.title)} file=${JSON.stringify(cleanName)} received=${bytes}/${total || '?'}B elapsed=${((Date.now() - startedAt) / 1000).toFixed(1)}s`,
      )
      this.reply(response, 201, {
        path: fileName,
        filename: basename(target),
        contentType,
      })
    }
    catch (error) {
      if (temp)
        rmSync(temp, { force: true })
      if (targetCreated && target)
        rmSync(target, { force: true })
      if (trackedUpload.idleTimer)
        clearTimeout(trackedUpload.idleTimer)
      trackedUpload.idleTimer = null
      logger.error(
        `附件上传失败: paper=${item.paperId} session=${JSON.stringify(sessionId)} title=${JSON.stringify(item.title)} file=${JSON.stringify(cleanName)} received=${bytes}/${total || '?'}B elapsed=${((Date.now() - startedAt) / 1000).toFixed(1)}s: ${String((error as Error)?.message ?? error)}`,
      )
      throw error
    }
  }

  /**
   * @description 接收完整的独立附件后，将它登记到新建或同名论文。
   * @param request HTTP 请求。
   * @param response HTTP 响应。
   * @param url Connector 请求 URL。
   * @remarks 文件就位后提交数据库事务，提交失败时仅清理本次请求创建的文件与空目录。
   */
  private async saveStandaloneAttachment(
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
  ): Promise<void> {
    const metadata = this.headerJson(request, 'x-metadata')
    const sessionId
      = url.searchParams.get('sessionID')
        ?? url.searchParams.get('sessionId')
        ?? String(metadata.sessionID ?? metadata.sessionId ?? '')
    if (!sessionId) {
      logger.warn('独立附件上传失败: reason=SESSION_ID_NOT_PROVIDED')
      this.reply(response, 400, { error: 'SESSION_ID_NOT_PROVIDED' })
      return
    }
    const contentType = String(
      request.headers['content-type']
      ?? metadata.contentType
      ?? 'application/pdf',
    ).split(';')[0]
    const sourceName = String(
      metadata.title ?? url.searchParams.get('filename') ?? 'PDF attachment',
    )
    const name = safeFileName(withExtension(sourceName, contentType))
    const title
      = String(metadata.title ?? sourceName).slice(0, 500) || 'PDF 文献'
    const paperUrl = String(metadata.url ?? '').slice(0, 2048)
    const startedAt = Date.now()
    const total = Number(request.headers['content-length'] ?? 0) || 0
    logger.info(
      `附件上传开始: session=${JSON.stringify(sessionId)} title=${JSON.stringify(title)} file=${JSON.stringify(name)} total=${total || '?'}B`,
    )
    const root = attachmentsRoot(this.core.dataDir)
    const temp = join(root, `.zotero-upload-${randomUUID()}.tmp`)
    let uncommittedFile: string | undefined
    let createdFolder: string | undefined
    let bytes = 0
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        bytes += chunk.length
        callback(
          bytes > MAX_ATTACHMENT_BYTES
            ? new Error('Connector 附件超过 200 MB 限制')
            : null,
          chunk,
        )
      },
    })
    let paperId: string
    try {
      mkdirSync(root, { recursive: true })
      const fd = openSync(temp, 'wx')
      uncommittedFile = temp
      await pipeline(request, limit, createWriteStream(temp, { fd }))
      paperId = this.core.handle.db.transaction(() => {
        const added = papers.addPaper(this.core, { title, url: paperUrl })
        const id = 'paper' in added
          ? String((added.paper as { id?: string } | undefined)?.id ?? '')
          : String(added.paperId ?? '')
        if (!id)
          throw new Error(`无法保存独立附件：${title}`)

        const folder = resolveFolder(this.core, id)
        createdFolder = mkdirSync(folder, { recursive: true })
        const target = uniqueTarget(folder, name)
        renameSync(temp, target)
        uncommittedFile = target
        attachments.insertAttachment(
          this.core.handle,
          id,
          extname(target).slice(1).toLowerCase(),
          basename(target),
        )
        return id
      })
    }
    catch (error) {
      try {
        if (uncommittedFile)
          rmSync(uncommittedFile, { force: true })
        if (createdFolder)
          rmdirSync(createdFolder)
      }
      catch (cleanupError) {
        logger.error(
          `独立附件清理失败: session=${JSON.stringify(sessionId)} file=${JSON.stringify(uncommittedFile)}: ${String((cleanupError as Error)?.message ?? cleanupError)}`,
        )
      }
      logger.error(
        `附件上传失败: session=${JSON.stringify(sessionId)} title=${JSON.stringify(title)} file=${JSON.stringify(name)} received=${bytes}/${total || '?'}B elapsed=${((Date.now() - startedAt) / 1000).toFixed(1)}s: ${String((error as Error)?.message ?? error)}`,
      )
      throw error
    }

    const session = this.sessions.get(sessionId) ?? {
      items: new Map<string, SavedItem>(),
      createdAt: Date.now(),
      done: false,
    }
    session.items.set(`standalone-${randomUUID()}`, {
      paperId,
      title,
      url: paperUrl,
      snapshot: false,
      itemType: 'journalArticle',
      attachments: [],
    })
    session.done = [
      ...session.items.values(),
    ].every(saved =>
      saved.attachments.every(attachment => attachment.done),
    )
    this.sessions.set(sessionId, session)

    try {
      this.onPaperChanged(paperId)
    }
    catch (error) {
      logger.error(`独立附件刷新失败: paper=${paperId}: ${String((error as Error)?.message ?? error)}`)
    }
    try {
      this.emit('server-changed', null)
    }
    catch (error) {
      logger.error(`文库变更通知失败: paper=${paperId}: ${String((error as Error)?.message ?? error)}`)
    }
    logger.info(
      `附件上传成功: paper=${paperId} session=${JSON.stringify(sessionId)} title=${JSON.stringify(title)} file=${JSON.stringify(name)} received=${bytes}/${total || '?'}B elapsed=${((Date.now() - startedAt) / 1000).toFixed(1)}s`,
    )
    this.reply(response, 201, { canRecognize: false })
  }

  /**
   * @description 保存网页快照 HTML 到论文专属快照目录。
   * @param request HTTP 请求。
   * @param response HTTP 响应。
   * @param endpoint Connector 快照端点。
   */
  private async saveSnapshot(
    request: IncomingMessage,
    response: ServerResponse,
    endpoint: string,
  ): Promise<void> {
    const body = await this.readJson(request)
    const sessionId = String(body.sessionID ?? body.sessionId ?? randomUUID())
    let session = this.sessions.get(sessionId)
    const url = String(body.url ?? body.uri ?? '')
    const itemId = String(body.itemID ?? body.parentItemID ?? '')
    let item
      = session?.items.get(itemId)
        ?? [
          ...(session?.items.values() ?? []),
        ].find(entry => entry.url === url)
        ?? [
          ...(session?.items.values() ?? []),
        ][0]
    const html = String(
      body.snapshotContent ?? body.html ?? body.content ?? '',
    )
    if (!html) {
      this.reply(response, 400, { error: 'SNAPSHOT_NOT_PROVIDED' })
      return
    }
    if (!session) {
      session = {
        items: new Map(),
        createdAt: Date.now(),
        done: false,
      }
      this.sessions.set(sessionId, session)
    }
    if (!item) {
      item = this.createWebPageItem(String(body.title ?? '网页快照'), url)
      session.items.set(itemId || randomUUID(), item)
    }
    const folder = join(
      resolveFolder(this.core, item.paperId),
      'Zotero',
      'webpage-snapshot',
    )
    mkdirSync(folder, { recursive: true })
    const preferredName
      = endpoint === '/connector/saveSnapshot'
        ? 'index.html'
        : 'snapshot.html'
    const target = uniqueTarget(folder, preferredName)
    const fileName = `Zotero/webpage-snapshot/${basename(target)}`
    const temp = join(folder, `.${basename(target)}-${randomUUID()}.tmp`)
    let targetCreated = false
    try {
      writeFileSync(temp, html, 'utf8')
      renameSync(temp, target)
      targetCreated = true
      if (
        !attachments.getAttachmentByItem(
          this.core.handle,
          item.paperId,
          fileName,
        )
      ) {
        attachments.insertAttachment(
          this.core.handle,
          item.paperId,
          'html',
          fileName,
        )
      }
      this.onPaperChanged(item.paperId)
      // saveItems 声明的快照附件经本端点上传:回写完成态,否则会话进度永不收敛
      const declared = item.attachments.find(
        attachment => !attachment.done && attachment.contentType.toLowerCase().includes('html'),
      )
      if (declared) {
        declared.done = true
        declared.receivedBytes = Buffer.byteLength(html)
        declared.lastDataAt = Date.now()
      }
      session.done = [
        ...session.items.values(),
      ].every(saved =>
        saved.attachments.every(attachment => attachment.done),
      )
      this.reply(response, 201, {
        path: fileName,
        singleFile: endpoint === '/connector/saveSingleFile',
      })
    }
    catch (error) {
      rmSync(temp, { force: true })
      if (targetCreated)
        rmSync(target, { force: true })
      throw error
    }
  }

  /**
   * @description 从请求头解析 JSON 元数据，内容损坏时返回空对象。
   * @param request HTTP 请求。
   * @param name 请求头名称。
   * @returns 元数据对象。
   */
  private headerJson(
    request: IncomingMessage,
    name: string,
  ): Record<string, unknown> {
    const raw = request.headers[name]
    if (typeof raw !== 'string')
      return {}
    try {
      const value: unknown = JSON.parse(raw)
      return value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {}
    }
    catch (error) {
      logger.warn(
        `忽略无效 ${name} 请求头: ${String((error as Error)?.message ?? error)}`,
      )
      return {}
    }
  }

  /**
   * @description 为网页快照创建或复用 PaperBrain 论文。
   * @param title 网页标题。
   * @param url 网页地址。
   * @returns Connector 会话中的论文映射。
   */
  private createWebPageItem(title: string, url: string): SavedItem {
    const normalizedTitle = title.trim().slice(0, 500) || url || '网页快照'
    const added = papers.addPaper(this.core, {
      title: normalizedTitle,
      url: url.slice(0, 2048),
    })
    const paperId
      = added && typeof added === 'object' && 'paper' in added
        ? String((added as { paper?: { id?: string } }).paper?.id ?? '')
        : added && typeof added === 'object' && 'paperId' in added
          ? String((added as { paperId?: string }).paperId ?? '')
          : ''
    if (!paperId)
      throw new Error(`无法保存网页快照：${normalizedTitle}`)
    this.emit('server-changed', null)
    return {
      paperId,
      title: normalizedTitle,
      url,
      snapshot: true,
      itemType: 'webpage',
      attachments: [],
    }
  }

  /**
   * @description 返回 JSON 或纯文本 Connector 响应。
   * @param response HTTP 响应。
   * @param status HTTP 状态码。
   * @param body 响应内容。
   */
  private reply(response: ServerResponse, status: number, body: unknown): void {
    if (typeof body === 'string') {
      response
        .writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' })
        .end(body)
    }
    else {
      response
        .writeHead(status, {
          'Content-Type': 'application/json; charset=utf-8',
        })
        .end(JSON.stringify(body))
    }
  }
}

/**
 * @description 清理 Connector 提供的附件文件名。
 * @param value 原始文件名。
 * @returns 不含路径分隔符的普通文件名。
 */
function safeFileName(value: string): string {
  const name = sanitizeFileBase(basename(value.replace(/[\\/]/g, '/')))
  return name && name !== '.' && name !== '..'
    ? name
    : 'attachment'
}

/**
 * @description 按 MIME 类型为缺少扩展名的上传附件补扩展名。
 * @param name 上传文件名。
 * @param contentType 上传内容类型。
 * @returns 带扩展名的文件名。
 */
function withExtension(name: string, contentType: string): string {
  if (extname(name))
    return name
  const extension = new Map([
    ['application/pdf', '.pdf'],
    ['text/html', '.html'],
    ['image/png', '.png'],
    ['image/jpeg', '.jpg'],
    ['image/gif', '.gif'],
    ['image/webp', '.webp'],
    ['application/zip', '.zip'],
    ['text/plain', '.txt'],
  ]).get(contentType.toLowerCase())
  return extension
    ? `${name}${extension}`
    : name
}

/**
 * @description 为 Connector 上传文件选择不冲突的文件名。
 * @param folder 附件目录。
 * @param name 原始文件名。
 * @returns 未占用的绝对路径。
 */
function uniqueTarget(folder: string, name: string): string {
  const direct = join(folder, name)
  if (!existsSync(direct))
    return direct
  const ext = extname(name)
  const stem = ext
    ? name.slice(0, -ext.length)
    : name
  let suffix = 1
  let target: string
  do target = join(folder, `${stem} (${suffix++})${ext}`)
  while (existsSync(target))
  return target
}
