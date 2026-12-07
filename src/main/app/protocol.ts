/**
 * @description pbimg:// 协议：渲染层 <img src="pbimg://..."> 直读图表文件，避免整图经 IPC 拷贝。
 */

import { pathToFileURL } from 'node:url'
import { type Deps } from '@main/app/backend'
import { resolveFigureFilePath } from '@main/domains/extract'
import { isConflictResolutionBlocked } from '@main/domains/sync'
import { net, protocol } from 'electron'
import log from 'electron-log/main'

const rootLog = log.scope('pbimg')

/**
 * @description 绑定 pbimg:// 处理器（依赖后端装配，须在 app ready 后调用）。
 */
export function installPbimgProtocol(getDeps: () => Deps | null): void {
  // URL 形如 pbimg://figure/<attachmentId>/<file>?paper=<id>&kind=<kind>[&thumb=1]
  // 路径解析与越界校验交给 resolveFigureFilePath
  protocol.handle('pbimg', async (request) => {
    try {
      const u = new URL(request.url)
      const kind = u.hostname
      const segs = u.pathname.split('/').filter(Boolean).map(s => decodeURIComponent(s))
      const attachmentId = segs[0] ?? ''
      const file = segs.slice(1).join('/')
      const paperId = u.searchParams.get('paper') ?? ''
      const thumb = u.searchParams.get('thumb') === '1'
      const deps = getDeps()
      if (!deps)
        return new Response('backend not ready', { status: 503 })
      if (isConflictResolutionBlocked(deps.core))
        return new Response('sync conflict recovery pending', { status: 503 })
      const p = resolveFigureFilePath(deps.core, deps.files, paperId, attachmentId, kind, file, thumb)
      const res = await net.fetch(pathToFileURL(p).toString())
      return new Response(res.body, {
        status: 200,
        headers: { 'content-type': 'image/png', 'cache-control': 'no-cache' },
      })
    }
    catch (err) {
      rootLog.warn(`pbimg 读取失败: ${err instanceof Error
        ? err.message
        : String(err)}`)
      return new Response('not found', { status: 404 })
    }
  })
}
