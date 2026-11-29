import type { FormulaItem, FormulaRegionRect } from '@shared/types'
import type { Core } from '../../infra/core'
import type { AttachmentFiles } from './attachmentFiles'
import type { DetectPool } from './detectPool'
import type { ExtractorService, ExtractResult } from './service'
// 公式提取业务：按附件 PDF 提取展示与行内公式 LaTeX。
import { existsSync } from 'fs-extra'
import { newId } from '../../infra/db/client'
import { attachmentPath } from '../../infra/paths'
import { installedModels, layoutModelFile, requireModels } from './modelAssets'
import { groupFormulaRegions } from './pipeline/grouping'
import * as tasksRepo from './repos/extractTasks'
import * as formulasRepo from './repos/formulas'

const FORMULA_OUTPUT_VERSION = 'latex-inline-v1'
const FORMULA_REUSE_STORED = 'reuse-stored-formulas-v1'
const FORMULA_AT_KIND = 'formulaAt'
const FORMULA_AT_PREFIX = 'formula-at-v1:'

/**
 * @description 阅读窗按需识别后保存的公式页码与精确区域。
 */
export interface FormulaAtTarget { page: number, region: FormulaRegionRect }
/**
 * @description 阅读窗公式点选位置及归一化坐标。
 */
export interface FormulaAtClick { page: number, x: number, y: number }

/**
 * @description 公式提取命令依赖。
 */
export interface FormulaDeps {
  core: Core
  extractor: ExtractorService
  detectPool: Pick<DetectPool, 'request'>
  taskWaiters: Map<string, Array<(result: ExtractResult) => void>>
  files: AttachmentFiles
}

/**
 * @description 编码阅读窗单条公式任务的点击目标。
 */
export function formulaAtOutput(target: FormulaAtTarget): string {
  return `${FORMULA_AT_PREFIX}${JSON.stringify(target)}`
}

/**
 * @description 从任务产物字段读取阅读窗单条公式的点击目标。
 */
export function formulaAtTargetFromOutputs(outputs: string | null): FormulaAtTarget | null {
  if (!outputs)
    return null
  try {
    const parsed = JSON.parse(outputs) as unknown
    if (!Array.isArray(parsed))
      return null
    const encoded = parsed.find((value): value is string =>
      typeof value === 'string' && value.startsWith(FORMULA_AT_PREFIX),
    )
    if (!encoded)
      return null
    const target = JSON.parse(encoded.slice(FORMULA_AT_PREFIX.length)) as Partial<FormulaAtTarget>
    if (
      !Number.isInteger(target.page)
      || (target.page ?? 0) < 1
      || !target.region
      || ![
        target.region.x1,
        target.region.y1,
        target.region.x2,
        target.region.y2,
      ].every(Number.isFinite)
      || target.region.x1 < 0
      || target.region.y1 < 0
      || target.region.x2 <= target.region.x1
      || target.region.y2 <= target.region.y1
    ) {
      return null
    }
    return { page: target.page!, region: target.region }
  }
  catch {
    return null
  }
}

/**
 * @description 判断全文公式任务是否应复用已保存的单条识别结果。
 */
export function reusesStoredFormulas(outputs: string | null): boolean {
  if (!outputs)
    return false
  try {
    const parsed = JSON.parse(outputs) as unknown
    return Array.isArray(parsed) && parsed.includes(FORMULA_REUSE_STORED)
  }
  catch {
    return false
  }
}

/**
 * @description 为论文的 PDF 附件创建或提升公式提取任务。
 * @param deps 公式提取依赖。
 * @param paperId 论文 id。
 * @returns 新建任务数；已有活跃任务时返回 0。
 */
export function startExtraction(deps: FormulaDeps, paperId: string): number {
  const attachments = deps.files.listAttachments(paperId)
  const pdfs = attachments.filter(item => item.ext === 'pdf')
  if (!pdfs.length)
    throw new Error('该论文没有 PDF 附件')
  const pending = pdfs.flatMap((pdf) => {
    const pdfPath = attachmentPath(deps.core, paperId, pdf.fileName)
    const latest = tasksRepo.latestTaskForAttachment(deps.core.localHandle, pdf.id, 'formulas')
    if (!existsSync(pdfPath) || (latest?.state === 'done' && hasFormulaOutputVersion(latest.outputs)))
      return []
    return [
      { pdf, pdfPath },
    ]
  })
  if (pending.length)
    requireModels(deps.core, 'layout', 'formula')
  let inserted = 0
  for (const { pdf, pdfPath } of pending) {
    if (tasksRepo.activeFormulas(deps.core.localHandle, paperId).some(row => row.attachmentId === pdf.id))
      continue
    const id = tasksRepo.insertTask(deps.core.localHandle, {
      kind: 'formulas',
      paperId,
      attachmentId: pdf.id,
      pdfPath,
      priority: 50,
      outputs: [FORMULA_OUTPUT_VERSION],
    })
    if (id)
      inserted++
  }
  deps.extractor.prioritizeFormulas(paperId)
  deps.extractor.notify()
  return inserted
}

/**
 * @description 按阅读窗点击位置识别并保存单条展示公式。
 * @param deps 公式提取依赖。
 * @param paperId 论文 id。
 * @param fileName PDF 附件文件名。
 * @param click 页码与页面归一化点击坐标。
 * @param pageWidth 页面宽度（PDF 点）。
 * @param pageHeight 页面高度（PDF 点）。
 * @returns 命中并识别到的公式；该处无可识别公式时返回 null。
 */
export async function extractAt(
  deps: FormulaDeps,
  paperId: string,
  fileName: string,
  click: FormulaAtClick,
  pageWidth: number,
  pageHeight: number,
): Promise<FormulaItem | null> {
  if (!paperId || !fileName)
    throw new Error('PDF 附件不存在')
  if (!Number.isInteger(click.page) || click.page < 1)
    throw new Error('页码无效')
  if (![click.x, click.y].every(value => Number.isFinite(value) && value >= 0 && value <= 1)) {
    throw new Error('点击位置无效')
  }
  if (![pageWidth, pageHeight].every(value => Number.isFinite(value) && value > 0)) {
    throw new Error('页面尺寸无效')
  }

  const attachment = deps.files.getAttachmentByItem(paperId, fileName)
  if (!attachment || attachment.ext !== 'pdf' || !attachment.isMain) {
    throw new Error('公式点选仅支持主 PDF')
  }
  const pdfPath = attachmentPath(deps.core, paperId, fileName)
  if (!existsSync(pdfPath))
    throw new Error(`PDF 文件不存在：${fileName}`)

  const saved = formulasRepo.findFormulaAt(
    deps.core.handle,
    paperId,
    attachment.id,
    click.page,
    click.x * pageWidth,
    click.y * pageHeight,
  )
  if (saved)
    return saved

  const models = installedModels(deps.core)
  const activeFull = tasksRepo.activeFormulas(deps.core.localHandle, paperId).find(
    row => row.attachmentId === attachment.id,
  )
  if (activeFull && (activeFull.state === 'running' || (models.layout && models.formula))) {
    const result = await waitForTask(deps, activeFull.id, 50)
    if (result.type === 'error')
      throw new Error(result.message || '公式提取失败')
    const afterFull = formulasRepo.findFormulaAt(
      deps.core.handle,
      paperId,
      attachment.id,
      click.page,
      click.x * pageWidth,
      click.y * pageHeight,
    )
    if (afterFull)
      return afterFull
  }

  const boxes = await deps.detectPool.request(
    {
      pdfPath,
      page: click.page,
      attachmentId: attachment.id,
      modelPath: layoutModelFile(models.layout),
    },
    50,
    `formula-at:${newId()}`,
  )
  const x = click.x * pageWidth
  const y = click.y * pageHeight
  const region = groupFormulaRegions(boxes).find(
    candidate => x >= candidate.x1 && x <= candidate.x2 && y >= candidate.y1 && y <= candidate.y2,
  )
  if (!region)
    return null
  const afterDetection = formulasRepo.findFormulaAt(
    deps.core.handle,
    paperId,
    attachment.id,
    click.page,
    x,
    y,
  )
  if (afterDetection)
    return afterDetection

  requireModels(deps.core, 'formula')
  const normalizedTarget: FormulaAtTarget = { page: click.page, region }
  const encodedTarget = formulaAtOutput(normalizedTarget)
  const rowId = tasksRepo.insertTask(deps.core.localHandle, {
    kind: FORMULA_AT_KIND,
    paperId,
    attachmentId: attachment.id,
    pdfPath,
    priority: 50,
    outputs: [encodedTarget],
  })
  const active = rowId
    ? null
    : tasksRepo.activeFormulaAt(deps.core.localHandle, paperId, attachment.id, encodedTarget)
  const taskId = rowId ?? active?.id
  if (!taskId)
    throw new Error('无法创建公式识别任务')

  const result = await waitForTask(deps, taskId, 50)
  if (result.type === 'error')
    throw new Error(result.message || '公式识别失败')
  if (result.type === 'cancelled')
    throw new Error('公式识别已取消')
  return result.type === 'done'
    ? result.formula ?? null
    : null
}

/**
 * @description 确保指定 PDF 的行内与展示公式 LaTeX 结果已提取。
 * @param deps 公式提取依赖。
 * @param paperId 论文 id。
 * @param attachmentId PDF 附件 id。
 * @remarks 复用活跃任务；失败或取消时抛错，避免导出缺少公式的 Markdown。
 */
export async function ensureAttachmentFormulas(
  deps: FormulaDeps,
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
  while (true) {
    const latest = tasksRepo.latestTaskForAttachment(deps.core.localHandle, attachmentId, 'formulas')
    if (latest?.state === 'done' && hasFormulaOutputVersion(latest.outputs))
      return
    requireModels(deps.core, 'layout', 'formula')
    const activePointTasks = tasksRepo.activeFormulaAtForAttachment(
      deps.core.localHandle,
      paperId,
      attachmentId,
    )
    for (const active of activePointTasks) await waitForTask(deps, active.id, 50)

    let task = tasksRepo.latestTaskForAttachment(deps.core.localHandle, attachmentId, 'formulas')
    if (task?.state === 'done' && hasFormulaOutputVersion(task.outputs))
      return
    if (activePointTasks.length)
      requireModels(deps.core, 'layout', 'formula')
    if (!task || (task.state !== 'pending' && task.state !== 'running')) {
      const taskId = tasksRepo.insertTask(deps.core.localHandle, {
        kind: 'formulas',
        paperId,
        attachmentId,
        pdfPath,
        priority: 50,
        outputs: [FORMULA_OUTPUT_VERSION, FORMULA_REUSE_STORED],
      })
      task = taskId
        ? tasksRepo.getTask(deps.core.localHandle, taskId)
        : null
      if (!task)
        task = tasksRepo.latestTaskForAttachment(deps.core.localHandle, attachmentId, 'formulas')
    }
    if (!task)
      throw new Error('无法创建公式提取任务')

    const wait = new Promise<ExtractResult>((resolve) => {
      const callbacks = deps.taskWaiters.get(task.id) ?? []
      callbacks.push(resolve)
      deps.taskWaiters.set(task.id, callbacks)
    })
    tasksRepo.setPriority(deps.core.localHandle, task.id, 50)
    deps.extractor.notify()
    const result = await wait
    if (result.type === 'error')
      throw new Error(result.message || '公式提取失败')
    if (result.type === 'cancelled')
      throw new Error('公式提取已取消')
  }
}

/**
 * @description 等待指定任务结算并提升到交互优先级。
 */
async function waitForTask(deps: FormulaDeps, taskId: string, priority: number): Promise<ExtractResult> {
  const wait = new Promise<ExtractResult>((resolve) => {
    const callbacks = deps.taskWaiters.get(taskId) ?? []
    callbacks.push(resolve)
    deps.taskWaiters.set(taskId, callbacks)
  })
  tasksRepo.setPriority(deps.core.localHandle, taskId, priority)
  deps.extractor.notify()
  return wait
}

/**
 * @description 判断公式任务是否生成当前导出所需的 LaTeX 区域结果。
 * @param outputs 任务产物标记。
 * @returns 当前公式识别版本完成时返回 true。
 */
function hasFormulaOutputVersion(outputs: string | null): boolean {
  if (!outputs)
    return false
  try {
    const parsed = JSON.parse(outputs) as unknown
    return Array.isArray(parsed) && parsed.includes(FORMULA_OUTPUT_VERSION)
  }
  catch {
    return false
  }
}
