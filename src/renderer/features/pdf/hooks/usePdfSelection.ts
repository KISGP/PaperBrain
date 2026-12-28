import { useCallback, useRef, useState } from 'react'

/**
 * @description 管理选区翻译的定位和固定状态。
 */
export function usePdfSelection() {
  const [selectionTranslation, setSelectionTranslation] = useState<{
    id: number
    text: string
    anchor: { x: number, top: number, bottom: number }
  } | null>(null)
  const [selectionTranslationPinned, setSelectionTranslationPinned]
    = useState(false)
  const selectionTranslationIdRef = useRef(0)
  const onTranslateSelection = useCallback(
    (text: string, anchor: { x: number, top: number, bottom: number }) => {
      selectionTranslationIdRef.current += 1
      setSelectionTranslation({
        id: selectionTranslationIdRef.current,
        text,
        anchor,
      })
    },
    [],
  )
  const onSelectionChange = useCallback(() => {
    if (!selectionTranslationPinned)
      setSelectionTranslation(null)
  }, [selectionTranslationPinned])
  const closeSelectionTranslation = useCallback(() => {
    setSelectionTranslation(null)
    setSelectionTranslationPinned(false)
  }, [])

  return {
    selectionTranslation,
    selectionTranslationPinned,
    setSelectionTranslationPinned,
    onTranslateSelection,
    onSelectionChange,
    closeSelectionTranslation,
  }
}
