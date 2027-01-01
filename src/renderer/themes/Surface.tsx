import { useGlassDevice } from '@renderer/vendor/liquid-glass/device'
import { GlassLayer, type GlassOptics } from '@renderer/vendor/liquid-glass/glass-layer'
import { useUiStyle } from './runtime'

const materials = {
  light: { tint: 0.8, blur: 4 },
  floating: { tint: 0.8, blur: 4 },
  reading: { tint: 0.78, blur: 4 },
}

const surfaces = {
  rail: materials.light,
  toolPanel: materials.light,
  readingPanel: materials.reading,
  toolbar: materials.light,
  menu: materials.floating,
  floating: materials.floating,
  reading: materials.reading,
}

const staticOptics: GlassOptics = {
  refraction: 0.2,
  dispersion: 0,
  light: 0.3,
  rim: 0.65,
  inner: 0.25,
  bevel: 0.28,
  // 宿主统一绘制各层级的外阴影，避免画布裁切或重复投影。
  shadow: 0,
}

type GlassVariant = keyof typeof surfaces

interface SurfaceProps {
  /** 宿主的材质用途。 */
  variant: GlassVariant | 'toast' | 'popover' | 'field' | 'panel' | 'inspector'
}

function Backdrop({ variant }: { variant: GlassVariant }) {
  const device = useGlassDevice()
  return (
    <GlassLayer
      preset={variant}
      disabled={!device}
      material="clear"
      {...surfaces[variant]}
      optics={staticOptics}
      pull={false}
      swell={false}
    />
  )
}

/** 业务宿主直接声明背景用途，经典主题不增加节点。 */
export default function Surface({ variant }: SurfaceProps) {
  if (useUiStyle() !== 'glass')
    return null
  switch (variant) {
    case 'toast':
    case 'popover':
    case 'field':
    case 'panel':
    case 'inspector':
      return <template data-solid-surface={variant} />
    default:
      return <Backdrop variant={variant} />
  }
}
