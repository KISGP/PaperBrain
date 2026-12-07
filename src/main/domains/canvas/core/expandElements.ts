/**
 * @description 服务侧元素格式展开为真实 Excalidraw 元素：剥离服务簿记字段、补 Excalidraw 默认值、
 * 为形状/箭头的 label/text 生成绑定文本元素、把箭头 start/end 引用合成为原生绑定、
 * 补分数索引 key。落盘 .excalidraw 文件即此输出（excalidraw.com 等第三方可直接打开）。
 * 核心算法抽取自 yctimlin/mcp_excalidraw（MIT License）。
 */

import type { ServerElement } from '@main/domains/canvas/types'
import { normalizeFontFamily } from '@main/domains/canvas/types'

export interface ExpandOptions {
  /** 由元素 id/updatedAt 派生 seed/versionNonce/updated（而非随机值），同一场景重复展开字节稳定，避免手绘笔迹每次保存抖动 */
  deterministic?: boolean
}

/**
 * @description 导出键序：身份/几何字段在前，其余按字母序——无变更的重写字节稳定。
 */
const KEY_ORDER = [
  'id',
  'type',
  'x',
  'y',
  'width',
  'height',
]

/**
 * @description 递归按键序重排对象键。
 */
export function canonicalizeKeys(v: unknown): unknown {
  if (Array.isArray(v))
    return v.map(canonicalizeKeys)
  if (v && typeof v === 'object') {
    const keys = Object.keys(v).sort((a, b) => {
      const ia = KEY_ORDER.indexOf(a)
      const ib = KEY_ORDER.indexOf(b)
      if (ia !== -1 || ib !== -1) {
        return (ia === -1
          ? KEY_ORDER.length
          : ia) - (ib === -1
          ? KEY_ORDER.length
          : ib)
      }
      return a < b
        ? -1
        : 1
    })
    const out: Record<string, unknown> = {}
    for (const k of keys) out[k] = canonicalizeKeys((v as Record<string, unknown>)[k])
    return out
  }
  return v
}

/**
 * @description Excalidraw 分数索引 key：整数段首位字母标记位数（'a'+1 位 62 进制，'b'+2 位…），必须按字符串升序。
 */
const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'

/**
 * @description 序号 n → 分数索引 key 字符串。
 */
export function orderKey(n: number): string {
  let digits = 1
  let capacity = 62
  while (n >= capacity) {
    n -= capacity
    digits++
    capacity *= 62
  }
  let key = ''
  for (let i = 0; i < digits; i++) {
    key = BASE62[n % 62] + key
    n = Math.floor(n / 62)
  }
  return String.fromCharCode('a'.charCodeAt(0) + digits - 1) + key
}

/**
 * @description FNV-1a 32 位哈希：字符串 → 稳定正整数（deterministic seed 用）。
 */
function fnv1a(str: string): number {
  let h = 0x811C9DC5
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/**
 * @description 把服务侧元素数组展开为真实 Excalidraw 元素数组。
 * @param sourceElements 服务侧元素（含 label/text/start/end 附加字段；真实元素原样通过）。
 * @param options deterministic=true 时 seed/版本号由 id 派生。
 * @returns 可直接落盘 .excalidraw 的元素数组。
 */
export function expandElementsForExport(
  sourceElements: ServerElement[],
  options: ExpandOptions = {},
): Record<string, unknown>[] {
  const { deterministic = false } = options
  const seedFor = (key: string): number =>
    deterministic
      ? (fnv1a(key) % 2147483646) + 1
      : Math.floor(Math.random() * 2147483647)
  const updatedFor = (el: Record<string, unknown>): number => {
    if (!deterministic)
      return Date.now()
    // 已有数值 updated（重新导入的场景）优先保留，保证无变更重写字节稳定
    if (typeof el.updated === 'number')
      return el.updated
    const parsed = Date.parse(String(el.updatedAt ?? el.createdAt ?? ''))
    return Number.isNaN(parsed)
      ? 1
      : parsed
  }

  const cleanedExportElements: Record<string, unknown>[] = []
  const boundTextElements: Record<string, unknown>[] = []

  // 无尺寸形状补 100×100 默认（自带几何的类型除外），避免塌缩为 0×0
  const DEFAULT_DIMENSION = 100
  const hasOwnGeometry = (type: string) => type === 'arrow' || type === 'line' || type === 'freedraw' || type === 'text'

  function makeBaseElement(el: ServerElement, rest: Record<string, unknown>): Record<string, unknown> {
    const width = rest.width ?? (hasOwnGeometry(el.type)
      ? undefined
      : DEFAULT_DIMENSION)
    const height = rest.height ?? (hasOwnGeometry(el.type)
      ? undefined
      : DEFAULT_DIMENSION)
    return {
      ...rest,
      ...(width !== undefined
        ? { width }
        : {}),
      ...(height !== undefined
        ? { height }
        : {}),
      angle: rest.angle ?? 0,
      strokeColor: rest.strokeColor ?? '#1e1e1e',
      backgroundColor: rest.backgroundColor ?? 'transparent',
      fillStyle: rest.fillStyle ?? 'solid',
      strokeWidth: rest.strokeWidth ?? 2,
      strokeStyle: rest.strokeStyle ?? 'solid',
      roughness: rest.roughness ?? 1,
      opacity: rest.opacity ?? 100,
      groupIds: rest.groupIds ?? [],
      frameId: rest.frameId ?? null,
      roundness: rest.roundness ?? (el.type === 'rectangle' || el.type === 'diamond' || el.type === 'ellipse'
        ? { type: 3 }
        : null),
      seed: rest.seed ?? seedFor(`${el.id}:seed`),
      version: rest.version ?? 1,
      versionNonce: rest.versionNonce ?? seedFor(`${el.id}:nonce`),
      isDeleted: false,
      boundElements: rest.boundElements ?? null,
      updated: updatedFor(el as unknown as Record<string, unknown>),
      link: rest.link ?? null,
      locked: rest.locked ?? false,
    }
  }

  for (const el of sourceElements) {
    // 剥离服务专有字段
    const {
      createdAt: _createdAt,
      updatedAt: _updatedAt,
      syncedAt: _syncedAt,
      source: _src,
      syncTimestamp: _syncTs,
      label,
      start,
      end,
      text,
      version: _ver,
      ...rest
    } = el as ServerElement & Record<string, unknown>

    const base = makeBaseElement(el, rest)

    // 独立文本元素：text 直挂，无尺寸时按字数估宽（~0.6×fontSize/字符，1.25 行高）
    if (el.type === 'text') {
      base.text = text ?? ''
      base.originalText = text ?? ''
      base.fontSize = rest.fontSize ?? 20
      // 0 尺寸同未测量：部分消费方按存储尺寸渲染，0 尺寸文本不可见
      if (!base.width || !base.height) {
        const lines = String(base.text).split('\n')
        const longestLine = Math.max(1, ...lines.map((l: string) => l.length))
        base.width = base.width || Math.ceil(longestLine * (base.fontSize as number) * 0.6)
        base.height = base.height || Math.ceil(lines.length * (base.fontSize as number) * 1.25)
      }
      base.fontFamily = normalizeFontFamily(rest.fontFamily) ?? 1
      // Excalidraw 自由文本默认对齐（'center' 重开时会按估算框居中偏移）
      base.textAlign = rest.textAlign ?? 'left'
      base.verticalAlign = rest.verticalAlign ?? 'top'
      base.autoResize = rest.autoResize ?? true
      base.lineHeight = rest.lineHeight ?? 1.25
      base.containerId = rest.containerId ?? null
      cleanedExportElements.push(base)
      continue
    }

    // 箭头/线：真实绑定原样保留；服务侧 start/end 引用合成原生绑定（focus 0/gap 4），
    // 否则 agent 画的箭头在 Excalidraw 里拖动形状时不跟随
    if (el.type === 'arrow' || el.type === 'line') {
      base.points = rest.points ?? [
        [0, 0],
        [100, 0],
      ]
      base.lastCommittedPoint = null
      if (rest.startBinding) {
        base.startBinding = { ...rest.startBinding, fixedPoint: rest.startBinding.fixedPoint ?? null }
      }
      else if (start?.id) {
        base.startBinding = {
          elementId: start.id,
          focus: 0,
          gap: 4,
          fixedPoint: null,
        }
      }
      else {
        base.startBinding = null
      }
      if (rest.endBinding) {
        base.endBinding = { ...rest.endBinding, fixedPoint: rest.endBinding.fixedPoint ?? null }
      }
      else if (end?.id) {
        base.endBinding = {
          elementId: end.id,
          focus: 0,
          gap: 4,
          fixedPoint: null,
        }
      }
      else {
        base.endBinding = null
      }
      base.startArrowhead = rest.startArrowhead ?? null
      base.endArrowhead = rest.endArrowhead ?? (el.type === 'arrow'
        ? 'arrow'
        : null)
      base.elbowed = rest.elbowed ?? false
    }

    // 形状/箭头的 label/text 生成绑定文本元素——已有绑定文本引用（编辑器同步或重导入场景）时跳过
    const labelText = label?.text || text
    const hasBoundText
      = Array.isArray(base.boundElements) && (base.boundElements as Array<{ type?: string }>).some(b => b?.type === 'text')
    if (labelText && !hasBoundText) {
      const textId = `${String(base.id)}-label`
      base.boundElements = [
        ...(Array.isArray(base.boundElements)
          ? (base.boundElements as unknown[])
          : []),
        { type: 'text', id: textId },
      ]

      // 文本定位：形状内居中偏上；箭头取路径中点
      let textX: number, textY: number, textW: number, textH: number
      const isArrow = el.type === 'arrow' || el.type === 'line'

      if (isArrow) {
        const pts = (base.points as [number, number][]) || [
          [0, 0],
          [100, 0],
        ]
        const lastPt = pts[pts.length - 1]
        const midX = (base.x as number) + lastPt[0] / 2
        const midY = (base.y as number) + lastPt[1] / 2
        const labelW = Math.max(labelText.length * 10, 60)
        textX = midX - labelW / 2
        textY = midY - 12
        textW = labelW
        textH = 24
      }
      else {
        const containerW = (base.width as number) ?? 160
        const containerH = (base.height as number) ?? 80
        textX = (base.x as number) + 10
        textY = (base.y as number) + containerH / 4
        textW = containerW - 20
        textH = containerH / 2
      }

      boundTextElements.push({
        id: textId,
        type: 'text',
        x: textX,
        y: textY,
        width: textW,
        height: textH,
        angle: 0,
        strokeColor: isArrow ? '#1e1e1e' : base.strokeColor,
        backgroundColor: 'transparent',
        fillStyle: 'solid',
        strokeWidth: 1,
        strokeStyle: 'solid',
        roughness: 1,
        opacity: 100,
        groupIds: [],
        frameId: null,
        roundness: null,
        seed: seedFor(`${textId}:seed`),
        version: 1,
        versionNonce: seedFor(`${textId}:nonce`),
        isDeleted: false,
        boundElements: null,
        updated: updatedFor(el as unknown as Record<string, unknown>),
        link: null,
        locked: false,
        text: labelText,
        originalText: labelText,
        fontSize: isArrow
          ? 14
          : ((rest.fontSize) ?? 16),
        fontFamily: normalizeFontFamily(rest.fontFamily) ?? 1,
        textAlign: 'center',
        verticalAlign: 'middle',
        autoResize: true,
        lineHeight: 1.25,
        containerId: base.id,
      })
    }

    cleanedExportElements.push(base)
  }

  // 形状 boundElements 补挂连接到它的箭头引用（跳过已有引用，避免重写循环累积重复）
  const shapeBoundArrows = new Map<string, { type: string, id: string }[]>()
  for (const el of cleanedExportElements) {
    const sb = el.startBinding as { elementId?: string } | null | undefined
    const eb = el.endBinding as { elementId?: string } | null | undefined
    if (sb?.elementId) {
      const arr = shapeBoundArrows.get(sb.elementId) || []
      arr.push({ type: 'arrow', id: el.id as string })
      shapeBoundArrows.set(sb.elementId, arr)
    }
    if (eb?.elementId) {
      const arr = shapeBoundArrows.get(eb.elementId) || []
      arr.push({ type: 'arrow', id: el.id as string })
      shapeBoundArrows.set(eb.elementId, arr)
    }
  }
  for (const el of cleanedExportElements) {
    const arrowBindings = shapeBoundArrows.get(el.id as string)
    if (arrowBindings) {
      const existing = new Set(
        (Array.isArray(el.boundElements)
          ? (el.boundElements as Array<{ id?: string }>)
          : []).map(b => b?.id),
      )
      const additions = arrowBindings.filter(b => !existing.has(b.id))
      if (additions.length > 0) {
        el.boundElements = [
          ...(Array.isArray(el.boundElements)
            ? (el.boundElements as unknown[])
            : []),
          ...additions,
        ]
      }
    }
  }

  // 绑定文本元素追加在父元素之后；全部元素重排 index 使文件 z 序与展开序一致
  cleanedExportElements.push(...boundTextElements)
  cleanedExportElements.forEach((el, i) => {
    el.index = orderKey(i)
  })

  return deterministic
    ? (canonicalizeKeys(cleanedExportElements) as Record<string, unknown>[])
    : cleanedExportElements
}
