/**
 * @description 附件文件类型图标：按扩展名解析 public/assets 的彩色 SVG，未命中回退 lucide File。
 */

import { tabIconSrc } from '@renderer/lib/tabIcon'
import { File } from 'lucide-react'

/**
 * @description 按文件扩展名显示彩色图标，未命中时回退为文件描边图标。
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
  const src = tabIconSrc({ kind: 'file', fileName })
  if (src && typeof src !== 'string') {
    const Icon = src.component
    return <Icon width={size} height={size} className={className} aria-hidden="true" />
  }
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
