/**
 * @description 图表标题与 pbimg:// 地址构造（缩略格/图集预览共用）。
 */

import type { FigureItem } from '@shared/types'

/* 图表标题：标签 + 题注首行（缩略图/预览共用） */
function figureLabel(f: FigureItem): string {
  return (f.kind === 'figure'
    ? 'Figure '
    : 'Table ') + f.num
}
/**
 * @description 图表展示题注：caption 首行优先，缺失回落「Figure/Table N」标签。
 */
export function figureCaption(f: FigureItem): string {
  return (f.caption || '').split('\n')[0] || figureLabel(f)
}

/* 图表图片地址：pbimg:// 协议直读（浏览器自己取文件，不走 IPC 拷贝）。
   thumb=true 读同目录 <file>.thumb.png 缩略图；false 读原图（图集预览用）。
   v=<行 id>：重提取会重建结果行（新 id），用作缓存击穿键——否则同名文件复用
   Chromium 图片缓存，缩略图不更新。 */
export function figureImageUrl(f: FigureItem, thumb: boolean): string {
  const path
    = `pbimg://${f.kind}/`
      + `${encodeURIComponent(f.attachmentId)}/${encodeURIComponent(f.file)}`
  const q = new URLSearchParams({ paper: f.paperId, kind: f.kind, v: f.id })
  if (thumb)
    q.set('thumb', '1')
  return `${path}?${q.toString()}`
}
