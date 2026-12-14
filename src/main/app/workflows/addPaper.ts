/**
 * @description 论文入库编排：后台抓取 BibTeX，每批广播一次论文变更。
 */

import { addPapers, fetchBibtex, addPaper as papersAddPaper } from '@main/domains/papers'
import { type TranslatorServerService } from '@main/domains/zotero'
import { type Core, type Emitter } from '@main/infra/core'
import { type Json } from '@main/infra/db/client'
import { type BulkAddResult } from '@shared/types'
import log from 'electron-log/main'

/**
 * @description 论文入库编排依赖。
 */
export interface AddPaperDeps {
  core: Core
  emit: Emitter
  translatorServer: TranslatorServerService
}

/**
 * @description 写入论文题录，附件提取由挂载工作流触发。
 * @param deps 编排依赖。
 * @param payload 入库字段载荷。
 * @returns 入库服务结果，形状与条目入库服务一致。
 */
export function addPaper(deps: AddPaperDeps, payload: Json): Json {
  const result = papersAddPaper(deps.core, payload)
  const paper = result.paper as { id: string } | undefined
  if (paper)
    afterInsert(deps, [paper.id], Boolean(payload.venue))
  return result
}

/**
 * @description 批量提交题录，重复和失败的行不触发后台任务。
 */
export function bulkAdd(deps: AddPaperDeps, payloads: Json[]): BulkAddResult[] {
  const results = addPapers(deps.core, payloads)
  const added: string[] = []
  let venueChanged = false
  results.forEach((row, index) => {
    if (row.status === 'added') {
      added.push(row.paperId)
      venueChanged ||= Boolean(payloads[index].venue)
    }
  })
  if (added.length)
    afterInsert(deps, added, venueChanged)
  return results
}

/**
 * @description 提交后统一通知各窗口，补抓失败不影响入库结果。
 */
function afterInsert(deps: AddPaperDeps, added: string[], venueChanged: boolean): void {
  deps.emit('papers-changed', { added, deleted: [], venueChanged })
  // 同批最多四个请求，避免大队列同时占满转换服务。
  const pending = added.values()
  const worker = async (): Promise<void> => {
    for (const id of pending) {
      try {
        await fetchBibtex(deps.core, id, deps.translatorServer)
      }
      catch (error) {
        log.scope('papers').warn(`入库后引用获取失败: paper=${id}`, error)
      }
    }
  }
  for (let i = 0; i < Math.min(4, added.length); i++)
    void worker()
}
