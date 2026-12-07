/**
 * @description md 编辑器快捷键单一事实源：动作清单、键串归一与显示互转、录制事件转键串、
 * 按 diff 生成接管 StarterKit 内置键位的扩展。存储形态 = settings.mdShortcuts 的 diff。
 * 键串格式与 prosemirror-keymap 对齐：Mod = 平台主修饰键，单字符键区分大小写（大写隐含 Shift），"Space" 等价 " "。
 */

import type { AnyExtension, Editor } from '@tiptap/core'
import type { Level } from '@tiptap/extension-heading'
import { logger } from '@renderer/lib/logger'
import { Extension } from '@tiptap/core'
import { Blockquote } from '@tiptap/extension-blockquote'
import { Bold } from '@tiptap/extension-bold'
import { Code } from '@tiptap/extension-code'
import { CodeBlock } from '@tiptap/extension-code-block'
import { HardBreak } from '@tiptap/extension-hard-break'
import { Heading } from '@tiptap/extension-heading'
import { Highlight } from '@tiptap/extension-highlight'
import { Italic } from '@tiptap/extension-italic'
import { BulletList, OrderedList } from '@tiptap/extension-list'
import { Strike } from '@tiptap/extension-strike'
import { Subscript } from '@tiptap/extension-subscript'
import { Superscript } from '@tiptap/extension-superscript'
import { Underline } from '@tiptap/extension-underline'
import { UndoRedo } from '@tiptap/extensions'

/**
 * @description 单个可配置动作（键串与 tiptap addKeyboardShortcuts 同格式）。
 */
export interface MdShortcutAction {
  /** 存储键（settings.mdShortcuts 的字段名） */
  id: string
  /** 设置页显示名 */
  label: string
  /** 内置默认键串 */
  defaultKey: string
  /** 默认态下同动作的内置别名键串（动作被改键时随主键一并让位，录回默认时随主键一并恢复） */
  aliasKeys: string[]
  /** 仅整页笔记（doc 模式）编辑器生效 */
  docOnly: boolean
}

/**
 * @description 全部可配置动作（设置页行序即此序）。
 */
export const MD_SHORTCUT_ACTIONS: readonly MdShortcutAction[] = [
  {
    id: 'bold',
    label: '粗体',
    defaultKey: 'Mod-b',
    aliasKeys: ['Mod-B'],
    docOnly: false,
  },
  {
    id: 'italic',
    label: '斜体',
    defaultKey: 'Mod-i',
    aliasKeys: ['Mod-I'],
    docOnly: false,
  },
  {
    id: 'underline',
    label: '下划线',
    defaultKey: 'Mod-u',
    aliasKeys: ['Mod-U'],
    docOnly: false,
  },
  {
    id: 'strike',
    label: '删除线',
    defaultKey: 'Mod-Shift-s',
    aliasKeys: [],
    docOnly: false,
  },
  {
    id: 'code',
    label: '行内代码',
    defaultKey: 'Mod-e',
    aliasKeys: [],
    docOnly: false,
  },
  {
    id: 'blockquote',
    label: '引用',
    defaultKey: 'Mod-Shift-b',
    aliasKeys: [],
    docOnly: false,
  },
  {
    id: 'heading1',
    label: '一级标题',
    defaultKey: 'Mod-Alt-1',
    aliasKeys: [],
    docOnly: false,
  },
  {
    id: 'heading2',
    label: '二级标题',
    defaultKey: 'Mod-Alt-2',
    aliasKeys: [],
    docOnly: false,
  },
  {
    id: 'heading3',
    label: '三级标题',
    defaultKey: 'Mod-Alt-3',
    aliasKeys: [],
    docOnly: false,
  },
  {
    id: 'bulletList',
    label: '无序列表',
    defaultKey: 'Mod-Shift-8',
    aliasKeys: [],
    docOnly: false,
  },
  {
    id: 'orderedList',
    label: '有序列表',
    defaultKey: 'Mod-Shift-7',
    aliasKeys: [],
    docOnly: false,
  },
  {
    id: 'codeBlock',
    label: '代码块',
    defaultKey: 'Mod-Alt-c',
    aliasKeys: [],
    docOnly: false,
  },
  {
    id: 'hardBreak',
    label: '硬换行',
    defaultKey: 'Mod-Enter',
    aliasKeys: ['Shift-Enter'],
    docOnly: false,
  },
  {
    id: 'undo',
    label: '撤销',
    defaultKey: 'Mod-z',
    aliasKeys: ['Mod-я'],
    docOnly: false,
  },
  {
    id: 'redo',
    label: '重做',
    defaultKey: 'Shift-Mod-z',
    aliasKeys: ['Mod-y', 'Shift-Mod-я'],
    docOnly: false,
  },
  {
    id: 'findReplace',
    label: '查找替换',
    defaultKey: 'Mod-f',
    aliasKeys: [],
    docOnly: true,
  },
  {
    id: 'highlight',
    label: '高亮',
    defaultKey: 'Mod-Shift-h',
    aliasKeys: ['Mod-Shift-H'],
    docOnly: true,
  },
  {
    id: 'superscript',
    label: '上标',
    defaultKey: 'Mod-.',
    aliasKeys: [],
    docOnly: true,
  },
  {
    id: 'subscript',
    label: '下标',
    defaultKey: 'Mod-,',
    aliasKeys: [],
    docOnly: true,
  },
  {
    id: 'insertTable',
    label: '插入表格',
    defaultKey: 'Mod-Alt-t',
    aliasKeys: ['Mod-Alt-T'],
    docOnly: true,
  },
  {
    id: 'insertMath',
    label: '插入公式',
    defaultKey: 'Mod-Alt-m',
    aliasKeys: ['Mod-Alt-M'],
    docOnly: true,
  },
  {
    id: 'toggleToc',
    label: '目录开关',
    defaultKey: 'Mod-Alt-o',
    aliasKeys: ['Mod-Alt-O'],
    docOnly: true,
  },
]

/**
 * @description 动作 id → 命令执行（返回是否已处理）。
 */
const MD_COMMANDS: Record<string, (editor: Editor) => boolean> = {
  bold: e => e.commands.toggleBold(),
  italic: e => e.commands.toggleItalic(),
  underline: e => e.commands.toggleUnderline(),
  strike: e => e.commands.toggleStrike(),
  code: e => e.commands.toggleCode(),
  blockquote: e => e.commands.toggleBlockquote(),
  heading1: e => e.commands.toggleHeading({ level: 1 }),
  heading2: e => e.commands.toggleHeading({ level: 2 }),
  heading3: e => e.commands.toggleHeading({ level: 3 }),
  bulletList: e => e.commands.toggleBulletList(),
  orderedList: e => e.commands.toggleOrderedList(),
  codeBlock: e => e.commands.toggleCodeBlock(),
  hardBreak: e => e.commands.setHardBreak(),
  undo: e => e.commands.undo(),
  redo: e => e.commands.redo(),
  highlight: e => e.commands.toggleHighlight(),
  superscript: e => e.commands.toggleSuperscript(),
  subscript: e => e.commands.toggleSubscript(),
  insertTable: e =>
    e.commands.insertTable({ rows: 3, cols: 3, withHeaderRow: true }),
  // 插入空行内公式节点，之后可通过方向键进入源码编辑。
  insertMath: (e) => {
    const position = e.state.selection.from
    if (!e.commands.insertContent({ type: 'math_inline' }))
      return false
    return e.commands.setNodeSelection(position)
  },
}

/**
 * @description 按 id 取动作定义；未知 id 返回 null。
 */
function actionById(id: string): MdShortcutAction | null {
  return MD_SHORTCUT_ACTIONS.find(a => a.id === id) ?? null
}

/**
 * @description 校验键串格式：至少一个修饰符前缀 + 非空键名。
 */
function isValidKeyString(key: string): boolean {
  return /^(?:(?:Mod|Alt|Shift|Meta)-)+[^-]+$/.test(key)
}

/**
 * @description 稳定空 diff（避免无差异配置触发无谓的编辑器重建）。
 */
export const EMPTY_MD_SHORTCUT_DIFF: MdShortcutDiff = {}

/**
 * @description settings.mdShortcuts 的存储形态：仅存非默认项，null = 清除绑定。
 */
export type MdShortcutDiff = Record<string, string | null>

/**
 * @description 归一 settings 读出的 mdShortcuts 原始值：丢弃未知 id、非法键串与等于默认值的冗余项。
 * @param raw 不可信输入。
 * @returns 合法 diff；无合法项时为空对象。
 */
export function normalizeMdShortcutDiff(raw: unknown): MdShortcutDiff {
  const out: MdShortcutDiff = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return out
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    const action = actionById(id)
    if (!action) {
      logger().warn(`[md-shortcuts] 未知动作 id 已忽略：${id}`)
      continue
    }
    if (value === null) {
      out[id] = null
      continue
    }
    if (
      typeof value === 'string'
      && isValidKeyString(value)
      && value !== action.defaultKey
    ) {
      out[id] = value
      continue
    }
    logger().warn(
      `[md-shortcuts] 动作 ${id} 的非法键位已忽略：${String(value)}`,
    )
  }
  return out
}

/**
 * @description 取动作当前生效键位；null = 已清除绑定。
 */
export function effectiveMdBinding(
  diff: MdShortcutDiff,
  action: MdShortcutAction,
): string | null {
  return action.id in diff
    ? (diff[action.id] ?? null)
    : action.defaultKey
}

/**
 * @description 键串修饰符到显示名（Mod 在 mdKeyDisplay 内按平台单独解析）。
 */
const KEY_DISPLAY_MODS: Record<string, string> = {
  Alt: 'Alt',
  Shift: 'Shift',
  Meta: 'Meta',
}

/**
 * @description 键串转显示文本。
 * @param key null = 已清除绑定。
 * @returns 「Ctrl+Shift+B」样式文本；null 显示「无键」。
 */
export function mdKeyDisplay(key: string | null): string {
  if (key === null)
    return '无键'
  const mac
    = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform)
  return key
    .split('-')
    .map((part) => {
      if (part === 'Mod')
        return mac ? 'Cmd' : 'Ctrl'
      if (part in KEY_DISPLAY_MODS)
        return KEY_DISPLAY_MODS[part]
      if (part === 'Space')
        return 'Space'
      return part.length === 1
        ? part.toUpperCase()
        : part
    })
    .join('+')
}

/**
 * @description 键串是否满足录制要求：须含主修饰键或 Alt，防止吞掉普通打字键。
 * @param key 归一后的键串。
 */
export function isRecordableKey(key: string): boolean {
  const parts = key.split('-')
  return parts.includes('Mod') || parts.includes('Alt')
}

/**
 * @description 键盘事件转键串；修饰符按 Mod/Alt/Shift/Meta 固定顺序，纯修饰键与输入法组合中返回 null（继续等待）。
 * 带 Shift 产生的字符（数字行符号等）回退到基准键名并显式携带 Shift，与 tiptap 默认键串字面对齐。
 */
export function recordedKeyFromEvent(e: KeyboardEvent): string | null {
  if (e.isComposing)
    return null
  const key = e.key
  if (key === 'Control' || key === 'Shift' || key === 'Alt' || key === 'Meta')
    return null
  const parts: string[] = []
  if (e.ctrlKey)
    parts.push('Mod')
  if (e.altKey)
    parts.push('Alt')
  if (e.shiftKey)
    parts.push('Shift')
  if (e.metaKey)
    parts.push('Meta')
  let base = key
  if (key === ' ') {
    base = 'Space'
  }
  else if (key.length === 1 && e.shiftKey) {
    // 数字行按 Shift 产出符号（如 Shift+7 → "&"）：回退基准数字使键串与默认表字面对齐
    const codeDigit = /^Digit(\d)$/.exec(e.code)?.[1]
    if (codeDigit)
      base = codeDigit
  }
  return [...parts, base].join('-')
}

/**
 * @description 计算把 key 分配给动作 id 后的存储 diff 与被覆盖动作。
 * 覆盖语义：占用该键的其他动作（含默认态动作的别名键）回退为无键；录回默认键 = 回到默认（删 diff 项）。
 * @param diff 当前快捷键差异。
 * @param id 接收新键位的动作 id。
 * @param key 新键串（已过 isRecordableKey 校验）。
 * @returns overridden = 被覆盖动作 id → 动作名。
 */
export function resolveAssignments(
  diff: MdShortcutDiff,
  id: string,
  key: string,
): { next: MdShortcutDiff, overridden: Record<string, string> } {
  const next: MdShortcutDiff = { ...diff }
  const overridden: Record<string, string> = {}
  const target = actionById(id)
  if (!target)
    return { next, overridden }
  for (const a of MD_SHORTCUT_ACTIONS) {
    if (a.id === id)
      continue
    const eff = effectiveMdBinding(diff, a)
    const occupied
      = eff === null
        ? []
        : eff === a.defaultKey
          ? [eff, ...a.aliasKeys]
          : [eff]
    if (occupied.includes(key)) {
      next[a.id] = null
      overridden[a.id] = a.label
    }
  }
  if (key === target.defaultKey)
    delete next[id]
  else next[id] = key
  return { next, overridden }
}

/**
 * @description owner 扩展分组：option = StarterKit 关闭开关键名（standalone 无对应开关传 null），actions = 归属动作 id。
 */
interface MdShortcutOwner {
  option: string | null
  extension: AnyExtension
  actions: string[]
  /** 非 StarterKit 托管的独立扩展：无偏离默认时也随装配返回（doc 变体可携带序列化规则） */
  standalone?: boolean
}

/**
 * @description owner 分组表（与 MD_COMMANDS 的动作 id 对应）。
 */
const MD_SHORTCUT_OWNERS: MdShortcutOwner[] = [
  {
    option: 'bold',
    extension: Bold,
    actions: ['bold'],
  },
  {
    option: 'italic',
    extension: Italic,
    actions: ['italic'],
  },
  {
    option: 'underline',
    extension: Underline,
    actions: ['underline'],
  },
  {
    option: 'strike',
    extension: Strike,
    actions: ['strike'],
  },
  {
    option: 'code',
    extension: Code,
    actions: ['code'],
  },
  {
    option: 'blockquote',
    extension: Blockquote,
    actions: ['blockquote'],
  },
  {
    option: 'heading',
    extension: Heading,
    actions: ['heading1', 'heading2', 'heading3'],
  },
  {
    option: 'bulletList',
    extension: BulletList,
    actions: ['bulletList'],
  },
  {
    option: 'orderedList',
    extension: OrderedList,
    actions: ['orderedList'],
  },
  {
    option: 'codeBlock',
    extension: CodeBlock,
    actions: ['codeBlock'],
  },
  {
    option: 'hardBreak',
    extension: HardBreak,
    actions: ['hardBreak'],
  },
  {
    option: 'undoRedo',
    extension: UndoRedo,
    actions: ['undo', 'redo'],
  },
  {
    option: null,
    extension: Highlight,
    actions: ['highlight'],
    standalone: true,
  },
  {
    option: null,
    extension: Superscript,
    actions: ['superscript'],
    standalone: true,
  },
  {
    option: null,
    extension: Subscript,
    actions: ['subscript'],
    standalone: true,
  },
]

/**
 * @description 生成接管后的 owner 扩展：父级键位表为底，对动作键位做增量增删。
 * 动作保持默认 = 父级原样（含别名与行为键）；改键 = 新键生效、默认键与别名让位；清除 = 键位全部移除。
 * standalone owner 的底座用 doc 变体扩展（可携带序列化规则），无偏离时原样返回变体本体。
 * @param owner 承载对应快捷键的扩展分组。
 * @param diff 当前快捷键差异。
 * @param headingLevels 须与编辑器 StarterKit 的 heading 配置一致。
 * @param docVariant 仅 standalone 分组传入的 doc 变体扩展。
 * @returns 非 standalone 且无偏离默认时返回 null。
 */
function buildOwnerExtension(
  owner: MdShortcutOwner,
  diff: MdShortcutDiff,
  headingLevels: Level[],
  docVariant?: AnyExtension,
): AnyExtension | null {
  const base = owner.standalone
    ? (docVariant ?? null)
    : owner.extension
  if (!base)
    return null
  const managed = owner.actions
    .map(id => actionById(id))
    .filter((a): a is MdShortcutAction => !!a)
    .map(a => ({
      action: a,
      eff: effectiveMdBinding(diff, a),
    }))
  const takeover = managed.some(({ action, eff }) => eff !== action.defaultKey)
  if (!takeover)
    return owner.standalone ? base : null
  // AnyExtension 是 Extension|Node|Mark 联合，extend/configure 签名互不兼容；经单点收窄调用
  /* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument -- 同一联合签名问题的单点豁免 */
  const extensible = base as any
  const extended = extensible.extend({
    addKeyboardShortcuts() {
      const parent = (this.parent?.() ?? {}) as Record<string, unknown>
      const map: Record<string, unknown> = { ...parent }
      for (const { action, eff } of managed) {
        if (eff === action.defaultKey)
          continue
        for (const k of [action.defaultKey, ...action.aliasKeys]) delete map[k]
        if (eff !== null) {
          map[eff] = () => {
            const run = MD_COMMANDS[action.id]
            return run
              ? run(this.editor)
              : false
          }
        }
      }
      return map as Record<string, () => boolean>
    },
  }) as AnyExtension
  /* eslint-enable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument */
  if (owner.option === 'heading')
    return extended.configure({ levels: headingLevels })
  return extended
}

/**
 * @description 回调型键位扩展：键按下时执行调用方回调（查找/目录这类「切面板」动作，无编辑器命令可派发）。
 * @param name 扩展名（须唯一）。
 */
function buildCallbackShortcutExtension(
  name: string,
  key: string,
  onRun: () => void,
): AnyExtension {
  return Extension.create({
    name,
    addKeyboardShortcuts() {
      return {
        [key]: () => {
          onRun()
          return true
        },
      }
    },
  })
}

/**
 * @description buildMdShortcutExtensions 的选项。
 */
interface BuildOptions {
  /** 查找替换面板开关回调（doc 模式传入；缺省不注册查找键位） */
  onFindToggle?: () => void
  /** 目录侧边栏开关回调（doc 模式传入；缺省不注册目录键位） */
  onTocToggle?: () => void
  /** 标题层级（须与编辑器 StarterKit 的 heading levels 一致） */
  headingLevels: Level[]
  /** 整页笔记（doc 模式）编辑器；控制 standalone owner 与插入类键位的装配 */
  doc?: boolean
  /** standalone owner 的 doc 变体扩展（动作 id → 变体；变体可携带序列化规则等 doc 专属配置） */
  docVariants?: Record<string, AnyExtension>
}

/**
 * @description 插入类动作键位扩展：命令无 owner 扩展承载原生键位，按生效键直接注册（清除绑定时不注册）。
 * @param id 须在 MD_COMMANDS 有对应命令。
 */
function buildInsertExtension(id: string, key: string): AnyExtension {
  return Extension.create({
    name: `mdInsertShortcut_${id}`,
    addKeyboardShortcuts() {
      return {
        [key]: () => {
          const run = MD_COMMANDS[id]
          return run
            ? run(this.editor)
            : false
        },
      }
    },
  })
}

/**
 * @description 插入类动作 id（doc 模式专属，键位经 buildInsertExtension 注册）。
 */
const MD_INSERT_ACTION_IDS = ['insertTable', 'insertMath'] as const

/**
 * @description 按存储 diff 生成本次编辑器装配所需的快捷键改动：
 * 仅偏离默认的 owner 扩展被接管（StarterKit 对应项关闭后放入接管版），查找替换与插入类键按需注册。
 */
export function buildMdShortcutExtensions(
  diff: MdShortcutDiff,
  opts: BuildOptions,
): { starterKitDisable: Record<string, false>, extensions: AnyExtension[] } {
  const starterKitDisable: Record<string, false> = {}
  const extensions: AnyExtension[] = []
  for (const owner of MD_SHORTCUT_OWNERS) {
    if (owner.standalone && !opts.doc)
      continue
    const ext = buildOwnerExtension(
      owner,
      diff,
      opts.headingLevels,
      owner.standalone ? opts.docVariants?.[owner.actions[0]] : undefined,
    )
    if (!ext)
      continue
    if (owner.option)
      starterKitDisable[owner.option] = false
    extensions.push(ext)
  }
  const findAction = actionById('findReplace')
  if (
    opts.onFindToggle
    && findAction
    && effectiveMdBinding(diff, findAction) !== null
  ) {
    extensions.push(
      buildCallbackShortcutExtension(
        'mdFindShortcut',
        effectiveMdBinding(diff, findAction)!,
        opts.onFindToggle,
      ),
    )
  }
  const tocAction = actionById('toggleToc')
  if (
    opts.onTocToggle
    && tocAction
    && effectiveMdBinding(diff, tocAction) !== null
  ) {
    extensions.push(
      buildCallbackShortcutExtension(
        'mdTocShortcut',
        effectiveMdBinding(diff, tocAction)!,
        opts.onTocToggle,
      ),
    )
  }
  if (opts.doc) {
    for (const id of MD_INSERT_ACTION_IDS) {
      const action = actionById(id)
      if (!action)
        continue
      const key = effectiveMdBinding(diff, action)
      if (key !== null)
        extensions.push(buildInsertExtension(id, key))
    }
  }
  return { starterKitDisable, extensions }
}
