import { cn } from '@renderer/lib/cn'
import { MarkdownWordCount as skin } from '@renderer/themes/parts/markdown'
import { type Editor, useEditorState } from '@tiptap/react'
import { useMemo } from 'react'

/**
 * @description 显示排版编辑器的混合字数，事务也涵盖不触发更新回调的外部刷新。
 * @param props 当前排版编辑器。
 */
export function MarkdownWordCount({ editor }: { editor: Editor }) {
  const doc = useEditorState({
    editor,
    selector: ({ editor: current }) => current.state.doc,
    equalityFn: Object.is,
  })
  const count = useMemo(() => {
    if (!doc || editor.isDestroyed)
      return 0
    return editor.storage.characterCount.words({ node: doc })
  }, [editor, doc])

  return <span className={cn('whitespace-nowrap', skin.secondary)}>{`字数：${count}`}</span>
}
