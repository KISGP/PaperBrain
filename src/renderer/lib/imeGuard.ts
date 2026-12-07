/**
 * @description IME 组词期判定单点:文本提交型 Enter/Escape 快捷行为在组词确认期间不应触发。
 * 判定键盘事件是否处于输入法组词期(组词确认的 Enter、Esc 取消组词)。
 * @param e 键盘事件(React 合成事件或原生 KeyboardEvent)。
 * @returns 组词期为 true,调用方应跳过提交/关闭类默认行为。
 * @remarks keyCode 229 为组词期事件的历史编码,Chromium 仍可能报出,与 isComposing 并检。
 */

export function isImeComposing(e: KeyboardEvent | { nativeEvent: KeyboardEvent }): boolean {
  const native = 'nativeEvent' in e
    ? e.nativeEvent
    : e
  return native.isComposing || native.keyCode === 229
}
