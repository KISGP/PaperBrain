import { performance } from 'node:perf_hooks'
import { setTimeout as delay } from 'node:timers/promises'
import { easyScholarAutomaticCandidates, easyScholarCandidates, easyScholarCandidatesMissing, easyScholarVenue, recordEasyScholarFailure, removeUnselectedVenueMetrics, saveEasyScholarResult } from '@main/domains/papers/repos/easyScholar'
import { type Core, type Emitter } from '@main/infra/core'
import { type Json } from '@main/infra/db/client'
import { bumpPapersVersion } from '@main/infra/papersVersion'
import { appFetch } from '@main/infra/proxy'
import { isRecord } from '@main/infra/records'
import { defineSecureSetting } from '@main/infra/secureSettings'
import { EASY_SCHOLAR_METRICS, type EasyScholarMetric, type EasyScholarStatus, type EasyScholarVenueStatus, isPlaceholderVenue, normalizeEasyScholarMetrics } from '@shared/easyScholar'
import { safeStorage } from 'electron'
import log from 'electron-log/main'

const ENDPOINT = 'https://www.easyscholar.cc/open/getPublicationRank'
const SCAN_MS = 30_000
const RETRY_MS = 60 * 60_000
const REQUEST_TIMEOUT_MS = 15_000
const SECONDS_WINDOW_MS = 1000
const easyScholarLog = log.scope('easy-scholar')
const keySetting = defineSecureSetting('easyScholar.secretKey', parseKey, '无法读取 EasyScholar 密钥，请重新保存。', 'text')

/**
 * @description 读取长度有界的单行密钥。
 */
function parseKey(value: unknown): string {
  if (typeof value === 'string' && /^[^\s\p{Cc}]{1,1024}$/u.test(value.trim()))
    return value.trim()
  throw new Error('请输入有效的 EasyScholar SecretKey。')
}

/**
 * @description 判断距上次成功查询是否已满六个日历月，月底对齐目标月的最后一天。
 */
function refreshDue(checkedAt: string | null, now: number): boolean {
  const due = new Date(checkedAt
    ? Number(checkedAt)
    : Number.NaN)
  if (!Number.isFinite(due.getTime()))
    return true
  const day = due.getUTCDate()
  due.setUTCDate(1)
  due.setUTCMonth(due.getUTCMonth() + 6)
  const last = new Date(due)
  last.setUTCMonth(last.getUTCMonth() + 1, 0)
  due.setUTCDate(Math.min(day, last.getUTCDate()))
  return due.getTime() <= now
}

/**
 * @description 只能携带应用生成的提示和退避时间，避免请求地址或远端正文进入日志。
 */
class LookupError extends Error {
  /**
   * @description 记录可显示的失败原因和可选退避时间。
   */
  constructor(message: string, readonly invalidKey = false, readonly retryAt?: number) {
    super(message)
  }
}

/**
 * @description EasyScholar 响应缺少有效官方指标时用于持久累计的查询失败。
 */
class NoOfficialMetricsError extends LookupError {}

/**
 * @description 设置失败的应用内原因，原样返回设置页，不并入通用兜底提示。
 */
class SettingError extends Error {}

/**
 * @description 解析限流响应建议的下一次发起时间。
 */
function retryAfter(value: string | null): number {
  if (value !== null) {
    const seconds = Number(value)
    const next = /^\d+$/.test(value) && Number.isFinite(seconds)
      ? Date.now() + seconds * 1000
      : Date.parse(value)
    if (Number.isFinite(next) && next > Date.now())
      return next
  }
  return Date.now() + 60_000
}

/**
 * @description 请求一个出处并校验官方结果，区分有效空结果与异常响应。
 */
async function lookup(name: string, secretKey: string, signal: AbortSignal): Promise<Partial<Record<EasyScholarMetric, string>>> {
  const url = new URL(ENDPOINT)
  url.searchParams.set('secretKey', secretKey)
  url.searchParams.set('publicationName', name)
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  let res: Response
  try {
    res = await appFetch(url.href, {
      redirect: 'error',
      signal: AbortSignal.any([signal, timeout]),
    })
  }
  catch {
    throw new LookupError(timeout.aborted ? 'EasyScholar 查询超时。' : '无法连接 EasyScholar，请检查网络。', false, Date.now() + 30_000)
  }
  if (res.status === 429)
    throw new LookupError('EasyScholar 请求过于频繁，稍后继续。', false, retryAfter(res.headers.get('retry-after')))
  if (!res.ok)
    throw new LookupError(`EasyScholar 请求失败（HTTP ${res.status}）。`)
  let body: unknown
  try {
    body = await res.json()
  }
  catch {
    throw new LookupError(timeout.aborted ? 'EasyScholar 查询超时。' : 'EasyScholar 返回了无效数据。')
  }
  if (isRecord(body) && body.code === 40002)
    throw new LookupError('EasyScholar 拒绝了密钥，请检查 SecretKey。', true)
  if (!isRecord(body) || body.code !== 200 || !isRecord(body.data)
    || !isRecord(body.data.officialRank) || !isRecord(body.data.officialRank.all)) {
    throw new NoOfficialMetricsError('EasyScholar 未返回有效的官方指标。')
  }
  const values: Partial<Record<EasyScholarMetric, string>> = {}
  for (const metric of Object.keys(EASY_SCHOLAR_METRICS) as EasyScholarMetric[]) {
    const raw = body.data.officialRank.all[metric]
    if (raw === undefined || raw === null)
      continue
    if (typeof raw !== 'string' || raw.length > 500)
      throw new LookupError('EasyScholar 返回了格式异常的指标。')
    const value = raw.trim().replace(/\s+/g, ' ')
    if (value)
      values[metric] = value
  }
  return values
}

/**
 * @description 统一调度全库查询，按出处合并任务并将实际请求限制在滚动秒窗内。
 * @remarks 标签变化分两档广播：单个出处写入后发 `paper-tags-updated`，论文详情即时生效；请求循环不再前进时
 *   把本批累积的论文合成一次 `paper-tags-changed`，字典、图谱与论文窗口每批只整体刷新一次。
 */
export class EasyScholarService {
  private secretKey = ''
  private saving = false
  private closed = false
  private blockedKey = false
  private started = false
  private ready = false
  private keyChanged = false
  private timer?: ReturnType<typeof setInterval>
  private controller?: AbortController
  private active?: string
  private pending = [
    new Set<string>(),
    new Set<string>(),
    new Set<string>(),
  ] as const

  private errors = new Map<string, { publicationName: string, message: string, retryAt: number }>()
  // 本批已写入、待请求循环不再前进时合并广播的论文
  private changed = new Set<string>()
  private requests: number[] = []
  private resumeAt = 0
  private succeeded = 0
  private failed = 0
  private error?: string
  // 已为缺值出处排过队的指标选择；null 表示尚未建立基线。
  private appliedMetrics: EasyScholarMetric[] | null = null

  /**
   * @description 装配文库、广播、写入门控与账号设置读取器。
   * @param core 存储上下文。
   * @param emit 业务事件广播器。
   * @param canRun 当前是否允许查询和写入。
   * @param readSettings 读取账号与设备合并设置。
   */
  constructor(
    private readonly core: Core,
    private readonly emit: Emitter,
    private readonly canRun: () => boolean,
    private readonly readSettings: () => Json,
  ) {}

  /**
   * @description 在代理初始化后恢复配置并开始扫描待查出处。
   */
  async start(): Promise<void> {
    if (this.closed || this.started)
      return
    this.started = true
    const key = await keySetting.read(this.core, true)
    if (this.closed)
      return
    if (!this.keyChanged)
      this.secretKey = key ?? ''
    this.ready = true
    this.appliedMetrics ??= this.selectedMetrics()
    this.tick()
    this.queueMissing(this.selectedMetrics())
    this.timer = setInterval(() => this.tick(), SCAN_MS)
  }

  /**
   * @description 终止定时器和在途请求，阻止关闭后写库。
   */
  close(): void {
    this.closed = true
    this.secretKey = ''
    this.controller?.abort()
    clearInterval(this.timer)
  }

  /**
   * @description 返回配置和批次状态。
   */
  status(): EasyScholarStatus {
    return {
      configured: !!this.secretKey,
      pending: this.pendingCount() + Number(this.active !== undefined),
      succeeded: this.succeeded,
      failed: this.failed,
      error: this.error,
    }
  }

  /**
   * @description 读取设置页编辑密钥所需的本机凭据。
   * @remarks 明文只通过设置页专用 IPC 返回，轮询状态不包含密钥。
   */
  async getKey(): Promise<string> {
    return (await keySetting.read(this.core)) ?? ''
  }

  /**
   * @description 返回指定出处当前快照和查询状态。
   */
  venueStatus(id: string): EasyScholarVenueStatus {
    const venue = easyScholarVenue(this.core.handle, id)
    if (!venue)
      throw new Error('出处不存在。')
    const failure = this.errors.get(id)
    return {
      configured: !!this.secretKey,
      pending: this.active === id || this.pending.some(bucket => bucket.has(id)),
      checkedAt: venue.checkedAt ?? undefined,
      error: failure?.publicationName.toLowerCase() === venue.name.toLowerCase()
        ? failure.message
        : undefined,
      metrics: venue.metrics,
      tagIds: venue.tagIds,
      manualTagIds: venue.manualTagIds,
    }
  }

  /**
   * @description 保存或移除本机加密密钥，切换后中止用旧密钥发起的请求。
   */
  async setKey(input: unknown): Promise<EasyScholarStatus> {
    if (this.saving)
      throw new Error('正在保存 EasyScholar 设置。')
    const key = input === ''
      ? ''
      : parseKey(input)
    this.saving = true
    try {
      if (key) {
        if (!(await safeStorage.isAsyncEncryptionAvailable()))
          throw new SettingError('本机凭据加密不可用，无法保存 EasyScholar 密钥。')
        const raw = await keySetting.prepare(key)
        if (this.closed || !this.canRun())
          throw new SettingError('当前无法保存 EasyScholar 设置。')
        keySetting.commit(this.core, raw)
      }
      else {
        keySetting.clear(this.core)
      }
    }
    catch (error) {
      if (error instanceof SettingError)
        throw error
      easyScholarLog.warn('无法写入 EasyScholar 密钥。', error)
      throw new Error('无法保存本机 EasyScholar 设置。')
    }
    finally {
      this.saving = false
    }
    this.secretKey = key
    this.keyChanged = true
    this.blockedKey = false
    this.errors.clear()
    this.pending.forEach(bucket => bucket.clear())
    this.error = undefined
    this.succeeded = 0
    this.failed = 0
    this.controller?.abort()
    this.tick()
    this.queueMissing(this.selectedMetrics())
    return this.status()
  }

  /**
   * @description 提交全库或单个出处的手动刷新，已排队的出处只提高优先级。
   */
  refresh(id?: string): void {
    if (!this.secretKey)
      throw new Error('请先在检索设置中保存 EasyScholar SecretKey。')
    this.blockedKey = false
    if (id === undefined) {
      for (const venue of easyScholarCandidates(this.core.handle))
        this.enqueue(venue.id, venue.checkedAt ? 2 : 1)
    }
    else {
      const venue = easyScholarVenue(this.core.handle, id)
      if (!venue || isPlaceholderVenue(venue.name))
        throw new Error('该出处没有可查询的期刊或会议名称。')
      this.enqueue(id, 0)
    }
    this.pump()
  }

  /**
   * @description 让指标选择立即生效：撤下未选中指标的标签，并为新增指标排队补查。
   * @remarks 撤下结果立即广播；补查需要可用密钥，没有密钥时留到保存密钥后再排。
   */
  selectionChanged(): void {
    const next = this.selectedMetrics()
    const affected = removeUnselectedVenueMetrics(this.core.handle, next)
    if (affected) {
      this.recordChanges(affected)
      this.flushChanges()
    }
    if (!this.ready) {
      // 服务尚未启动时读不到密钥，按全部指标都是新增处理，留给 start 排队
      this.appliedMetrics = []
      return
    }
    this.queueMissing(next)
  }

  /**
   * @description 扫描首次查询或已到期的出处，并清理已离开文库的失败记录。
   */
  private tick(): void {
    if (!this.secretKey || this.closed || this.blockedKey || !this.canRun())
      return
    try {
      const now = Date.now()
      const venues = easyScholarCandidates(this.core.handle)
      const names = new Map(venues.map(({ id, name }) => [id, name]))
      for (const [id, failure] of this.errors) {
        const name = names.get(id)
        if (!name || name.toLowerCase() !== failure.publicationName.toLowerCase())
          this.errors.delete(id)
      }
      for (const { id, name, checkedAt } of easyScholarAutomaticCandidates(this.core.handle)) {
        const failure = this.errors.get(id)
        const sameNameFailure = failure?.publicationName.toLowerCase() === name.toLowerCase()
        if (refreshDue(checkedAt, now)
          && (!sameNameFailure || failure.retryAt <= now)) {
          this.enqueue(id, checkedAt ? 2 : 1)
        }
      }
      this.pump()
    }
    catch {
      easyScholarLog.warn('无法扫描待查询出处。')
    }
  }

  /**
   * @description 将出处放入去重队列，以更小的数字表示更高优先级。
   */
  private enqueue(id: string, priority: number): void {
    if (this.active === id)
      return
    if (this.pendingCount() === 0 && this.active === undefined) {
      this.succeeded = 0
      this.failed = 0
      this.error = undefined
    }
    for (const [index, bucket] of this.pending.entries()) {
      if (!bucket.has(id))
        continue
      if (index <= priority)
        return
      bucket.delete(id)
      break
    }
    this.pending[priority].add(id)
  }

  /**
   * @description 统计三档优先级中尚未开始的查询。
   */
  private pendingCount(): number {
    return this.pending[0].size + this.pending[1].size + this.pending[2].size
  }

  /**
   * @description 为缺少新增指标值的出处排队。
   * @param next 当前启用的指标。
   * @remarks 与上次排队时的选择比较得出新增指标；没有密钥时不排队，选择留待保存密钥后比较。
   */
  private queueMissing(next: EasyScholarMetric[]): void {
    if (!this.secretKey)
      return
    const added = next.filter(metric => !this.appliedMetrics?.includes(metric))
    this.appliedMetrics = next
    if (!added.length)
      return
    for (const id of easyScholarCandidatesMissing(this.core.handle, added))
      this.enqueue(id, 1)
    this.pump()
  }

  /**
   * @description 从账号设置中读取有效指标。
   */
  private selectedMetrics(): EasyScholarMetric[] {
    return normalizeEasyScholarMetrics(this.readSettings().easyScholarMetrics)
  }

  /**
   * @description 启动单一请求循环，延迟重试与限流等待都可取消。
   * @remarks 循环退出时统一广播本批累积的标签变化，排空、中止与意外停止都不遗留未广播的写入。
   */
  private pump(): void {
    if (this.controller || this.closed || !this.ready || !this.secretKey || this.blockedKey || !this.canRun() || !this.pendingCount())
      return
    const controller = new AbortController()
    this.controller = controller
    void this.run(controller.signal).catch(() => {
      if (!controller.signal.aborted)
        easyScholarLog.warn('EasyScholar 查询队列意外停止。')
    }).finally(() => {
      this.controller = undefined
      this.active = undefined
      if (!this.closed)
        this.flushChanges()
      if (controller.signal.aborted)
        this.tick()
    })
  }

  /**
   * @description 领取出处、发起查询并提交仍匹配当前名称和配置的结果。
   */
  private async run(signal: AbortSignal): Promise<void> {
    while (!this.blockedKey && this.canRun()) {
      const bucket = this.pending.find(bucket => bucket.size)
      const id = bucket?.values().next().value
      if (!bucket || id === undefined)
        break
      const now = performance.now()
      this.requests = this.requests.filter(t => now - t < SECONDS_WINDOW_MS)
      const backoff = this.resumeAt - Date.now()
      const wait = Math.max(backoff, this.requests.length >= 2
        ? SECONDS_WINDOW_MS - (now - this.requests[0])
        : 0)
      if (wait > 0) {
        // 退避等待期间队列不再前进，本批到此为止；限流等待不足一秒，不打断批次
        if (backoff > 0)
          this.flushChanges()
        await delay(Math.min(SCAN_MS, Math.ceil(wait)), undefined, { signal })
        continue
      }
      signal.throwIfAborted()
      bucket.delete(id)
      this.active = id
      let publicationName: string | undefined
      try {
        const venue = easyScholarVenue(this.core.handle, id)
        if (!venue || isPlaceholderVenue(venue.name))
          continue
        publicationName = venue.name
        this.requests.push(performance.now())
        const values = await lookup(venue.name, this.secretKey, signal)
        while (!signal.aborted && !this.canRun()) {
          // 同步期间队列同样不再前进，本批到此为止
          this.flushChanges()
          await delay(1000, undefined, { signal })
        }
        signal.throwIfAborted()
        const affected = saveEasyScholarResult(this.core.handle, id, venue.name, values, this.selectedMetrics())
        this.succeeded++
        this.errors.delete(id)
        if (affected) {
          this.recordChanges(affected)
          this.emit('paper-tags-updated', { paperIds: affected })
        }
      }
      catch (error) {
        if (signal.aborted)
          return
        const failure = error instanceof LookupError
          ? error
          : new LookupError('无法保存该出处的 EasyScholar 查询结果。')
        if (failure instanceof NoOfficialMetricsError && publicationName) {
          try {
            while (!signal.aborted && !this.canRun())
              await delay(1000, undefined, { signal })
            signal.throwIfAborted()
            recordEasyScholarFailure(this.core.handle, id, publicationName)
          }
          catch (recordError) {
            if (signal.aborted)
              return
            easyScholarLog.warn(`无法保存出处 ${id} 的无指标查询记录。`, recordError)
          }
        }
        if (failure.invalidKey) {
          this.blockedKey = true
          this.pending.forEach(bucket => bucket.clear())
        }
        if (failure.retryAt)
          this.resumeAt = Math.max(this.resumeAt, failure.retryAt)
        this.errors.set(id, {
          publicationName: publicationName ?? '',
          message: failure.message,
          retryAt: Math.max(Date.now() + RETRY_MS, failure.retryAt ?? 0),
        })
        this.error = failure.message
        this.failed++
        easyScholarLog.warn(`出处 ${id} 查询失败：${failure.message}`)
      }
      finally {
        this.active = undefined
      }
    }
  }

  /**
   * @description 登记标签发生变化的论文，留待请求循环不再前进时合并广播。
   * @param ids 受影响的论文标识。
   */
  private recordChanges(ids: string[]): void {
    bumpPapersVersion()
    for (const id of ids)
      this.changed.add(id)
  }

  /**
   * @description 以 `paper-tags-changed` 广播本批累积的全部标签变化；没有待广播的论文时不发事件。
   */
  private flushChanges(): void {
    if (!this.changed.size)
      return
    const ids = [...this.changed]
    this.changed.clear()
    this.emit('paper-tags-changed', { paperIds: ids })
  }
}
