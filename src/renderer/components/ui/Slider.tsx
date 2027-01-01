import { cn } from '@renderer/lib/cn'
import { Slider as skin } from '@renderer/themes/parts/components'
import { useUiStyle } from '@renderer/themes/runtime'
import { RangeSlider as GlassSlider } from '@renderer/vendor/liquid-glass/controls/RangeSlider'
import { Slider as SliderPrimitive } from 'radix-ui'

interface SliderProps {
  /** 当前值（受控） */
  value: number
  /** 最小值 */
  min: number
  /** 最大值 */
  max: number
  /** 步长（默认 1） */
  step?: number
  /** 值变化回调（单值滑杆） */
  onChange: (value: number) => void
  /** 无可见文字时靠 aria-label 描述用途 */
  label: string
}

/**
 * @description 单值滑杆：Radix Slider 封装，轨道+已选段+拇指，键盘/拖拽均可调。
 */
export default function Slider({ value, min, max, step = 1, onChange, label }: SliderProps) {
  if (useUiStyle() === 'glass')
    return <GlassSlider value={value} min={min} max={max} step={step} label={label} onChange={onChange} />

  return (
    <SliderPrimitive.Root
      className="relative flex h-5 w-full touch-none items-center select-none"
      value={[value]}
      min={min}
      max={max}
      step={step}
      aria-label={label}
      onValueChange={(v) => {
        if (v[0] !== undefined)
          onChange(v[0])
      }}
    >
      <SliderPrimitive.Track className={cn('relative h-1 w-full grow overflow-hidden', skin.SliderPrimitiveTrack)}>
        <SliderPrimitive.Range className={cn('absolute h-full', skin.SliderPrimitiveRange)} />
      </SliderPrimitive.Track>
      <SliderPrimitive.Thumb
        className={cn(
          'block cursor-pointer',
          skin.SliderPrimitiveThumb,
          skin.SliderPrimitiveThumb2,
        )}
      />
    </SliderPrimitive.Root>
  )
}
