/**
 * @description 列表布局切换：并排展示「表格 / 卡片 / 网格」三个按钮，点击即切到对应布局（当前布局高亮）。
 */

import type React from 'react'
import { useApp } from '@renderer/app/hooks/useApp'
import { Button } from '@renderer/components/ui/Button'
import { LIST_LAYOUT_OPTIONS, type ListLayout, listLayoutOf } from '@renderer/features/papers/lib/listLayout'
import { cn } from '@renderer/lib/cn'
import { saveSetting } from '@renderer/lib/settings'
import { ListLayoutToggle as skin } from '@renderer/themes/parts/papers'
import { GalleryVertical, Grid2X2, List } from 'lucide-react'

const icons = { table: List, card: GalleryVertical, grid: Grid2X2 }

export default function ListLayoutSwitch() {
  const { settings } = useApp()
  const cur = listLayoutOf(settings.listLayout)
  const pick = (v: ListLayout) => {
    if (v === cur)
      return
    void saveSetting({ listLayout: v })
  }
  const btn = (v: ListLayout, Icon: React.ElementType, label: string) => (
    <Button
      key={v}
      variant="ghost"
      type="button"
      size="icon-sm"
      title={label}
      aria-label={label}
      aria-pressed={cur === v}
      onClick={() => pick(v)}
      className={cur === v
        ? skin.action
        : undefined}
    >
      <Icon />
    </Button>
  )
  return (
    <div className={cn('flex flex-none items-center [-webkit-app-region:no-drag]', skin.container)}>
      {LIST_LAYOUT_OPTIONS.map(({ value, label }) => btn(value, icons[value], `${label}布局`))}
    </div>
  )
}
