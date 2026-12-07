/**
 * @description 图谱视图偏好：布局模式、标签节点显隐、孤儿论文隐藏、节点尺寸、连线样式与弯度、标签文字、密度、物理松紧、环形间距；localStorage 持久化（损坏整体回退默认）。
 */

import { logger } from '@renderer/lib/logger'
import { create } from 'zustand'

const STORAGE_KEY = 'pb:graphPrefs'

/** 图谱布局模式：力导向（全部自由）/ 环形（论文固定大圆环、标签物理落环内）。 */
export type GraphLayout = 'force' | 'ring'

/** 图谱连线样式：直线 / 二次贝塞尔曲线。 */
export type GraphEdgeStyle = 'line' | 'curve'

/** 物理松紧预设：斥力与连线静止长度的档位。 */
export type GraphPhysPreset = 'compact' | 'standard' | 'loose'

/** 图谱偏好默认值。 */
const DEFAULTS: GraphPrefsValues = {
  layout: 'force',
  showTags: true,
  hideOrphans: false,
  nodeSize: 8,
  edgeStyle: 'line',
  edgeCurvature: 0.2,
  labelSize: 14,
  labelDensity: 1.2,
  hoverOnlyLabels: false,
  edgeWidth: 1,
  edgeDim: 1,
  physPreset: 'standard',
  ringSpacing: 64,
}

interface StoredPrefs {
  layout?: unknown
  showTags?: unknown
  hideOrphans?: unknown
  nodeSize?: unknown
  edgeStyle?: unknown
  edgeCurvature?: unknown
  labelSize?: unknown
  labelDensity?: unknown
  hoverOnlyLabels?: unknown
  edgeWidth?: unknown
  edgeDim?: unknown
  physPreset?: unknown
  ringSpacing?: unknown
}

interface GraphPrefsValues {
  layout: GraphLayout
  showTags: boolean
  hideOrphans: boolean
  nodeSize: number
  edgeStyle: GraphEdgeStyle
  edgeCurvature: number
  labelSize: number
  labelDensity: number
  hoverOnlyLabels: boolean
  edgeWidth: number
  edgeDim: number
  physPreset: GraphPhysPreset
  ringSpacing: number
}

/** 弯度读写统一钳制（−1–1）并保留两位小数。 */
function clampCurvature(v: number): number {
  return Math.round(Math.min(1, Math.max(-1, v)) * 100) / 100
}

/** 数值钳制到 [min, max] 并保留两位小数。 */
function clampNum(v: number, min: number, max: number): number {
  return Math.round(Math.min(max, Math.max(min, v)) * 100) / 100
}

/** 物理松紧档位校验（非法值回退 standard）。 */
function normalizePhysPreset(v: unknown): GraphPhysPreset {
  return v === 'compact' || v === 'loose'
    ? v
    : 'standard'
}

/**
 * @description 读取持久化的图谱偏好（localStorage）。
 * @returns 校验后的偏好；缺省或损坏时回退默认并记日志。
 */
function readStored(): GraphPrefsValues {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw)
      return { ...DEFAULTS }
    const parsed = JSON.parse(raw) as StoredPrefs
    const num = (v: unknown, min: number, max: number, fallback: number): number =>
      typeof v === 'number' && Number.isFinite(v)
        ? clampNum(v, min, max)
        : fallback
    return {
      layout: parsed.layout === 'ring'
        ? 'ring'
        : 'force',
      showTags: typeof parsed.showTags === 'boolean'
        ? parsed.showTags
        : true,
      hideOrphans:
        typeof parsed.hideOrphans === 'boolean'
          ? parsed.hideOrphans
          : false,
      nodeSize: num(parsed.nodeSize, 2, 10, 8),
      edgeStyle: parsed.edgeStyle === 'curve'
        ? 'curve'
        : 'line',
      edgeCurvature:
        typeof parsed.edgeCurvature === 'number' && Number.isFinite(parsed.edgeCurvature)
          ? clampCurvature(parsed.edgeCurvature)
          : DEFAULTS.edgeCurvature,
      labelSize: num(parsed.labelSize, 8, 20, 14),
      labelDensity: num(parsed.labelDensity, 0.2, 4, 1.2),
      hoverOnlyLabels: typeof parsed.hoverOnlyLabels === 'boolean'
        ? parsed.hoverOnlyLabels
        : false,
      edgeWidth: num(parsed.edgeWidth, 0.5, 3, 1),
      edgeDim: num(parsed.edgeDim, 0.05, 1, 1),
      physPreset: normalizePhysPreset(parsed.physPreset),
      ringSpacing: num(parsed.ringSpacing, 32, 128, 64),
    }
  }
  catch (e) {
    logger().warn('[graphPrefs] 偏好读取失败，回退默认', e)
    return { ...DEFAULTS }
  }
}

/**
 * @description 写回 localStorage；写失败只记日志，不阻断状态更新。
 */
function persistStored(prefs: GraphPrefsValues): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs))
  }
  catch (e) {
    logger().warn('[graphPrefs] 偏好写入失败', e)
  }
}

interface GraphPrefsState {
  /** 布局模式 */
  layout: GraphLayout
  /** 是否显示标签节点 */
  showTags: boolean
  /** 是否隐藏无标签论文（孤儿节点） */
  hideOrphans: boolean
  /** 节点统一尺寸（px，钳制 2–10） */
  nodeSize: number
  /** 连线样式 */
  edgeStyle: GraphEdgeStyle
  /** 曲线弯度（二次贝塞尔控制点偏移比例，−1–1，0=直线） */
  edgeCurvature: number
  /** 标签文字字号（px，钳制 8–20） */
  labelSize: number
  /** 标签显示密度（sigma labelDensity，越大同屏标签越多） */
  labelDensity: number
  /** 仅悬停时显示标签名 */
  hoverOnlyLabels: boolean
  /** 连线粗细（钳制 0.5–3） */
  edgeWidth: number
  /** 连线不透明度（钳制 0.05–1） */
  edgeDim: number
  /** 物理松紧档位 */
  physPreset: GraphPhysPreset
  /** 环形布局论文间距（图坐标，钳制 32–128） */
  ringSpacing: number
  toggleLayout: () => void
  toggleShowTags: () => void
  toggleHideOrphans: () => void
  setNodeSize: (v: number) => void
  setEdgeStyle: (v: GraphEdgeStyle) => void
  setEdgeCurvature: (v: number) => void
  setLabelSize: (v: number) => void
  setLabelDensity: (v: number) => void
  setHoverOnlyLabels: (v: boolean) => void
  setEdgeWidth: (v: number) => void
  setEdgeDim: (v: number) => void
  setPhysPreset: (v: GraphPhysPreset) => void
  setRingSpacing: (v: number) => void
}

/**
 * @description 偏好单一写入路径：合并增量、持久化全量并应用（防各动作漏带字段）。
 * @param set zustand 状态写入。
 * @param get zustand 状态读取。
 * @param partial 本次变更的字段。
 */
function applyPrefs(
  set: (v: Partial<GraphPrefsState>) => void,
  get: () => GraphPrefsState,
  partial: Partial<GraphPrefsValues>,
): void {
  const merged: GraphPrefsValues = {
    layout: get().layout,
    showTags: get().showTags,
    hideOrphans: get().hideOrphans,
    nodeSize: get().nodeSize,
    edgeStyle: get().edgeStyle,
    edgeCurvature: get().edgeCurvature,
    labelSize: get().labelSize,
    labelDensity: get().labelDensity,
    hoverOnlyLabels: get().hoverOnlyLabels,
    edgeWidth: get().edgeWidth,
    edgeDim: get().edgeDim,
    physPreset: get().physPreset,
    ringSpacing: get().ringSpacing,
    ...partial,
  }
  persistStored(merged)
  set(merged)
}

const initial = readStored()

/**
 * @description 图谱视图偏好状态（localStorage 持久化单一事实源）。
 */
export const useGraphPrefsStore = create<GraphPrefsState>((set, get) => ({
  layout: initial.layout,
  showTags: initial.showTags,
  hideOrphans: initial.hideOrphans,
  nodeSize: initial.nodeSize,
  edgeStyle: initial.edgeStyle,
  edgeCurvature: initial.edgeCurvature,
  labelSize: initial.labelSize,
  labelDensity: initial.labelDensity,
  hoverOnlyLabels: initial.hoverOnlyLabels,
  edgeWidth: initial.edgeWidth,
  edgeDim: initial.edgeDim,
  physPreset: initial.physPreset,
  ringSpacing: initial.ringSpacing,

  toggleLayout: () => applyPrefs(set, get, {
    layout: get().layout === 'ring'
      ? 'force'
      : 'ring',
  }),
  toggleShowTags: () => applyPrefs(set, get, { showTags: !get().showTags }),
  toggleHideOrphans: () => applyPrefs(set, get, { hideOrphans: !get().hideOrphans }),
  setNodeSize: v => applyPrefs(set, get, {
    nodeSize: clampNum(v, 2, 10),
  }),
  setEdgeStyle: v => applyPrefs(set, get, { edgeStyle: v }),
  setEdgeCurvature: v => applyPrefs(set, get, {
    edgeCurvature: clampCurvature(v),
  }),
  setLabelSize: v => applyPrefs(set, get, {
    labelSize: clampNum(v, 8, 20),
  }),
  setLabelDensity: v => applyPrefs(set, get, {
    labelDensity: clampNum(v, 0.2, 4),
  }),
  setHoverOnlyLabels: v => applyPrefs(set, get, { hoverOnlyLabels: v }),
  setEdgeWidth: v => applyPrefs(set, get, {
    edgeWidth: clampNum(v, 0.5, 3),
  }),
  setEdgeDim: v => applyPrefs(set, get, {
    edgeDim: clampNum(v, 0.05, 1),
  }),
  setPhysPreset: v => applyPrefs(set, get, {
    physPreset: normalizePhysPreset(v),
  }),
  setRingSpacing: v => applyPrefs(set, get, {
    ringSpacing: clampNum(v, 32, 128),
  }),
}))
