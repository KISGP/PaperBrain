import { type SvgIconSource } from '@renderer/lib/svgIcon'

export default function BrandIcon({
  source,
  className,
  alt = '',
  width,
  height,
}: {
  source: SvgIconSource
  className?: string
  alt?: string
  width?: number
  height?: number
}) {
  if (typeof source === 'string') {
    return (
      <img
        src={source}
        alt={alt}
        aria-hidden={!alt}
        draggable={false}
        width={width}
        height={height}
        className={className}
      />
    )
  }
  const Icon = source
  return <Icon aria-hidden={!alt} width={width} height={height} className={className} />
}
