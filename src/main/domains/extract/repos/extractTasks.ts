/**
 * @description 提取任务域（extract_tasks）：任务表即队列——入库/交互路径插行，引擎认领-结算，
 * 状态机 pending | running | done | failed | cancelled。同键去重在单进程内以事务查询
 * 保证（引擎是唯一写者），无需数据库唯一约束。
 */

import { type DbHandle, newId, nowTs } from '@main/infra/db/client'
import { attachments, type ExtractTaskRow, extractTasks, papers } from '@main/infra/db/drizzle'
import { type TranslatePageRange } from '@shared/types'
import { and, asc, count, desc, eq, inArray, or, sql } from 'drizzle-orm'

// 活跃态集合（pending/running）
const ACTIVE = ['pending', 'running'] as const
const TRANSLATE_PAGE_RANGES_PREFIX = 'translate-page-ranges:'

/**
 * @description 插入任务的输入（pdfPath 必填；附件任务带 paperId/attachmentId，pageLayout 按路径去重）。
 */
export interface InsertTaskInput {
  kind: string
  paperId: string | null
  attachmentId: string | null
  pdfPath: string
  priority: number
  // 作业产物与参数标记；formulaAt 保存目标区域，translateDetect 可保存翻译页码范围。
  outputs?: string[]
  /** 启动修复补历史行时直接置 done */
  state?: 'pending' | 'done'
}

/**
 * @description 同键活跃行（手动提取改行 / 取消定位 / 插入去重用）：附件任务按附件键、pageLayout 按 PDF 路径。
 */
/**
 * @description 查找同键活跃任务；单条公式任务按页内目标位置去重。
 */
function findActive(
  handle: DbHandle,
  kind: string,
  paperId: string | null,
  attachmentId: string | null,
  pdfPath: string,
  outputs: string[] | undefined,
): ExtractTaskRow | null {
  if (kind === 'formulaAt' && paperId && attachmentId) {
    const activeRows = handle.db
      .select()
      .from(extractTasks)
      .where(
        and(
          eq(extractTasks.kind, kind),
          eq(extractTasks.paperId, paperId),
          eq(extractTasks.attachmentId, attachmentId),
          inArray(extractTasks.state, [...ACTIVE]),
        ),
      )
      .all()
    const outputKey = outputs
      ? JSON.stringify(outputs)
      : null
    return activeRows.find(row => row.outputs === outputKey) ?? null
  }
  const conds = [
    eq(extractTasks.kind, kind),
    inArray(extractTasks.state, [...ACTIVE]),
  ]
  if (paperId && attachmentId) {
    conds.push(eq(extractTasks.paperId, paperId), eq(extractTasks.attachmentId, attachmentId))
  }
  else {
    conds.push(eq(extractTasks.pdfPath, pdfPath))
  }
  return handle.db.select().from(extractTasks).where(and(...conds)).get() ?? null
}

/**
 * @description 插入任务行：同键已有活跃行时返回 null（幂等去重）；否则返回新行 id。
 */
export function insertTask(handle: DbHandle, input: InsertTaskInput): string | null {
  if (findActive(handle, input.kind, input.paperId, input.attachmentId, input.pdfPath, input.outputs))
    return null
  const id = newId()
  const state = input.state ?? 'pending'
  const seqRow = handle.db
    .select({ m: sql<number>`COALESCE(MAX(${extractTasks.seq}), 0)` })
    .from(extractTasks)
    .get()
  const seq = Number(seqRow?.m ?? 0) + 1
  handle.db
    .insert(extractTasks)
    .values({
      id,
      kind: input.kind,
      paperId: input.paperId,
      attachmentId: input.attachmentId,
      pdfPath: input.pdfPath,
      priority: input.priority,
      seq,
      state,
      attempts: 0,
      outputs: input.outputs
        ? JSON.stringify(input.outputs)
        : null,
      createdAt: nowTs(),
      finishedAt: state === 'done'
        ? nowTs()
        : null,
    })
    .run()
  return id
}

/**
 * @description 将翻译页码范围编码为提取任务 outputs 参数标记。
 * @param ranges 已校验的一基页码范围。
 * @returns 可存入 outputs 数组的字符串。
 */
export function encodeTranslatePageRanges(ranges: TranslatePageRange[]): string {
  return `${TRANSLATE_PAGE_RANGES_PREFIX}${JSON.stringify(ranges)}`
}

/**
 * @description 从提取任务 outputs 参数标记读取翻译页码范围。
 * @param outputs 任务行的 outputs JSON 字符串。
 * @returns 页码范围；undefined 表示整册，空数组表示参数损坏。
 */
export function parseTranslatePageRanges(
  outputs: string | null | undefined,
): TranslatePageRange[] | undefined {
  if (outputs == null)
    return undefined
  let values: unknown
  try {
    values = JSON.parse(outputs) as unknown
  }
  catch {
    return []
  }
  if (!Array.isArray(values))
    return []
  if (values.length === 0)
    return []
  const markers = values.filter(
    (value): value is string =>
      typeof value === 'string' && value.startsWith(TRANSLATE_PAGE_RANGES_PREFIX),
  )
  if (markers.length !== 1)
    return []
  try {
    const ranges = JSON.parse(markers[0].slice(TRANSLATE_PAGE_RANGES_PREFIX.length)) as unknown
    return Array.isArray(ranges)
      ? (ranges as TranslatePageRange[])
      : []
  }
  catch {
    return []
  }
}

/**
 * @description 查询指定种类中优先级最高的待处理任务。
 */
export function peekNextPending(handle: DbHandle, kinds: string[]): ExtractTaskRow | null {
  return (
    handle.db
      .select()
      .from(extractTasks)
      .where(and(eq(extractTasks.state, 'pending'), inArray(extractTasks.kind, kinds)))
      .orderBy(desc(extractTasks.priority), asc(extractTasks.seq), asc(extractTasks.createdAt))
      .limit(1)
      .get() ?? null
  )
}

/**
 * @description 原子认领指定种类中优先级最高的待处理任务，增加尝试次数。
 */
export function claimNext(handle: DbHandle, kinds: string[]): ExtractTaskRow | null {
  const next = handle.db
    .select({ id: extractTasks.id })
    .from(extractTasks)
    .where(and(eq(extractTasks.state, 'pending'), inArray(extractTasks.kind, kinds)))
    .orderBy(desc(extractTasks.priority), asc(extractTasks.seq), asc(extractTasks.createdAt))
    .limit(1)
  return (
    handle.db
      .update(extractTasks)
      .set({
        state: 'running',
        startedAt: nowTs(),
        attempts: sql`${extractTasks.attempts} + 1`,
      })
      .where(eq(extractTasks.id, next))
      .returning()
      .get() ?? null
  )
}

/**
 * @description 抢占腾位后认领仍符合派发条件的指定任务。
 */
export function claimById(handle: DbHandle, id: string, kinds: string[]): ExtractTaskRow | null {
  return (
    handle.db
      .update(extractTasks)
      .set({
        state: 'running',
        startedAt: nowTs(),
        attempts: sql`${extractTasks.attempts} + 1`,
      })
      .where(and(eq(extractTasks.id, id), eq(extractTasks.state, 'pending'), inArray(extractTasks.kind, kinds)))
      .returning()
      .get() ?? null
  )
}

/**
 * @description 终态结算：done 记图表数 / failed 记错误；写 finishedAt。
 */
export function settleTask(
  handle: DbHandle,
  id: string,
  state: 'done' | 'failed',
  opts: { resultCount?: number, lastError?: string } = {},
): void {
  handle.db
    .update(extractTasks)
    .set({
      state,
      finishedAt: nowTs(),
      resultCount: opts.resultCount ?? null,
      lastError: opts.lastError ?? null,
    })
    .where(eq(extractTasks.id, id))
    .run()
}

/**
 * @description 将活跃任务置为 cancelled，返回是否发生状态变更。
 */
export function cancelTask(handle: DbHandle, id: string): boolean {
  const result = handle.db
    .update(extractTasks)
    .set({
      state: 'cancelled',
      finishedAt: nowTs(),
    })
    .where(and(eq(extractTasks.id, id), inArray(extractTasks.state, [...ACTIVE])))
    .run()
  return result.changes > 0
}

/**
 * @description 抢占回流：running → pending（createdAt 保持原值，按原时序重排）。
 * @remarks 带 state='running' 守卫：终态行绝不回队（取消计时器晚到等竞态不复活已结算行）。
 */
export function requeueTask(handle: DbHandle, id: string): void {
  handle.db
    .update(extractTasks)
    .set({ state: 'pending', startedAt: null })
    .where(and(eq(extractTasks.id, id), eq(extractTasks.state, 'running')))
    .run()
}

/**
 * @description 改优先级（手动提取/抢占改版：pending 行提升到交互档）。
 */
export function setPriority(handle: DbHandle, id: string, priority: number): void {
  handle.db.update(extractTasks).set({ priority }).where(eq(extractTasks.id, id)).run()
}

/**
 * @description 论文删除前的队列清理：该论文全部活跃行（pending/running）置 cancelled。
 */
export function cancelByPaper(handle: DbHandle, paperId: string): string[] {
  return handle.db
    .update(extractTasks)
    .set({
      state: 'cancelled',
      finishedAt: nowTs(),
    })
    .where(and(eq(extractTasks.paperId, paperId), inArray(extractTasks.state, ['pending', 'running'])))
    .returning({ id: extractTasks.id })
    .all()
    .map(row => row.id)
}

/**
 * @description 崩溃恢复：running 孤儿行回 pending（启动修复一次性调用）。
 */
export function requeueOrphans(handle: DbHandle): number {
  return handle.db
    .update(extractTasks)
    .set({ state: 'pending', startedAt: null })
    .where(eq(extractTasks.state, 'running'))
    .run()
    .changes
}

/**
 * @description 某论文的活跃 figures 行（手动提取改行/取消用）。
 */
export function activeFigures(handle: DbHandle, paperId: string): ExtractTaskRow[] {
  return handle.db
    .select()
    .from(extractTasks)
    .where(
      and(
        eq(extractTasks.paperId, paperId),
        eq(extractTasks.kind, 'figures'),
        inArray(extractTasks.state, [...ACTIVE]),
      ),
    )
    .all()
}

/**
 * @description 某论文的活跃公式提取行。
 */
export function activeFormulas(handle: DbHandle, paperId: string): ExtractTaskRow[] {
  return handle.db
    .select()
    .from(extractTasks)
    .where(
      and(
        eq(extractTasks.paperId, paperId),
        eq(extractTasks.kind, 'formulas'),
        inArray(extractTasks.state, [...ACTIVE]),
      ),
    )
    .all()
}

/**
 * @description 某附件的活跃单条公式识别任务。
 */
export function activeFormulaAtForAttachment(
  handle: DbHandle,
  paperId: string,
  attachmentId: string,
): ExtractTaskRow[] {
  return handle.db
    .select()
    .from(extractTasks)
    .where(
      and(
        eq(extractTasks.paperId, paperId),
        eq(extractTasks.attachmentId, attachmentId),
        eq(extractTasks.kind, 'formulaAt'),
        inArray(extractTasks.state, [...ACTIVE]),
      ),
    )
    .all()
}

/**
 * @description 查找指定点击目标的活跃单条公式识别任务。
 */
export function activeFormulaAt(
  handle: DbHandle,
  paperId: string,
  attachmentId: string,
  encodedTarget: string,
): ExtractTaskRow | null {
  const outputKey = JSON.stringify([encodedTarget])
  return (
    activeFormulaAtForAttachment(handle, paperId, attachmentId).find(row => row.outputs === outputKey) ?? null
  )
}

/**
 * @description 查询某附件全部活跃提取任务。
 */
export function activeForAttachment(
  handle: DbHandle,
  paperId: string,
  attachmentId: string,
): ExtractTaskRow[] {
  return handle.db
    .select()
    .from(extractTasks)
    .where(
      and(
        eq(extractTasks.paperId, paperId),
        eq(extractTasks.attachmentId, attachmentId),
        inArray(extractTasks.state, [...ACTIVE]),
      ),
    )
    .all()
}

/**
 * @description 通过 id 查询提取任务行。
 * @param handle 数据库句柄。
 * @param id 任务行 id。
 * @returns 任务行；不存在时返回 null。
 */
export function getTask(handle: DbHandle, id: string): ExtractTaskRow | null {
  return handle.db.select().from(extractTasks).where(eq(extractTasks.id, id)).get() ?? null
}

/**
 * @description 判断附件最近一次完成的翻译检测是否只覆盖了部分页。
 * @param handle 本机任务库句柄。
 * @param attachmentId PDF 附件 id。
 * @returns 最近任务保存了页码范围时返回 true。
 */
export function hasLatestPartialTranslateDetect(handle: DbHandle, attachmentId: string): boolean {
  const row = handle.db
    .select({ outputs: extractTasks.outputs })
    .from(extractTasks)
    .where(
      and(
        eq(extractTasks.attachmentId, attachmentId),
        eq(extractTasks.kind, 'translateDetect'),
        eq(extractTasks.state, 'done'),
      ),
    )
    .orderBy(desc(extractTasks.seq))
    .limit(1)
    .get()
  const ranges = row
    ? parseTranslatePageRanges(row.outputs)
    : undefined
  return ranges !== undefined && ranges.length > 0
}

/**
 * @description 查询附件最近一次指定类型的提取任务。
 * @param handle 数据库句柄。
 * @param attachmentId 附件 id。
 * @param kind 任务类型。
 * @returns 最近任务；尚未运行时返回 null。
 */
export function latestTaskForAttachment(
  handle: DbHandle,
  attachmentId: string,
  kind: string,
): ExtractTaskRow | null {
  return (
    handle.db
      .select()
      .from(extractTasks)
      .where(and(eq(extractTasks.attachmentId, attachmentId), eq(extractTasks.kind, kind)))
      .orderBy(desc(extractTasks.seq))
      .limit(1)
      .get() ?? null
  )
}

/**
 * @description 某附件的活跃 figures 行。
 */
export function findActiveFigures(
  handle: DbHandle,
  paperId: string,
  attachmentId: string,
): ExtractTaskRow | null {
  return (
    handle.db
      .select()
      .from(extractTasks)
      .where(
        and(
          eq(extractTasks.paperId, paperId),
          eq(extractTasks.attachmentId, attachmentId),
          eq(extractTasks.kind, 'figures'),
          inArray(extractTasks.state, [...ACTIVE]),
        ),
      )
      .get() ?? null
  )
}

/**
 * @description 解析任务行 outputs（JSON 字符串数组）；NULL/损坏按 kind 推导（figures→["figures"]，其余空）。
 */
export function parseTaskOutputs(outputs: string | null | undefined, kind: string): string[] {
  if (outputs) {
    try {
      const a = JSON.parse(outputs) as unknown
      if (Array.isArray(a)) {
        const parsed = a.filter((x): x is 'figures' | 'reference' => x === 'figures' || x === 'reference')
        if (parsed.length)
          return parsed
      }
    }
    catch {
      /* 损坏值按 kind 推导 */
    }
  }
  return kind === 'figures'
    ? ['figures']
    : []
}

/**
 * @description 返回附件各产物最近的完成记录，以及此后可能中断提交的图表任务。
 */
export function figureTasksByOutputFor(handle: DbHandle, attachmentId: string) {
  const rows = handle.db
    .select({
      id: extractTasks.id,
      attachmentId: extractTasks.attachmentId,
      attempts: extractTasks.attempts,
      resultCount: extractTasks.resultCount,
      outputs: extractTasks.outputs,
      state: extractTasks.state,
    })
    .from(extractTasks)
    .where(and(eq(extractTasks.attachmentId, attachmentId), eq(extractTasks.kind, 'figures')))
    .orderBy(desc(extractTasks.seq))
    .all()
  const completed = new Map<string, typeof rows[number]>()
  const unfinishedFigures: typeof rows = []
  for (const row of rows) {
    const outputs = parseTaskOutputs(row.outputs, 'figures')
    if (row.state === 'done') {
      for (const output of outputs) {
        if (!completed.has(output))
          completed.set(output, row)
      }
      if (completed.size === 2)
        break
    }
    else if (row.attempts && !completed.has('figures') && outputs.includes('figures')) {
      unfinishedFigures.push(row)
    }
  }
  return { completed, unfinishedFigures }
}

/**
 * @description 某附件是否有活跃的全文档作业行（pending/running，kind figures）。
 */
export function hasActiveDocTask(handle: DbHandle, attachmentId: string): boolean {
  const r = handle.db
    .select({
      n: count(),
    })
    .from(extractTasks)
    .where(
      and(
        eq(extractTasks.attachmentId, attachmentId),
        eq(extractTasks.kind, 'figures'),
        inArray(extractTasks.state, [...ACTIVE]),
      ),
    )
    .get()
  return (r?.n ?? 0) > 0
}

/**
 * @description 改行产物集合（手动「重新提取」强制全套重跑）。
 */
export function setOutputs(handle: DbHandle, id: string, outputs: string[]): void {
  handle.db
    .update(extractTasks)
    .set({
      outputs: JSON.stringify(outputs),
    })
    .where(eq(extractTasks.id, id))
    .run()
}

/**
 * @description 仅汇总当前修复批次的任务状态和已覆盖产物。
 */
export function taskRowsByAttachment(handle: DbHandle, ids: string[]) {
  const map = new Map<string, { active: boolean, covered: Set<string> }>()
  const rows = handle.db.select({
    attachmentId: extractTasks.attachmentId,
    state: extractTasks.state,
    outputs: extractTasks.outputs,
    kind: extractTasks.kind,
  }).from(extractTasks).where(inArray(extractTasks.attachmentId, ids)).all()
  for (const row of rows) {
    if (!row.attachmentId)
      continue
    const info = map.get(row.attachmentId) ?? {
      active: false,
      covered: new Set<string>(),
    }
    if (row.state === 'pending' || row.state === 'running')
      info.active = true
    if (row.state === 'done') {
      for (const output of parseTaskOutputs(row.outputs, row.kind))
        info.covered.add(output)
    }
    map.set(row.attachmentId, info)
  }
  return map
}

/**
 * @description 删除附件联动：清其全部任务行（删除附件的命令编排层调用；跨库无 FK 级联）。
 */
export function deleteByAttachment(handle: DbHandle, attachmentId: string): void {
  handle.db.delete(extractTasks).where(eq(extractTasks.attachmentId, attachmentId)).run()
}

/**
 * @description 删除论文联动：清其任务行（论文级 + 附件级键一并清；跨库无 FK 级联）。
 */
export function deleteByPaper(handle: DbHandle, paperId: string, attachmentIds: string[]): void {
  const conds = [
    eq(extractTasks.paperId, paperId),
  ]
  if (attachmentIds.length)
    conds.push(inArray(extractTasks.attachmentId, attachmentIds))
  handle.db.delete(extractTasks).where(or(...conds)).run()
}

/**
 * @description 软引用孤儿清扫：删除论文/附件已不在主库的任务行（跨库无 FK 级联，启动修复兜底）。
 * @param local 本机库句柄（任务表）。
 * @param server 主库句柄（论文/附件存在性校验）。
 * @returns 删除的行数。
 */
export function sweepOrphans(local: DbHandle, server: DbHandle): number {
  const rows = local.db
    .select({ id: extractTasks.id, paperId: extractTasks.paperId, attachmentId: extractTasks.attachmentId })
    .from(extractTasks)
    .all()
  const paperIds = [
    ...new Set(rows.map(r => r.paperId).filter((v): v is string => v != null)),
  ]
  const attachmentIds = [
    ...new Set(rows.map(r => r.attachmentId).filter((v): v is string => v != null)),
  ]
  const livePapers = new Set(
    paperIds.length
      ? server.db
          .select({ id: papers.id })
          .from(papers)
          .where(inArray(papers.id, paperIds))
          .all()
          .map(r => r.id)
      : [],
  )
  const liveAttachments = new Set(
    attachmentIds.length
      ? server.db
          .select({ id: attachments.id })
          .from(attachments)
          .where(inArray(attachments.id, attachmentIds))
          .all()
          .map(r => r.id)
      : [],
  )
  const orphanIds = rows
    .filter(
      r =>
        (r.paperId != null && !livePapers.has(r.paperId))
        || (r.attachmentId != null && !liveAttachments.has(r.attachmentId)),
    )
    .map(r => r.id)
  if (!orphanIds.length)
    return 0
  return local.db.delete(extractTasks).where(inArray(extractTasks.id, orphanIds)).run().changes
}

/**
 * @description 某论文是否存在任意 figures 任务行（含终态；读图工具判定「已提取过」用）。
 */
export function hasFiguresTaskForPaper(handle: DbHandle, paperId: string): boolean {
  const r = handle.db
    .select({
      n: count(),
    })
    .from(extractTasks)
    .where(and(eq(extractTasks.paperId, paperId), eq(extractTasks.kind, 'figures')))
    .get()
  return (r?.n ?? 0) > 0
}

/**
 * @description 某论文是否有活跃任务（figures-idle 判定等业务侧查询用）。
 */
export function hasActiveForPaper(handle: DbHandle, paperId: string): boolean {
  const r = handle.db
    .select({
      n: count(),
    })
    .from(extractTasks)
    .where(
      and(eq(extractTasks.paperId, paperId), inArray(extractTasks.state, [...ACTIVE])),
    )
    .get()
  return (r?.n ?? 0) > 0
}

/**
 * @description 当前全局最大到达序号（服务层记录「任务启动时的 seq」，用于同级抢占判先后）。
 */
export function maxSeq(handle: DbHandle): number {
  const r = handle.db
    .select({ m: sql<number>`COALESCE(MAX(${extractTasks.seq}), 0)` })
    .from(extractTasks)
    .get()
  return Number(r?.m ?? 0)
}

/**
 * @description 活跃全文档作业行数（pending/running，kind=figures）：启动修复分批入队的并发窗口判定。
 */
export function countActiveDoc(handle: DbHandle): number {
  const r = handle.db
    .select({
      n: count(),
    })
    .from(extractTasks)
    .where(and(eq(extractTasks.kind, 'figures'), inArray(extractTasks.state, [...ACTIVE])))
    .get()
  return r?.n ?? 0
}

/**
 * @description 提取记录行（设置页展示：带论文标题，摘要任务无标题回退 PDF 文件名）。
 */
export interface ExtractTaskRecord {
  id: string
  kind: string
  state: string
  title: string | null
  pdfPath: string
  resultCount: number | null
  lastError: string | null
  createdAt: string | null
  finishedAt: string | null
}

/**
 * @description 最近的提取任务（新 → 旧，含状态与结果，设置页提取记录用）。
 * @param local 本机库句柄（任务表）。
 * @param server 主库句柄（论文标题回查；任务行软引用论文，跨库 JOIN 拆两步内存合并）。
 * @param limit 返回条数上限。
 */
export function listRecent(local: DbHandle, server: DbHandle, limit = 50): ExtractTaskRecord[] {
  const rows = local.db
    .select({
      id: extractTasks.id,
      kind: extractTasks.kind,
      state: extractTasks.state,
      paperId: extractTasks.paperId,
      pdfPath: extractTasks.pdfPath,
      resultCount: extractTasks.resultCount,
      lastError: extractTasks.lastError,
      createdAt: extractTasks.createdAt,
      finishedAt: extractTasks.finishedAt,
    })
    .from(extractTasks)
    .orderBy(desc(extractTasks.createdAt))
    .limit(limit)
    .all()
  const paperIds = [
    ...new Set(rows.map(r => r.paperId).filter((v): v is string => v != null)),
  ]
  const titles = new Map<string, string | null>()
  if (paperIds.length) {
    for (const p of server.db
      .select({ id: papers.id, title: papers.title })
      .from(papers)
      .where(inArray(papers.id, paperIds))
      .all()) {
      titles.set(p.id, p.title)
    }
  }
  return rows.map(r => ({
    id: r.id,
    kind: r.kind,
    state: r.state,
    title: r.paperId
      ? (titles.get(r.paperId) ?? null)
      : null,
    pdfPath: r.pdfPath,
    resultCount: r.resultCount,
    lastError: r.lastError,
    createdAt: r.createdAt,
    finishedAt: r.finishedAt,
  }))
}

/**
 * @description 把任务行的绝对 PDF 路径前缀改写到新位置。
 * @param handle 数据库句柄。
 * @param from 旧存储根绝对路径。
 * @param to 新存储根绝对路径。
 * @returns 改写的行数；无匹配返回 0。
 * @remarks 只按前缀整体替换，调用方传入的前缀应包含所需的路径边界分隔符。
 */
export function rewritePdfPathPrefix(handle: DbHandle, from: string, to: string): number {
  const r = handle.raw
    .prepare(
      'UPDATE extract_tasks SET pdf_path = ? || substr(pdf_path, ?) WHERE substr(pdf_path, 1, ?) = ?',
    )
    .run(to, from.length + 1, from.length, from)
  return Number(r.changes ?? 0)
}

/**
 * @description 把提取任务中指定附件的绝对 PDF 路径改写到新位置。
 * @param handle 数据库句柄。
 * @param from 旧附件绝对路径。
 * @param to 新附件绝对路径。
 * @returns 改写的任务行数；无匹配返回 0。
 */
export function rewritePdfPath(handle: DbHandle, from: string, to: string): number {
  const r = handle.raw
    .prepare('UPDATE extract_tasks SET pdf_path = ? WHERE pdf_path = ?')
    .run(to, from)
  return Number(r.changes ?? 0)
}
