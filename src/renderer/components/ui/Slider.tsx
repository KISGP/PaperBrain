import { cn } from '@renderer/lib/cn'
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
      <SliderPrimitive.Track className="relative h-1 w-full grow overflow-hidden rounded-full bg-chipborder">
        <SliderPrimitive.Range className="absolute h-full rounded-full bg-primary" />
      </SliderPrimitive.Track>
      <SliderPrimitive.Thumb
        className={cn(
          'block size-4 cursor-pointer rounded-full border border-chipborder bg-panel shadow-pb',
          'transition-colors outline-none hover:border-primary focus-visible:ring-2 focus-visible:ring-primary/40',
        )}
      />
    </SliderPrimitive.Root>
  )
}
