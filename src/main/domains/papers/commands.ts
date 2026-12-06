import type { BulkPaperSpec } from '@shared/types'
// papers 域命令：条目 CRUD、引用获取、Markdown 导出、标注、标签/分组字典。
// 跨域编排（入库补提取任务、删除论文的多域清理、Markdown 导出）在 app/workflows。
import type { Cmd } from '../../app/backend'
import type { Json } from '../../infra/db/client'
import { addPaper } from '../../app/workflows/addPaper'
import { deletePaper } from '../../app/workflows/deletePaper'
import { exportMarkdown } from '../../app/workflows/exportMarkdown'
import { getAttachment, getAttachmentByItem } from '../attachments'
import { isSyncRunning } from '../sync'
import { locatePaper, normalizePaperLocate, normalizePaperQuery, queryPaperPage, resolveBulkIds } from './query'
import * as annotationsRepo from './repos/annotations'
import * as groupsRepo from './repos/groups'
import * as papersRepo from './repos/papers'
import * as venuesRepo from './repos/venues'
import { paperFileAnnotations } from './service'
import * as papers from './service'

/**
 * @description 将分组名唯一索引冲突（SQLITE_CONSTRAINT_UNIQUE / groups.name）转成中文提示，其它错误原样抛出。
 * @param e 捕获到的原始错误。
 * @param name 触发冲突的分组名，用于提示文案。
 */
function rethrowGroupNameConflict(e: unknown, name: string): never {
  const err = e as { code?: string, message?: string } | null
  if (
    err?.code === 'SQLITE_CONSTRAINT_UNIQUE'
    || /UNIQUE constraint failed: groups\.name/.test(err?.message ?? '')
  ) {
    throw new Error(`分组「${name}」已存在`)
  }
  throw e
}

export const commands: Record<string, Cmd> = {
  /* 条目与图谱 */
  dict_load: d => ({
    tags: papersRepo.allTags(d.core.handle),
    groups: groupsRepo.allGroups(d.core.handle),
    venues: venuesRepo.allVenues(d.core.handle),
    ...papersRepo.membershipCounts(d.core.handle),
  }),
  graph_load: d => ({
    papers: papersRepo.graphPapers(d.core.handle),
  }),
  papers_query: (d, a) => queryPaperPage(d.core.handle, normalizePaperQuery(a)),
  papers_locate: (d, a) => locatePaper(d.core.handle, normalizePaperLocate(a)),
  bulk_delete: async (d, a) => {
    const spec = (a.spec ?? {}) as BulkPaperSpec
    const ids = resolveBulkIds(d.core.handle, spec)
    let deleted = 0
    for (const id of ids) {
      if (await deletePaper(d, id))
        deleted += 1
    }
    return { deleted }
  },
  bulk_add_group: (d, a) => {
    const ids = resolveBulkIds(d.core.handle, (a.spec ?? {}))
    if (ids.length)
      groupsRepo.addToGroup(d.core.handle, String(a.groupId), ids)
    return { added: ids.length }
  },
  bulk_add_tag: (d, a) => {
    const ids = resolveBulkIds(d.core.handle, (a.spec ?? {}))
    return {
      added: papersRepo.attachTagToItems(d.core.handle, String(a.tagId), ids),
    }
  },
  add_venue: (d, a) => {
    const name = String(a.name ?? '').trim()
    const id = venuesRepo.ensureVenue(d.core.handle, name)
    if (!id)
      throw new Error('出处名不能为空')
    // 字典变更随 server-changed 广播（与标签写命令同语义）
    d.emit('server-changed', null)
    return { id, name }
  },
  rename_venue: (d, a) => {
    const r = venuesRepo.renameVenue(d.core.handle, String(a.id), String(a.name ?? ''))
    // 出处名影响引用论文的展示与全文索引内容：置脏受影响论文；字典变更随 server-changed 广播
    if (r.referrerIds.length)
      d.markLibraryDirty(r.referrerIds)
    d.emit('server-changed', null)
    return { merged: r.merged, moved: r.referrerIds.length }
  },
  delete_venue: (d, a) => {
    const ok = venuesRepo.deleteVenue(d.core.handle, String(a.id))
    // 字典变更随 server-changed 广播（与标签写命令同语义）
    d.emit('server-changed', null)
    return { ok }
  },
  /* 单篇完整行（摘要+附件）：详情面板按需取，整包载荷不含这两个重字段 */
  paper_get: (d, a) => {
    const r = papersRepo.getPaper(d.core.handle, String(a.id))
    if (!r)
      throw new Error('论文不存在')
    return r
  },
  update_paper: (d, a) => {
    const r = papers.updatePaper(d.core, String(a.id), (a.patch ?? {}) as Json)
    // tags 挂载写路径触发零引用清理、venue 写路径可能 upsert 字典行/改频次，字典随事件刷新
    if (a.patch && typeof a.patch === 'object' && ('tags' in a.patch || 'venue' in a.patch))
      d.emit('server-changed', null)
    // 题录/注释/成员等字段都进本地全文索引，任意 patch 均置脏该论文
    d.markLibraryDirty([
      String(a.id),
    ])
    return r
  },
  delete_paper: (d, a) => deletePaper(d, String(a.id)),
  recompute_graph: () => {
    // 图谱功能延后（内核重写后再实现）：明确报错提示
    throw new Error('图谱重算功能延后提供（内核重写中），列表视图不受影响')
  },
  add_paper: (d, a) => addPaper(d, (a.payload ?? {}) as Json),
  fetch_paper_bibtex: (d, a) => papers.fetchBibtex(d.core, String(a.id), d.translatorServer),

  /* Markdown 导出 */
  export_pdf_markdown: (d, a) =>
    exportMarkdown(d, String(a.paperId ?? ''), String(a.attachmentId ?? '')),

  /* 标注（锚定到附件文件：paperId + fileName → attachment_id；附件未登记视为无标注） */
  list_annotations: (d, a) => paperFileAnnotations(
    d.core.handle,
    String(a.paperId ?? ''),
    String(a.fileName ?? ''),
  ).rows,
  add_annotation: (d, a) => {
    const payload = (a.payload ?? {}) as Json
    const paperId = String(payload.paperId ?? '')
    const fileName = String(payload.fileName ?? '')
    const att
      = paperId && fileName
        ? getAttachmentByItem(d.core.handle, paperId, fileName)
        : null
    if (!att)
      throw new Error('附件不存在，标注无法锚定文件')
    const r = annotationsRepo.insertAnnotation(d.core.handle, {
      ...payload,
      attachmentId: att.id,
    })
    d.markLibraryDirty([paperId])
    return r
  },
  update_annotation: (d, a) => {
    const r = annotationsRepo.updateAnnotation(
      d.core.handle,
      String(a.id),
      (a.patch ?? {}) as Json,
    )
    if (!r)
      throw new Error('annotation not found')
    // 标注文本进本地全文索引：经附件行反查论文 id 置脏
    const att = getAttachment(d.core.handle, String((r as { attachmentId?: unknown }).attachmentId ?? ''))
    if (att)
      d.markLibraryDirty([att.item_id])
    return r
  },
  delete_annotation: (d, a) => {
    const ann = annotationsRepo.getAnnotation(d.core.handle, String(a.id))
    const r = annotationsRepo.deleteAnnotation(d.core.handle, String(a.id))
    if (r && ann) {
      const att = getAttachment(d.core.handle, String(ann.attachmentId ?? ''))
      if (att)
        d.markLibraryDirty([att.item_id])
    }
    return r
  },
  list_annotation_card_layouts: (d, a) => {
    const att = getAttachmentByItem(d.core.handle, String(a.paperId ?? ''), String(a.fileName ?? ''))
    return att?.ext === 'pdf'
      ? annotationsRepo.listAnnotationCardLayouts(d.core.handle, att.id)
      : {}
  },
  save_annotation_card_layout: (d, a) => {
    if (isSyncRunning())
      throw new Error('文库正在同步，请在同步结束后重试')
    const paperId = String(a.paperId ?? '')
    const fileName = String(a.fileName ?? '')
    const page = a.page
    if (typeof page !== 'number' || !Number.isSafeInteger(page) || page < 1)
      throw new Error('批注页码无效')
    const att = getAttachmentByItem(d.core.handle, paperId, fileName)
    if (att?.ext !== 'pdf')
      throw new Error('PDF 附件不存在')
    const expected = annotationsRepo.parseAnnotationCardOrder(a.expected)
    const order = annotationsRepo.parseAnnotationCardOrder(a.order)
    annotationsRepo.saveAnnotationCardLayout(d.core.handle, att.id, page, expected, order)
    d.emit('annotation-card-layout-changed', { paperId, fileName })
  },

  /* 标签字典 */
  add_tag: (d, a) => {
    const tag = papersRepo.addTag(
      d.core.handle,
      String(a.name ?? '').trim(),
      a.parentId == null
        ? null
        : String(a.parentId),
    )
    d.emit('server-changed', null)
    return tag
  },
  reorder_tags: (d, a) => {
    papersRepo.reorderTags(
      d.core.handle,
      a.parentId == null
        ? null
        : String(a.parentId),
      (a.ids ?? []) as string[],
    )
    return { ok: true }
  },
  rename_tag: (d, a) => {
    const r = papersRepo.renameTag(d.core.handle, String(a.id), String(a.name ?? ''))
    // 标签名影响挂载论文的展示与全文索引内容：置脏受影响论文；字典变更随 server-changed 广播
    if (r.itemIds.length)
      d.markLibraryDirty(r.itemIds)
    d.emit('server-changed', null)
    return { merged: r.merged, moved: r.itemIds.length }
  },
  delete_tags: (d, a) => {
    const r = papersRepo.deleteTags(d.core.handle, (a.ids ?? []) as string[])
    // 摘除式删除改变论文标签：置脏受影响论文；字典变更广播
    if (r.itemIds.length)
      d.markLibraryDirty(r.itemIds)
    d.emit('server-changed', null)
    return { removed: r.removed, affected: r.itemIds.length }
  },
  set_tag_color: (d, a) => {
    // 颜色只影响展示：不改论文内容，不置脏检索；字典变更随 server-changed 广播
    papersRepo.setTagColor(d.core.handle, String(a.id), String(a.color ?? ''))
    d.emit('server-changed', null)
    return { ok: true }
  },

  /* 分组（名义集合） */
  add_group: (d, a) => {
    const name = String(a.name ?? '').trim()
    if (!name)
      throw new Error('分组名不能为空')
    try {
      return groupsRepo.insertGroup(d.core.handle, name)
    }
    catch (e) {
      rethrowGroupNameConflict(e, name)
    }
  },
  rename_group: (d, a) => {
    const name = String(a.name ?? '').trim()
    if (!name)
      throw new Error('分组名不能为空')
    try {
      const r = groupsRepo.renameGroup(d.core.handle, String(a.id), name)
      if (!r)
        throw new Error('分组不存在')
      return r
    }
    catch (e) {
      rethrowGroupNameConflict(e, name)
    }
  },
  delete_group: (d, a) => groupsRepo.deleteGroup(d.core.handle, String(a.id)),
  add_to_group: (d, a) => {
    groupsRepo.addToGroup(d.core.handle, String(a.groupId), (a.itemIds ?? []) as string[])
    return { ok: true }
  },
  remove_from_group: (d, a) => {
    groupsRepo.removeFromGroup(d.core.handle, String(a.groupId), String(a.itemId))
    return { ok: true }
  },
  reorder_groups: (d, a) => {
    groupsRepo.reorderGroups(d.core.handle, (a.ids ?? []) as string[])
    return { ok: true }
  },
}
