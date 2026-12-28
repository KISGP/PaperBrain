import { logger } from '@renderer/lib/logger'

const key = 'pb:mdIndentWidth'

/**
 * @description Markdown 每级缩进可写入的空格数或制表符。
 */
export type MdIndentWidth = 2 | 4 | 'tab'

/**
 * @description 读取 Markdown 缩进偏好，默认两个空格。
 */
export function readMdIndentWidth(): MdIndentWidth {
  try {
    const value = localStorage.getItem(key)
    if (value === 'tab')
      return value
    return value === '4'
      ? 4
      : 2
  }
  catch (error) {
    logger().warn('[md-indent] 读取缩进宽度失败', error)
    return 2
  }
}

/**
 * @description 保存主窗与阅读窗共享的 Markdown 缩进宽度。
 */
export function writeMdIndentWidth(width: MdIndentWidth): boolean {
  try {
    localStorage.setItem(key, String(width))
    return true
  }
  catch (error) {
    logger().warn('[md-indent] 保存缩进宽度失败', error)
    return false
  }
}
