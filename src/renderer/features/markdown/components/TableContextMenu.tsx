import { cn } from '@renderer/lib/cn'
import { TableContextMenu as skin } from '@renderer/themes/parts/markdown'
import { MENU_SEPARATOR_CLS } from '@renderer/themes/shared/menu'
import Surface from '@renderer/themes/Surface'
import { type Editor } from '@tiptap/react'
import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'

/**
 * @description 表格右键浮层的落点状态（视口坐标）。
 */
export interface TableMenuState {
  x: number
  y: number
}

/**
 * @description 表格右键浮层单项：mousedown preventDefault 保住编辑器选区。
 */
function TableMenuItem({ label, onRun }: { label: string, onRun: () => void }) {
  return (
    <button
      type="button"
      onMouseDown={(e) => {
        e.preventDefault()
        onRun()
      }}
      className={cn('flex h-7 w-full cursor-pointer items-center text-left', skin.buttonBorder0)}
    >
      {label}
    </button>
  )
}

/**
 * @description 表格右键浮层：行列增删/表头切换/删表，命令作用于右键落点所在单元格；外部点击与 Esc 关闭（不落回编辑器）。
 */
export function TableContextMenu({
  editor,
  pos,
  onClose,
}: {
  editor: Editor
  pos: TableMenuState
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current?.contains(e.target as globalThis.Node))
        return
      onClose()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape')
        return
      e.preventDefault()
      // 捕获阶段截停，Esc 只关浮层，不落到编辑器的「还原内容」键位
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('mousedown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [onClose])
  const run = (fn: () => unknown) => {
    fn()
    onClose()
  }
  const left = Math.max(8, Math.min(pos.x, window.innerWidth - 176))
  const top = Math.max(8, Math.min(pos.y, window.innerHeight - 320))
  return createPortal(
    <div
      ref={ref}
      className={cn('fixed z-40 w-40', skin.container)}
      style={{ left, top }}
    >
      <Surface variant="menu" />
      <TableMenuItem
        label="上方插入行"
        onRun={() => run(() => editor.chain().focus().addRowBefore().run())}
      />
      <TableMenuItem
        label="下方插入行"
        onRun={() => run(() => editor.chain().focus().addRowAfter().run())}
      />
      <TableMenuItem
        label="左侧插入列"
        onRun={() => run(() => editor.chain().focus().addColumnBefore().run())}
      />
      <TableMenuItem
        label="右侧插入列"
        onRun={() => run(() => editor.chain().focus().addColumnAfter().run())}
      />
      <div className={MENU_SEPARATOR_CLS} />
      <TableMenuItem
        label="切换表头行"
        onRun={() => run(() => editor.chain().focus().toggleHeaderRow().run())}
      />
      <TableMenuItem
        label="切换表头列"
        onRun={() =>
          run(() => editor.chain().focus().toggleHeaderColumn().run())}
      />
      <div className={MENU_SEPARATOR_CLS} />
      <TableMenuItem
        label="删除行"
        onRun={() => run(() => editor.chain().focus().deleteRow().run())}
      />
      <TableMenuItem
        label="删除列"
        onRun={() => run(() => editor.chain().focus().deleteColumn().run())}
      />
      <TableMenuItem
        label="删除表格"
        onRun={() => run(() => editor.chain().focus().deleteTable().run())}
      />
    </div>,
    document.body,
  )
}
