import { Button } from '@renderer/components/ui/Button'
import { cn } from '@renderer/lib/cn'
import { WindowControls as skin } from '@renderer/themes/parts/app'
import { Copy, Minus, Square, X } from 'lucide-react'
import { useEffect, useState } from 'react'

export default function WindowControls() {
  const [isMax, setIsMax] = useState(false)
  useEffect(() => {
    const un = window.api.onMaximized?.(setIsMax)
    return () => un?.()
  }, [])

  return (
    <div className={cn('flex flex-none items-center', skin.container)}>
      <Button
        variant="ghost"
        type="button"
        aria-label="最小化"
        className={cn('flex h-full w-11 cursor-pointer items-center justify-center', skin.action)}
        onClick={() => window.api.winMinimize()}
      >
        <Minus size={16} />
      </Button>
      <Button
        variant="ghost"
        type="button"
        aria-label={isMax ? '还原' : '最大化'}
        className={cn('flex h-full w-11 cursor-pointer items-center justify-center', skin.action)}
        onClick={() => window.api.winMaximize()}
      >
        {isMax
          ? <Copy size={16} />
          : <Square size={16} />}
      </Button>
      <Button
        variant="ghost"
        type="button"
        aria-label="关闭"
        className={cn('flex h-full w-11 cursor-pointer items-center justify-center', skin.action2)}
        onClick={() => window.api.winClose()}
      >
        <X size={16} />
      </Button>
    </div>
  )
}
