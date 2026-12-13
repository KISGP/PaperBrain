/**
 * @description pbimg:// 协议：渲染层 <img src="pbimg://..."> 直读图表与粘贴图片文件，避免整图经 IPC 拷贝。
 */

import { pathToFileURL } from 'node:url'
import { type Deps } from '@main/app/backend'
import { resolvePastedImage } from '@main/domains/attachments'
import { resolveFigureFilePath } from '@main/domains/extract'
import { isConflictResolutionBlocked } from '@main/domains/sync'
import { parsePbimgUrl } from '@shared/lib/pbimg'
import { net, protocol } from 'electron'
import log from 'electron-log/main'

const rootLog = log.scope('pbimg')

/**
 * @description 绑定 pbimg:// 处理器（依赖后端装配，须在 app ready 后调用）。
 */
export function installPbimgProtocol(getDeps: () => Deps | null): void {
  // 图表使用 pbimg://figure|table/<attachmentId>/<file>；粘贴图片使用 paper 与 file 查询参数。
  protocol.handle('pbimg', async (request) => {
    try {
      const deps = getDeps()
      if (!deps)
        return new Response('backend not ready', { status: 503 })
      if (isConflictResolutionBlocked(deps.core))
        return new Response('sync conflict recovery pending', { status: 503 })
      const resource = parsePbimgUrl(request.url)
      if (!resource)
        return new Response('not found', { status: 404 })
      if (resource.kind === 'attachment') {
        const image = resolvePastedImage(deps.core, resource.paperId, resource.file)
        const res = await net.fetch(pathToFileURL(image.path).toString())
        return new Response(res.body, {
          status: 200,
          headers: { 'content-type': image.mimeType, 'cache-control': 'no-cache' },
        })
      }
      const p = resolveFigureFilePath(deps.core, deps.files, resource.paperId, resource.attachmentId, resource.kind, resource.file, resource.thumb)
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
