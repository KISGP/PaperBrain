/**
 * @description docKey 单点：论文文档与全局聊天会话的复合键工厂、判定与 doc URL 参数反解。
 * 主进程（阅读标签/聊天窗/agent 会话）与 renderer（聊天窗/批注面板/批注与大纲缓存）共同消费；
 * 键格式只允许从这里构造，消费侧只作全等或前缀比较，反解仅 doc URL 参数入口一处。
 * 论文文档的 docKey：`paperId::fileName`（阅读标签身份、聊天会话绑定、批注与大纲缓存的文档键）。
 * @param paperId 论文 id。
 * @param fileName 附件相对路径。
 */

export function paperDocKey(paperId: string, fileName: string): string {
  return `${paperId}::${fileName}`
}

/**
 * @description 全局聊天会话的 docKey：`chat::<chatId>`，键空间与论文文档隔离。
 * @param chatId 聊天会话 id。
 */
export function chatDocKey(chatId: string): string {
  return `chat::${chatId}`
}

/**
 * @description 判断 docKey 是否落在全局聊天会话键空间。
 */
export function isChatDocKey(key: string): boolean {
  return key.startsWith('chat::')
}

/**
 * @description doc URL 查询串反解（参数值 = 论文 docKey，与 loadEntry 的 doc 参数同源）。
 * @param search URL 查询串（window.location.search 或同形字符串）。
 * @returns paperId 与 fileName；无 doc 参数或无 `::` 分隔时均为空串。
 */
export function docInfoOf(search: string): { paperId: string, fileName: string } {
  const doc = new URLSearchParams(search).get('doc') ?? ''
  const i = doc.indexOf('::')
  return i > 0
    ? {
        paperId: doc.slice(0, i),
        fileName: doc.slice(i + 2),
      }
    : { paperId: '', fileName: '' }
}
