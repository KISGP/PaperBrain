import { useEffect, useState } from 'react'
import { onUsedRootFontSizeChange, usedRootFontSize } from '@/lib/rootFontSize'

/**
 * @description 读取侧栏行的实际像素高度，并跟随根字号变化。
 */
export function useRailRowHeight(): number {
  const [rootFontSize, setRootFontSize] = useState(() => usedRootFontSize())

  useEffect(
    () => onUsedRootFontSizeChange(() => setRootFontSize(usedRootFontSize())),
    [],
  )

  return Math.round(rootFontSize * 2.125)
}
