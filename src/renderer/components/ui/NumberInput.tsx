import { Button } from '@renderer/components/ui/Button'
import { Input } from '@renderer/components/ui/Input'
import { cn } from '@renderer/lib/cn'
import { NumberInput as skin } from '@renderer/themes/parts/components'
import { Minus, Plus } from 'lucide-react'
import * as React from 'react'

/**
 * @description 通用数字输入控件属性。
 */
type NumberInputProps = Omit<
  React.ComponentProps<'input'>,
  'type' | 'className' | 'step' | 'size'
> & {
  step?: number
  className?: string
  fieldClassName?: string
}

export function NumberInput({
  className,
  fieldClassName,
  min,
  max,
  step,
  disabled,
  value,
  defaultValue,
  onChange,
  ref: forwardedRef,
  ...inputProps
}: NumberInputProps) {
  const inputRef = React.useRef<HTMLInputElement>(null)
  const setInputRef = React.useCallback(
    (input: HTMLInputElement | null) => {
      inputRef.current = input
      if (typeof forwardedRef === 'function')
        forwardedRef(input)
      else if (forwardedRef)
        forwardedRef.current = input
    },
    [forwardedRef],
  )
  const [uncontrolledValue, setUncontrolledValue] = React.useState(() =>
    typeof defaultValue === 'string' || typeof defaultValue === 'number'
      ? String(defaultValue)
      : '',
  )
  const currentValue = value === undefined
    ? uncontrolledValue
    : value
  const currentNumber
    = currentValue === ''
      || (typeof currentValue !== 'string' && typeof currentValue !== 'number')
      ? Number.NaN
      : Number(currentValue)
  const minimum
    = min === undefined || min === '' || !Number.isFinite(Number(min))
      ? undefined
      : Number(min)
  const maximum
    = max === undefined || max === '' || !Number.isFinite(Number(max))
      ? undefined
      : Number(max)
  const atMinimum
    = minimum !== undefined
      && Number.isFinite(currentNumber)
      && currentNumber <= minimum
  const atMaximum
    = maximum !== undefined
      && Number.isFinite(currentNumber)
      && currentNumber >= maximum

  const handleChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    setUncontrolledValue(event.currentTarget.value)
    onChange?.(event)
  }

  const stepBy = (direction: -1 | 1) => {
    const input = inputRef.current
    if (!input)
      return

    if (direction < 0)
      input.stepDown()
    else input.stepUp()

    const steppedValue = input.value === ''
      ? Number.NaN
      : Number(input.value)
    const boundedValue = Number.isFinite(steppedValue)
      ? Math.min(
          maximum ?? Number.POSITIVE_INFINITY,
          Math.max(minimum ?? Number.NEGATIVE_INFINITY, steppedValue),
        )
      : steppedValue
    if (Number.isFinite(boundedValue) && boundedValue !== steppedValue) {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )?.set?.call(input, String(boundedValue))
    }

    input.dispatchEvent(new Event('input', { bubbles: true }))
  }

  return (
    <div className={cn('relative w-full min-w-0', className)}>
      <Input
        {...inputProps}
        ref={setInputRef}
        type="number"
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        value={value}
        defaultValue={defaultValue}
        onChange={handleChange}
        className={cn(
          fieldClassName,
          'appearance-none [&::-webkit-inner-spin-button]:[-webkit-appearance:none] [&::-webkit-outer-spin-button]:[-webkit-appearance:none]',
          skin.Input,
        )}
      />
      <div className={cn('absolute inset-y-0 right-1 flex items-center', skin.container)}>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="减小数值"
          disabled={disabled || atMinimum}
          onClick={() => stepBy(-1)}
          className={skin.action}
        >
          <Minus aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="增大数值"
          disabled={disabled || atMaximum}
          onClick={() => stepBy(1)}
          className={skin.action}
        >
          <Plus aria-hidden="true" />
        </Button>
      </div>
    </div>
  )
}
