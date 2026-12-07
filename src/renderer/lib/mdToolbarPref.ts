/**
 * @description md 编辑器格式栏常驻偏好（localStorage 持久化）：阅读窗编辑器与设置页开关双端共用的单一事实源。
 * 两窗各自读内存不共享，localStorage 是唯一跨窗通道；改动对新打开的编辑器生效（与键位偏好同语义）。
 */

const PINNED_KEY = 'pb:mdToolbarPinned'

/**
 * @description 读取格式栏常驻偏好；无记录或存储不可用时默认常驻。
 */
export function readMdToolbarPinned(): boolean {
  try {
    const v = localStorage.getItem(PINNED_KEY)
    return v == null
      ? true
      : v === '1'
  }
  catch {
    return true
  }
}

/**
 * @description 写入格式栏常驻偏好：true 清除记录回到默认（常驻），false 显式记录浮动态。
 */
export function writeMdToolbarPinned(pinned: boolean): void {
  try {
    if (pinned)
      localStorage.removeItem(PINNED_KEY)
    else localStorage.setItem(PINNED_KEY, '0')
  }
  catch {
    // 存储不可用时丢弃写入（编辑器内仍以本会话状态为准）
  }
}
