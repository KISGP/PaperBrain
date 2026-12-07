import { onUsedRootFontSizeChange, usedRootFontSize } from '@renderer/lib/rootFontSize'
import { useEffect, useState } from 'react'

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
