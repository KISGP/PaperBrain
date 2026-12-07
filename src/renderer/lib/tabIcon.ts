/**
 * @description 页签图标资源解析单点：标签条页签（TabIcon/FileIcon）与拖拽浮层 pill 共用。
 * 扩展名映射 public/assets 的彩色 SVG（vscode-icons 配色，fill 硬编码）；
 * 未命中映射返回 null，调用方回退描边文件图标。
 */

import type { ExternalTabIcon, ReaderTabIcon } from '@shared/readerTabs'
import { EXTERNAL_TAB_ICON } from '@shared/readerTabs'

/**
 * @description 扩展名到彩色 SVG 的映射（public/assets，自带类型色）。
 */
export const EXT_FILE_ICON: Record<string, string> = {
  'pdf': './assets/pdf.svg',
  'md': './assets/markdown.svg',
  'markdown': './assets/markdown.svg',
  'excalidraw': './assets/excalidraw.svg',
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
  [EXTERNAL_TAB_ICON.feishu]: './assets/feishu.svg',
  [EXTERNAL_TAB_ICON.tencent]: './assets/tencent.svg',
} satisfies Record<ExternalTabIcon, string>

/**
 * @description 解析页签图标的图片资源路径。
 * @param icon 页签图标来源。
 * @returns 图片路径；扩展名未命中映射时为 null（调用方回退描边图标）。
 */
export function tabIconSrc(icon: ReaderTabIcon): string | null {
  if (icon.kind === 'external')
    return EXTERNAL_TAB_ICON_SRC[icon.id]
  const ext = icon.fileName.slice(icon.fileName.lastIndexOf('.') + 1).toLowerCase()
  return EXT_FILE_ICON[ext] ?? null
}
