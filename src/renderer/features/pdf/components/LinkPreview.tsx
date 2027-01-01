/**
 * @description PDF 链接 hover 气泡：内链 = 目标区域位图（原排版光栅 PNG + 红色指示线标记条目行）+「跳转」；外链 = 完整 URL +「打开」。
 * 白底圆角细边框轻阴影（与批注卡同族）；可停留；淡入动画受界面动效设置控制；定位/翻转由 PageView 计算。
 */

import { Button } from '@renderer/components/ui/Button'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import { pdfBitmapStyle, pdfSurfaceColor, usePdfTheme } from '@renderer/features/pdf/lib/pdfTheme'
import { cn } from '@renderer/lib/cn'
import { LinkPreview as skin } from '@renderer/themes/parts/pdf'
import Surface from '@renderer/themes/Surface'
import { ArrowUpRight } from 'lucide-react'

export default function LinkPreview({
  kind,
  page,
  num,
  lines,
  imgUrl,
  markerRatio,
  status,
  onJump,
  onOpen,
  onEnter,
  onLeave,
}: {
  kind: 'url' | 'dest' | 'status'
  /** 内链目标页码（头行显示） */
  page?: number
  // 正文引用编号。
  num?: string
  /** 文本模式内容（外链 = [URL]）；位图模式下为空数组 */
  lines: string[]
  /** 位图模式：目标区域 PNG 的 blob URL（内链） */
  imgUrl?: string
  /** 位图模式：指示线纵向比例（0..1，标记引用条目所在行） */
  markerRatio?: number
  // 位图回退原因。
  status?: string
  onJump?: () => void
  onOpen?: () => void
  onEnter: () => void
  onLeave: () => void
}) {
  // PDF 页面主题：气泡位图与页面同配方（multiply/invert），面板框架仍跟随窗口主题
  const pdfTheme = usePdfTheme()
  const lineOccurrences = new Map<string, number>()
  return (
    <div
      className={cn('bubble-in overflow-hidden', skin.container)}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
    >
      <Surface variant="popover" />
      <div className={cn('flex items-center justify-between', skin.divBorderB)}>
        <span className={cn('min-w-0 flex-1', skin.hint)}>
          {kind === 'dest'
            ? page != null
              ? `第 ${page} 页 · 引用目标`
              : num
                ? `引用 [${num}]`
                : '引用目标'
            : kind === 'url'
              ? '外部链接'
              : num
                ? `引用 [${num}] 状态`
                : '引用预览状态'}
        </span>
        {kind === 'dest' && page != null
          ? (
              <Button
                variant="ghost"
                type="button"
                className={cn('flex flex-none cursor-pointer items-center', skin.ButtonBorder0)}
                onMouseDown={e => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation()
                  onJump?.()
                }}
              >
                跳转
                <ArrowUpRight size={11} />
              </Button>
            )
          : kind === 'url'
            ? (
                <Button
                  variant="ghost"
                  type="button"
                  className={cn('flex flex-none cursor-pointer items-center', skin.ButtonBorder0)}
                  onMouseDown={e => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation()
                    onOpen?.()
                  }}
                >
                  打开
                  <ArrowUpRight size={11} />
                </Button>
              )
            : null}
      </div>
      {imgUrl
        ? (
            <>
              {status && <div className={skin.divBorderB2}>{status}</div>}
              <div
                className="relative"
                style={{
                  background: pdfSurfaceColor(pdfTheme),
                }}
              >
                <img
                  src={imgUrl}
                  alt=""
                  className="block w-full select-none"
                  style={pdfBitmapStyle(pdfTheme)}
                  draggable={false}
                />
                {markerRatio != null && (
                  <div
                    className={cn('pointer-events-none absolute inset-x-0 h-0.5', skin.divBg)}
                    style={{ top: `${(markerRatio * 100).toFixed(2)}%` }}
                  />
                )}
              </div>
            </>
          )
        : (
            <ScrollPane className={cn('max-h-31 select-text **:data-radix-scroll-area-viewport:max-h-31', skin.container2)}>
              {lines.length
                ? (
                    lines.map((line) => {
                      const occurrence = lineOccurrences.get(line) ?? 0
                      lineOccurrences.set(line, occurrence + 1)
                      return (
                        <div key={JSON.stringify([line, occurrence])} className={cn(kind === 'url' && ['break-all', skin.accent])}>
                          {line || '\u00A0'}
                        </div>
                      )
                    })
                  )
                : (
                    <span className={skin.hint2}>…</span>
                  )}
            </ScrollPane>
          )}
    </div>
  )
}
