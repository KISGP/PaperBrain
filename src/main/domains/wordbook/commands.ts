/**
 * @description wordbook 域命令：词句收藏的增删改查（全局一本，按文本去重）。
 */

import { type Cmd } from '@main/app/backend'
import { exists, insert, list, remove, updateMeaning } from '@main/domains/wordbook/repos'

/**
 * @description 词/短语长度上限，避免误选整段文本入库。
 */
const MAX_TEXT = 200

/**
 * @description 释义长度上限，防止超大释义串直接落库。
 */
const MAX_MEANING = 500

export const commands: Record<string, Cmd> = {
  /* 列出词条（最新在前；硬上限防无界增长撑大首屏载荷） */
  wordbook_list: d => ({
    entries: list(d.core.handle),
  }),

  /* 收藏一条：trim 去重（忽略大小写），已存在返回 exists 供前端提示 */
  wordbook_add: (d, a) => {
    const text = String(a.text ?? '').trim()
    if (!text)
      return { ok: false, error: '内容为空' }
    if (text.length > MAX_TEXT)
      return { ok: false, error: '内容过长' }
    const meaning = String(a.meaning ?? '').trim()
    if (meaning.length > MAX_MEANING)
      return { ok: false, error: '释义过长' }
    const handle = d.core.handle
    if (exists(handle, text))
      return { ok: false, exists: true }
    insert(handle, text, meaning)
    d.emit('wordbook-changed', null)
    return { ok: true }
  },

  /* 更新释义 */
  wordbook_update: (d, a) => {
    const id = String(a.id ?? '')
    if (!id)
      return { ok: false, error: '缺少 id' }
    const meaning = String(a.meaning ?? '').trim()
    if (meaning.length > MAX_MEANING)
      return { ok: false, error: '释义过长' }
    updateMeaning(d.core.handle, id, meaning)
    d.emit('wordbook-changed', null)
    return { ok: true }
  },

  /* 删除一条 */
  wordbook_delete: (d, a) => {
    const id = String(a.id ?? '')
    if (!id)
      return { ok: false, error: '缺少 id' }
    remove(d.core.handle, id)
    d.emit('wordbook-changed', null)
    return { ok: true }
  },
}
