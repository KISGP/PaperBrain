import { Button } from '@renderer/components/ui/Button'
import { cn } from '@renderer/lib/cn'
import { PEN_REF_PAGE_WIDTH, penOptionsOf, penWidthFromSlider, penWidthToSlider, strokeD } from '@renderer/lib/penStroke'
import { X } from 'lucide-react'
import { useMemo } from 'react'
import { PenSlider } from './PenSlider'
import { type PdfToolbarProps } from './toolbar'

/**
 * @description 面板预览样笔点列（224×48 正弦曲线，像素坐标，模块级固定）。
 */
const PEN_PREVIEW_PTS: number[][] = (() => {
  const pts: number[][] = []
  const n = 64
  for (let i = 0; i <= n; i++) {
    const t = i / n
    pts.push([10 + t * 204, 24 + Math.sin(t * Math.PI * 2) * 12 + Math.sin(t * 9) * 1.2, 0.5])
  }
  return pts
})()
export function PenMenu({ penSettings, onPenSettingsChange, userColors, close }: Pick<PdfToolbarProps, 'penSettings' | 'onPenSettingsChange' | 'userColors'> & { close: () => void }) {
  /** 面板预览样笔：按当前设置真实重放（预览恒为速度模拟形态；落笔时按设备自动推导压感来源） */
  const penPreviewD = useMemo(
    () =>
      strokeD(
        PEN_PREVIEW_PTS,
        penSettings.width * PEN_REF_PAGE_WIDTH,
        penOptionsOf(penSettings, true),
        true,
      ),
    [penSettings],
  )
  return (
    <>
      <div className="flex flex-wrap items-center gap-1 px-1 pb-1.5">
        {userColors.map(c => (
          <Button
            key={c.c}
            type="button"
            variant="ghost"
            size="icon"
            aria-label={`画笔颜色 ${c.desc || c.c}`}
            title={c.desc
              ? `${c.c} · ${c.desc}`
              : c.c}
            className="size-5 rounded-full transition-transform duration-100 hover:scale-110 active:scale-95"
            onClick={() => onPenSettingsChange({ color: c.c })}
          >
            <span
              className={cn(
                'size-5 rounded-full',
                penSettings.color.toLowerCase() === c.c.toLowerCase()
                  ? 'ring-[1.5px] ring-text'
                  : 'ring-1 ring-black/10',
              )}
              style={{ background: c.c }}
            />
          </Button>
        ))}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="ml-auto size-5"
          aria-label="关闭画笔设置"
          title="关闭画笔设置"
          onClick={close}
        >
          <X size={14} />
        </Button>
      </div>
      {/* 实时样笔预览：色/宽/笔型参数任何改动立即按真实参数重画（笔宽按 800px 基准页宽 1:1 展示） */}
      <div aria-hidden="true" className="mb-1.5 overflow-hidden rounded-md border border-hairline bg-panel-soft">
        <svg width="100%" height="48" viewBox="0 0 224 48" preserveAspectRatio="none">
          <path d={penPreviewD} fill={penSettings.color} />
        </svg>
      </div>
      <PenSlider
        label="粗细"
        value={penWidthToSlider(penSettings.width)}
        onChange={v => onPenSettingsChange({
          width: penWidthFromSlider(v),
        })}
      />
      <PenSlider
        label="压感"
        value={penSettings.thinning}
        onChange={v => onPenSettingsChange({ thinning: v })}
      />
      <PenSlider
        label="平滑"
        value={penSettings.smoothing}
        onChange={v => onPenSettingsChange({ smoothing: v })}
      />
      <PenSlider
        label="跟手"
        value={penSettings.streamline}
        onChange={v => onPenSettingsChange({ streamline: v })}
      />
      <PenSlider
        label="收尖"
        value={penSettings.taper}
        onChange={v => onPenSettingsChange({ taper: v })}
      />
    </>
  )
}
