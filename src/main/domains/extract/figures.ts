/**
 * @description 图表提取业务层：任务行化——入库/手动提取插 extract_tasks 行（auto=0、手动/摘要=50），
 * 引擎认领执行；本层负责构造裁剪目录、提交结果与广播 figures-* 事件、
 * 启动修复（存量附件补行，已有结果补 done 免重提取）。调度（队列/抢占/进程池）在本域 service.ts。
 */

import type { AttachmentFiles } from '@main/domains/extract/attachmentFiles'
import type { DetectPool } from '@main/domains/extract/detectPool'
import type {
  ExtractEvent,
  ExtractorService,
  ExtractResult,
  PageLayoutResult,
  RowRunner,
} from '@main/domains/extract/service'
import type { Core, Emitter } from '@main/infra/core'
import type { ExtractTaskRow } from '@main/infra/db/drizzle'
import type { TranslateDetectResult } from '@shared/types'
import { basename, join } from 'node:path'
import { formulaAtTargetFromOutputs, reusesStoredFormulas } from '@main/domains/extract/formulas'
import { formulaModelFiles, installedModel, layoutModelFile, requireModels } from '@main/domains/extract/modelAssets'
import { activeFigures, activeFormulaAtForAttachment, activeFormulas, countActiveDoc, figureTasksByOutputFor, findActiveFigures, getTask, hasActiveDocTask, hasActiveForPaper, insertTask, parseTaskOutputs, parseTranslatePageRanges, setOutputs, setPriority, taskRowsByAttachment } from '@main/domains/extract/repos/extractTasks'
import { clearFiguresFor, insertFigure, listFiguresForAttachment } from '@main/domains/extract/repos/figures'
import { clearFormulasFor, clearFormulasWithoutRegion, getFormulaById, insertFormula, listStoredFormulaRegions } from '@main/domains/extract/repos/formulas'
import { clearReferencesFor, insertReference } from '@main/domains/extract/repos/references'
import { getSettings } from '@main/domains/settings'
import { isUnsafePathPart } from '@main/infra/core'
import { isStorageFrozen } from '@main/infra/freeze'
import { attachmentPath, figureAssetRelPath, figureKindDirName, figureThumbName, resolveFolder } from '@main/infra/paths'
import log from 'electron-log/main'
import { existsSync, lstatSync, readdirSync, renameSync, rmSync, statSync } from 'fs-extra'

const figLog = log.scope('figures')
/**
 * @description 需要一起发布的裁剪目录类型。
 */
const FIGURE_KINDS = ['figure', 'table'] as const

/**
 * @description 工作进程生成、尚未发布的图表与参考文献记录。
 */
interface FigureRun {
  figures: Extract<ExtractEvent, { type: 'figure' }>[]
  references: Extract<ExtractEvent, { type: 'reference' }>[]
}

/**
 * @description 图表任务业务的依赖包（存储上下文 + 提取引擎 + 检测池 + 事件广播）。
 */
export interface FigureDeps {
  core: Core
  extractor: ExtractorService
  detectPool: DetectPool
  emit: Emitter
  taskWaiters: Map<string, Array<(result: ExtractResult) => void>>
  files: AttachmentFiles
  /** 提取产物落库后置脏本地全文索引（图表/公式/参考文献/大纲均进索引）。 */
  markLibraryDirty: (paperIds?: string[]) => void
}

/**
 * @description figures 任务行的 worker 载荷（裁剪目录按 attachment 键派生；版面框走页框供给）。
 */
function figureJob(core: Core, row: ExtractTaskRow): Record<string, unknown> {
  const itemDir = resolveFolder(core, row.paperId ?? '')
  return {
    pdfPath: row.pdfPath,
    figureDir: figureTmpDir(itemDir, 'figure', row),
    tableDir: figureTmpDir(itemDir, 'table', row),
    outputs: parseTaskOutputs(row.outputs, row.kind),
  }
}

/**
 * @description 公式任务载荷：FormulaNet 模型资源路径（版面框走页框供给）。
 */
function formulaJob(core: Core, row: ExtractTaskRow, directory: string): Record<string, unknown> {
  const target = row.kind === 'formulaAt'
    ? formulaAtTargetFromOutputs(row.outputs)
    : null
  const cachedFormulas
    = row.kind === 'formulas' && row.attachmentId && reusesStoredFormulas(row.outputs)
      ? listStoredFormulaRegions(core.handle, row.attachmentId)
      : undefined
  return {
    pdfPath: row.pdfPath,
    ...formulaModelFiles(directory),
    ...(row.kind === 'formulaAt'
      ? { targetPage: target?.page ?? 0, targetRegion: target?.region ?? null }
      : {}),
    ...(cachedFormulas
      ? { cachedFormulas }
      : {}),
  }
}

/**
 * @description 正式裁剪目录（供 pbimg/图库读取，任务完成后才完整）。
 */
function figureFinalDir(itemDir: string, kind: 'figure' | 'table', attachmentId: string): string {
  return join(itemDir, figureKindDirName(kind), attachmentId)
}

/**
 * @description 本次运行的临时裁剪目录：同附件并发/重跑互不覆盖，完成时整体换名到正式目录。
 */
function figureTmpDir(itemDir: string, kind: 'figure' | 'table', row: Pick<ExtractTaskRow, 'id' | 'attachmentId'>): string {
  return figureFinalDir(itemDir, kind, `${row.attachmentId ?? ''}.tmp-${row.id}`)
}

/**
 * @description 裁剪目录让位时使用的路径，每次任务认领有独立备份。
 */
function figureRetiredDir(finalDir: string, taskId: string, attempt: number): string {
  return `${finalDir}.retired-${taskId}-${attempt}`
}

/**
 * @description 找出无法从正式目录读取的图表记录。
 */
function findUnavailableFigure(
  itemDir: string,
  attachmentId: string,
  rows: ReturnType<typeof listFiguresForAttachment>,
) {
  return rows.find(({ kind, file }) => (kind !== 'figure' && kind !== 'table')
    || isUnsafePathPart(file)
    || !statSync(join(figureFinalDir(itemDir, kind, attachmentId), file), { throwIfNoEntry: false })?.isFile())
}

/**
 * @description 检查最近提交的图表记录、正式文件以及可能中断的目录替换。
 */
function inspectFigureOutput(core: Core, paperId: string, attachmentId: string) {
  const { completed, unfinishedFigures } = figureTasksByOutputFor(core.localHandle, attachmentId)
  const figureTask = completed.get('figures')
  const itemDir = resolveFolder(core, paperId)
  const rows = listFiguresForAttachment(core.handle, paperId, attachmentId)
  const missing = findUnavailableFigure(itemDir, attachmentId, rows)
  let error: string | undefined
  if (missing) {
    error = `图表图片不可用：${missing.file}`
  }
  else if (figureTask && (figureTask.resultCount === null
    ? rows.length === 0
    : figureTask.resultCount !== rows.length)) {
    error = '已完成任务的图表记录不完整'
  }
  else if (figureTask && FIGURE_KINDS.some(kind => existsSync(figureTmpDir(itemDir, kind, figureTask)))) {
    error = '已完成任务仍有未提交的图表目录'
  }
  else {
    for (const task of unfinishedFigures) {
      for (let attempt = task.attempts; attempt > 0; attempt--) {
        if (FIGURE_KINDS.some(kind => existsSync(figureRetiredDir(figureFinalDir(itemDir, kind, attachmentId), task.id, attempt))))
          return { completed, rows, error: '图表目录有未恢复的提交备份' }
      }
    }
  }
  return { completed, rows, error }
}

/**
 * @description 读取已验证的导出图表记录；产物未就绪或文件不可用时抛错。
 */
export function readFiguresForMarkdown(core: Core, paperId: string, attachmentId: string) {
  const { completed, rows, error } = inspectFigureOutput(core, paperId, attachmentId)
  if (error)
    throw new Error(error)
  if (!completed.has('figures') || !completed.has('reference'))
    throw new Error('图表或参考文献尚未提取完成')
  return rows
}

/**
 * @description 重试裁剪目录换名，最后一次失败交由提交方处理。
 */
function renameFigureDir(from: string, to: string): void {
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(from, to)
      return
    }
    catch (error) {
      if (attempt === 3)
        throw error
    }
  }
}

/**
 * @description 提交本次任务的产物，数据库事务失败时一并撤回目录替换。
 * @remarks 退场目录按认领次数命名，避免重跑时删除中断提交留下的备份。
 */
function commitFigureResults(core: Core, row: ExtractTaskRow, run: FigureRun): void {
  const { paperId, attachmentId } = row
  if (!paperId || !attachmentId)
    throw new Error('图表任务缺少来源附件')
  const outputs = parseTaskOutputs(row.outputs, row.kind)
  const itemDir = resolveFolder(core, paperId)
  const dirs = outputs.includes('figures')
    ? FIGURE_KINDS.map((kind) => {
        const finalDir = figureFinalDir(itemDir, kind, attachmentId)
        return {
          tmp: figureTmpDir(itemDir, kind, row),
          finalDir,
          retired: figureRetiredDir(finalDir, row.id, row.attempts),
          backedUp: false,
          published: false,
        }
      })
    : []
  for (const { tmp, retired } of dirs) {
    if (!lstatSync(tmp, { throwIfNoEntry: false })?.isDirectory())
      throw new Error(`图表临时目录不可用：${tmp}`)
    if (lstatSync(retired, { throwIfNoEntry: false }))
      throw new Error(`图表退场目录已存在：${retired}`)
  }
  for (const { kind, file } of run.figures) {
    if ((kind !== 'figure' && kind !== 'table') || isUnsafePathPart(file))
      throw new Error(`图表文件名无效：${file}`)
    const tmp = figureTmpDir(itemDir, kind, row)
    if (!statSync(join(tmp, file), { throwIfNoEntry: false })?.isFile()
      || !statSync(join(tmp, figureThumbName(file)), { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`图表临时文件不完整：${file}`)
    }
  }

  try {
    core.handle.raw.transaction(() => {
      if (dirs.length) {
        clearFiguresFor(core.handle, paperId, attachmentId)
        for (const { page, kind, num, caption, file } of run.figures)
          insertFigure(core.handle, paperId, attachmentId, page, kind, num, caption, file)
      }
      if (outputs.includes('reference')) {
        clearReferencesFor(core.handle, attachmentId)
        for (const { page, num, raw } of run.references)
          insertReference(core.handle, paperId, attachmentId, page, num, raw)
      }
      for (const dir of dirs) {
        if (lstatSync(dir.finalDir, { throwIfNoEntry: false })) {
          renameFigureDir(dir.finalDir, dir.retired)
          dir.backedUp = true
        }
        renameFigureDir(dir.tmp, dir.finalDir)
        dir.published = true
      }
    })()
  }
  catch (error) {
    const rollbackErrors: string[] = []
    for (const dir of dirs.reverse()) {
      try {
        if (dir.published)
          renameFigureDir(dir.finalDir, dir.tmp)
        if (dir.backedUp)
          renameFigureDir(dir.retired, dir.finalDir)
      }
      catch (rollbackError) {
        rollbackErrors.push(String(rollbackError))
      }
    }
    if (rollbackErrors.length)
      throw new Error(`图表提交失败：${String(error)}。目录回滚失败：${rollbackErrors.join('；')}`, { cause: error })
    throw error
  }
  for (const { retired, backedUp } of dirs) {
    if (!backedUp)
      continue
    try {
      rmSync(retired, { recursive: true, force: true })
    }
    catch (error) {
      figLog.warn(`清理图表退场目录失败：${retired}：${String(error)}`)
    }
  }
}

/**
 * @description 丢弃本次任务的暂存目录。
 */
function discardFigureDirs(itemDir: string, row: ExtractTaskRow): void {
  const errors: string[] = []
  for (const kind of FIGURE_KINDS) {
    try {
      rmSync(figureTmpDir(itemDir, kind, row), { recursive: true, force: true })
    }
    catch (error) {
      errors.push(String(error))
    }
  }
  if (errors.length)
    throw new Error(errors.join('；'))
}

/**
 * @description 为任务引擎提供载荷、页框、产物提交、结算通知和检测结果回调。
 */
export function createRunner(
  deps: Pick<FigureDeps, 'core' | 'detectPool' | 'emit' | 'taskWaiters' | 'markLibraryDirty'>,
  onAbstract: (rowId: string, result: PageLayoutResult) => void,
  onTranslateDetect: (rowId: string, result: TranslateDetectResult) => void,
): RowRunner {
  const { core, detectPool, emit, taskWaiters, markLibraryDirty } = deps
  const figureRuns = new WeakMap<ExtractTaskRow, FigureRun>()
  const formulaAtRows = new Map<string, string>()
  return {
    job(row, models) {
      if (row.kind === 'figures')
        return figureJob(core, row)
      if (models.formula && (row.kind === 'formulas' || row.kind === 'formulaAt')) {
        return formulaJob(core, row, models.formula)
      }
      return {
        pdfPath: row.pdfPath,
        ...(row.kind === 'translateDetect'
          ? {
              pageRanges: parseTranslatePageRanges(row.outputs),
            }
          : {}),
      }
    },
    boxFor(row, page, models, signal) {
      return detectPool.request(
        {
          pdfPath: row.pdfPath,
          page,
          attachmentId: row.attachmentId,
          modelPath: layoutModelFile(models.layout),
        },
        row.priority,
        signal,
      )
    },
    onStart(row) {
      if (row.kind === 'figures')
        discardFigureDirs(resolveFolder(core, row.paperId ?? ''), row)
      if (row.kind === 'formulas' && row.paperId && row.attachmentId) {
        if (reusesStoredFormulas(row.outputs)) {
          clearFormulasWithoutRegion(core.handle, row.paperId, row.attachmentId)
        }
        else {
          clearFormulasFor(core.handle, row.paperId, row.attachmentId)
        }
        markLibraryDirty([row.paperId])
      }
    },
    onEvent(row, ev) {
      if (row.kind === 'outline') {
        if (ev.type === 'outline-progress') {
          emit('outline-extract-progress', {
            paperId: row.paperId ?? '',
            fileName: basename(row.pdfPath),
            page: ev.page,
            totalPages: ev.totalPages,
          })
        }
        return
      }
      if (row.kind === 'formulas') {
        const paperId = row.paperId ?? ''
        const pdfName = basename(row.pdfPath)
        if (ev.type === 'formula') {
          insertFormula(
            core.handle,
            paperId,
            row.attachmentId ?? '',
            ev.page,
            ev.num,
            ev.latex,
            ev.region,
          )
        }
        else if (ev.type === 'formula-progress') {
          emit('formulas-progress', { paperId, pdfName, ...ev })
        }
        return
      }
      if (row.kind === 'formulaAt') {
        if (ev.type !== 'formula')
          return
        const paperId = row.paperId ?? ''
        const attachmentId = row.attachmentId ?? ''
        const id = insertFormula(
          core.handle,
          paperId,
          attachmentId,
          ev.page,
          0,
          ev.latex,
          ev.region,
        )
        formulaAtRows.set(row.id, id)
        return
      }
      if (row.kind !== 'figures')
        return // translateDetect 的 progress 走自身事件通道，不入 figures 流
      const paperId = row.paperId ?? ''
      if (ev.type === 'progress') {
        emit('figures-progress', {
          paperId,
          pdfName: basename(row.pdfPath),
          page: ev.page,
          totalPages: ev.totalPages,
          figures: ev.figures,
        })
      }
      else if (ev.type === 'figure' || ev.type === 'reference') {
        let run = figureRuns.get(row)
        if (!run) {
          run = { figures: [], references: [] }
          figureRuns.set(row, run)
        }
        if (ev.type === 'figure')
          run.figures.push(ev)
        else
          run.references.push(ev)
      }
    },
    commitFigures(row, result) {
      const run = figureRuns.get(row) ?? { figures: [], references: [] }
      if (run.figures.length !== result.count || run.references.length !== (result.references ?? 0))
        throw new Error('图表或参考文献回报的记录数不完整')
      commitFigureResults(core, row, run)
    },
    settled(row, result) {
      if (row.kind === 'pageLayout') {
        onAbstract(row.id, 'abstract' in result
          ? result
          : { abstract: null })
        return
      }
      if (row.kind === 'translateDetect' || row.kind === 'outline') {
        onTranslateDetect(row.id, 'pages' in result
          ? result
          : { pages: null, cancelled: true, error: '任务已取消' })
        return
      }
      if (row.kind === 'formulas') {
        const paperId = row.paperId ?? ''
        const pdfName = basename(row.pdfPath)
        const r = result as ExtractResult
        if (r.type === 'done') {
          figLog.info(`formula extraction done ${paperId} :: ${pdfName} formulas=${r.count}`)
          emit('formulas-extracted', { paperId, pdfName, count: r.count })
        }
        else {
          if (row.paperId && row.attachmentId && !reusesStoredFormulas(row.outputs)) {
            clearFormulasFor(core.handle, row.paperId, row.attachmentId)
          }
          if (r.type === 'error') {
            figLog.error(`formula extraction FAILED ${paperId} :: ${pdfName} err=${r.message}`)
            emit('formulas-failed', { paperId, pdfName, error: r.message })
          }
        }
        emit('formulas-idle', { paperId })
        markLibraryDirty(paperId
          ? [paperId]
          : undefined)
        resolveTaskWaiters(taskWaiters, row.id, r)
        return
      }
      if (row.kind === 'formulaAt') {
        const paperId = row.paperId ?? ''
        const pdfName = basename(row.pdfPath)
        const r = result as ExtractResult
        const formulaId = formulaAtRows.get(row.id)
        formulaAtRows.delete(row.id)
        const formula = formulaId && row.paperId && row.attachmentId
          ? getFormulaById(core.handle, row.paperId, row.attachmentId, formulaId)
          : null
        if (r.type === 'done') {
          if (formula)
            figLog.info(`formula-at done ${paperId} :: ${pdfName} page=${formula.page}`)
          emit('formulas-extracted', {
            paperId,
            pdfName,
            count: formula ? 1 : 0,
          })
        }
        else if (r.type === 'error') {
          figLog.error(`formula-at FAILED ${paperId} :: ${pdfName} err=${r.message}`)
          emit('formulas-failed', { paperId, pdfName, error: r.message })
        }
        if (
          row.attachmentId
          && !activeFormulas(core.localHandle, paperId).some(task => task.attachmentId === row.attachmentId)
          && !activeFormulaAtForAttachment(core.localHandle, paperId, row.attachmentId).length
        ) {
          emit('formulas-idle', { paperId })
        }
        resolveTaskWaiters(taskWaiters, row.id, formula && r.type === 'done'
          ? { ...r, formula }
          : r)
        return
      }
      const paperId = row.paperId ?? ''
      const pdfName = basename(row.pdfPath)
      const r = result as ExtractResult
      figureRuns.delete(row)
      try {
        if (r.type === 'done') {
          figLog.info(`extract done ${paperId} :: ${pdfName} figures=${r.count}`)
          emit('figures-extracted', { paperId, pdfName, count: r.count })
          markLibraryDirty(paperId
            ? [paperId]
            : undefined)
        }
        else {
          try {
            discardFigureDirs(resolveFolder(core, paperId), row)
          }
          catch (error) {
            figLog.warn(`清理图表临时目录失败 ${paperId} :: ${pdfName}：${String(error)}`)
          }
          if (r.type === 'error') {
            figLog.error(`extract FAILED ${paperId} :: ${pdfName} err=${r.message}`)
            emit('figures-failed', { paperId, pdfName })
          }
        }
        if (!hasActiveForPaper(core.localHandle, paperId))
          emit('figures-idle', { paperId })
      }
      finally {
        resolveTaskWaiters(taskWaiters, row.id, r)
      }
    },
  }
}

/**
 * @description 兑现等待指定提取任务的导出请求。
 * @param waiters 任务等待者表。
 * @param taskId 已结算任务 id。
 * @param result 提取终态。
 */
function resolveTaskWaiters(
  waiters: FigureDeps['taskWaiters'],
  taskId: string,
  result: ExtractResult,
): void {
  const callbacks = waiters.get(taskId)
  if (!callbacks)
    return
  waiters.delete(taskId)
  for (const resolve of callbacks) resolve(result)
}

/**
 * @description 单论文补行：为缺 figures 任务行的 PDF 附件插入 pending 行（入库钩子/手动提取共用）。
 * @param core 存储上下文。
 * @param files 附件行读取端口。
 * @param paperId 论文 id。
 * @param priority 任务优先级。
 * @param desiredOutputs 需要的产物集合。
 * @param force 忽略已有 done 产物，全套重跑。
 * @returns 插入条数。
 */
function enqueuePaperAttachments(
  core: Core,
  files: AttachmentFiles,
  paperId: string,
  priority: number,
  desiredOutputs: string[],
  force = false,
): number {
  const local = core.localHandle
  if (!desiredOutputs.length)
    return 0
  let n = 0
  for (const att of files.listAttachments(paperId)) {
    if (att.ext !== 'pdf')
      continue
    const attachmentId = String(att.id)
    if (hasActiveDocTask(local, attachmentId))
      continue
    const covered = force
      ? null
      : figureTasksByOutputFor(local, attachmentId).completed
    const missing = desiredOutputs.filter(o => !covered?.has(o))
    if (!missing.length)
      continue
    const pdfPath = attachmentPath(core, paperId, att.fileName)
    if (!existsSync(pdfPath))
      continue
    if (
      insertTask(local, {
        kind: 'figures',
        paperId,
        attachmentId,
        pdfPath,
        priority,
        outputs: missing,
      })
    ) {
      n++
    }
  }
  return n
}

/**
 * @description 入库钩子（论文入库/下载完成/附件复制后调用）：补行 + 通知引擎即时派发。
 */
export function onAttachmentsChanged(deps: FigureDeps, paperId: string): void {
  if (!installedModel(deps.core, 'layout'))
    return
  const s = getSettings(deps.core)
  const desired: string[] = []
  if (s.autoExtractFigures !== false)
    desired.push('figures')
  if (s.autoExtractReferences !== false)
    desired.push('reference')
  const n = enqueuePaperAttachments(deps.core, deps.files, paperId, 0, desired)
  if (n)
    figLog.info(`ingest: ${paperId} 新增 ${n} 条自动提取任务`)
  deps.extractor.notify()
}

const repairRuns = new WeakMap<FigureDeps, { timer?: NodeJS.Timeout }>()

/**
 * @description 停止当前附件补行批次并释放其后续调度。
 */
export function stopRepair(deps: FigureDeps): void {
  clearTimeout(repairRuns.get(deps)?.timer)
  repairRuns.delete(deps)
}

/**
 * @description 版面模型就绪后补建缺失的图表任务；已有图表结果的补 done 免重提取。
 * @returns 插入任务行数。
 */
export function repair(deps: FigureDeps): number {
  stopRepair(deps)
  const run: { timer?: NodeJS.Timeout } = {}
  repairRuns.set(deps, run)
  if (!installedModel(deps.core, 'layout'))
    return 0
  const handle = deps.core.handle
  const s = getSettings(deps.core)
  const desired: string[] = []
  if (s.autoExtractFigures !== false)
    desired.push('figures')
  if (s.autoExtractReferences !== false)
    desired.push('reference')
  if (!desired.length)
    return 0
  const atts = deps.files.allAttachments().filter(a => a.ext === 'pdf')
  const taskMap = taskRowsByAttachment(deps.core.localHandle)
  const agg = new Map<
    string,
    { paperId: string, fileName: string, covered: Set<string>, active: boolean, hasTaskRow: boolean }
  >()
  for (const a of atts) {
    const attachmentId = String(a.id)
    const e = {
      paperId: String(a.item_id),
      fileName: String(a.file_name),
      covered: new Set<string>(),
      active: false,
      hasTaskRow: false,
    }
    for (const t of taskMap.get(attachmentId) ?? []) {
      e.hasTaskRow = true
      if (t.state === 'done') {
        for (const o of parseTaskOutputs(t.outputs, t.kind)) e.covered.add(o)
      }
      else if (t.state === 'pending' || t.state === 'running') {
        e.active = true
      }
    }
    agg.set(attachmentId, e)
  }
  let inserted = 0
  // 分批入队：一次性灌入过多同优先级 pending 会制造「多等待+单槽」的抢占压力，
  // 按并发窗口分批插入、300ms 补泵到队空。
  const MAX_ACTIVE = 4
  const queue: Array<{ attachmentId: string, paperId: string, fileName: string, missing: string[] }> = []
  for (const [attachmentId, e] of agg) {
    if (e.active)
      continue
    // 缺任务行但已有图表结果（任务行被单独清理的残局）：补 done 行免重提取；
    // 只声明图表已覆盖，参考文献仍按实际结果在下一轮补提
    if (!e.hasTaskRow) {
      let pdfPath: string
      let reusable = false
      try {
        pdfPath = attachmentPath(deps.core, e.paperId, e.fileName)
        const rows = listFiguresForAttachment(handle, e.paperId, attachmentId)
        reusable = rows.length > 0
          && !findUnavailableFigure(resolveFolder(deps.core, e.paperId), attachmentId, rows)
      }
      catch (error) {
        figLog.warn(`启动修复无法检查附件 ${attachmentId}: ${error instanceof Error
          ? error.message
          : String(error)}`)
        continue
      }
      if (reusable && existsSync(pdfPath)) {
        if (
          insertTask(deps.core.localHandle, {
            kind: 'figures',
            paperId: e.paperId,
            attachmentId,
            pdfPath,
            priority: 0,
            outputs: ['figures'],
            state: 'done',
          })
        ) {
          inserted++
        }
        continue
      }
    }
    const missing = desired.filter(o => !e.covered.has(o))
    if (!missing.length)
      continue
    queue.push({
      attachmentId,
      paperId: e.paperId,
      fileName: e.fileName,
      missing,
    })
  }
  if (!queue.length) {
    deps.extractor.notify()
    return inserted
  }
  const pump = (): void => {
    if (repairRuns.get(deps) !== run || !installedModel(deps.core, 'layout'))
      return
    // 迁移冻结期暂停补行泵（原地重试等待解冻）：队列不丢弃——迁移失败回滚解冻后，
    // 本批存量附件仍需补行，丢弃要等下次启动修复才收敛
    if (isStorageFrozen()) {
      run.timer = setTimeout(pump, 2_000)
      return
    }
    let guard = 0
    while (queue.length && guard++ < 2) {
      if (countActiveDoc(deps.core.localHandle) >= MAX_ACTIVE)
        break // 达并发窗口上限，等下一拍
      const it = queue[0]
      let pdfPath: string
      try {
        pdfPath = attachmentPath(deps.core, it.paperId, it.fileName)
      }
      catch (error) {
        figLog.warn(`补行泵跳过非法附件路径 ${it.attachmentId}: ${error instanceof Error
          ? error.message
          : String(error)}`)
        queue.shift()
        continue
      }
      if (!existsSync(pdfPath)) {
        queue.shift()
        continue
      }
      const ok = insertTask(deps.core.localHandle, {
        kind: 'figures',
        paperId: it.paperId,
        attachmentId: it.attachmentId,
        pdfPath,
        priority: 0,
        outputs: it.missing,
      })
      queue.shift()
      if (ok)
        inserted++
    }
    deps.extractor.notify()
    if (queue.length) {
      run.timer = setTimeout(pump, 300)
    }
    else {
      figLog.info(`启动修复：分批补建 ${inserted} 条任务行`)
    }
  }
  pump()
  return inserted
}

/**
 * @description 手动触发（提取/重新提取按钮）：为论文的全部 PDF 附件补行（priority 50，无视自动开关、全套产物重跑），活跃行提升到 50（运行中则抢占重跑）。
 * @returns 入队或提升优先级的 PDF 数。
 */
export function startExtraction(deps: FigureDeps, paperId: string): number {
  const { core, extractor } = deps
  const pdfs = deps.files.listAttachments(paperId).filter(a => a.ext === 'pdf')
  if (!pdfs.length)
    throw new Error('该论文没有 PDF 附件')
  requireModels(core, 'layout')
  // 手动「重新提取」无视自动开关：全套产物重跑（活跃行也升级为全套）
  for (const row of activeFigures(core.localHandle, paperId)) {
    setOutputs(core.localHandle, row.id, ['figures', 'reference'])
  }
  enqueuePaperAttachments(core, deps.files, paperId, 50, ['figures', 'reference'], true)
  extractor.prioritizeFigures(paperId)
  extractor.notify()
  return pdfs.length
}

/**
 * @description 等待某个提取任务结算，供 Markdown 导出复用任务引擎的进度与失败结果。
 * @param deps 图表任务依赖。
 * @param taskId 任务行 id。
 * @returns worker 的 done、error 或 cancelled 结果。
 */
export function waitForTask(deps: FigureDeps, taskId: string): Promise<ExtractResult> {
  return new Promise((resolve) => {
    const callbacks = deps.taskWaiters.get(taskId) ?? []
    callbacks.push(resolve)
    deps.taskWaiters.set(taskId, callbacks)
  })
}

/**
 * @description 确保附件的图表和参考文献提取完成，缺少结果时复用现有任务引擎。
 * @param deps 图表任务依赖。
 * @param paperId 论文 id。
 * @param attachmentId PDF 附件 id。
 * @remarks 提取失败或附件任务被取消时抛错，不生成内容不完整的 Markdown。
 */
export async function ensureAttachmentResults(
  deps: FigureDeps,
  paperId: string,
  attachmentId: string,
): Promise<void> {
  const attachment = deps.files.getAttachment(attachmentId)
  if (!attachment || attachment.item_id !== paperId || attachment.ext !== 'pdf') {
    throw new Error('PDF 附件不存在')
  }
  const pdfPath = attachmentPath(deps.core, paperId, attachment.file_name)
  if (!existsSync(pdfPath))
    throw new Error(`PDF 文件不存在：${attachment.file_name}`)
  const desired = ['figures', 'reference']
  let completedTaskId: string | undefined
  while (true) {
    const { completed, error } = inspectFigureOutput(deps.core, paperId, attachmentId)
    if (error) {
      if (completedTaskId && completed.get('figures')?.id === completedTaskId)
        throw new Error(error)
      figLog.warn(`图表产物不完整，重新提取 ${paperId} :: ${attachmentId}：${error}`)
      completed.delete('figures')
    }
    const missing = desired.filter(output => !completed.has(output))
    let task = findActiveFigures(deps.core.localHandle, paperId, attachmentId)
    if (!missing.length && !task)
      return
    requireModels(deps.core, 'layout')

    if (!task) {
      const taskId = insertTask(deps.core.localHandle, {
        kind: 'figures',
        paperId,
        attachmentId,
        pdfPath,
        priority: 50,
        outputs: missing,
      })
      task = taskId
        ? getTask(deps.core.localHandle, taskId)
        : null
      if (!task)
        task = findActiveFigures(deps.core.localHandle, paperId, attachmentId)
    }
    if (!task)
      throw new Error('无法创建图表提取任务')

    setPriority(deps.core.localHandle, task.id, 50)
    const wait = waitForTask(deps, task.id)
    deps.extractor.notify()
    const result = await wait
    if (result.type === 'error')
      throw new Error(result.message || '图表提取失败')
    if (result.type === 'cancelled')
      throw new Error('图表提取已取消')
    completedTaskId = task.id
  }
}

/**
 * @description 删除附件前取消其提取：活跃行置 cancelled（运行中杀进程）。
 * @returns 附件 id（目录键），附件不存在返回 null。
 */
export function cancelForFile(deps: FigureDeps, paperId: string, fileName: string): string | null {
  const att = deps.files.getAttachmentByItem(paperId, fileName)
  if (!att)
    return null
  deps.extractor.cancel(`${paperId}\u001F${String(att.id)}`)
  return String(att.id)
}

/**
 * @description 删除附件后清理该附件的图表截图目录。
 */
export function removeSourceDir(core: Core, paperId: string, attachmentId: string): void {
  const itemDir = resolveFolder(core, paperId)
  // 清正式目录与该附件的全部临时目录（.tmp-<rowId> 残留）
  for (const kind of FIGURE_KINDS) {
    const base = join(itemDir, figureKindDirName(kind))
    let names: string[] = []
    try {
      names = readdirSync(base)
    }
    catch {
      continue
    }
    for (const name of names) {
      if (
        name === attachmentId
        || name.startsWith(`${attachmentId}.tmp-`)
        || name.startsWith(`${attachmentId}.retired-`)
      ) {
        rmSync(join(base, name), { recursive: true, force: true })
      }
    }
  }
}

/**
 * @description 切换主文件前取消旧主附件可能仍在跑/排队的提取任务（按附件键）。
 */
export function cancelForAttachment(deps: FigureDeps, paperId: string, attachmentId: string): void {
  deps.extractor.cancel(`${paperId}\u001F${attachmentId}`)
}

/**
 * @description pbimg:// 解析：校验附件归属与文件名后返回图表文件绝对路径（thumb=true 加缩略图后缀）。
 * @param core 读取当前论文存储目录的核心服务。
 * @param files 附件行读取端口。
 * @param paperId 论文标识。
 * @param attachmentId 图表所属附件标识。
 * @param kind 图表类型，只接受 figure 或 table。
 * @param file 图表文件名。
 * @param thumb 是否解析缩略图文件。
 * @remarks 路径在请求时按当前存储根目录（core.dataDir）推导，存储位置迁移后无需改动；越界、附件不匹配或文件不存在直接抛错。
 */
export function resolveFigureFilePath(
  core: Core,
  files: AttachmentFiles,
  paperId: string,
  attachmentId: string,
  kind: string,
  file: string,
  thumb: boolean,
): string {
  if (kind !== 'figure' && kind !== 'table')
    throw new Error('非法图表类型')
  if (isUnsafePathPart(attachmentId)) {
    throw new Error('非法附件 id')
  }
  if (isUnsafePathPart(file))
    throw new Error('非法文件名')
  const att = files.getAttachment(attachmentId)
  if (!att || att.item_id !== paperId)
    throw new Error('附件不存在')
  const name = thumb
    ? figureThumbName(file)
    : file
  const p = attachmentPath(core, paperId, figureAssetRelPath(kind, attachmentId, name))
  if (!existsSync(p))
    throw new Error('文件不存在')
  return p
}
