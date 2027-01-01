import { Button } from '@renderer/components/ui/Button'
import ButtonGroup from '@renderer/components/ui/ButtonGroup'
import { cn } from '@renderer/lib/cn'
import { WindowControls as skin } from '@renderer/themes/parts/app'
import { Copy, Minus, Square, X } from 'lucide-react'
import { useEffect, useState } from 'react'

export default function WindowControls({ backdrop = false }: { backdrop?: boolean }) {
  const [isMax, setIsMax] = useState(false)
  useEffect(() => {
    const un = window.api.onMaximized?.(setIsMax)
    return () => un?.()
  }, [])

  return (
    <ButtonGroup size="sm" aria-label="窗口控制" backdrop={backdrop} className="window-actions flex-none self-center [-webkit-app-region:no-drag]">
      <Button
        variant="ghost"
        type="button"
        aria-label="最小化"
        className={cn('group-icon cursor-pointer', skin.action)}
        onClick={() => window.api.winMinimize()}
      >
        <Minus size={16} />
      </Button>
      <Button
        variant="ghost"
        type="button"
        aria-label={isMax ? '还原' : '最大化'}
        className={cn('group-icon cursor-pointer', skin.action)}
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
        className={cn('group-icon cursor-pointer', skin.action2)}
        onClick={() => window.api.winClose()}
      >
        <X size={16} />
      </Button>
    </ButtonGroup>
  )
}
