/** @description `pbimg://` 资源地址的构造与解析：图表结果与论文 `.assets` 粘贴图片共用一套编解码。 */

import { type FigureKind, type PbimgResource } from '@shared/types'

/**
 * @description 构造粘贴图片地址。
 * @param paperId 论文 id。
 * @param fileName 图片在附件目录中的相对路径。
 * @returns `pbimg://attachment/?paper=&file=` 地址。
 */
export function pastedImageUrl(paperId: string, fileName: string): string {
  return `pbimg://attachment/?${new URLSearchParams({ paper: paperId, file: fileName })}`
}

/**
 * @description 构造图表图片地址。
 * @param kind 图表种类。
 * @param attachmentId 图表来源附件 id。
 * @param file 结果文件名。
 * @param query 额外查询参数（`paper` / `v` / `thumb` 等），空值会被丢弃。
 * @returns `pbimg://figure|table/<attachmentId>/<file>` 地址。
 */
export function figureResourceUrl(
  kind: FigureKind,
  attachmentId: string,
  file: string,
  query: Record<string, string | undefined> = {},
): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined)
      params.set(key, value)
  }
  return `pbimg://${kind}/${encodeURIComponent(attachmentId)}/${encodeURIComponent(file)}?${params}`
}

/**
 * @description 解析 `pbimg://` 资源地址。
 * @param value 资源地址。
 * @returns 粘贴图片或图表资源；协议、主机或必要参数不符时返回 null。
 */
export function parsePbimgUrl(value: string): PbimgResource | null {
  let url: URL
  try {
    url = new URL(value)
  }
  catch {
    return null
  }
  if (url.protocol !== 'pbimg:')
    return null
  const paperId = url.searchParams.get('paper')
  if (!paperId)
    return null

  if (url.hostname === 'attachment') {
    const file = url.searchParams.get('file')
    return file
      ? { kind: 'attachment', paperId, file }
      : null
  }
  if (url.hostname !== 'figure' && url.hostname !== 'table')
    return null
  const parts = url.pathname.split('/').filter(Boolean).map(part => decodeURIComponent(part))
  if (parts.length !== 2)
    return null
  return {
    kind: url.hostname,
    paperId,
    attachmentId: parts[0],
    file: parts[1],
    thumb: url.searchParams.get('thumb') === '1',
  }
}
