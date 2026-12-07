/**
 * @description 全屏编辑草稿域级单点:草稿脱离批注卡生命周期,宿主卡被页面虚拟化卸载后重开编辑不丢稿。
 */

const drafts = new Map<string, string>()

/**
 * @description 读取批注的全屏编辑草稿。
 * @param id 批注 id。
 * @returns 草稿文本;无草稿时为 undefined。
 */
export function commentDraftOf(id: string): string | undefined {
  return drafts.get(id)
}

/**
 * @description 写入批注的全屏编辑草稿。
 * @param id 批注 id。
 * @param value 草稿文本。
 */
export function setCommentDraft(id: string, value: string): void {
  drafts.set(id, value)
}

/**
 * @description 清除批注的全屏编辑草稿(提交后调用)。
 * @param id 批注 id。
 */
export function clearCommentDraft(id: string): void {
  drafts.delete(id)
}
