import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { Check, ChevronDown, Plus, Trash2 } from 'lucide-react'
// 界面字体选择器：Radix dropdown-menu 自绘下拉——
// 每个选项以自身字体渲染（预置走 Google Fonts 分片 CSS 启动注入，在线/自定义项 hover 惰性注入注册）；
// 自定义/在线项 hover 出 ×，两步内联删除确认；分组：跟随系统 / 预置 / 自定义 / 在线，
// 底部「添加本地字体」「从 Google Fonts 添加」两行（导入/添加成功的应用逻辑在宿主）。
import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { inputVariants } from '@/components/ui/Input'
import { cn } from '@/lib/cn'
import { ensureOnlineFontCss, registerCustomFont } from '@/lib/fonts'
import { MENU_SEPARATOR_CLS } from '@/styles/menu'

export interface FontOption {
  id: string
  kind: 'system' | 'preset' | 'custom' | 'online'
  /** 显示名（自定义 = ttf-parser 解析的真名；系统/预置 = 固定文案） */
  family: string
  /** CSS 预览用家族名（自定义 = pb-custom-<id>，需已注册；未注册回落系统） */
  previewFamily: string
  deletable: boolean
}

const ITEM
  = 'relative flex cursor-pointer select-none items-center gap-2 rounded px-2 py-1.5 text-sm text-text outline-none data-[highlighted]:bg-hover'

function FontPicker({
  value,
  options,
  onPick,
  onDelete,
  onAddLocal,
  onAddOnline,
}: {
  value: string
  options: FontOption[]
  onPick: (id: string) => void
  onDelete: (id: string) => void
  onAddLocal: () => void
  onAddOnline: () => void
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
        <Button
          variant="ghost"
          type="button"
          className={cn(
            inputVariants({ size: 'field' }),
            'flex cursor-pointer items-center justify-between gap-2 font-normal hover:bg-panel',
          )}
        >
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
          <ChevronDown className="flex-none text-muted" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="start"
          sideOffset={4}
          className="z-50 max-h-[20rem] w-[var(--radix-dropdown-menu-trigger-width)] overflow-y-auto rounded-md border border-panel-border bg-panel p-1 text-sm text-text shadow-pb-float"
        >
          {/* 跟随系统 */}
          <DropdownMenu.Item className={ITEM} onSelect={() => onPick('')}>
            <span className="min-w-0 flex-1">跟随系统</span>
            {value === '' && <Check size={13} className="flex-none text-accent" />}
          </DropdownMenu.Item>

          {/* 预置：常量清单派生（以自身字体渲染，分片 CSS 已启动注入） */}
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
                      className="size-5 flex-none text-faint hover:bg-danger-soft hover:text-danger-text"
                      onClick={(e) => {
                        e.stopPropagation()
                        setDeletingId(deletingId === o.id
                          ? null
                          : o.id)
                      }}
                    >
                      <Trash2 />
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
                          size="xs"
                          className="px-1"
                          onClick={(e) => {
                            e.stopPropagation()
                            onDelete(o.id)
                            setDeletingId(null)
                          }}
                        >
                          <Trash2 />
                          删除
                        </Button>
                        <Button
                          variant="ghost"
                          type="button"
                          size="xs"
                          className="px-1"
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
          {/* 在线字体：Google Fonts 按家族添加（css2 直链），hover 惰性注入分片 CSS */}
          {options.some(o => o.kind === 'online')
            ? (
                <DropdownMenu.Separator className={MENU_SEPARATOR_CLS} />
              )
            : null}
          {options
            .filter(o => o.kind === 'online')
            .map(o => (
              <div key={o.id} className="relative">
                <DropdownMenu.Item
                  className={ITEM}
                  onSelect={() => onPick(o.id)}
                  onMouseEnter={() => void ensureOnlineFontCss(o.family)}
                >
                  <span
                    className="min-w-0 flex-1 truncate"
                    style={{ fontFamily: o.previewFamily }}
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
                      className="size-5 flex-none text-faint hover:bg-danger-soft hover:text-danger-text"
                      onClick={(e) => {
                        e.stopPropagation()
                        setDeletingId(deletingId === o.id
                          ? null
                          : o.id)
                      }}
                    >
                      <Trash2 />
                    </Button>
                  )}
                </DropdownMenu.Item>
                {deletingId === o.id
                  ? (
                      <div className="absolute right-1 top-1/2 z-10 flex -translate-y-1/2 items-center gap-1 rounded border border-panel-border bg-panel px-1.5 py-0.5 shadow-pb">
                        <Button
                          variant="destructive"
                          type="button"
                          size="xs"
                          className="px-1"
                          onClick={(e) => {
                            e.stopPropagation()
                            onDelete(o.id)
                            setDeletingId(null)
                          }}
                        >
                          <Trash2 />
                          删除
                        </Button>
                        <Button
                          variant="ghost"
                          type="button"
                          size="xs"
                          className="px-1"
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

          {/* 底部添加入口：本地走系统文件对话框（导入后自动应用最后导入项）；在线走家族名对话框 */}
          <DropdownMenu.Separator className={MENU_SEPARATOR_CLS} />
          <DropdownMenu.Item className={ITEM} onSelect={onAddLocal}>
            <Plus size={13} className="flex-none text-muted" />
            <span className="min-w-0 flex-1">添加本地字体</span>
          </DropdownMenu.Item>
          <DropdownMenu.Item className={ITEM} onSelect={onAddOnline}>
            <Plus size={13} className="flex-none text-muted" />
            <span className="min-w-0 flex-1">从 Google Fonts 添加</span>
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

export default FontPicker
