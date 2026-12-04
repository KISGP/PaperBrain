import toast from 'react-hot-toast'

/**
 * @description wordbook_add 的渲染层反馈单点：成功/已在库/错误三种出口统一 toast。
 * @param text 词条原文。
 * @param meaning 释义。
 * @returns 新增成功为 true（已在库与错误返回 false）。
 */
export async function addWordbookEntry(text: string, meaning: string): Promise<boolean> {
  try {
    const res = await window.api.wordbookAdd(text, meaning)
    if (res.ok) {
      toast.success('已加入词句收藏')
      return true
    }
    if (res.exists)
      toast('已在词句收藏中')
    else if (res.error)
      toast.error(res.error)
    return false
  }
  catch (e) {
    toast.error(String((e as Error)?.message || e))
    return false
  }
}
