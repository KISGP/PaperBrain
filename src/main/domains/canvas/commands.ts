/**
 * @description canvas 域 IPC 命令：渲染应答回填（canvas-render-request 的 callId → 截图等待结算）。
 */

import { type Cmd } from '@main/app/backend'

/**
 * @description canvas 域命令表（ipc.ts domainHandlers 合并；canvas 服务实例在 Deps 上）。
 */
export const commands: Record<string, Cmd> = {
  canvas_render_resolve: (d, a) => {
    d.canvas.resolveRender(String(a.callId ?? ''), {
      ok: Boolean(a.ok),
      image: a.image as { data: string, mimeType: string } | undefined,
      reason: a.reason
        ? String(a.reason)
        : undefined,
    })
    return null
  },
}
