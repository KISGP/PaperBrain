// 列表布局切换：并排展示「表格 / 卡片」两个按钮，点击即切到对应布局（当前布局高亮）。
import type React from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { GalleryVertical, List } from 'lucide-react'
import { useApp } from '@/app/hooks/useApp'
import { Button } from '@/components/ui/Button'
import { cn } from '@/lib/cn'
import { saveSetting } from '@/lib/settings'

export default function ListLayoutSwitch() {
  const { settings } = useApp()
  const qc = useQueryClient()
  const cur: 'table' | 'card'
    = settings.listLayout === 'card'
      ? 'card'
      : 'table'
  const pick = (v: 'table' | 'card') => {
    if (v === cur)
      return
    void saveSetting({ listLayout: v }).then((ok) => {
      if (ok) {
        void qc.invalidateQueries({
          queryKey: ['config'],
        })
      }
    })
  }
  const btn = (v: 'table' | 'card', Icon: React.ElementType, label: string) => (
    <Button
      variant="ghost"
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={cur === v}
      onClick={() => pick(v)}
      className={cn(
        'flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border-0 ',
        cur === v
          ? 'bg-hover text-text'
          : 'bg-transparent text-muted hover:bg-hover hover:text-text active:bg-active',
      )}
    >
      <Icon size={16} />
    </Button>
  )
  return (
    <div className="flex flex-none items-center gap-0.5 [-webkit-app-region:no-drag]">
      {btn('table', List, '表格布局')}
      {btn('card', GalleryVertical, '卡片布局')}
    </div>
  )
}
