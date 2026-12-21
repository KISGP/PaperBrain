import { effectiveLatexShortcut, isLatexShortcutKey, LATEX_SHORTCUT_ACTIONS, type LatexShortcutDiff, type LatexShortcutId, type LatexShortcutPlatform } from '@shared/lib/latexShortcuts'
import * as monaco from 'monaco-editor'
import { KeybindingsRegistry } from 'monaco-editor/platform/keybinding/common/keybindingsRegistry.js'

/**
 * @description 当前平台决定主修饰键和 Monaco 的物理键位编码。
 */
export function latexShortcutPlatform(): LatexShortcutPlatform {
  if (/Mac|iPhone|iPad/.test(navigator.platform))
    return 'mac'
  return /Linux/.test(navigator.platform)
    ? 'linux'
    : 'windows'
}

const namedCodes: Record<string, number> = {
  Space: monaco.KeyCode.Space,
  Enter: monaco.KeyCode.Enter,
  Tab: monaco.KeyCode.Tab,
  Backspace: monaco.KeyCode.Backspace,
  Delete: monaco.KeyCode.Delete,
  Home: monaco.KeyCode.Home,
  End: monaco.KeyCode.End,
  PageUp: monaco.KeyCode.PageUp,
  PageDown: monaco.KeyCode.PageDown,
  ArrowUp: monaco.KeyCode.UpArrow,
  ArrowDown: monaco.KeyCode.DownArrow,
  ArrowLeft: monaco.KeyCode.LeftArrow,
  ArrowRight: monaco.KeyCode.RightArrow,
  Slash: monaco.KeyCode.Slash,
  Backslash: monaco.KeyCode.Backslash,
  BracketLeft: monaco.KeyCode.BracketLeft,
  BracketRight: monaco.KeyCode.BracketRight,
  Semicolon: monaco.KeyCode.Semicolon,
  Quote: monaco.KeyCode.Quote,
  Comma: monaco.KeyCode.Comma,
  Period: monaco.KeyCode.Period,
  Minus: monaco.KeyCode.Minus,
  Equal: monaco.KeyCode.Equal,
  Backquote: monaco.KeyCode.Backquote,
}

function keyCode(name: string): number {
  if (/^[A-Z]$/.test(name))
    return monaco.KeyCode.KeyA + name.charCodeAt(0) - 65
  if (/^\d$/.test(name))
    return monaco.KeyCode.Digit0 + Number(name)
  if (/^F(?:[1-9]|1[0-2])$/.test(name))
    return monaco.KeyCode.F1 + Number(name.slice(1)) - 1
  return namedCodes[name] ?? 0
}

function codeName(code: number): string | null {
  if (code >= Number(monaco.KeyCode.KeyA) && code <= Number(monaco.KeyCode.KeyZ))
    return String.fromCharCode(65 + code - monaco.KeyCode.KeyA)
  if (code >= Number(monaco.KeyCode.Digit0) && code <= Number(monaco.KeyCode.Digit9))
    return String(code - monaco.KeyCode.Digit0)
  if (code >= Number(monaco.KeyCode.F1) && code <= Number(monaco.KeyCode.F12))
    return `F${code - monaco.KeyCode.F1 + 1}`
  return Object.entries(namedCodes).find(([, value]) => value === code)?.[0] ?? null
}

function strokeName(code: number, ctrl: boolean, meta: boolean, alt: boolean, shift: boolean, platform: LatexShortcutPlatform): string | null {
  const name = codeName(code)
  if (!name)
    return null
  const parts = [
    (platform === 'mac'
      ? meta
      : ctrl) && 'Mod',
    platform === 'mac' && ctrl && 'Ctrl',
    platform !== 'mac' && meta && 'Meta',
    alt && 'Alt',
    shift && 'Shift',
    name,
  ]
  return parts.filter(Boolean).join('+')
}

/**
 * @description 将键盘事件转换为可录制的物理键名。
 * @param event 键盘事件。
 * @param platform 当前操作系统。
 * @returns 修饰键、组合输入或不支持的键返回空值。
 */
export function latexStrokeFromEvent(event: KeyboardEvent, platform: LatexShortcutPlatform): string | null {
  if (event.isComposing || event.getModifierState('AltGraph'))
    return null
  const code = /^Key[A-Z]$/.test(event.code)
    ? keyCode(event.code.slice(3))
    : /^Digit\d$/.test(event.code)
      ? keyCode(event.code.slice(5))
      : keyCode(event.code)
  return strokeName(code, event.ctrlKey, event.metaKey, event.altKey, event.shiftKey, platform)
}

/**
 * @description 将已校验的键串转换为 Monaco 键位。
 * @param key 一步或两步组合。
 * @param platform 当前操作系统。
 */
export function latexMonacoKey(key: string, platform: LatexShortcutPlatform): number {
  const strokes = key.split(' ').map((stroke) => {
    const parts = stroke.split('+')
    const code = keyCode(parts.pop() ?? '')
    return code
      | (parts.includes('Mod') || (platform !== 'mac' && parts.includes('Ctrl')) || (platform === 'mac' && parts.includes('Meta'))
        ? monaco.KeyMod.CtrlCmd
        : 0)
      | ((platform === 'mac' && parts.includes('Ctrl')) || (platform !== 'mac' && parts.includes('Meta'))
        ? monaco.KeyMod.WinCtrl
        : 0)
      | (parts.includes('Alt')
        ? monaco.KeyMod.Alt
        : 0)
      | (parts.includes('Shift')
        ? monaco.KeyMod.Shift
        : 0)
  })
  if (strokes.length === 2)
    return monaco.KeyMod.chord(strokes[0], strokes[1])
  return strokes[0] ?? 0
}

/**
 * @description 显示平台对应的快捷键名称。
 * @param key 键串，空值表示未绑定。
 * @param platform 当前操作系统。
 */
export function displayLatexKey(key: string | null, platform: LatexShortcutPlatform): string {
  if (!key)
    return '未绑定'
  const labels: Record<string, string> = {
    Mod: platform === 'mac'
      ? 'Cmd'
      : 'Ctrl',
    Slash: '/',
    Backslash: '\\',
    BracketLeft: '[',
    BracketRight: ']',
    Semicolon: ';',
    Quote: '\'',
    Comma: ',',
    Period: '.',
    Minus: '-',
    Equal: '=',
    Backquote: '`',
    ArrowUp: '↑',
    ArrowDown: '↓',
    ArrowLeft: '←',
    ArrowRight: '→',
  }
  return key.split(' ').map(stroke => stroke.split('+').map(part => labels[part] ?? part).join('+')).join(' 然后 ')
}

interface NativeRule {
  command: string
  keybinding: { chords: Array<{ keyCode: number, ctrlKey: boolean, metaKey: boolean, altKey: boolean, shiftKey: boolean }> }
  when?: { serialize: () => string }
}

/**
 * @description 读取 Monaco 注册的编辑器默认键位，供解除绑定和冲突提示使用。
 * @param platform 当前操作系统。
 * @returns 可表示为本设置键串的原生规则。
 * @remarks Monaco 未公开默认键位查询接口，升级 Monaco 时需核对注册表结构。
 */
export function latexNativeKeys(platform: LatexShortcutPlatform): Array<{ command: string, key: string }> {
  const result: Array<{ command: string, key: string }> = []
  for (const raw of KeybindingsRegistry.getDefaultKeybindings()) {
    const rule = raw as Partial<NativeRule> | null
    if (!rule?.command || !Array.isArray(rule.keybinding?.chords))
      continue
    const when = rule.when?.serialize() ?? ''
    if (when && !/editor|textInputFocus|inputFocus/i.test(when))
      continue
    const strokes = rule.keybinding.chords.map(chord => strokeName(chord.keyCode, chord.ctrlKey, chord.metaKey, chord.altKey, chord.shiftKey, platform))
    if (strokes.some(stroke => !stroke))
      continue
    const key = strokes.join(' ')
    if (isLatexShortcutKey(key))
      result.push({ command: rule.command, key })
  }
  return result
}

/**
 * @description 检查两个键位是否争用同一按键或组合前缀。
 */
export function latexKeysConflict(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b} `) || b.startsWith(`${a} `)
}

/**
 * @description 查找键位冲突并列出需解除的已配置动作。
 * @param diff 当前设置。
 * @param id 正在改键的动作。
 * @param key 新键位。
 * @param platform 当前操作系统。
 */
export function findLatexKeyConflicts(diff: LatexShortcutDiff, id: LatexShortcutId, key: string, platform: LatexShortcutPlatform): { actions: LatexShortcutId[], native: string[], reserved: boolean } {
  const nativeRules = latexNativeKeys(platform)
  const actions: LatexShortcutId[] = []
  for (const action of LATEX_SHORTCUT_ACTIONS) {
    if (action.id === id)
      continue
    const effective = effectiveLatexShortcut(diff, action.id, platform)
    const aliases = !Object.hasOwn(diff, action.id) && 'command' in action
      ? nativeRules.filter(rule => rule.command === action.command).map(rule => rule.key)
      : []
    if ([effective, ...aliases].some(value => value && latexKeysConflict(value, key)))
      actions.push(action.id)
  }
  const managed = new Set<string>(LATEX_SHORTCUT_ACTIONS.flatMap(action => 'command' in action
    ? [action.command]
    : []))
  const native = [
    ...new Set(nativeRules.filter(rule => !managed.has(rule.command) && latexKeysConflict(rule.key, key)).map(rule => rule.command)),
  ]
  const reserved = [
    'Mod+S',
    'Mod+Shift+F',
    ...(platform === 'mac'
      ? ['Ctrl+S', 'Ctrl+Shift+F']
      : ['Meta+S', 'Meta+Shift+F']),
  ].some(value => latexKeysConflict(value, key))
  return { actions, native, reserved }
}
