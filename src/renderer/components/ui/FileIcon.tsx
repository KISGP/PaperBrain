// 附件文件类型图标：扩展名映射 public/assets 的彩色 SVG（vscode-icons 配色，fill 硬编码），未命中回退 lucide File。
import { File } from 'lucide-react'

/**
 * @description 扩展名到彩色 SVG 的映射（public/assets，自带类型色）。
 */
const EXT_FILE_ICON: Record<string, string> = {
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
 * @description 文件类型图标：按文件名扩展名显示 public/assets 彩色 SVG，未命中回退 lucide File 描边图标。
 * @param fileName 文件名（取末段扩展名查表）。
 * @param size 图标边长 px（SVG 与回退描边图标同尺寸）。
 * @param className 追加类名；文字色类仅作用于回退描边图标，SVG 自带色不受影响。
 */
export default function FileIcon({
  fileName,
  size = 14,
  className,
}: {
  fileName: string
  size?: number
  className?: string
}) {
  const ext = fileName.slice(fileName.lastIndexOf('.') + 1).toLowerCase()
  const src = EXT_FILE_ICON[ext]
  return src
    ? (
        <img
          src={src}
          alt=""
          aria-hidden
          draggable={false}
          width={size}
          height={size}
          className={className}
        />
      )
    : (
        <File size={size} className={className} />
      )
}
