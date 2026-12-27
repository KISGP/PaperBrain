/**
 * @description papers 域命令：条目 CRUD、引用获取、Markdown 导出、标注、标签/分组字典。
 * 跨域编排（入库补提取任务、删除论文的多域清理、Markdown 导出）在 app/workflows。
 */

import { type Cmd } from '@main/app/backend'
import { addPaper, bulkAdd } from '@main/app/workflows/addPaper'
import { deletePapers } from '@main/app/workflows/deletePaper'
import { exportMarkdown } from '@main/app/workflows/exportMarkdown'
import { getAttachmentByItem, readablePaperPdf } from '@main/domains/attachments'
import { locatePaper, normalizePaperLocate, normalizePaperQuery, queryPaperPage, resolveBulkIds } from '@main/domains/papers/query'
import { deleteAnnotation, insertAnnotation, listAnnotationCardLayouts, mergeAnnotations, parseAnnotationCardOrder, saveAnnotationCardLayout, updateAnnotation } from '@main/domains/papers/repos/annotations'
import { inheritedTagIds } from '@main/domains/papers/repos/easyScholar'
import { addToGroup, allGroups, deleteGroup, insertGroup, removeFromGroup, renameGroup, reorderGroups } from '@main/domains/papers/repos/groups'
import { addTag, allTags, attachTagToItems, changeVenueTag, deleteTags, getPaper, graphPapers, membershipCounts, recentReadPapers, renameTag, reorderTags, setTagColor } from '@main/domains/papers/repos/papers'
import { allVenues, deleteVenue, ensureVenue, renameVenue } from '@main/domains/papers/repos/venues'
import { fetchBibtex, findUnreferencedPastedImages, paperFileAnnotations, updatePaper } from '@main/domains/papers/service'
import { isSyncRunning } from '@main/domains/sync'
import { type Json } from '@main/infra/db/client'
import { isRecord } from '@main/infra/records'
import { type VenueTagChange } from '@shared/easyScholar'
import { normalizeAuthors } from '@shared/lib/paperOrder'
import { isPaperReferenceId } from '@shared/lib/paperReference'
import { SIDEBAR_RECENT_LIMIT } from '@shared/lib/settingsMeta'
import { type BulkPaperSpec } from '@shared/types'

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

/**
 * @description 校验出处标签写命令的操作和参数类型。
 */
function parseVenueTagChange(value: unknown): VenueTagChange {
  if (isRecord(value)) {
    if (value.action === 'add' && typeof value.path === 'string')
      return { action: 'add', path: value.path }
    if (value.action === 'remove' && typeof value.tagId === 'string' && value.tagId)
      return { action: 'remove', tagId: value.tagId }
  }
  throw new Error('无效的期刊标签操作。')
}

export const commands: Record<string, Cmd> = {
  find_unreferenced_pasted_images: d =>
    findUnreferencedPastedImages(d.core, d.attachmentDeps.usage.isDocTabOpen),
  easy_scholar_status: d => d.easyScholar.status(),
  easy_scholar_get_key: d => d.easyScholar.getKey(),
  easy_scholar_set_key: (d, a) => d.easyScholar.setKey(a.secretKey),
  easy_scholar_venue_status: (d, a) => d.easyScholar.venueStatus(String(a.venueId ?? '')),
  easy_scholar_refresh: (d, a) => d.easyScholar.refresh(a.venueId === undefined
    ? undefined
    : String(a.venueId)),
  change_venue_tag: (d, a) => {
    if (isSyncRunning())
      throw new Error('文库正在同步，请在同步结束后重试。')
    if (typeof a.venueId !== 'string' || !a.venueId)
      throw new Error('出处不存在。')
    const paperIds = changeVenueTag(d.core.handle, a.venueId, parseVenueTagChange(a.change))
    if (paperIds !== null)
      d.emit('paper-tags-changed', { paperIds })
    return { changed: paperIds !== null }
  },
  /* 条目与图谱 */
  dict_load: d => ({
    tags: allTags(d.core.handle),
    groups: allGroups(d.core.handle),
    venues: allVenues(d.core.handle),
    ...membershipCounts(d.core.handle),
    inheritedTagIds: inheritedTagIds(d.core.handle),
  }),
  graph_load: d => ({
    papers: graphPapers(d.core.handle),
  }),
  papers_query: (d, a) => queryPaperPage(d.core.handle, normalizePaperQuery(a)),
  papers_recent: (d, a) => {
    const limit = a.limit
    if (typeof limit !== 'number' || !Number.isInteger(limit)
      || limit < SIDEBAR_RECENT_LIMIT.min || limit > SIDEBAR_RECENT_LIMIT.max) {
      throw new TypeError('最近访问条数无效。')
    }
    return recentReadPapers(d.core.handle, limit)
  },
  papers_locate: (d, a) => locatePaper(d.core.handle, normalizePaperLocate(a)),
  bulk_delete: async (d, a) => {
    const spec = (a.spec ?? {}) as BulkPaperSpec
    const ids = resolveBulkIds(d.core.handle, spec)
    return { deleted: await deletePapers(d, ids) }
  },
  bulk_add: (d, a) => {
    const rows = a.payloads
    if (!Array.isArray(rows) || !rows.every(isRecord))
      throw new Error('批量入库参数无效。')
    return bulkAdd(d, rows)
  },
  bulk_add_group: (d, a) => {
    const ids = resolveBulkIds(d.core.handle, (a.spec ?? {}))
    if (ids.length)
      addToGroup(d.core.handle, String(a.groupId), ids)
    return { added: ids.length }
  },
  bulk_add_tag: (d, a) => {
    const ids = resolveBulkIds(d.core.handle, (a.spec ?? {}))
    return {
      added: attachTagToItems(d.core.handle, String(a.tagId), ids),
    }
  },
  add_venue: (d, a) => {
    const name = String(a.name ?? '').trim()
    const id = ensureVenue(d.core.handle, name)
    if (!id)
      throw new Error('出处名不能为空')
    // 字典变更随 server-changed 广播（与标签写命令同语义）
    d.emit('server-changed', null)
    return { id, name }
  },
  rename_venue: (d, a) => {
    const r = renameVenue(d.core.handle, String(a.id), String(a.name ?? ''))
    d.emit('server-changed', null)
    return { merged: r.merged, moved: r.referrerIds.length }
  },
  delete_venue: (d, a) => {
    const ok = deleteVenue(d.core.handle, String(a.id))
    // 字典变更随 server-changed 广播（与标签写命令同语义）
    d.emit('server-changed', null)
    return { ok }
  },
  /* 单篇完整行（摘要+附件）：详情面板按需取，整包载荷不含这两个重字段 */
  paper_get: (d, a) => {
    const r = getPaper(d.core.handle, String(a.id))
    if (!r)
      throw new Error('论文不存在')
    return r
  },
  paper_reference_info: (d, a) => {
    if (!isPaperReferenceId(a.id))
      throw new Error('论文标识无效')
    const paper = getPaper(d.core.handle, a.id)
    if (!paper)
      throw new Error('论文不存在')
    return {
      title: typeof paper.title === 'string'
        ? paper.title
        : '',
      authors: normalizeAuthors(paper.authors),
      year: typeof paper.year === 'number' && Number.isFinite(paper.year)
        ? paper.year
        : null,
      venue: typeof paper.venue === 'string' && paper.venue.trim()
        ? paper.venue.trim()
        : null,
      pdfFileName: readablePaperPdf(d.core, a.id),
    }
  },
  update_paper: (d, a) => {
    const r = updatePaper(d.core, String(a.id), (a.patch ?? {}) as Json)
    // tags 挂载写路径触发零引用清理、venue 写路径可能 upsert 字典行/改频次，字典随事件刷新
    if (a.patch && typeof a.patch === 'object' && ('tags' in a.patch || 'venue' in a.patch)) {
      d.emit('server-changed', null)
    }
    else if (a.patch && typeof a.patch === 'object' && 'tagChange' in a.patch) {
      d.emit('paper-tags-changed', {
        paperIds: [
          String(a.id),
        ],
      })
    }
    return r
  },
  delete_paper: async (d, a) => (await deletePapers(d, [
    String(a.id),
  ])) > 0,
  add_paper: (d, a) => addPaper(d, (a.payload ?? {}) as Json),
  fetch_paper_bibtex: (d, a) => fetchBibtex(d.core, String(a.id), d.translatorServer),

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
    return insertAnnotation(d.core.handle, {
      ...payload,
      attachmentId: att.id,
    })
  },
  merge_annotations: (d, a) => {
    if (typeof a.paperId !== 'string' || typeof a.fileName !== 'string'
      || !Array.isArray(a.ids) || !a.ids.every((id: unknown): id is string => typeof id === 'string' && !!id)) {
      throw new Error('合并批注参数无效')
    }
    const att = getAttachmentByItem(d.core.handle, a.paperId, a.fileName)
    if (!att)
      throw new Error('附件不存在，无法合并批注')
    return mergeAnnotations(d.core.handle, att.id, a.ids)
  },
  update_annotation: (d, a) => {
    const r = updateAnnotation(
      d.core.handle,
      String(a.id),
      (a.patch ?? {}) as Json,
    )
    if (!r)
      throw new Error('annotation not found')
    return r
  },
  delete_annotation: (d, a) => deleteAnnotation(d.core.handle, String(a.id)),
  list_annotation_card_layouts: (d, a) => {
    const att = getAttachmentByItem(d.core.handle, String(a.paperId ?? ''), String(a.fileName ?? ''))
    return att?.ext === 'pdf'
      ? listAnnotationCardLayouts(d.core.handle, att.id)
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
    const expected = parseAnnotationCardOrder(a.expected)
    const order = parseAnnotationCardOrder(a.order)
    saveAnnotationCardLayout(d.core.handle, att.id, page, expected, order)
    d.emit('annotation-card-layout-changed', { paperId, fileName })
  },

  /* 标签字典 */
  add_tag: (d, a) => {
    const tag = addTag(
      d.core.handle,
      String(a.name ?? '').trim(),
      a.parentId == null
        ? null
        : String(a.parentId),
    )
    d.emit('tag-dictionary-changed', null)
    return tag
  },
  reorder_tags: (d, a) => {
    reorderTags(
      d.core.handle,
      a.parentId == null
        ? null
        : String(a.parentId),
      (a.ids ?? []) as string[],
    )
    return { ok: true }
  },
  rename_tag: (d, a) => {
    const r = renameTag(d.core.handle, String(a.id), String(a.name ?? ''))
    d.emit('server-changed', null)
    return { merged: r.merged, moved: r.itemIds.length }
  },
  delete_tags: (d, a) => {
    const r = deleteTags(d.core.handle, (a.ids ?? []) as string[])
    d.emit('server-changed', null)
    return { removed: r.removed, affected: r.itemIds.length }
  },
  set_tag_color: (d, a) => {
    // 颜色只影响展示：不改论文内容，不置脏检索；字典变更随 server-changed 广播
    setTagColor(d.core.handle, String(a.id), String(a.color ?? ''))
    d.emit('server-changed', null)
    return { ok: true }
  },

  /* 分组（名义集合） */
  add_group: (d, a) => {
    const name = String(a.name ?? '').trim()
    if (!name)
      throw new Error('分组名不能为空')
    try {
      return insertGroup(d.core.handle, name)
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
      const r = renameGroup(d.core.handle, String(a.id), name)
      if (!r)
        throw new Error('分组不存在')
      return r
    }
    catch (e) {
      rethrowGroupNameConflict(e, name)
    }
  },
  delete_group: (d, a) => deleteGroup(d.core.handle, String(a.id)),
  add_to_group: (d, a) => {
    addToGroup(d.core.handle, String(a.groupId), (a.itemIds ?? []) as string[])
    return { ok: true }
  },
  remove_from_group: (d, a) => {
    removeFromGroup(d.core.handle, String(a.groupId), String(a.itemId))
    return { ok: true }
  },
  reorder_groups: (d, a) => {
    reorderGroups(d.core.handle, (a.ids ?? []) as string[])
    return { ok: true }
  },
}
