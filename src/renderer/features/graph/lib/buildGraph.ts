/**
 * @description 图谱构图：GraphPayload + 标签字典 + 偏好 → 期望节点/边集 → graphology Graph 增量同步。
 * 论文与标签为节点、挂接关系为边；节点统一尺寸（类型靠配色区分）。
 */

import type Graph from 'graphology'
import { type GraphPaper, type Tag } from '@shared/types'

/** 图谱配色（自 @theme 令牌运行时解析；sigma 画布需要具体色值）。 */
export interface GraphColors {
  paper: string
  tag: string
  edge: string
  label: string
  /** 淡色文字（悬停淡化时其余节点标签用） */
  faint: string
}

/** 期望图结构（纯数据；与 Graph 实例解耦，供增量同步与统计共用）。 */
export interface DesiredGraph {
  papers: Array<{ id: string, label: string, size: number, tagIds: string[] }>
  tags: Array<{ id: string, label: string, size: number }>
}

const NODE_SIZE = 4
const PAPER_LABEL_MAX = 36
const TAG_LABEL_MAX = 24
/** 首次铺开的环形半径系数：r = k·√n，保证初始不重合并留给 FA2 收敛。 */
const RING_RADIUS_K = 14

/**
 * @description 截断展示标签（超长补省略号）。
 */
function truncateLabel(text: string, max: number): string {
  const s = text.trim() || '未命名'
  return [...s].length > max
    ? `${[...s].slice(0, max).join('')}…`
    : s
}

/**
 * @description 由载荷与偏好派生期望图结构：孤儿过滤、标签聚焦过滤、标签直接挂接计数、统一节点尺寸。
 * @param papers 全库论文载荷。
 * @param tags 标签字典（名称解析与合法 id 过滤）。
 * @param opts 显隐偏好（标签节点显隐 / 孤儿论文隐藏 / 标签聚焦：非空时论文收窄为挂接该标签者，标签节点只留该标签 / 节点统一尺寸，缺省 NODE_SIZE）。
 */
export function computeDesiredGraph(
  papers: GraphPaper[],
  tags: Tag[],
  opts: {
    showTags: boolean
    hideOrphans: boolean
    tagFocus?: string | null
    nodeSize?: number
  },
): DesiredGraph {
  const known = new Set(tags.map(t => t.id))
  const tagName = new Map(tags.map(t => [t.id, t.name]))
  const focus = opts.tagFocus ?? null
  const nodeSize = opts.nodeSize ?? NODE_SIZE
  const rows = papers.filter(
    p =>
      (!opts.hideOrphans || (p.tagIds?.length ?? 0) > 0)
      && (!focus || (p.tagIds ?? []).includes(focus)),
  )
  const counts = new Map<string, number>()
  for (const p of rows) {
    for (const tid of new Set(p.tagIds ?? [])) {
      if (!known.has(tid))
        continue
      counts.set(tid, (counts.get(tid) ?? 0) + 1)
    }
  }
  const out: DesiredGraph = {
    papers: rows.map((p) => {
      const tagIds = [
        ...new Set(p.tagIds ?? []),
      ].filter(id => known.has(id))
      return {
        id: p.id,
        label: truncateLabel(p.title ?? '', PAPER_LABEL_MAX),
        size: nodeSize,
        tagIds,
      }
    }),
    tags: [],
  }
  if (opts.showTags) {
    out.tags = [...counts]
      .filter(([id, n]) => n > 0 && (!focus || id === focus))
      .map(([id, _n]) => ({
        id,
        label: truncateLabel(tagName.get(id) ?? '', TAG_LABEL_MAX),
        size: nodeSize,
      }))
  }
  return out
}

/**
 * @description 新节点落点：空图按环形铺开，增量加入时在原点附近随机小扰动。
 */
function spawnPosition(
  orderBefore: number,
  totalPlanned: number,
  index: number,
): {
  x: number
  y: number
} {
  if (orderBefore === 0) {
    const angle = (index / Math.max(1, totalPlanned)) * Math.PI * 2
    const r = RING_RADIUS_K * Math.sqrt(Math.max(1, totalPlanned))
    return { x: Math.cos(angle) * r, y: Math.sin(angle) * r }
  }
  const angle = Math.random() * Math.PI * 2
  const r = Math.random() * 40
  return { x: Math.cos(angle) * r, y: Math.sin(angle) * r }
}

/**
 * @description 把期望结构增量同步进 Graph 实例：既有节点位置保留（切换开关/字典变化不重排）。
 * 增量加入的新节点在连边后落位到既有邻居质心附近的环带上（无邻居的孤儿落在图质心外围），
 * 供钉住式收敛把新节点推进空隙；空图首建仍整体环形铺开。
 * @param graph 图实例（可复用）。
 * @param desired 期望图结构。
 * @param colors 节点与边配色。
 * @returns addedCount=新加入节点数（0=结构无变化，调用方可跳过收敛）；
 *          entering=新加入 id 列表（淡入）；leaving=待移除 id 列表（淡出后调用方删除）。
 */
export function syncGraph(
  graph: Graph,
  desired: DesiredGraph,
  colors: GraphColors,
): { addedCount: number, entering: string[], leaving: string[] } {
  const orderBefore = graph.order
  const totalPlanned = desired.papers.length + desired.tags.length
  const desiredIds = new Set([
    ...desired.papers.map(p => p.id),
    ...desired.tags.map(t => t.id),
  ])
  // 离开集先行判定；其节点与连线保留到淡出完成，边重建时跳过涉离开节点的边
  const leaving: string[] = []
  if (orderBefore > 0) {
    graph.forEachNode((id) => {
      if (!desiredIds.has(id))
        leaving.push(id)
    })
  }
  const leavingSet = new Set(leaving)
  const links = new Map(desired.papers.map(p => [
    p.id,
    new Set(p.tagIds),
  ]))
  for (const e of graph.edges()) {
    const [s, t] = graph.extremities(e)
    if (leavingSet.has(s) || leavingSet.has(t))
      continue
    if (!links.get(s)?.has(t) && !links.get(t)?.has(s))
      graph.dropEdge(e)
    else if (graph.getEdgeAttribute(e, 'color') !== colors.edge)
      graph.setEdgeAttribute(e, 'color', colors.edge)
  }

  const added: string[] = []
  const upsertNode = (
    id: string,
    paint: { size: number, label: string, color: string },
    kind: 'paper' | 'tag',
  ): void => {
    const attrs = {
      size: paint.size,
      label: paint.label,
      color: paint.color,
      labelColor: colors.label,
      kind,
    }
    if (graph.hasNode(id)) {
      graph.mergeNodeAttributes(id, attrs)
      return
    }
    const { x, y } = spawnPosition(orderBefore, totalPlanned, added.length)
    graph.addNode(id, { x, y, ...attrs })
    added.push(id)
  }
  for (const p of desired.papers) {
    upsertNode(
      p.id,
      { size: p.size, label: p.label, color: colors.paper },
      'paper',
    )
  }
  for (const t of desired.tags) {
    upsertNode(
      t.id,
      { size: t.size, label: t.label, color: colors.tag },
      'tag',
    )
  }
  for (const p of desired.papers) {
    for (const tid of p.tagIds) {
      if (
        graph.hasNode(tid)
        && !leavingSet.has(tid)
        && !graph.hasEdge(p.id, tid)
      ) {
        graph.addEdge(p.id, tid, { size: 1, color: colors.edge })
      }
    }
  }

  if (orderBefore > 0 && added.length > 0) {
    let sumX = 0
    let sumY = 0
    graph.forEachNode((_id, attrs) => {
      sumX += attrs.x as number
      sumY += attrs.y as number
    })
    const cx = sumX / graph.order
    const cy = sumY / graph.order
    added.forEach((id, i) => {
      const angle = (i / added.length) * Math.PI * 2
      const nb = graph.neighbors(id)
      let nx = cx
      let ny = cy
      let radius = 150 + Math.random() * 40
      if (nb.length > 0) {
        let tx = 0
        let ty = 0
        for (const t of nb) {
          tx += graph.getNodeAttribute(t, 'x') as number
          ty += graph.getNodeAttribute(t, 'y') as number
        }
        nx = tx / nb.length
        ny = ty / nb.length
        radius = 52 + Math.random() * 26
      }
      graph.setNodeAttribute(id, 'x', nx + Math.cos(angle) * radius)
      graph.setNodeAttribute(id, 'y', ny + Math.sin(angle) * radius)
    })
  }
  return {
    addedCount: added.length,
    entering: added,
    leaving,
  }
}

/**
 * @description 邻接索引（悬停高亮用；键=节点 id，值=直接邻居集合）。
 */
export function nodeAdjacency(graph: Graph): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>()
  graph.forEachNode(id => out.set(id, new Set()))
  graph.forEachEdge((_edge, attrs, source, target) => {
    out.get(source)?.add(target)
    out.get(target)?.add(source)
  })
  return out
}

/** 环形布局参数：相邻论文弧距/最小半径（小文库不至于缩成一团）/标签约束半径内缩量。 */
const RING_SPACING = 64
const RING_MIN_RADIUS = 240
/** 标签活动区相对环半径的内缩量：标签止于论文环内侧，不与环上论文混排。 */
const RING_INNER_MARGIN = 32

/**
 * @description 环半径：按可见论文数×间距自适应，小文库抬到最小半径。
 * @param n 可见论文数。
 * @param spacing 相邻论文弧距（缺省 RING_SPACING）。
 * @returns 环半径。
 */
export function ringRadius(n: number, spacing: number = RING_SPACING): number {
  return Math.max(RING_MIN_RADIUS, (n * spacing) / (2 * Math.PI))
}

/**
 * @description 环形模式下自由节点（标签等）的位置约束半径：物理帧与同步时都按它收回越界节点。
 * @param n 可见论文数。
 * @param spacing 相邻论文弧距（缺省 RING_SPACING）。
 * @returns 约束半径（环半径内缩 RING_INNER_MARGIN）。
 */
export function ringInnerRadius(n: number, spacing: number = RING_SPACING): number {
  return ringRadius(n, spacing) - RING_INNER_MARGIN
}

/**
 * @description 论文 id 稳定散列（环形布局打乱排序用；跨会话确定，新增论文不打乱全环顺序）。
 */
function hashId(id: string): number {
  let h = 7
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0
  return h
}

/**
 * @description 环形布局：可见论文按 id 散列打乱后沿大圆环均匀排布（作为 d3 fx/fy 固定点），
 * 标签物理自由、由 ringInnerRadius 拦在环内；半径按论文数×间距自适应。
 * @param papers 可见论文（desired.papers，孤儿过滤后）。
 * @param spacing 相邻论文弧距（图坐标）。
 * @returns 论文 id → 环上坐标。
 */
export function computeRingLayout(
  papers: DesiredGraph['papers'],
  spacing: number = RING_SPACING,
): Map<string, { x: number, y: number }> {
  const out = new Map<string, { x: number, y: number }>()
  const n = papers.length
  if (n === 0)
    return out
  const sorted = [...papers].sort((a, b) => hashId(a.id) - hashId(b.id))
  const r = ringRadius(n, spacing)
  sorted.forEach((p, i) => {
    const angle = (i / n) * Math.PI * 2
    out.set(p.id, { x: Math.cos(angle) * r, y: Math.sin(angle) * r })
  })
  return out
}

/**
 * @description 从容器元素解析 @theme 令牌为具体色值（跟随当前配色方案）。
 * @param el 图谱容器元素。
 */
export function readGraphColors(el: HTMLElement): GraphColors {
  const cs = getComputedStyle(el)
  const v = (name: string, fallback: string): string =>
    cs.getPropertyValue(name).trim() || fallback
  return {
    paper: v('--color-muted', '#7a8089'),
    tag: v('--color-accent', '#316dca'),
    edge: v('--color-chipborder', '#d8dde3'),
    label: v('--color-text', '#1f2328'),
    faint: v('--color-faint', '#8b949e'),
  }
}
