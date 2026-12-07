import { Button } from '@renderer/components/ui/Button'
import { Copy, Minus, Square, X } from 'lucide-react'
import { useEffect, useState } from 'react'

export default function WindowControls() {
  const [isMax, setIsMax] = useState(false)
  useEffect(() => {
    const un = window.api.onMaximized?.(setIsMax)
    return () => un?.()
  }, [])

  return (
    <div className="flex flex-none items-center gap-1">
      <Button
        variant="ghost"
        type="button"
        aria-label="最小化"
        className="flex h-full w-11 cursor-pointer items-center justify-center rounded-none border-0 bg-transparent p-0 text-muted hover:bg-hover hover:text-text"
        onClick={() => window.api.winMinimize()}
      >
        <Minus size={16} />
      </Button>
      <Button
        variant="ghost"
        type="button"
        aria-label={isMax ? '还原' : '最大化'}
        className="flex h-full w-11 cursor-pointer items-center justify-center rounded-none border-0 bg-transparent p-0 text-muted hover:bg-hover hover:text-text"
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
        className="flex h-full w-11 cursor-pointer items-center justify-center rounded-none border-0 bg-transparent p-0 text-muted hover:bg-[#e81123] hover:text-white"
        onClick={() => window.api.winClose()}
      >
        <X size={16} />
      </Button>
    </div>
  )
}
