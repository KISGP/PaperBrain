/**
 * @description 论文入库编排：条目落库后补附件提取任务，后台尽力抓取 BibTeX，venue 入库时广播字典变更。
 */

import type { FigureDeps } from '@main/domains/extract'
import type { TranslatorServerService } from '@main/domains/zotero'
import type { Core, Emitter } from '@main/infra/core'
import type { Json } from '@main/infra/db/client'
import { onAttachmentsChanged } from '@main/domains/extract'
import { fetchBibtex, addPaper as papersAddPaper } from '@main/domains/papers'

/**
 * @description 论文入库编排依赖。
 */
export interface AddPaperDeps {
  core: Core
  emit: Emitter
  figDeps: FigureDeps
  translatorServer: TranslatorServerService
}

/**
 * @description 写入论文条目，并为新条目补齐附件提取任务。
 * @param deps 编排依赖。
 * @param payload 入库字段载荷。
 * @returns 入库服务结果，形状与条目入库服务一致。
 * @remarks BibTeX 前台不等待，抓取失败静默；载荷带非空 venue 时入库可能 upsert 字典行，因此广播字典变更。
 */
export function addPaper(deps: AddPaperDeps, payload: Json): Json {
  const result = papersAddPaper(deps.core, payload)
  const id = ((result as { paper?: { id?: string } }).paper?.id ?? '')
  if (id) {
    onAttachmentsChanged(deps.figDeps, id)
    // 入库后台尽力抓取 BibTeX 落库（失败静默，打开详情「引用」区时再补抓）
    void fetchBibtex(deps.core, id, deps.translatorServer).catch(() => {})
  }
  // 入库带非空 venue 时 ensureVenue 可能 upsert 字典行，字典随事件刷新
  if (id && typeof payload.venue === 'string' && payload.venue.trim())
    deps.emit('server-changed', null)
  return result
}
