import type { PageAnnotationOverlay } from '../hooks/useAnnotationOverlay'
import { Check, Highlighter, Trash2, Underline } from 'lucide-react'
// 页内高亮右键菜单：色板 + 类型切换 + 删除；portal 到 body（wrap 的 contain-layout 会把
// fixed 收进页内被裁剪）；底色 chipbg 与 PDF 深色页拉开一档保证边界可辨。
import { createPortal } from 'react-dom'
import { Button } from '@/components/ui/Button'
import { cn } from '@/lib/cn'
import { MENU_SEPARATOR_CLS } from '@/styles/menu'

export default function PageContextMenu({ ov }: { ov: PageAnnotationOverlay }) {
  const { pageMenu, setPageMenu, palette: PALETTE, onUpdate, onDelete } = ov
  if (!pageMenu)
    return null
  return createPortal(
    <div
      className="fixed inset-0 z-80"
      onMouseDown={() => setPageMenu(null)}
      onContextMenu={(e) => {
        e.preventDefault()
        setPageMenu(null)
      }}
    >
      <div
        className="absolute w-40 rounded-md border border-panel-border bg-chipbg p-1 text-sm shadow-pb-float"
        style={{
          left: Math.max(8, Math.min(pageMenu.cx, window.innerWidth - 176)),
          top: Math.max(8, Math.min(pageMenu.cy, window.innerHeight - 158)),
        }}
        onMouseDown={e => e.stopPropagation()}
      >
        <div className="flex flex-wrap gap-1 px-2 py-1">
          {PALETTE.map(c => (
            <Button
              key={c.c}
              type="button"
              aria-label="标注颜色"
              variant="ghost"
              size="icon"
              className="size-5 rounded-full transition-transform duration-100 hover:scale-110 active:scale-95"
              onClick={() => {
                if (pageMenu.a.color !== c.c)
                  onUpdate(pageMenu.a.id, { color: c.c })
                setPageMenu(null)
              }}
            >
              <span
                className={cn(
                  'size-5 rounded-full ',
                  pageMenu.a.color === c.c
                    ? 'ring-[1.5px] ring-text'
                    : 'ring-1 ring-black/10',
                )}
                style={{ background: c.c }}
              />
            </Button>
          ))}
        </div>
        <div className={MENU_SEPARATOR_CLS} />
        {/* 画笔笔迹无文本流几何，不提供高亮/下划线互转 */}
        {pageMenu.a.kind !== 'ink'
          && (
            [
              { kind: 'highlight', label: '高亮', Icon: Highlighter },
              { kind: 'underline', label: '下划线', Icon: Underline },
            ] as const
          ).map(({ kind, label, Icon }) => {
            const cur = (pageMenu.a.kind || 'highlight') === kind
            return (
              <Button
                variant="ghost"
                key={kind}
                type="button"
                className={cn(
                  'flex h-pane-label w-full cursor-pointer justify-baseline items-center gap-2 rounded border-0 bg-transparent px-2.5 text-left hover:bg-hover ',
                  cur ? 'text-text' : 'text-muted',
                )}
                onClick={() => {
                  if (!cur)
                    onUpdate(pageMenu.a.id, { kind })
                  setPageMenu(null)
                }}
              >
                <Icon size={13} className="flex-none" />
                {label}
                {cur && (
                  <Check size={13} className="ml-auto flex-none text-accent" />
                )}
              </Button>
            )
          })}
        <div className={MENU_SEPARATOR_CLS} />
        <Button
          variant="ghost"
          type="button"
          className="flex h-pane-label justify-baseline w-full cursor-pointer items-center gap-2 rounded border-0 bg-transparent px-2.5 text-left text-danger-text hover:bg-hover"
          onClick={() => {
            onDelete(pageMenu.a.id)
            setPageMenu(null)
          }}
        >
          <Trash2 size={13} className="flex-none" />
          删除标注
        </Button>
      </div>
    </div>,
    document.body,
  )
}
