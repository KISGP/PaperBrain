import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { createNamedAttachment, getAttachment } from '@main/domains/attachments'
import { ensureAttachmentFormulas, ensureAttachmentResults, type FigureDeps, installedLayoutFile, listFormulasForAttachment, listReferencesForAttachment, readFiguresForMarkdown } from '@main/domains/extract'
import { getPaper } from '@main/domains/papers/repos/papers'
import { type Core } from '@main/infra/core'
import { attachmentPath } from '@main/infra/paths'
import { serialWorker } from '@main/infra/serialWorker'
import { type LayoutBox } from '@shared/lib/layoutModel'
import { sanitizeFileBase } from '@shared/lib/sanitize'
import log from 'electron-log/main'
import { existsSync } from 'fs-extra'
import { type MarkdownJob } from './markdownWorker'

const exportLog = log.scope('markdown-export')
const convert = serialWorker<MarkdownJob, void, LayoutBox[]>(join(__dirname, 'markdownWorker.js'))

/**
 * @description 把 PDF 文本层、公式、参考文献与既有裁剪图表整理为附件 Markdown。
 * @param core 存储上下文。
 * @param figDeps 图表提取业务依赖。
 * @param paperId 论文 id。
 * @param attachmentId PDF 附件 id。
 * @returns 新建的 Markdown 附件文件名。
 * @remarks 等待所需产物就绪，并在写入前确认引用的裁剪图片可用。
 */
export async function exportPdfToMarkdown(
  core: Core,
  figDeps: FigureDeps,
  paperId: string,
  attachmentId: string,
): Promise<{ fileName: string }> {
  const attachment = getAttachment(core.handle, attachmentId) as
    | { id: string, item_id: string, ext: string, file_name: string }
    | undefined
  if (!attachment || attachment.item_id !== paperId || attachment.ext !== 'pdf') {
    throw new Error('PDF 附件不存在')
  }
  const pdfPath = attachmentPath(core, paperId, attachment.file_name)
  if (!existsSync(pdfPath))
    throw new Error(`PDF 文件不存在：${attachment.file_name}`)

  await Promise.all([
    ensureAttachmentResults(figDeps, paperId, attachmentId),
    ensureAttachmentFormulas(
      {
        core,
        extractor: figDeps.extractor,
        detectPool: figDeps.detectPool,
        taskWaiters: figDeps.taskWaiters,
        files: figDeps.files,
      },
      paperId,
      attachmentId,
    ),
  ])

  const formulaRows = listFormulasForAttachment(core.handle, attachmentId, core.localHandle)
  const paper = getPaper(core.handle, paperId) as MarkdownJob['paper']
  const modelPath = installedLayoutFile(core)
  const temporary = join(dirname(pdfPath), `.markdown-${randomUUID()}.tmp`)
  try {
    await convert({
      pdfPath,
      temporary,
      paper: paper && { title: paper.title, authors: paper.authors },
      attachmentId,
      formulas: formulaRows,
      figures: readFiguresForMarkdown(core, paperId, attachmentId),
      references: listReferencesForAttachment(core.handle, attachmentId),
    }, {
      detail: page => figDeps.detectPool.request({
        pdfPath,
        attachmentId,
        page,
        modelPath,
      }, 50),
    })
    const name = attachment.file_name
    const stem = sanitizeFileBase(basename(name, extname(name))).replace(/\.\./g, '_') || 'paper'
    const fileName = createNamedAttachment(core, paperId, `${stem}.md`, { temporary })
    exportLog.info('导出完成', { paperId, attachmentId, fileName })
    return { fileName }
  }
  finally {
    await rm(temporary, { force: true }).catch(error => exportLog.warn('清理导出临时文件失败', error))
  }
}
