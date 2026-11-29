import type { RefObject } from 'react'
import type { PageAnnotationOverlay } from '../hooks/useAnnotationOverlay'
import {
  BookmarkPlus,
  Copy,
  Highlighter,
  Languages,
  MessagesSquare,
  Underline,
} from 'lucide-react'
// 批注页内控件层：选中批注的前后把手（文本流语义重选）与创建浮条（唯一色板入口/划词翻译/添加到聊天入口）。
import toast from 'react-hot-toast'
import { Button } from '@/components/ui/Button'
import { cn } from '@/lib/cn'

/**
 * @description size：页面当前渲染尺寸（把手与浮条定位、浮条 clamp 用）。
 */
export default function PageOverlayControls({
  ov,
  size,
  pageNumber,
  wrapRef,
  onAddSelectionToChat,
  onTranslateSelection,
}: {
  ov: PageAnnotationOverlay
  size: { w: number, h: number }
  wrapRef: RefObject<HTMLDivElement | null>
  /** 所在页码（1 起；选区引用块的页码标注用）。 */
  pageNumber: number
  /** 选区「添加到聊天」：把选中文本以 markdown 引用块插入输入卡（宿主缺省则不显示该钮）。 */
  onAddSelectionToChat?: (text: string, page: number) => void
  onTranslateSelection: (
    text: string,
    anchor: { x: number, top: number, bottom: number },
  ) => void
}) {
  const {
    showAnns,
    cardDragging,
    pinnedId,
    activeId,
    annotations,
    quadsFor,
    dragQuads,
    startHandleDrag,
    selBar,
    barKind,
    lastColor,
    palette: PALETTE,
    createAt,
    copySelection,
    onBarKindChange,
  } = ov

  const runTranslate = () => {
    if (!selBar)
      return
    const bounds = wrapRef.current?.getBoundingClientRect()
    if (!bounds)
      return
    const toolbarTop = selBar.py >= 44
      ? selBar.py - 44
      : selBar.by + 8
    onTranslateSelection(selBar.text, {
      x: bounds.left + selBar.px,
      top: bounds.top + toolbarTop,
      bottom: bounds.top + toolbarTop + 42,
    })
  }

  /** 收藏到词句收藏：已存在则提示，不重复入库 */
  const addToWordbook = async (text: string, meaning: string) => {
    try {
      const res = await window.api.wordbookAdd(text, meaning)
      if (res.ok)
        toast.success('已加入词句收藏')
      else if (res.exists)
        toast('已在词句收藏中')
      else if (res.error)
        toast.error(res.error)
    }
    catch (e) {
      toast.error(String((e as Error)?.message || e))
    }
  }

  return (
    <>
      {/* 选中批注的前后把手（首行左缘 = 起点，末行右缘 = 终点）。HTML div 实现（命中测试可靠）：
            可见部分 = 3px 实心蓝条，命中区 = 16px 透明列；拖动 = 文本流语义重选（useEdgeDrag，首尾行可停半行），
            拖动中把手 pointer-events 关闭以保证 caretRangeFromPoint 命中文本层；钉住态（点击高亮）或卡片悬停时出现。 */}
      {showAnns
        && !cardDragging
        && (pinnedId || activeId)
        && (() => {
          const handleId = pinnedId || activeId
          const a = annotations.find(x => x.id === handleId)
          // ink 批注是自由笔迹，无文本流语义，不参与边缘把手重选
          if (!a || a.kind === 'ink')
            return null
          const qs
            = dragQuads && dragQuads.id === a.id
              ? dragQuads.quads
              : quadsFor(a)
          const first = qs[0]
          const last = qs[qs.length - 1]
          if (!first || !last)
            return null
          const sw = size.w || 600
          const sh = size.h || 800
          const dragging = dragQuads?.id === a.id
          const handleStyle = (
            left: number,
            top: number,
            height: number,
          ): React.CSSProperties => ({
            position: 'absolute',
            left: left * sw - 8,
            top: top * sh,
            width: 16,
            height,
            cursor: 'col-resize',
            zIndex: 30,
            pointerEvents: dragging ? 'none' : undefined,
          })
          return (
            <>
              {/* 前把手 */}
              <div
                style={handleStyle(first.x, first.y, first.h * sh)}
                onPointerDown={startHandleDrag(a, 'front')}
                onClick={e => e.stopPropagation()}
              >
                <div className="ml-[6.5px] h-full w-[3px] rounded bg-accent opacity-50" />
              </div>
              {/* 后把手 */}
              <div
                style={handleStyle(last.x + last.w, last.y, last.h * sh)}
                onPointerDown={startHandleDrag(a, 'back')}
                onClick={e => e.stopPropagation()}
              >
                <div className="ml-[6.5px] h-full w-[3px] rounded bg-accent opacity-50" />
              </div>
            </>
          )
        })()}

      {selBar && (
        <div
          className="absolute z-30 w-max rounded-full border border-panel-border bg-panel p-1 shadow-pb-float"
          style={{
            left: Math.max(0, Math.min(selBar.px - 107, (size.w || 600) - 215)),
            top: selBar.py >= 44
              ? selBar.py - 44
              : selBar.by + 8,
          }}
          onMouseDown={e => e.preventDefault()}
          onMouseUp={e => e.stopPropagation()}
          onClick={e => e.stopPropagation()}
        >
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              type="button"
              size="icon"
              className={cn(
                'rounded-full',
                barKind === 'highlight'
                  ? 'bg-blue-soft font-medium text-accent'
                  : 'text-muted hover:text-text',
              )}
              title="高亮"
              aria-label="高亮"
              aria-pressed={barKind === 'highlight'}
              onClick={() => onBarKindChange('highlight')}
            >
              <Highlighter size={14} />
            </Button>
            <Button
              variant="ghost"
              type="button"
              size="icon"
              className={cn(
                ' rounded-full ',
                barKind === 'underline'
                  ? 'bg-blue-soft font-medium text-accent'
                  : 'text-muted hover:text-text',
              )}
              title="下划线"
              aria-label="下划线"
              aria-pressed={barKind === 'underline'}
              onClick={() => onBarKindChange('underline')}
            >
              <Underline size={14} />
            </Button>
            <div className="mx-1 h-4 w-px flex-none bg-hairline" />
            {PALETTE.map(c => (
              <Button
                key={c.c}
                size="icon"
                className={cn(
                  'size-5 rounded-full transition-transform duration-100 hover:scale-110 active:scale-95',
                  lastColor.toLowerCase() === c.c.toLowerCase()
                    ? 'ring-[1.5px] ring-text'
                    : 'ring-1 ring-black/10',
                )}
                style={{ background: c.c }}
                title={c.desc
                  ? `${c.c} · ${c.desc}`
                  : c.c}
                aria-label={`${c.desc || c.c}${barKind === 'underline'
                  ? '下划线'
                  : '高亮'}`}
                onClick={() =>
                  void createAt(selBar.quads, selBar.text, c.c, barKind)}
              />
            ))}
            <div className="mx-1 h-4 w-px flex-none bg-hairline" />
            {onAddSelectionToChat && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="rounded-full"
                title="添加到聊天"
                aria-label="添加到聊天"
                onClick={() => onAddSelectionToChat(selBar.text, pageNumber)}
              >
                <MessagesSquare size={14} />
              </Button>
            )}
            <div className="mx-1 h-4 w-px flex-none bg-hairline" />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="rounded-full"
              title="复制选中文本"
              aria-label="复制选中文本"
              onClick={copySelection}
            >
              <Copy size={14} />
            </Button>
            <div className="mx-1 h-4 w-px flex-none bg-hairline" />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="rounded-full"
              title="翻译选中文本"
              aria-label="翻译选中文本"
              onClick={() => void runTranslate()}
            >
              <Languages size={14} />
            </Button>
            <div className="mx-1 h-4 w-px flex-none bg-hairline" />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="rounded-full"
              title="收藏到词句收藏"
              aria-label="收藏到词句收藏"
              onClick={() => void addToWordbook(selBar.text, '')}
            >
              <BookmarkPlus size={14} />
            </Button>
          </div>
        </div>
      )}

    </>
  )
}
