/**
 * @description LaTeX 快捷键动作与键串的共同契约，设置读写和编辑器使用同一清单。
 */
export const LATEX_SHORTCUT_ACTIONS = [
  {
    id: 'comment',
    label: '切换行注释',
    group: 'edit',
    command: 'editor.action.commentLine',
    key: 'Mod+Slash',
  },
  {
    id: 'copyUp',
    label: '向上复制行',
    group: 'edit',
    command: 'editor.action.copyLinesUpAction',
    key: 'Alt+Shift+ArrowUp',
    linux: 'Mod+Alt+Shift+ArrowUp',
  },
  {
    id: 'copyDown',
    label: '向下复制行',
    group: 'edit',
    command: 'editor.action.copyLinesDownAction',
    key: 'Alt+Shift+ArrowDown',
    linux: 'Mod+Alt+Shift+ArrowDown',
  },
  {
    id: 'moveUp',
    label: '向上移动行',
    group: 'edit',
    command: 'editor.action.moveLinesUpAction',
    key: 'Alt+ArrowUp',
  },
  {
    id: 'moveDown',
    label: '向下移动行',
    group: 'edit',
    command: 'editor.action.moveLinesDownAction',
    key: 'Alt+ArrowDown',
  },
  {
    id: 'deleteLine',
    label: '删除行',
    group: 'edit',
    command: 'editor.action.deleteLines',
    key: 'Mod+Shift+K',
  },
  {
    id: 'indent',
    label: '缩进',
    group: 'edit',
    command: 'editor.action.indentLines',
    key: 'Mod+BracketRight',
  },
  {
    id: 'outdent',
    label: '取消缩进',
    group: 'edit',
    command: 'editor.action.outdentLines',
    key: 'Mod+BracketLeft',
  },
  {
    id: 'find',
    label: '查找',
    group: 'edit',
    command: 'actions.find',
    key: 'Mod+F',
  },
  {
    id: 'replace',
    label: '替换',
    group: 'edit',
    command: 'editor.action.startFindReplaceAction',
    key: 'Mod+H',
    mac: 'Mod+Alt+F',
  },
  {
    id: 'undo',
    label: '撤销',
    group: 'edit',
    command: 'undo',
    key: 'Mod+Z',
  },
  {
    id: 'redo',
    label: '重做',
    group: 'edit',
    command: 'redo',
    key: 'Mod+Y',
    mac: 'Mod+Shift+Z',
  },
  {
    id: 'bold',
    label: '加粗',
    group: 'insert',
    key: 'Mod+B',
  },
  {
    id: 'italic',
    label: '斜体',
    group: 'insert',
    key: 'Mod+I',
  },
  {
    id: 'inlineMath',
    label: '行内公式',
    group: 'insert',
    key: 'Mod+Alt+M',
  },
  {
    id: 'equation',
    label: '独立公式',
    group: 'insert',
    key: 'Mod+K E',
  },
  {
    id: 'section',
    label: '章节',
    group: 'insert',
    key: 'Mod+K S',
  },
  {
    id: 'subsection',
    label: '子章节',
    group: 'insert',
    key: 'Mod+K U',
  },
  {
    id: 'cite',
    label: '引用文献',
    group: 'insert',
    key: 'Mod+K C',
  },
  {
    id: 'ref',
    label: '交叉引用',
    group: 'insert',
    key: 'Mod+K R',
  },
  {
    id: 'environment',
    label: '环境',
    group: 'insert',
    key: 'Mod+K N',
  },
] as const

/**
 * @description LaTeX 快捷键动作标识。
 */
export type LatexShortcutId = typeof LATEX_SHORTCUT_ACTIONS[number]['id']

/**
 * @description 键位差异。缺项使用默认键，空值解除绑定。
 */
export type LatexShortcutDiff = Partial<Record<LatexShortcutId, string | null>>

/**
 * @description 默认键位的操作系统分支。
 */
export type LatexShortcutPlatform = 'windows' | 'mac' | 'linux'

const namedKeys = new Set([
  'Space',
  'Enter',
  'Tab',
  'Backspace',
  'Delete',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Slash',
  'Backslash',
  'BracketLeft',
  'BracketRight',
  'Semicolon',
  'Quote',
  'Comma',
  'Period',
  'Minus',
  'Equal',
  'Backquote',
])

/**
 * @description 判断键串是否为可存储的一步或两步组合，首步必须包含主修饰键。
 * @param value 待校验的键串。
 */
export function isLatexShortcutKey(value: unknown): value is string {
  if (typeof value !== 'string')
    return false
  const strokes = value.split(' ')
  if (strokes.length < 1 || strokes.length > 2)
    return false
  return strokes.every((stroke, index) => {
    const parts = stroke.split('+')
    const key = parts.pop() ?? ''
    const modifiers = ['Mod', 'Ctrl', 'Meta', 'Alt', 'Shift']
    const ordered = modifiers.filter(modifier => parts.includes(modifier))
    return parts.join('+') === ordered.join('+')
      && (index > 0 || parts.some(part => part !== 'Shift'))
      && (/^[A-Z0-9]$/.test(key) || /^F(?:[1-9]|1[0-2])$/.test(key) || namedKeys.has(key))
  })
}

/**
 * @description 清理持久化键位，忽略未知动作和非法键串。
 * @param raw 设置中的原始值。
 * @returns 可用的键位差异。
 */
export function normalizeLatexShortcutDiff(raw: unknown): LatexShortcutDiff {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return {}
  const result: LatexShortcutDiff = {}
  const values = raw as Record<string, unknown>
  for (const action of LATEX_SHORTCUT_ACTIONS) {
    const value = values[action.id]
    if (value === null || isLatexShortcutKey(value))
      result[action.id] = value
  }
  return result
}

/**
 * @description 读取指定动作在当前平台的默认键位。
 * @param id 动作标识。
 * @param platform 当前操作系统。
 */
export function defaultLatexShortcut(id: LatexShortcutId, platform: LatexShortcutPlatform): string {
  const action = LATEX_SHORTCUT_ACTIONS.find(item => item.id === id)!
  if (platform === 'mac' && 'mac' in action)
    return action.mac
  if (platform === 'linux' && 'linux' in action)
    return action.linux
  return action.key
}

/**
 * @description 读取动作当前生效的键位。
 * @param diff 已归一化的键位差异。
 * @param id 动作标识。
 * @param platform 当前操作系统。
 */
export function effectiveLatexShortcut(diff: LatexShortcutDiff, id: LatexShortcutId, platform: LatexShortcutPlatform): string | null {
  return Object.hasOwn(diff, id)
    ? diff[id] ?? null
    : defaultLatexShortcut(id, platform)
}
