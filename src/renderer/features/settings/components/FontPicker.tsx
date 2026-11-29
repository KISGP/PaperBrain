import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { Check, ChevronDown, Trash2 } from 'lucide-react'
// 界面字体选择器：Radix dropdown-menu 自绘下拉——
// 每个选项以自身字体渲染（预置走静态 @font-face，自定义面板打开时惰性 FontFace 注册）；
// 自定义项 hover 出 ×，两步内联删除确认；分组：跟随系统 / 预置 / 自定义。
import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { registerCustomFont } from '@/lib/fonts'
import { MENU_SEPARATOR_CLS } from '@/styles/menu'

export interface FontOption {
  id: string
  kind: 'system' | 'preset' | 'custom'
  /** 显示名（自定义 = ttf-parser 解析的真名；系统/预置 = 固定文案） */
  family: string
  /** CSS 预览用家族名（自定义 = pb-custom-<id>，需已注册；未注册回落系统） */
  previewFamily: string
  deletable: boolean
}

const ITEM
  = 'relative flex cursor-pointer select-none items-center gap-2 rounded px-2 py-1.5 text-sm text-text outline-none data-[highlighted]:bg-hover'
const TRIGGER
  = 'flex h-8 w-full cursor-pointer items-center justify-between gap-2 rounded-md border border-chipborder bg-panel px-2.5 text-base text-text transition-colors hover:border-accent-line'

function FontPicker({
  value,
  options,
  onPick,
  onDelete,
}: {
  value: string
  options: FontOption[]
  onPick: (id: string) => void
  onDelete: (id: string) => void
}) {
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const current
    = options.find(o => o.id === value)?.family
      || (value === ''
        ? '跟随系统'
        : value)

  return (
    <DropdownMenu.Root
      onOpenChange={(open) => {
        if (open)
          setDeletingId(null)
      }}
    >
      <DropdownMenu.Trigger asChild>
        <Button variant="ghost" type="button" className={TRIGGER}>
          <span
            className="min-w-0 flex-1 truncate text-left"
            style={
              value.startsWith('preset:')
                ? { fontFamily: options.find(o => o.id === value)?.previewFamily }
                : undefined
            }
          >
            {current}
          </span>
          <ChevronDown size={13} className="flex-none text-muted" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="start"
          sideOffset={4}
          className="z-50 max-h-[20rem] w-[15rem] overflow-y-auto rounded-md border border-panel-border bg-panel p-1 text-sm text-text shadow-pb-float"
        >
          {/* 跟随系统 */}
          <DropdownMenu.Item className={ITEM} onSelect={() => onPick('')}>
            <span className="min-w-0 flex-1">跟随系统</span>
            {value === '' && <Check size={13} className="flex-none text-accent" />}
          </DropdownMenu.Item>

          {/* 预置：public/fonts 目录派生（以自身字体渲染，FontFace 已启动注册） */}
          {options
            .filter(o => o.kind === 'preset')
            .map(o => (
              <DropdownMenu.Item
                key={o.id}
                className={ITEM}
                onSelect={() => onPick(o.id)}
              >
                <span
                  className="min-w-0 flex-1 truncate"
                  style={{ fontFamily: o.previewFamily }}
                >
                  {o.family}
                </span>
                {value === o.id && <Check size={13} className="flex-none text-accent" />}
              </DropdownMenu.Item>
            ))}

          {/* 自定义：面板打开时已惰性注册 FontFace，条目以自身字体渲染 */}
          {options.some(o => o.kind === 'custom')
            ? (
                <DropdownMenu.Separator className={MENU_SEPARATOR_CLS} />
              )
            : null}
          {options
            .filter(o => o.kind === 'custom')
            .map(o => (
              <div key={o.id} className="relative">
                <DropdownMenu.Item
                  className={ITEM}
                  onSelect={() => onPick(o.id)}
                  onMouseEnter={() => void registerCustomFont(o.id)}
                >
                  <span
                    className="min-w-0 flex-1 truncate"
                    style={{ fontFamily: `pb-custom-${o.id}` }}
                  >
                    {o.family}
                  </span>
                  {value === o.id && <Check size={13} className="flex-none text-accent" />}
                  {o.deletable && (
                    <Button
                      type="button"
                      aria-label={`删除字体 ${o.family}`}
                      variant="ghost"
                      size="icon-xs"
                      className="size-5 p-0 [&_svg]:size-3 flex-none text-faint hover:bg-danger-soft hover:text-danger-text"
                      onClick={(e) => {
                        e.stopPropagation()
                        setDeletingId(deletingId === o.id
                          ? null
                          : o.id)
                      }}
                    >
                      <Trash2 size={12} />
                    </Button>
                  )}
                </DropdownMenu.Item>
                {/* 两步内联删除确认 */}
                {deletingId === o.id
                  ? (
                      <div className="absolute right-1 top-1/2 z-10 flex -translate-y-1/2 items-center gap-1 rounded border border-panel-border bg-panel px-1.5 py-0.5 shadow-pb">
                        <Button
                          variant="destructive"
                          type="button"
                          className="cursor-pointer rounded border-0 bg-transparent px-1 py-0.5 text-xs text-danger-text hover:bg-danger-soft"
                          onClick={(e) => {
                            e.stopPropagation()
                            onDelete(o.id)
                            setDeletingId(null)
                          }}
                        >
                          删除
                        </Button>
                        <Button
                          variant="ghost"
                          type="button"
                          className="cursor-pointer rounded border-0 bg-transparent px-1 py-0.5 text-xs text-muted hover:bg-hover"
                          onClick={(e) => {
                            e.stopPropagation()
                            setDeletingId(null)
                          }}
                        >
                          取消
                        </Button>
                      </div>
                    )
                  : null}
              </div>
            ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

export default FontPicker
