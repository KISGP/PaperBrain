/**
 * @description 阅读窗命中工具开关偏好（localStorage 持久化）：公式点击识别、「添加到聊天」区域入口
 * 与图表点击预览的跨会话开关，ReaderToolbar/PageView 消费；默认开启（显式关闭才落记录）。
 */

const FORMULA_PICK_KEY = 'pb:formulaPick'
const CHAT_ATTACH_KEY = 'pb:chatAttachHit'
const IMAGE_PREVIEW_KEY = 'pb:imagePreview'

/**
 * @description 读取公式点击识别开关；无记录或存储不可用时默认开。
 */
export function readFormulaPickPref(): boolean {
  try {
    const v = localStorage.getItem(FORMULA_PICK_KEY)
    return v == null
      ? true
      : v === '1'
  }
  catch {
    return true
  }
}

/**
 * @description 写入公式点击识别开关：true 清记录回默认（开），false 显式记录关闭。
 */
export function writeFormulaPickPref(v: boolean): void {
  try {
    if (v)
      localStorage.removeItem(FORMULA_PICK_KEY)
    else localStorage.setItem(FORMULA_PICK_KEY, '0')
  }
  catch {
    // 存储不可用时丢弃写入（本会话状态仍生效）
  }
}

/**
 * @description 读取「添加到聊天」区域入口开关（悬停高亮+右键菜单）；默认开。
 */
export function readChatAttachPref(): boolean {
  try {
    const v = localStorage.getItem(CHAT_ATTACH_KEY)
    return v == null
      ? true
      : v === '1'
  }
  catch {
    return true
  }
}

/**
 * @description 写入「添加到聊天」区域入口开关：true 清记录回默认（开），false 显式记录关闭。
 */
export function writeChatAttachPref(v: boolean): void {
  try {
    if (v)
      localStorage.removeItem(CHAT_ATTACH_KEY)
    else localStorage.setItem(CHAT_ATTACH_KEY, '0')
  }
  catch {
    // 存储不可用时丢弃写入（本会话状态仍生效）
  }
}

/**
 * @description 读取图表点击全屏预览开关；无记录或存储不可用时默认开。
 */
export function readImagePreviewPref(): boolean {
  try {
    const v = localStorage.getItem(IMAGE_PREVIEW_KEY)
    return v == null
      ? true
      : v === '1'
  }
  catch {
    return true
  }
}

/**
 * @description 写入图表点击全屏预览开关：true 清记录回默认（开），false 显式记录关闭。
 */
export function writeImagePreviewPref(v: boolean): void {
  try {
    if (v)
      localStorage.removeItem(IMAGE_PREVIEW_KEY)
    else localStorage.setItem(IMAGE_PREVIEW_KEY, '0')
  }
  catch {
    // 存储不可用时丢弃写入（本会话状态仍生效）
  }
}
