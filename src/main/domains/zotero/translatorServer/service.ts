/**
 * @description translator-server 本地服务：懒启动转换器服务子进程（utilityProcess），把网页链接经 /web 端点解析为 Zotero item。
 */

import type { UtilityProcess } from 'electron'
import { join } from 'node:path'
import { appFetch } from '@main/infra/proxy'
import { app, utilityProcess } from 'electron'
import log from 'electron-log/main'

/**
 * @description 子进程冷启动等待上限（bundle 解压 + 全量转换器加载的余量）。
 */
const START_TIMEOUT_MS = 20_000

/**
 * @description 服务资源目录：dev 读项目根 resources/translator-server，打包后 process.resourcesPath/translator-server。
 */
function serverDir(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'translator-server')
    : join(app.getAppPath(), 'resources', 'translator-server')
}

/**
 * @description /web 多候选应答（300）：会话标识 + 候选条目（仅标题）。
 */
interface MultipleChoice {
  session: string
  url?: string
  items: Record<string, { title?: string }>
}

/**
 * @description 转换器服务客户端：单例子进程 + 端口回传 + /web 抓取。
 */
export class TranslatorServerService {
  /** 子进程（未启动时 null）。 */
  private child: UtilityProcess | null = null
  /** 监听端口（未就绪时 null）。 */
  private port: number | null = null
  /** 启动中的共享 Promise：并发抓取汇聚到同一次 fork。 */
  private starting: Promise<number> | null = null

  /**
   * @description 确保子进程启动并返回监听端口；已就绪直接返回，启动中共用同一 Promise。
   * @returns 本地服务监听端口。
   * @remarks 资源文件缺失、启动超时或进程提前退出都会清空状态并抛错，下次调用重新拉起。
   */
  private ensureStarted(): Promise<number> {
    if (this.port != null)
      return Promise.resolve(this.port)
    if (this.starting)
      return this.starting
    this.starting = new Promise<number>((resolve, reject) => {
      const child = utilityProcess.fork(join(serverDir(), 'server.bundle.js'), [], {
        env: { ...(process.env as Record<string, string>), PORT: '0', HOST: '127.0.0.1' },
        serviceName: 'translator-server',
      })
      const timer = setTimeout(() => {
        log.scope('translatorServer').error(`启动超时（${START_TIMEOUT_MS}ms）`)
        child.kill()
        reject(new Error('转换器服务启动超时'))
      }, START_TIMEOUT_MS)
      child.on('message', (msg: { type?: string, port?: number }) => {
        if (msg?.type !== 'listening' || typeof msg.port !== 'number')
          return
        clearTimeout(timer)
        this.port = msg.port
        log.scope('translatorServer').info(`服务已启动，端口 ${msg.port}`)
        resolve(msg.port)
      })
      child.on('exit', (code) => {
        clearTimeout(timer)
        log.scope('translatorServer').info(`子进程退出（code=${code}）`)
        if (this.child !== child)
          return
        this.child = null
        this.port = null
        this.starting = null
        reject(new Error('转换器服务进程退出'))
      })
      this.child = child
    }).finally(() => {
      this.starting = null
    })
    return this.starting
  }

  /**
   * @description 把网页 URL 交给本地服务解析，返回首个 Zotero item。
   * @param url 已校验的 http(s) 页面链接。
   * @param signal 整次抓取的取消信号（命令层注入超时）。
   * @returns 单条 Zotero item JSON（键值原样，字段映射由调用方完成）。
   * @remarks 页面命中多候选（300）时取第一条：删去其余候选项后按协议回传完成选择。
   */
  async fetchWeb(url: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const port = await this.ensureStarted()
    const base = `http://127.0.0.1:${port}`
    const first = await appFetch(`${base}/web`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: url,
      signal,
    })
    if (first.status === 200) {
      const items = (await first.json()) as Array<Record<string, unknown>>
      const item = items[0]
      if (!item)
        throw new Error('该页面未解析出文献元数据')
      return item
    }
    if (first.status === 300) {
      const mc = (await first.json()) as MultipleChoice
      const key = Object.keys(mc.items ?? {})[0]
      if (!key)
        throw new Error('该页面未解析出文献元数据')
      const picked = {
        ...mc,
        items: { [key]: mc.items[key] },
      }
      const second = await appFetch(`${base}/web`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(picked),
        signal,
      })
      if (second.status !== 200)
        throw new Error(`元数据解析失败（状态 ${second.status}）`)
      const items = (await second.json()) as Array<Record<string, unknown>>
      const item = items[0]
      if (!item)
        throw new Error('该页面未解析出文献元数据')
      return item
    }
    throw new Error(`该页面未解析出文献元数据（状态 ${first.status}）`)
  }

  /**
   * @description 按标识符（DOI/PMID/ISBN 等）交给本地服务联网解析，返回首个 Zotero item。
   * @param identifier 文献标识符（如裸 DOI）。
   * @param signal 整次抓取的取消信号（命令层注入超时）。
   * @returns 单条 Zotero item JSON。
   * @remarks 查无结果或无可识别标识符（501）抛错，由调用方转失败态。
   */
  async fetchSearch(identifier: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const port = await this.ensureStarted()
    const res = await appFetch(`http://127.0.0.1:${port}/search`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: identifier,
      signal,
    })
    if (res.status !== 200)
      throw new Error(`未解析出文献元数据（状态 ${res.status}）`)
    const items = (await res.json()) as Array<Record<string, unknown>>
    const item = items[0]
    if (!item)
      throw new Error('未解析出文献元数据')
    return item
  }

  /**
   * @description 把 Zotero item 数组交给本地服务导出为 BibTeX 文本。
   * @param items 由 /web 或 /search 取得的 item 数组（须含 itemType）。
   * @param signal 取消信号。
   * @returns BibTeX 字符串。
   * @remarks 导出失败或结果为空抛错。
   */
  async exportBibtex(items: Array<Record<string, unknown>>, signal?: AbortSignal): Promise<string> {
    const port = await this.ensureStarted()
    const res = await appFetch(`http://127.0.0.1:${port}/export?format=bibtex`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(items),
      signal,
    })
    if (!res.ok)
      throw new Error(`BibTeX 生成失败（状态 ${res.status}）`)
    const text = await res.text()
    if (!text.trim())
      throw new Error('未生成 BibTeX')
    return text
  }

  /**
   * @description 为论文取官方 BibTeX：有 DOI 时用 /search，否则按 arXiv ID 解析 arXiv 页，再导出。
   * @param ref 论文 DOI 与内部 arXiv 定位信息。
   * @param signal 整次抓取的取消信号。
   * @returns BibTeX 文本。
   * @remarks 两者皆空时抛错（调用方已在此之前拦截并展示「无 DOI/arXiv」）。
   */
  async bibtexForArticle(
    ref: { doi?: string | null, arxivId?: string | null },
    signal?: AbortSignal,
  ): Promise<string> {
    const arxivId = ref.arxivId?.trim()
    const doi = ref.doi?.trim()
    let item: Record<string, unknown>
    if (doi)
      item = await this.fetchSearch(doi, signal)
    else if (arxivId)
      item = await this.fetchWeb(`https://arxiv.org/abs/${arxivId}`, signal)
    else throw new Error('无 DOI 或 arXiv ID')
    return this.exportBibtex([item], signal)
  }

  /**
   * @description 结束子进程并清空状态（应用退出时调用；下次使用会重新拉起）。
   */
  dispose(): void {
    const child = this.child
    this.child = null
    this.port = null
    this.starting = null
    if (child)
      child.kill()
  }
}
