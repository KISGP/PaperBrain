import { type ReactNode, type SVGProps } from 'react'

/**
 * @description 可接收标准 SVG 属性的 React 图标组件。
 */
export type SvgIconComponent = (props: SVGProps<SVGSVGElement>) => ReactNode

/**
 * @description SVG 组件或静态图片路径。
 */
export type SvgIconSource = string | SvgIconComponent
