import type React from 'react'
import { buttonVariants } from '@renderer/components/ui/Button'
import { type PdfViewportEngine } from '@renderer/features/pdf/lib/viewportEngine'
import { type PenSettings } from '@renderer/lib/penStroke'
import { type AnnColor } from '@shared/lib/annColors'
import { type AnnotationKind } from '@shared/types'

export const TB = `group-icon ${buttonVariants({ variant: 'ghost', size: 'icon-sm' })}`

export interface PdfToolbarProps {
  /** 按当前界面字号上报悬浮工具栏及上下留白高度。 */
  onInsetChange: (height: number) => void
  sidebarOpen: boolean
  onToggleSidebar: () => void
  pageCount: number
  page: number
  goPage: (n: number) => void
  engine: PdfViewportEngine
  setScale: React.Dispatch<React.SetStateAction<number>>
  onFitWidth: () => void
  onFitHeight: () => void
  fitDisabled: boolean
  annotationsVisible: boolean
  onToggleAnnotations: () => void
  /** 视图形态：vertical=纵向单栏（默认）/ dual=纵向双栏 / horizontal=横向滚动 */
  viewMode: 'vertical' | 'dual' | 'horizontal'
  /** 切到纵向双栏（已处于双栏则切回纵向单栏） */
  onToggleDual: () => void
  /** 切到横向滚动（已处于横向则切回纵向单栏） */
  onToggleHorizontal: () => void
  annMode: AnnotationKind | 'none'
  setAnnMode: React.Dispatch<React.SetStateAction<AnnotationKind | 'none'>>
  /** 会话内记忆色（高亮/下划线共用一份；激活钮图标着色，重启回默认） */
  lastColor: string
  /** 激光笔指读态（会话内记忆，不持久化）：开启后页面区指针归激光笔，滚轮/滚动条照常滚页 */
  laserOn: boolean
  onToggleLaser: () => void
  /** 画笔设置（localStorage 持久化，跟随设备）：色/宽/笔型参数，面板调整即回写 */
  penSettings: PenSettings
  onPenSettingsChange: (patch: Partial<PenSettings>) => void
  /** 标注色板（settings.annotationColors；画笔色板行同源） */
  userColors: AnnColor[]
  /** 公式点击识别生效态（开关偏好 ∧ 版面/公式模型就绪）。 */
  formulaPickEnabled: boolean
  onToggleFormulaPick: () => void
  /** 「添加到聊天」区域入口生效态（开关偏好 ∧ 版面模型就绪；悬停高亮+右键菜单）。 */
  attachHitEnabled: boolean
  onToggleAttachHit: () => void
  /** 图表点击全屏预览生效态（开关偏好 ∧ 版面模型就绪）。 */
  imagePreviewEnabled: boolean
  onToggleImagePreview: () => void
  /** 版面检测模型是否已安装：未装时图表预览与添加到聊天区域入口禁用。 */
  layoutModelReady: boolean
  /** 公式识别模型是否已安装：未装时公式点击识别禁用。 */
  formulaModelReady: boolean
  rightPanelOpen: boolean
  /** 聊天弹在独立窗：开关显示激活态，点击=收回停靠 */
  agentUndocked?: boolean
  onToggleRightPanel: () => void
}
