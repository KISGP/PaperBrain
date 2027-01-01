import { cn } from '@renderer/lib/cn'
import { isImeComposing } from '@renderer/lib/imeGuard'
import { FindPanel as skin } from '@renderer/themes/parts/markdown'
import Surface from '@renderer/themes/Surface'
import { type Editor, useEditorState } from '@tiptap/react'
import { ChevronDown, ChevronUp, Replace, ReplaceAll, X } from 'lucide-react'
import { useState } from 'react'
import { BubbleButton } from './MarkdownToolbar'

/**
 * @description 查找替换面板（编辑区右上浮条）：搜索词/替换词/大小写在面板内自治；入口在工具栏行（目录/查找钮），关闭清搜索并回焦编辑器。
 */
export function FindPanel({
  editor,
  onClose,
}: {
  editor: Editor
  onClose: () => void
}) {
  const [term, setTerm] = useState('')
  const [replace, setReplace] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)
  // 搜索结果计数与当前项（storage 随防抖后的搜索事务更新，经 useEditorState 订阅）
  const fr = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      const st = e.storage.findAndReplace
      return { total: st.results.length, current: st.currentIndex }
    },
  })
  const closeFind = () => {
    editor.commands.clearSearch()
    onClose()
    editor.commands.focus()
  }
  return (
    <div className={cn('w-80', skin.container)}>
      <Surface variant="menu" />
      <div className={cn('flex items-center', skin.container2)}>
        <input
          value={term}
          autoFocus
          onChange={(e) => {
            setTerm(e.target.value)
            editor.commands.setSearchTerm(e.target.value)
          }}
          placeholder="查找…"
          className={cn('h-7 min-w-0 flex-1', skin.input)}
          onKeyDown={(e) => {
            if (isImeComposing(e))
              return
            if (e.key === 'Enter') {
              e.preventDefault()
              editor.commands.goToNextResult()
            }
            else if (e.key === 'Escape') {
              e.preventDefault()
              closeFind()
            }
          }}
        />
        <span className={cn('flex-none', skin.hint)}>
          {fr.current === null
            ? 0
            : fr.current + 1}
          /
          {fr.total}
        </span>
        <BubbleButton
          icon={ChevronUp}
          title="上一个"
          onRun={() => editor.commands.goToPreviousResult()}
        />
        <BubbleButton
          icon={ChevronDown}
          title="下一个"
          onRun={() => editor.commands.goToNextResult()}
        />
        <BubbleButton icon={X} title="关闭（Esc）" onRun={closeFind} />
      </div>
      <div className={cn('flex items-center', skin.container3)}>
        <input
          value={replace}
          onChange={(e) => {
            setReplace(e.target.value)
            editor.commands.setReplaceTerm(e.target.value)
          }}
          placeholder="替换为…"
          className={cn('h-7 min-w-0 flex-1', skin.input)}
        />
        <BubbleButton
          icon={Replace}
          title="替换当前"
          onRun={() => editor.commands.replace()}
        />
        <BubbleButton
          icon={ReplaceAll}
          title="全部替换"
          onRun={() => editor.commands.replaceAll()}
        />
      </div>
      <div className={cn('flex items-center', skin.container3)}>
        <button
          type="button"
          title="区分大小写"
          aria-label="区分大小写"
          onMouseDown={(e) => {
            e.preventDefault()
            const next = !caseSensitive
            setCaseSensitive(next)
            editor.commands.setCaseSensitive(next)
          }}
          className={
            cn('h-6 cursor-pointer', skin.buttonBorder0, caseSensitive
              ? skin.button
              : skin.secondary)
          }
        >
          Aa
        </button>
      </div>
    </div>
  )
}
