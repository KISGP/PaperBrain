/**
 * @description 页签图标资源解析单点：标签条页签（TabIcon/FileIcon）与拖拽浮层 pill 共用。
 * 扩展名映射 public/assets 的 SVG 或专用组件；未命中映射返回 null，调用方回退描边文件图标。
 */

import { type SvgIconComponent } from '@renderer/lib/svgIcon'
import { JSON_CANVAS_EXT } from '@shared/lib/attachmentKinds'
import { EXTERNAL_TAB_ICON, type ExternalTabIcon, type ReaderTabIcon } from '@shared/readerTabs'
import ByteDance from '@thesvg/react/bytedance'
import Excalidraw from '@thesvg/react/excalidraw'
import Tencent from '@thesvg/react/tencent'
import { Workflow } from 'lucide-react'

type TabIconSource = string | { component: SvgIconComponent }

/**
 * @description 扩展名到图标资源的映射。
 */
export const EXT_FILE_ICON: Record<string, TabIconSource> = {
  'pdf': './assets/pdf.svg',
  'md': './assets/markdown.svg',
  'markdown': './assets/markdown.svg',
  'excalidraw': { component: Excalidraw },
  [JSON_CANVAS_EXT]: { component: Workflow },
  'tex': './assets/tex.svg',
  'aux': './assets/tex.svg',
  'sty': './assets/tex.svg',
  'cls': './assets/tex.svg',
  'bib': './assets/bibliography.svg',
  'bbl': './assets/bibliography.svg',
  'blg': './assets/bibliography.svg',
  'bst': './assets/bibtex-style.svg',
  'png': './assets/image.svg',
  'jpg': './assets/image.svg',
  'jpeg': './assets/image.svg',
  'gif': './assets/image.svg',
  'webp': './assets/image.svg',
  'bmp': './assets/image.svg',
  'svg': './assets/image.svg',
  'avif': './assets/image.svg',
  'doc': './assets/word.svg',
  'docx': './assets/word.svg',
  'xls': './assets/table.svg',
  'xlsx': './assets/table.svg',
  'csv': './assets/table.svg',
  'ppt': './assets/powerpoint.svg',
  'pptx': './assets/powerpoint.svg',
  'zip': './assets/zip.svg',
  'rar': './assets/zip.svg',
  '7z': './assets/zip.svg',
  'tar': './assets/zip.svg',
  'gz': './assets/zip.svg',
}

/**
 * @description 外部页签图标的渲染资源。
 */
export const EXTERNAL_TAB_ICON_SRC = {
  [EXTERNAL_TAB_ICON.feishu]: { component: ByteDance },
  [EXTERNAL_TAB_ICON.tencent]: { component: Tencent },
} satisfies Record<ExternalTabIcon, TabIconSource>

/**
 * @description 解析页签图标的图片资源或组件。
 * @param icon 页签图标来源。
 * @returns 图片路径或图标组件；扩展名未命中映射时为 null（调用方回退描边图标）。
 */
export function tabIconSrc(icon: ReaderTabIcon): TabIconSource | null {
  if (icon.kind === 'external')
    return EXTERNAL_TAB_ICON_SRC[icon.id]
  const ext = icon.fileName.slice(icon.fileName.lastIndexOf('.') + 1).toLowerCase()
  return EXT_FILE_ICON[ext] ?? null
}
