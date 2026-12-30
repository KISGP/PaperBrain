export interface GridLayout {
  columns: number
  rowHeight: number
  gap: number
  insetX: number
  insetY: number
}

/**
 * @description 按卡片最小宽度分配整列，窄窗口保留一列。行高包含行间留白。
 */
export function gridLayout(width: number, { minWidth, gap, insetX, insetY, height }: {
  minWidth: number
  gap: number
  insetX: number
  insetY: number
  height: (cellWidth: number) => number
}): GridLayout {
  const available = Math.max(1, width - insetX * 2)
  const columns = Math.max(1, Math.floor((available + gap) / (minWidth + gap)))
  const rowHeight = height((available - (columns - 1) * gap) / columns)
  return {
    columns,
    rowHeight,
    gap,
    insetX,
    insetY,
  }
}

/**
 * @description 上下各预留一行，返回左闭右开的条目区间，末行允许不满。
 */
export function gridRange({ columns, rowHeight, insetY }: GridLayout, count: number, top: number, height: number) {
  const first = Math.max(0, Math.floor((top - insetY) / rowHeight) - 1)
  const end = Math.ceil((top + height - insetY) / rowHeight) + 1
  return {
    columns,
    start: Math.min(first * columns, count),
    end: Math.min(end * columns, count),
  }
}

/**
 * @description 首行保留行内进度，后续行中可见的焦点项或选中项保留在视口中的相对位置。
 */
export function gridAnchor({ columns, rowHeight, insetY }: GridLayout, top: number, height: number, preferred?: number) {
  const position = (top - insetY) / rowHeight
  const first = Math.max(0, Math.floor(position))
  let index = first * columns
  if (preferred !== undefined) {
    const row = Math.floor(preferred / columns)
    const offset = insetY + row * rowHeight - top
    if (row === first)
      index = preferred
    if (row > first && offset < height) {
      return {
        index: preferred,
        offset: offset / height,
        progress: 0,
        atTop: top === 0,
      }
    }
  }
  return {
    index,
    offset: 0,
    progress: position - first,
    atTop: top === 0,
  }
}

/**
 * @description 用原始锚点直接定位到新行，避免连续换列时逐帧取整累积误差。
 */
export function gridScrollTop({ columns, rowHeight, insetY }: GridLayout, anchor: ReturnType<typeof gridAnchor>, height: number) {
  const row = Math.floor(anchor.index / columns)
  if (anchor.atTop && (row === 0 || insetY + row * rowHeight < height))
    return 0
  return insetY + (row + anchor.progress) * rowHeight - anchor.offset * height
}
