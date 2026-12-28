import { AlignCenterVertical, AlignEndVertical, AlignStartVertical, ArrowLeft, ArrowLeftRight, ArrowRight, CornerDownRight, Grid3X3, Grip, Minus, MoveRight, Spline, Square, SquareDashed, SquareSlash } from 'lucide-react'

export const EDGE_ARROW_OPTIONS = [
  { value: 'none', label: '无箭头', mark: <Minus size={14} /> },
  { value: 'to', label: '指向终点', mark: <ArrowRight size={14} /> },
  { value: 'from', label: '指向起点', mark: <ArrowLeft size={14} /> },
  { value: 'both', label: '双向箭头', mark: <ArrowLeftRight size={14} /> },
] as const
export const BORDER_STYLE_OPTIONS = [
  { value: 'none', label: '无边框', mark: <SquareSlash size={14} /> },
  { value: 'solid', label: '实线边框', mark: <Square size={14} /> },
  { value: 'dashed', label: '虚线边框', mark: <SquareDashed size={14} /> },
] as const
export const CANVAS_BACKGROUND_OPTIONS = [
  { value: 'dots', label: '点阵', mark: <Grip size={14} /> },
  { value: 'grid', label: '方格', mark: <Grid3X3 size={14} /> },
  { value: 'none', label: '无背景', mark: <SquareSlash size={14} /> },
] as const
export const CANVAS_LINE_OPTIONS = [
  { value: 'curve', label: '曲线', mark: <Spline size={14} /> },
  { value: 'straight', label: '直线', mark: <MoveRight size={14} /> },
  { value: 'orthogonal', label: '直角折线', mark: <CornerDownRight size={14} /> },
] as const
export const CARD_ALIGNMENT_OPTIONS = [
  { value: 'left', label: '左对齐', mark: <AlignStartVertical size={14} /> },
  { value: 'center', label: '居中对齐', mark: <AlignCenterVertical size={14} /> },
  { value: 'right', label: '右对齐', mark: <AlignEndVertical size={14} /> },
] as const
