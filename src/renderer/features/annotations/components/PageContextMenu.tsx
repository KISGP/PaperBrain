/**
 * @description 页内高亮右键菜单：色板 + 类型切换 + 批注入口 + 删除；portal 到 body（wrap 的 contain-layout 会把
 * fixed 收进页内被裁剪）。菜单外观由主题部件提供。
 */

import { Button } from '@renderer/components/ui/Button'
import { type PageAnnotationOverlay } from '@renderer/features/annotations/hooks/useAnnotationOverlay'
import { firstPageOf } from '@renderer/features/annotations/lib/annotationLayout'
import { cn } from '@renderer/lib/cn'
import { PageContextMenu as skin } from '@renderer/themes/parts/annotations'
import { MENU_SEPARATOR_CLS } from '@renderer/themes/shared/menu'
import Surface from '@renderer/themes/Surface'
import { Check, Highlighter, MessageSquare, Trash2, Underline } from 'lucide-react'
import { createPortal } from 'react-dom'

export default function PageContextMenu({ ov }: { ov: PageAnnotationOverlay }) {
  const { pageMenu, setPageMenu, addComment, palette: PALETTE, onUpdate, onDelete } = ov
  if (!pageMenu)
    return null
  const canAddComment
    = pageMenu.a.kind !== 'ink'
      && pageMenu.a.kind !== 'text'
      && firstPageOf(pageMenu.a) === ov.pageNumber
      && !pageMenu.a.comment?.trim()
  const menuHeight = canAddComment
    ? 190
    : 158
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
        className={cn('absolute w-40', skin.container)}
        style={{
          left: Math.max(8, Math.min(pageMenu.cx, window.innerWidth - 176)),
          top: Math.max(8, Math.min(pageMenu.cy, window.innerHeight - menuHeight)),
        }}
        onMouseDown={e => e.stopPropagation()}
      >
        <Surface variant="menu" />
        <div className={cn('flex flex-wrap', skin.container2)}>
          {PALETTE.map(c => (
            <Button
              key={c.c}
              type="button"
              aria-label="标注颜色"
              variant="ghost"
              size="icon"
              className={skin.action}
              onClick={() => {
                if (pageMenu.a.color !== c.c)
                  void onUpdate(pageMenu.a.id, { color: c.c })
                setPageMenu(null)
              }}
            >
              <span
                className={cn(
                  skin.label,
                  pageMenu.a.color === c.c
                    ? skin.label2
                    : skin.label3,
                )}
                style={{ background: c.c }}
              />
            </Button>
          ))}
        </div>
        <div className={MENU_SEPARATOR_CLS} />
        {/* 画笔与文字框没有文本流几何，不提供高亮/下划线互转 */}
        {pageMenu.a.kind !== 'ink' && pageMenu.a.kind !== 'text'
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
                  'h-pane-label w-full justify-baseline text-left',
                  skin.action2,
                  cur && skin.action3,
                )}
                onClick={() => {
                  if (!cur)
                    void onUpdate(pageMenu.a.id, { kind })
                  setPageMenu(null)
                }}
              >
                <Icon className="flex-none" />
                {label}
                {cur && (
                  <Check className={cn('flex-none', skin.Check)} />
                )}
              </Button>
            )
          })}
        {canAddComment && (
          <Button
            variant="ghost"
            type="button"
            className={cn('h-pane-label w-full justify-baseline text-left', skin.action2)}
            onClick={() => addComment(pageMenu.a.id)}
          >
            <MessageSquare className="flex-none" />
            添加批注
          </Button>
        )}
        <div className={MENU_SEPARATOR_CLS} />
        <Button
          variant="ghost"
          type="button"
          className={cn('h-pane-label w-full justify-baseline text-left', skin.ButtonTextDangerText)}
          onClick={() => {
            onDelete(pageMenu.a.id)
            setPageMenu(null)
          }}
        >
          <Trash2 className="flex-none" />
          删除标注
        </Button>
      </div>
    </div>,
    document.body,
  )
}
