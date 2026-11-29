import type { ChatAttachTarget } from '@shared/types'
// 「添加到聊天」op 语义与投递：生产端（浮条/自定义菜单）归一发 op，主进程按 docKey 判定
// 会话权威窗——undocked 则转发独立窗（本地不再应用），否则生产端就地应用。
// 两宿主（阅读窗本地路径 / 独立窗投影路径）共用 applyChatAttachOp，禁止各自手写 store 写入。
import toast from 'react-hot-toast'
import { logger } from '@/lib/logger'
import { useAgentStore } from '../store'

/**
 * @description 添加到聊天操作：区域截图或选区引文（生产端与路由载体的统一形状）。
 */
export type ChatAttachOp
  = | { type: 'region', target: ChatAttachTarget }
    | { type: 'citation', text: string }

/**
 * @description 把 op 应用到本地 store（权威窗内执行；region 异步裁剪回填，失败 toast+失败态）。
 */
export function applyChatAttachOp(
  docKey: string,
  op: ChatAttachOp,
  ids: { paperId: string, fileName: string },
): void {
  const store = useAgentStore.getState()
  if (!store.panelOpen)
    store.setPanelOpen(true)
  if (op.type === 'citation') {
    store.appendInputCitation(docKey, op.text)
    return
  }
  const t = op.target
  const id = store.pushAttachDraft(docKey, {
    kind: t.kind,
    label: t.label,
    image: null,
    status: 'loading',
  })
  void (async () => {
    try {
      const img = (await window.api.chatAttachImage(
        ids.paperId,
        ids.fileName,
        t.page,
        t.rect,
      ))
      useAgentStore.getState().patchAttachDraft(docKey, id, { status: 'ready', image: img })
    }
    catch (e) {
      toast.error(e instanceof Error
        ? e.message
        : String(e))
      useAgentStore.getState().patchAttachDraft(docKey, id, { status: 'failed' })
    }
  })()
}

/**
 * @description 生产端统一入口：主进程路由（undocked → 独立窗接收）；未路由则本地应用。
 */
export async function emitChatAttach(
  docKey: string,
  op: ChatAttachOp,
  ids: { paperId: string, fileName: string },
): Promise<void> {
  try {
    const r = (await window.api.chatAttachRoute({ docKey, op }))
    if (r.routed)
      return
  }
  catch (e) {
    // 路由查询失败降级本地应用（权益回退，不吞错——日志可见）
    logger().error('chat attach 路由失败（降级本地）', e)
  }
  applyChatAttachOp(docKey, op, ids)
}
