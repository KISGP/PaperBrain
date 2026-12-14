/**
 * @description 图谱视图：论文+标签混合力导向网络，sigma 渲染（WebGL）。
 * 悬停高亮邻居并淡化其余、拖拽节点实时物理、滚轮缩放与拖背景平移均为 Obsidian 式交互；
 * 点击论文节点选中并打开详情抽屉，点击标签节点切到标签过滤视图；
 * 布局=d3-force 弹簧模型（Obsidian 同款，连线有静止长度→节点均匀分布），sigma 只做渲染：
 * sim 坐标每帧回写 graphology；钉住快照逐帧还原（仅论文：开关/字典变化论文不洗牌；标签自由受力，
 * 任何物理期（开关/聚焦/增删论文的复热、拖拽回弹）都会重新收敛到力学平衡=各自贴回论文附近），拖拽邻域临时解冻。
 */

import type Graph from 'graphology'
import { useApp } from '@renderer/app/hooks/useApp'
import { Button } from '@renderer/components/ui/Button'
import EmptyHint from '@renderer/components/ui/EmptyHint'
import ModalShell from '@renderer/components/ui/ModalShell'
import Segmented from '@renderer/components/ui/Segmented'
import Slider from '@renderer/components/ui/Slider'
import { Spinner } from '@renderer/components/ui/Spinner'
import Switch from '@renderer/components/ui/Switch'
import { computeDesiredGraph, computeRingLayout, type GraphColors, nodeAdjacency, readGraphColors, ringInnerRadius, ringRadius, syncGraph } from '@renderer/features/graph/lib/buildGraph'
import { type GraphLayout, useGraphPrefsStore } from '@renderer/features/graph/store/graphPrefs'
import { logger } from '@renderer/lib/logger'
import { isUiMotionReduced } from '@renderer/lib/motion'
import { useResolvedTheme } from '@renderer/lib/theme'
import { useUiStore } from '@renderer/store/store'
import { OVERLAY_Z } from '@renderer/styles/overlayZ'
import { useQuery } from '@tanstack/react-query'
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type Simulation, type SimulationLinkDatum } from 'd3-force'
import GraphConstructor from 'graphology'
import { RotateCcw } from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import Sigma from 'sigma'
import { pathCurved, pathLine } from 'sigma/rendering'
import { type EdgeDisplayData, type NodeDisplayData } from 'sigma/types'

/** 物理松紧预设：全局斥力与连线静止长度（边强度/碰撞/定心固定）。 */
const PHYS_PRESETS = {
  compact: { repel: -45, link: 45 },
  standard: { repel: -80, link: 60 },
  loose: { repel: -140, link: 90 },
} as const
/** 连线强度/碰撞半径/弱定心（固定值）。 */
const LINK_STRENGTH = 0.35
const COLLIDE_RADIUS = 6
const CENTER_STRENGTH = 0.03
/** 拖拽牵引：论文邻居朝被拖节点偏移的距离比例（无上限）。 */
const DRAG_LEAN = 0.35
/** 松手回环时长（毫秒）。 */
const RETURN_MS = 300
/** 拖拽牵引平滑系数：每帧向目标偏移插值的比例（约 90ms 滞后的弹性跟手）。 */
const DRAG_LEAN_SMOOTH = 0.18
/** 环形视野推近动画时长（毫秒）。 */
const FRAME_ANIM_MS = 200
/** 收敛节奏：alpha 驱动（d3 每帧衰减，低于 alphaMin 自动停机）；拖拽期间 alphaTarget 保热。 */
const ALPHA_INCREMENTAL = 0.3
const ALPHA_DRAG = 0.3
const ALPHA_DRAG_RELEASE = 0.3
/** 悬停意图延迟（毫秒）：指针停留达此时长才聚焦高亮，快速扫过不触发。 */
const HOVER_DELAY_MS = 100
/** 节点显隐淡入淡出时长（毫秒）：easeOutCubic，淡出完成后才真正从图删除。 */
const FADE_MS = 200

/** 显隐补间（透明度 0..1；value 为当前值，reducer 每帧读取）。 */
interface FadeTween {
  value: number
  from: number
  to: number
  start: number
}

/** 视野框：图坐标包围盒（环形模式经 customBBox 驻留 sigma）。 */
interface FrameBox { x: [number, number], y: [number, number] }

/** d3 模拟节点（对象身份跨同步保持，坐标为唯一事实源，每帧回写 graphology）。 */
interface SimNode {
  id: string
  x: number
  y: number
  vx?: number
  vy?: number
  fx?: number
  fy?: number
}

interface SimLink extends SimulationLinkDatum<SimNode> {
  source: string | SimNode
  target: string | SimNode
}

/** 设置弹窗分组区块：组名 + 内容行，组间分割线。 */
function SettingsSection({ title, children }: { title: string, children: ReactNode }) {
  return (
    <div className="border-t border-chipborder/40 px-5 pt-1.5 pb-2.5 first:border-t-0">
      <div className="py-1.5 text-[11px] tracking-[0.12em] text-faint">{title}</div>
      {children}
    </div>
  )
}

/** 设置行：滑杆 + 右侧数值。 */
function SettingsSliderRow({ label, value, min, max, step, onChange }: {
  label: string
  value: number
  min: number
  max: number
  step: number
  onChange: (v: number) => void
}) {
  return (
    <div className="flex min-h-9 items-center gap-3 py-0.5">
      <span className="w-22 flex-none text-[13px]">{label}</span>
      <div className="min-w-0 flex-1">
        <Slider label={label} min={min} max={max} step={step} value={value} onChange={onChange} />
      </div>
      <span className="w-8.5 flex-none text-right text-xs text-muted tabular-nums">{value}</span>
    </div>
  )
}

/** 设置行：标签 + 右对齐开关，悬停整行反馈。 */
function SettingsSwitchRow({ label, checked, onToggle }: { label: string, checked: boolean, onToggle: () => void }) {
  return (
    <div className="flex min-h-9 items-center justify-between rounded-md px-2 hover:bg-hover">
      <span className="text-[13px]">{label}</span>
      <Switch checked={checked} onChange={onToggle} label={label} />
    </div>
  )
}

/**
 * @description 图谱视图：全库论文与标签的力导向网络。
 */
export default function GraphView() {
  const graphSettingsOpen = useUiStore(state => state.graphSettingsOpen)
  const { tags, setSelId, setInspectorOpen, setGraphSettingsOpen, loaded } = useApp()
  const {
    layout: layoutMode,
    showTags,
    hideOrphans,
    nodeSize,
    setNodeSize,
    edgeStyle,
    setEdgeStyle,
    edgeCurvature,
    setEdgeCurvature,
    labelSize,
    labelDensity,
    hoverOnlyLabels,
    edgeWidth,
    edgeDim,
    physPreset,
    ringSpacing,
    setLabelSize,
    setLabelDensity,
    setHoverOnlyLabels,
    setEdgeWidth,
    setEdgeDim,
    setPhysPreset,
    setRingSpacing,
    toggleLayout,
    toggleShowTags,
    toggleHideOrphans,
  } = useGraphPrefsStore()
  const graphQuery = useQuery({
    queryKey: ['graph'],
    queryFn: () => window.api.graphLoad(),
  })

  const containerRef = useRef<HTMLDivElement | null>(null)
  const graphRef = useRef<Graph | null>(null)
  const sigmaRef = useRef<Sigma | null>(null)
  const colorsRef = useRef<GraphColors | null>(null)
  const adjacencyRef = useRef<Map<string, Set<string>>>(new Map())
  const hoverRef = useRef<string | null>(null)
  const neighborRef = useRef<Set<string> | null>(null)
  /** 悬停意图延迟态：待聚焦节点与计时器句柄（0=无计时） */
  const pendingRef = useRef<string | null>(null)
  const hoverTimerRef = useRef(0)
  const draggingRef = useRef(false)
  const rafRef = useRef(0)
  const stepPhysicsRef = useRef<() => void>(() => {})
  /** d3 模拟与节点对象表（id→SimNode，对象身份跨同步保持）。 */
  const simRef = useRef<Simulation<SimNode, undefined> | null>(null)
  const simNodesRef = useRef<Map<string, SimNode>>(new Map())
  const linkForceRef = useRef<ReturnType<
    typeof forceLink<SimNode, SimLink>
  > | null>(null)
  /** 全局斥力引用（物理松紧档位切换时改写强度） */
  const chargeForceRef = useRef<ReturnType<typeof forceManyBody> | null>(null)
  /** 影响显示数据的偏好快照（labelSize/hoverOnlyLabels/edgeWidth/edgeDim）：reducers 定义于一次性挂载 effect，经此读最新值 */
  const displayPrefsRef = useRef({
    labelSize,
    hoverOnlyLabels,
    edgeWidth,
    edgeDim,
  })
  displayPrefsRef.current = {
    labelSize,
    hoverOnlyLabels,
    edgeWidth,
    edgeDim,
  }
  /** 钉住快照：增量同步时的既有节点坐标，收敛帧循环里逐帧还原（空图首建为空表=全量铺开）。 */
  const pinnedRef = useRef<Map<string, { x: number, y: number }>>(new Map())
  /** 拖拽态：临时解冻的 1 跳邻域（钉住还原跳过） */
  const freeRef = useRef<Set<string>>(new Set())
  /** 环形布局：论文 id → 环上坐标（fx/fy 撤销与松手回环用）；力导向模式恒空表 */
  const ringPosRef = useRef<Map<string, { x: number, y: number }>>(new Map())
  /** 拖拽牵引的环上论文（含被拖论文）：拖拽中保持 fx 钉住（物理拽不动），改画平滑偏移，松手按 ringPosRef 动画回环 */
  const homedRef = useRef<Set<string>>(new Set())
  /** 牵引偏移表（id→当前偏移）：逐帧向目标插值，松手清空 */
  const homedOffsetRef = useRef<Map<string, { x: number, y: number }>>(new Map())
  /** 回环动画进行中的节点：边界墙跳过，防逐帧钳制与补间打架 */
  const homingRef = useRef<Set<string>>(new Set())
  /** 回环补间状态（id→起点/环位/起始时刻）：stepPhysics 逐帧插值驱动 */
  const homedReturnRef = useRef<Map<string, { sx: number, sy: number, hx: number, hy: number, start: number }>>(new Map())
  /** 环形模式拖拽钳制半径（环半径，拖不出圆环）；null=力导向不限制 */
  const ringRadiusRef = useRef<number | null>(null)
  /** 当前被拖拽的节点 id（拴绳豁免；null=无拖拽） */
  const dragNodeRef = useRef<string | null>(null)
  /** 环形模式自由节点的位置约束半径（标签拦在环内）；null=力导向不约束。 */
  const ringLimitRef = useRef<number | null>(null)
  /** 环形视野框补间的帧循环句柄（0=无循环） */
  const frameAnimRef = useRef(0)
  /** 当前视野框（环形模式驻留 customBBox 覆盖自动取景；null=未驻留/力导向） */
  const frameBoxRef = useRef<FrameBox | null>(null)
  /** 上一次同步的布局模式（模式切换检测：清钉住快照+全量复热） */
  const prevLayoutRef = useRef<GraphLayout>('force')
  /** 上一次的标签聚焦（检测聚焦进出：直接切换不播渐隐） */
  const prevTagFocusRef = useRef<string | null>(null)
  /** 显隐补间表（id→FadeTween）与淡出帧循环句柄（0=无循环） */
  const animRef = useRef<Map<string, FadeTween>>(new Map())
  const fadeRafRef = useRef(0)
  const stepFadesRef = useRef<() => void>(() => {})
  const [spacing, setSpacing] = useState(ringSpacing)
  useEffect(() => {
    const timer = setTimeout(setSpacing, 150, ringSpacing)
    return () => clearTimeout(timer)
  }, [ringSpacing])
  const [failed, setFailed] = useState(false)
  /** 标签聚焦：非空时图内只显示该标签及其论文（点击标签节点进入，点空白/再点同标签退出） */
  const [tagFocus, setTagFocus] = useState<string | null>(null)
  const actionsRef = useRef({ setSelId, setInspectorOpen, setTagFocus })
  actionsRef.current = { setSelId, setInspectorOpen, setTagFocus }
  /** 当前图内实际展示的节点数（经开关过滤后），底部统计用。 */
  const [display, setDisplay] = useState({ papers: 0, tags: 0 })
  /** 已解析主题（浅色/深色）：切换时重读令牌配色回写图谱 */
  const theme = useResolvedTheme()

  const papers = useMemo(
    () => graphQuery.data?.papers ?? [],
    [graphQuery.data],
  )

  /** 惰性解析配色（首个消费方触发一次；容器未挂载视为初始化缺陷）。 */
  const resolveColors = useCallback((): GraphColors => {
    const cached = colorsRef.current
    if (cached)
      return cached
    const container = containerRef.current
    if (!container)
      throw new Error('图谱容器尚未挂载')
    colorsRef.current = readGraphColors(container)
    return colorsRef.current
  }, [])

  function restorePinned(graph: Graph): void {
    const free = freeRef.current
    const pinned = pinnedRef.current
    for (const sn of simNodesRef.current.values()) {
      const p = pinned.get(sn.id)
      // fx 已定义的节点（环形布局的论文/正在拖拽的节点）位置权威归 fx/fy；标签永不还原——任何物理期都自由受力（力导向「活」图手感）
      if (p && sn.fx === undefined && !free.has(sn.id) && graph.getNodeAttribute(sn.id, 'kind') !== 'tag') {
        // 钉住还原：坐标复位且清零速度，力不再在其上累积
        sn.x = p.x
        sn.y = p.y
        sn.vx = 0
        sn.vy = 0
      }
      if (graph.hasNode(sn.id)) {
        const attrs = graph.getNodeAttributes(sn.id)
        if (attrs.x !== sn.x || attrs.y !== sn.y)
          graph.mergeNodeAttributes(sn.id, { x: sn.x, y: sn.y })
      }
    }
  }

  function snapshotAll(graph: Graph): Map<string, { x: number, y: number }> {
    const m = new Map<string, { x: number, y: number }>()
    graph.forEachNode((id, attrs) =>
      m.set(id, { x: attrs.x as number, y: attrs.y as number }),
    )
    return m
  }

  /** 环形约束：越出约束半径的自由节点收回圆内并清除外向径向速度（切向速度保留，沿墙滑移），返回是否收回。 */
  function pullInsideRing(sn: SimNode, limit: number): boolean {
    const r = Math.hypot(sn.x, sn.y)
    if (r <= limit)
      return false
    const k = limit / r
    sn.x *= k
    sn.y *= k
    const vx = sn.vx ?? 0
    const vy = sn.vy ?? 0
    const radial = (sn.x * vx + sn.y * vy) / limit
    if (radial > 0) {
      sn.vx = vx - (sn.x / limit) * radial
      sn.vy = vy - (sn.y / limit) * radial
    }
    return true
  }

  /** 松手回环登记：记录起点与环位，由 stepPhysics 逐帧插值（物理力对回环中的论文完全无效），结束重新钉住（fx/fy）。 */
  function beginHoming(sn: SimNode, home: { x: number, y: number }): void {
    homingRef.current.add(sn.id)
    homedReturnRef.current.set(sn.id, {
      sx: sn.x,
      sy: sn.y,
      hx: home.x,
      hy: home.y,
      start: performance.now(),
    })
    sn.vx = 0
    sn.vy = 0
  }

  /** 环形视野平滑推近：customBBox 驻留并从当前视野半径补间到目标环半径（覆盖自动取景），reduced-motion 或首铺直接落位。 */
  function animateFrameTo(targetR: number): void {
    const sigma = sigmaRef.current
    if (!sigma)
      return
    if (frameAnimRef.current) {
      cancelAnimationFrame(frameAnimRef.current)
      frameAnimRef.current = 0
    }
    const fromR = frameBoxRef.current
      ? frameBoxRef.current.x[1]
      : targetR
    if (isUiMotionReduced() || fromR === targetR) {
      const box: FrameBox = {
        x: [-targetR, targetR],
        y: [-targetR, targetR],
      }
      frameBoxRef.current = box
      sigma.setCustomBBox(box)
      return
    }
    const start = performance.now()
    const step = (now: number): void => {
      const p = Math.min(1, (now - start) / FRAME_ANIM_MS)
      const eased = 1 - (1 - p) ** 3
      const r = fromR + (targetR - fromR) * eased
      const box: FrameBox = {
        x: [-r, r],
        y: [-r, r],
      }
      frameBoxRef.current = box
      sigma.setCustomBBox(box)
      if (p < 1) {
        frameAnimRef.current = requestAnimationFrame(step)
      }
      else {
        frameAnimRef.current = 0
      }
    }
    frameAnimRef.current = requestAnimationFrame(step)
  }

  /** 设定一个节点的透明度补间目标（from 取当前补间值；淡入缺省从 0 起、淡出从 1 起）。 */
  function stepFades(): void {
    fadeRafRef.current = 0
    const graph = graphRef.current
    if (!graph)
      return
    const now = performance.now()
    const finishedOut: string[] = []
    for (const [id, t] of animRef.current) {
      const p = Math.min(1, (now - t.start) / FADE_MS)
      const eased = 1 - (1 - p) ** 3
      t.value = t.from + (t.to - t.from) * eased
      if (p >= 1) {
        if (t.to === 0)
          finishedOut.push(id)
        else animRef.current.delete(id)
      }
    }
    if (finishedOut.length > 0) {
      for (const id of finishedOut) {
        animRef.current.delete(id)
        graph.dropNode(id)
        simNodesRef.current.delete(id)
      }
      // 淡出节点连同连线出图：d3 链接表与节点表同步重建
      const links: SimLink[] = []
      graph.forEachEdge((_e, _attrs, source, target) => {
        links.push({ source, target })
      })
      const sim = simRef.current
      if (sim) {
        sim.nodes([
          ...simNodesRef.current.values(),
        ])
        linkForceRef.current?.links(links)
      }
    }
    sigmaRef.current?.scheduleRender()
    if (animRef.current.size > 0)
      fadeRafRef.current = requestAnimationFrame(stepFadesRef.current)
  }

  stepFadesRef.current = stepFades

  function stepPhysics(): void {
    rafRef.current = 0
    const graph = graphRef.current
    const sim = simRef.current
    if (!graph || !sim)
      return
    sim.tick(1)
    const ringLimit = ringLimitRef.current
    if (ringLimit !== null) {
      for (const sn of simNodesRef.current.values()) {
        // 回环补间中的论文不贴墙：补间自有约束，贴墙会与环位外的家打架
        if (sn.fx === undefined && !homingRef.current.has(sn.id))
          pullInsideRing(sn, ringLimit)
      }
    }
    // 松手回环：逐帧插值回环位并清零速度（物理力对回环中的论文完全无效），结束重钉 fx/fy
    if (homedReturnRef.current.size > 0) {
      const now = performance.now()
      for (const [id, st] of homedReturnRef.current) {
        const sn = simNodesRef.current.get(id)
        if (!sn) {
          homedReturnRef.current.delete(id)
          homingRef.current.delete(id)
          continue
        }
        const p = Math.min(1, (now - st.start) / (isUiMotionReduced()
          ? 1
          : RETURN_MS))
        const e = 1 - (1 - p) ** 3
        sn.x = st.sx + (st.hx - st.sx) * e
        sn.y = st.sy + (st.hy - st.sy) * e
        sn.vx = 0
        sn.vy = 0
        if (p >= 1) {
          homedReturnRef.current.delete(id)
          homingRef.current.delete(id)
          sn.fx = st.hx
          sn.fy = st.hy
        }
      }
    }
    // 拖拽牵引：被拴环形论文保持 fx 钉住（物理拽不动，不会闪），朝被拖节点方向按距离比例画平滑偏移
    if (draggingRef.current && dragNodeRef.current && !isUiMotionReduced()) {
      const dragSn = simNodesRef.current.get(dragNodeRef.current)
      if (dragSn) {
        for (const id of homedRef.current) {
          if (id === dragNodeRef.current)
            continue
          const sn = simNodesRef.current.get(id)
          const home = ringPosRef.current.get(id)
          if (!sn || !home)
            continue
          const off = homedOffsetRef.current.get(id) ?? { x: 0, y: 0 }
          const dx = dragSn.x - home.x
          const dy = dragSn.y - home.y
          const d = Math.hypot(dx, dy)
          const mag = d * DRAG_LEAN
          off.x += ((d > 0
            ? (dx / d) * mag
            : 0) - off.x) * DRAG_LEAN_SMOOTH
          off.y += ((d > 0
            ? (dy / d) * mag
            : 0) - off.y) * DRAG_LEAN_SMOOTH
          homedOffsetRef.current.set(id, off)
          sn.x = home.x + off.x
          sn.y = home.y + off.y
          sn.vx = 0
          sn.vy = 0
        }
      }
    }
    restorePinned(graph)
    sigmaRef.current?.scheduleRender()
    if (sim.alpha() >= sim.alphaMin() || draggingRef.current) {
      rafRef.current = requestAnimationFrame(stepPhysicsRef.current)
    }
    else {
      // 收敛结束（alpha 低于阈值）：当前布局接受为新冻结态（拖拽邻域回弹到位后一并钉住）
      pinnedRef.current = snapshotAll(graph)
      freeRef.current = new Set()
    }
  }

  stepPhysicsRef.current = stepPhysics

  /** 提升 alpha 复热并启动物理帧循环（alpha 高于阈值期间逐帧 tick，低于后自动停机重冻结）。 */
  const reheat = useCallback((alpha: number) => {
    const sim = simRef.current
    if (!sim)
      return
    sim.alpha(Math.max(sim.alpha(), alpha))
    if (rafRef.current === 0)
      rafRef.current = requestAnimationFrame(stepPhysicsRef.current)
  }, [])

  /** 重置布局：清空钉住快照与自由邻域并全量复热，全部节点重新收敛到确定性环位+有机标签分布。 */
  const resetLayout = useCallback(() => {
    pinnedRef.current = new Map()
    freeRef.current = new Set()
    homedRef.current = new Set()
    homedOffsetRef.current.clear()
    homedReturnRef.current.clear()
    homingRef.current = new Set()
    reheat(1)
  }, [reheat])

  /* sigma 实例：挂载创建、卸载销毁；reducer 闭包读悬停态，事件动作经 ref 取最新回调。 */
  useEffect(() => {
    const container = containerRef.current
    if (!container)
      return
    const graph = new GraphConstructor({ type: 'undirected' })
    graphRef.current = graph
    let colorsNow: GraphColors
    try {
      colorsNow = resolveColors()
    }
    catch (e) {
      logger().error(
        '[graph] 配色解析失败',
        e instanceof Error
          ? e.message
          : String(e),
      )
      return
    }
    colorsRef.current = colorsNow
    const nodeReducer = (key: string): Partial<NodeDisplayData> => {
      const h = hoverRef.current
      // 显隐淡入淡出：补间中的节点按当前透明度绘制
      const anim = animRef.current.get(key)
      const fade = anim ? anim.value : 1
      // 配色经 resolveColors 读缓存（主题切换后为新令牌值）
      const colors = resolveColors()
      // 偏好经 ref 读最新值（reducer 定义于一次性挂载 effect）
      const { labelSize, hoverOnlyLabels } = displayPrefsRef.current
      // 仅悬停显示标签：非悬停相关节点隐藏标签名
      const labelHidden = hoverOnlyLabels
      // v4 默认样式在 isHovered/isLabelHovered 时弹白色背景板+阴影：任何分支都无条件关掉，
      // 否则悬停意图延迟窗口（100ms 内自身尚未接管）会闪现卡片阴影
      if (!h) {
        return {
          labelColor: colors.label,
          labelSize,
          backdropVisibility: 'hidden',
          opacity: fade,
          ...(labelHidden
            ? { labelVisibility: 'hidden' as const }
            : {}),
        }
      }
      if (key === h || neighborRef.current?.has(key)) {
        return {
          zIndex: 2,
          labelVisibility: 'visible',
          labelColor: colors.label,
          labelSize,
          backdropVisibility: 'hidden',
          opacity: fade,
        }
      }
      return {
        opacity: 0.2 * fade,
        // 其余节点标签改淡色不隐藏：文字层不整体闪断
        labelColor: colors.faint,
        labelSize,
        backdropVisibility: 'hidden',
        ...(labelHidden
          ? { labelVisibility: 'hidden' as const }
          : {}),
      }
    }
    const edgeReducer = (
      key: string,
      _data: EdgeDisplayData,
      _attrs: unknown,
      _state: unknown,
      _graphState: unknown,
      g: Graph,
    ): Partial<EdgeDisplayData> => {
      const h = hoverRef.current
      const [s, t] = g.extremities(key)
      // 偏好经 ref 读最新值（reducer 定义于一次性挂载 effect）
      const { edgeWidth, edgeDim } = displayPrefsRef.current
      // 连线透明度跟随两端节点中较淡者（淡出中的标签连线同步变淡），并叠加连线不透明度偏好
      const fade = Math.min(
        animRef.current.get(s)?.value ?? 1,
        animRef.current.get(t)?.value ?? 1,
      )
      if (!h) {
        return { size: edgeWidth, opacity: fade * edgeDim }
      }
      return s === h || t === h
        ? { zIndex: 1, size: edgeWidth, opacity: fade * edgeDim }
        : { size: edgeWidth, opacity: 0.08 * fade * edgeDim }
    }
    const sigma = new Sigma(graph, container, {
      primitives: {
        edges: {
          // 直线与二次贝塞尔共存：边显示属性 path 按名选路，curvature 供控制点偏移（缺省取挂载时偏好）；
          // variables 声明与 pathCurved 内建一致，为的是让 styles.edges.curvature 进入类型
          paths: [
            pathLine(),
            pathCurved({
              curvature: { attribute: 'curvature', default: useGraphPrefsStore.getState().edgeCurvature },
            }),
          ],
          variables: {
            curvature: { type: 'number', default: 0 },
          },
        },
      },
      // 边显示数据只经样式求值产出（evaluateEdgeStyle），原始边属性必须有对应绑定才被读取；
      // styles.edges 整体替换默认样式，size/color/label/visibility/depth 基础规则在此复刻
      styles: {
        edges: {
          size: { attribute: 'size', defaultValue: 1 },
          color: { attribute: 'color', defaultValue: '#ccc' },
          label: { attribute: 'label' },
          visibility: { whenState: 'isHidden', then: 'hidden', else: 'visible' },
          depth: {
            whenState: ['isHighlighted', 'isHovered'],
            then: 'topEdges',
            else: 'edges',
          },
          path: { attribute: 'path', defaultValue: 'straight' },
          curvature: { attribute: 'curvature', defaultValue: useGraphPrefsStore.getState().edgeCurvature },
        },
      },
      settings: {
        enableNodeDrag: true,
        // 密度偏好挂载初值；运行时经 setSetting 跟随设置变化
        labelDensity: useGraphPrefsStore.getState().labelDensity,
        // 阈值低于论文节点尺寸（4）：常规缩放下论文名称与标签名都显示，远景由 labelDensity 去密
        labelRenderedSizeThreshold: 3,
        minCameraRatio: 0.08,
        maxCameraRatio: 10,
      },
      nodeReducer,
      edgeReducer,
    })
    sigmaRef.current = sigma

    /* d3 模拟：stop() 关掉内置计时器，物理帧循环手动 tick；力=弹簧静止长度+全局斥力+碰撞+弱定心 */
    const phys = PHYS_PRESETS[useGraphPrefsStore.getState().physPreset]
    const linkForce = forceLink<SimNode, SimLink>([])
      .id(d => d.id)
      .distance(phys.link)
      .strength(LINK_STRENGTH)
    linkForceRef.current = linkForce
    const chargeForce = forceManyBody().strength(phys.repel)
    chargeForceRef.current = chargeForce
    const sim = forceSimulation<SimNode>([])
      .force('link', linkForce)
      .force('charge', chargeForce)
      .force('collide', forceCollide(COLLIDE_RADIUS).iterations(1))
      .force('cx', forceX(0).strength(CENTER_STRENGTH))
      .force('cy', forceY(0).strength(CENTER_STRENGTH))
      .alphaMin(0.01)
      .stop()
    simRef.current = sim

    /* 悬停意图延迟：指针停留 HOVER_DELAY_MS 才聚焦，快速掠过的节点不触发淡化翻转 */
    const engageHover = (node: string): void => {
      hoverRef.current = node
      neighborRef.current = adjacencyRef.current.get(node) ?? null
      // 合并到下一帧渲染且跳过拾取索引重建（悬浮不改拾取数据）：同步全量 refresh 是闪烁源之一
      sigma.refresh({ schedule: true, skipIndexation: true })
    }
    const disengageHover = (): void => {
      hoverRef.current = null
      neighborRef.current = null
      sigma.refresh({ schedule: true, skipIndexation: true })
    }
    sigma.on('enterNode', ({ node }) => {
      if (hoverTimerRef.current)
        window.clearTimeout(hoverTimerRef.current)
      pendingRef.current = node
      hoverTimerRef.current = window.setTimeout(() => {
        hoverTimerRef.current = 0
        pendingRef.current = null
        engageHover(node)
      }, HOVER_DELAY_MS)
    })
    sigma.on('leaveNode', () => {
      if (hoverTimerRef.current) {
        window.clearTimeout(hoverTimerRef.current)
        hoverTimerRef.current = 0
        pendingRef.current = null
      }
      if (hoverRef.current)
        disengageHover()
    })
    sigma.on('clickNode', ({ node }) => {
      const {
        setSelId: select,
        setInspectorOpen: openInspector,
        setTagFocus: focusTag,
      } = actionsRef.current
      if (graph.getNodeAttribute(node, 'kind') === 'tag') {
        // 图内聚焦：只显示该标签及其论文；再点同标签取消
        focusTag(cur => (cur === node
          ? null
          : node))
      }
      else {
        select(node)
        openInspector(true)
      }
    })
    sigma.on('clickStage', () => {
      // 点空白画布退出标签聚焦
      actionsRef.current.setTagFocus(null)
    })
    sigma.on('nodeDragStart', ({ node }) => {
      draggingRef.current = true
      dragNodeRef.current = node
      // 1 跳邻域临时解冻：拖拽与回弹期间邻居自由，其余钉住不动
      const free = new Set<string>([node])
      for (const nb of adjacencyRef.current.get(node) ?? []) free.add(nb)
      freeRef.current = free
      // 被抓节点与邻域的回环补间就此终止；环形论文保持 fx 钉住（物理拽不动）加入牵引集，偏移从当前位置起算（衔接未完的回环），松手一并回环
      homedRef.current = new Set()
      homedOffsetRef.current.clear()
      for (const id of free) {
        const s = simNodesRef.current.get(id)
        if (!s)
          continue
        homingRef.current.delete(id)
        const home = ringPosRef.current.get(id)
        if (home) {
          homedRef.current.add(id)
          // 被重新牵引的论文终止其进行中的回环插值（新牵引从当前位置接管）
          homedReturnRef.current.delete(id)
          homedOffsetRef.current.set(id, { x: s.x - home.x, y: s.y - home.y })
        }
      }
      // d3 原生拖拽定位：fx/fy 钉住指针位置，alphaTarget 保热
      const sn = simNodesRef.current.get(node)
      if (sn) {
        sn.fx = sn.x
        sn.fy = sn.y
      }
      sim.alphaTarget(ALPHA_DRAG)
      sim.alpha(ALPHA_DRAG)
      if (rafRef.current === 0)
        rafRef.current = requestAnimationFrame(stepPhysicsRef.current)
    })
    sigma.on('nodeDrag', ({ node, event }) => {
      const sn = simNodesRef.current.get(node)
      if (!sn)
        return
      const target = sigma.viewportToGraph({ x: event.x, y: event.y })
      // 环形模式拖拽钳制在圆环范围内（拖不出圆环）；力导向不限制
      const maxR = ringRadiusRef.current
      if (maxR !== null) {
        const r = Math.hypot(target.x, target.y)
        if (r > maxR) {
          target.x = (target.x / r) * maxR
          target.y = (target.y / r) * maxR
        }
      }
      sn.fx = target.x
      sn.fy = target.y
    })
    sigma.on('nodeDragEnd', ({ node }) => {
      draggingRef.current = false
      dragNodeRef.current = null
      const sn = simNodesRef.current.get(node)
      if (sn) {
        // 先解除指针钉住：有回环位的动画滑回（被拖论文+被拉动的论文邻居），无回环位（标签/力导向）恢复自由
        sn.fx = undefined
        sn.fy = undefined
      }
      for (const id of homedRef.current) {
        const s = simNodesRef.current.get(id)
        const rp = ringPosRef.current.get(id)
        if (s && rp) {
          s.fx = undefined
          s.fy = undefined
          beginHoming(s, rp)
        }
      }
      homedRef.current = new Set()
      homedOffsetRef.current.clear()
      sim.alphaTarget(0)
      // 其余节点接受当前位置为新钉住快照；邻域保持自由，alpha 衰减期内橡皮筋回弹
      pinnedRef.current = snapshotAll(graph)
      reheat(ALPHA_DRAG_RELEASE)
    })

    return () => {
      if (rafRef.current)
        cancelAnimationFrame(rafRef.current)
      rafRef.current = 0
      if (fadeRafRef.current)
        cancelAnimationFrame(fadeRafRef.current)
      fadeRafRef.current = 0
      draggingRef.current = false
      hoverRef.current = null
      neighborRef.current = null
      if (hoverTimerRef.current)
        window.clearTimeout(hoverTimerRef.current)
      hoverTimerRef.current = 0
      pendingRef.current = null
      pinnedRef.current = new Map()
      freeRef.current = new Set()
      ringLimitRef.current = null
      ringRadiusRef.current = null
      if (frameAnimRef.current)
        cancelAnimationFrame(frameAnimRef.current)
      frameAnimRef.current = 0
      frameBoxRef.current = null
      animRef.current = new Map()
      simNodesRef.current = new Map()
      linkForceRef.current = null
      sim.stop()
      simRef.current = null
      sigma.kill()
      sigmaRef.current = null
      graphRef.current = null
    }
  }, [resolveColors, reheat])

  /* 期望结构 → 增量同步：同步前快照既有节点坐标作钉住集，收敛只作用于新增节点。
     等待论文与标签字典双路就绪再首帧构图：边全部挂接在论文↔标签上，字典未到时无法挂边（否则先见节点后补边）。 */
  useEffect(() => {
    const graph = graphRef.current
    if (!graph)
      return
    if (!loaded)
      return
    const startTween = (id: string, to: number): void => {
      const cur = animRef.current.get(id)
      const from = cur
        ? cur.value
        : to === 1
          ? 0
          : 1
      animRef.current.set(id, {
        value: from,
        from,
        to,
        start: performance.now(),
      })
      if (fadeRafRef.current === 0)
        fadeRafRef.current = requestAnimationFrame(stepFadesRef.current)
    }
    setFailed(false)
    const desired = computeDesiredGraph(papers, tags, {
      showTags,
      hideOrphans,
      tagFocus,
      nodeSize: useGraphPrefsStore.getState().nodeSize,
    })
    const pinned = new Map<string, { x: number, y: number }>()
    if (graph.order > 0) {
      graph.forEachNode((id, attrs) => {
        pinned.set(id, { x: attrs.x as number, y: attrs.y as number })
      })
    }
    let addedCount = 0
    let entering: string[] = []
    let leaving: string[] = []
    try {
      const result = syncGraph(graph, desired, resolveColors())
      addedCount = result.addedCount
      entering = result.entering
      leaving = result.leaving
    }
    catch (e) {
      // 配色解析失败：视图无图可画，记录后展示失败态；下次依赖变化重试
      logger().error(
        '[graph] 构图失败',
        e instanceof Error
          ? e.message
          : String(e),
      )
      setFailed(true)
      return
    }
    adjacencyRef.current = nodeAdjacency(graph)
    // 连线样式与弯度落在边显示属性上：path 按名选路径（straight/curved），curvature 供贝塞尔控制点偏移；
    // 属性写入触发 sigma 自动刷新，样式与参数改动实时生效
    const { edgeStyle, edgeCurvature, edgeWidth } = useGraphPrefsStore.getState()
    const edgePathName = edgeStyle === 'curve'
      ? 'curved'
      : 'straight'
    graph.forEachEdge((edge, attrs) => {
      if (attrs.path !== edgePathName)
        graph.setEdgeAttribute(edge, 'path', edgePathName)
      if (attrs.curvature !== edgeCurvature)
        graph.setEdgeAttribute(edge, 'curvature', edgeCurvature)
      // 粗细随当前偏好一并落边属性:新增边不再依赖后续偏好 effect 才获得正确宽度
      if (attrs.size !== edgeWidth)
        graph.setEdgeAttribute(edge, 'size', edgeWidth)
    })
    // sim 节点对象表同步：既有节点保持对象身份与坐标（布局连续），新增节点取 graph 铺开坐标
    const simNodes = simNodesRef.current
    const kept = new Set<string>()
    graph.forEachNode((id, attrs) => {
      kept.add(id)
      let sn = simNodes.get(id)
      if (!sn) {
        sn = { id, x: attrs.x as number, y: attrs.y as number }
        simNodes.set(id, sn)
      }
    })
    for (const id of [
      ...simNodes.keys(),
    ]) {
      if (!kept.has(id))
        simNodes.delete(id)
    }
    const links: SimLink[] = []
    graph.forEachEdge((_e, _attrs, source, target) => {
      links.push({ source, target })
    })
    const sim = simRef.current
    if (sim) {
      sim.nodes([
        ...simNodes.values(),
      ])
      linkForceRef.current?.links(links)
    }
    // 布局模式分派：环形=论文 fx/fy 固定环上（标签自由、约束在环内）；力导向=全部自由
    const modeChanged = prevLayoutRef.current !== layoutMode
    prevLayoutRef.current = layoutMode
    let frameRChanged = false
    if (layoutMode === 'ring') {
      ringPosRef.current = computeRingLayout(desired.papers, spacing)
      const ringLimit = ringInnerRadius(desired.papers.length, spacing)
      ringLimitRef.current = ringLimit
      const frameR = ringRadius(desired.papers.length, spacing)
      // 环半径变化=可见集变化：触发标签自由重收敛（见下方复热分支）
      frameRChanged = ringRadiusRef.current !== frameR
      ringRadiusRef.current = frameR
      animateFrameTo(frameR)
      for (const sn of simNodes.values()) {
        const rp = ringPosRef.current.get(sn.id)
        sn.fx = rp ? rp.x : undefined
        sn.fy = rp ? rp.y : undefined
        if (rp) {
          // 同步后渲染坐标立即对齐 fx/fy：模拟冻结时 fx 不经 tick 生效，纯移除型同步（隐藏孤儿/标签聚焦）否则停在旧环位
          sn.x = rp.x
          sn.y = rp.y
          graph.setNodeAttribute(sn.id, 'x', rp.x)
          graph.setNodeAttribute(sn.id, 'y', rp.y)
        }
        // 标签不做同步内钳制：复热后由逐帧边界墙平滑收回（见 stepPhysics）
      }
    }
    else {
      ringPosRef.current = new Map()
      ringLimitRef.current = null
      ringRadiusRef.current = null
      // 力导向交还自动取景：清除驻留的视野框
      if (frameAnimRef.current) {
        cancelAnimationFrame(frameAnimRef.current)
        frameAnimRef.current = 0
      }
      frameBoxRef.current = null
      sigmaRef.current?.setCustomBBox(null)
      for (const sn of simNodes.values()) {
        sn.fx = undefined
        sn.fy = undefined
      }
    }
    setDisplay({ papers: desired.papers.length, tags: desired.tags.length })
    // 聚焦进出（tagFocus 变化）直接切换：离开节点立即移除、进入节点立即显现，不播渐隐
    if (prevTagFocusRef.current !== tagFocus) {
      prevTagFocusRef.current = tagFocus
      for (const id of leaving) {
        animRef.current.delete(id)
        graph.dropNode(id)
        simNodesRef.current.delete(id)
      }
      for (const id of entering) animRef.current.delete(id)
      if (leaving.length > 0) {
        const links: SimLink[] = []
        graph.forEachEdge((_e, _attrs, source, target) => {
          links.push({ source, target })
        })
        const sim = simRef.current
        if (sim) {
          sim.nodes([
            ...simNodesRef.current.values(),
          ])
          linkForceRef.current?.links(links)
        }
      }
    }
    else {
      // 显隐过渡：新增淡入、移除淡出（200ms 后才真正 drop）；淡出中回到期望结构的节点淡回
      for (const id of entering) startTween(id, 1)
      for (const id of leaving) {
        const t = animRef.current.get(id)
        if (t && t.to === 0)
          continue
        startTween(id, 0)
      }
      const desiredIds = new Set([
        ...desired.papers.map(p => p.id),
        ...desired.tags.map(t => t.id),
      ])
      for (const [id, t] of animRef.current) {
        if (t.to === 0 && desiredIds.has(id))
          startTween(id, 1)
      }
    }
    // 钉住快照只在有新增节点需要落位时刷新：零新增（字典到达/删除/属性刷新）不得覆盖
    // 进行中的收敛，否则首铺物理每帧被还原回初始铺开（环形）而永久冻结；
    // 布局模式切换清空钉住快照并全量复热（论文瞬移到环上、标签重新落位）；
    // 环半径变化（可见集增删，纯移除型同步 addedCount=0）同样复热：标签自由重收敛到新布局
    if (modeChanged) {
      pinnedRef.current = new Map()
      freeRef.current = new Set()
      reheat(1)
    }
    else if (addedCount > 0) {
      pinnedRef.current = pinned
      reheat(pinned.size === 0
        ? 1
        : ALPHA_INCREMENTAL)
    }
    else if (frameRChanged) {
      pinnedRef.current = pinned
      reheat(ALPHA_INCREMENTAL)
    }
  }, [
    papers,
    tags,
    showTags,
    hideOrphans,
    layoutMode,
    tagFocus,
    spacing,
    loaded,
    resolveColors,
    reheat,
  ])

  /* 物理松紧切换：改写斥力/连线静止长度并复热，布局向新档位重新收敛 */
  useEffect(() => {
    const sim = simRef.current
    if (!sim)
      return
    const phys = PHYS_PRESETS[physPreset]
    chargeForceRef.current?.strength(phys.repel)
    linkForceRef.current?.distance(phys.link)
    reheat(ALPHA_INCREMENTAL)
  }, [physPreset, reheat])

  /* 标签密度切换：sigma 设置运行时可变，setSetting 内部触发刷新 */
  useEffect(() => {
    sigmaRef.current?.setSetting('labelDensity', labelDensity)
  }, [labelDensity])

  useEffect(() => {
    const graph = graphRef.current
    if (!graph)
      return
    graph.updateEachNodeAttributes((_id, attrs) => ({ ...attrs, size: nodeSize, labelSize }))
  }, [nodeSize, labelSize])

  useEffect(() => {
    const graph = graphRef.current
    if (!graph)
      return
    const path = edgeStyle === 'curve'
      ? 'curved'
      : 'straight'
    graph.updateEachEdgeAttributes((_id, attrs) => ({
      ...attrs,
      path,
      curvature: edgeCurvature,
      size: edgeWidth,
    }))
  }, [edgeStyle, edgeCurvature, edgeWidth])

  useEffect(() => {
    sigmaRef.current?.refresh()
  }, [hoverOnlyLabels, edgeDim])

  /* 离开图谱页时收起设置弹窗（弹窗仅服务图谱页） */
  useEffect(() => () => setGraphSettingsOpen(false), [setGraphSettingsOpen])

  /* 主题切换：重读令牌配色并回写全部节点/边颜色（WebGL 颜色在属性纹理中，须显式重写+refresh） */
  useEffect(() => {
    const graph = graphRef.current
    if (!graph)
      return
    colorsRef.current = null
    const colors = resolveColors()
    graph.forEachNode((id, attrs) => {
      graph.setNodeAttribute(id, 'color', attrs.kind === 'tag'
        ? colors.tag
        : colors.paper)
    })
    graph.forEachEdge((edge) => {
      graph.setEdgeAttribute(edge, 'color', colors.edge)
    })
    sigmaRef.current?.refresh()
  }, [theme, resolveColors])

  const papersCount = papers.length
  // 字典未就绪时保持加载态：首帧直接带边出现（两路数据齐了才构图）
  const overlay = graphQuery.isPending || !loaded
    ? 'loading'
    : graphQuery.isError
      ? 'error'
      : papersCount === 0
        ? 'empty'
        : failed
          ? 'failed'
          : null

  return (
    <div className="absolute inset-0 bg-panel">
      <div ref={containerRef} className="absolute inset-0" />
      {overlay
        ? (
            <div className="absolute inset-0 flex items-center justify-center">
              {overlay === 'loading'
                ? (
                    <Spinner className="size-5 text-faint" />
                  )
                : overlay === 'error'
                  ? (
                      <div className="max-w-88">
                        <EmptyHint
                          text={`图谱加载失败：${String((graphQuery.error as Error)?.message ?? graphQuery.error)}`}
                          action={{
                            label: '重试',
                            onClick: () => void graphQuery.refetch(),
                          }}
                        />
                      </div>
                    )
                  : overlay === 'failed'
                    ? (
                        <EmptyHint text="图谱初始化失败，请重启应用后重试" />
                      )
                    : (
                        <EmptyHint text="暂无论文，先在添加页或检索页入库论文" />
                      )}
            </div>
          )
        : null}
      {createPortal(
        <ModalShell
          open={graphSettingsOpen}
          z={OVERLAY_Z.modal}
          onDismiss={() => setGraphSettingsOpen(false)}
          dismissOnBackdrop
          escClose
          ariaLabelledBy="graph-settings-title"
          panelClassName="flex max-h-[80vh] w-[30rem] flex-col"
        >
          <div className="flex-none border-b border-chipborder/40 px-5 py-3 text-[15px] font-semibold text-text" id="graph-settings-title">
            图谱设置
          </div>
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
            <SettingsSection title="布局">
              <SettingsSwitchRow label="环形布局" checked={layoutMode === 'ring'} onToggle={toggleLayout} />
              {layoutMode === 'ring'
                ? (
                    <SettingsSliderRow label="环形间距" min={32} max={128} step={8} value={ringSpacing} onChange={setRingSpacing} />
                  )
                : null}
              <div className="flex min-h-9 items-center justify-between py-0.5">
                <span className="w-22 flex-none text-[13px]">物理松紧</span>
                <div className="w-37.5">
                  <Segmented
                    label="物理松紧"
                    value={physPreset}
                    onChange={setPhysPreset}
                    options={[
                      { label: '紧凑', value: 'compact' },
                      { label: '标准', value: 'standard' },
                      { label: '松散', value: 'loose' },
                    ]}
                  />
                </div>
              </div>
            </SettingsSection>
            <SettingsSection title="节点与标签">
              <SettingsSwitchRow label="标签节点" checked={showTags} onToggle={toggleShowTags} />
              <SettingsSwitchRow label="隐藏无标签论文" checked={hideOrphans} onToggle={toggleHideOrphans} />
              <SettingsSliderRow label="节点大小" min={2} max={10} step={0.5} value={nodeSize} onChange={setNodeSize} />
              <SettingsSliderRow label="标签文字大小" min={8} max={20} step={1} value={labelSize} onChange={setLabelSize} />
              <div className="flex min-h-9 items-center justify-between py-0.5">
                <span className="w-22 flex-none text-[13px]">标签显示密度</span>
                <div className="w-37.5">
                  <Segmented
                    label="标签显示密度"
                    value={labelDensity}
                    onChange={setLabelDensity}
                    options={[
                      { label: '少', value: 0.4 },
                      { label: '中', value: 1.2 },
                      { label: '多', value: 3 },
                    ]}
                  />
                </div>
              </div>
              <SettingsSwitchRow label="仅悬停显示标签" checked={hoverOnlyLabels} onToggle={() => setHoverOnlyLabels(!hoverOnlyLabels)} />
            </SettingsSection>
            <SettingsSection title="连线">
              <div className="flex min-h-9 items-center gap-3 py-0.5">
                <span className="w-22 flex-none text-[13px]">连线样式</span>
                <div className="min-w-0 flex-1">
                  <Segmented
                    label="连线样式"
                    value={edgeStyle}
                    onChange={setEdgeStyle}
                    options={[
                      { label: '直线', value: 'line' },
                      { label: '曲线', value: 'curve' },
                    ]}
                  />
                </div>
              </div>
              {edgeStyle === 'curve'
                ? (
                    <>
                      <SettingsSliderRow label="弯度" min={-1} max={1} step={0.05} value={edgeCurvature} onChange={setEdgeCurvature} />
                      {/* 弯度效果示意：两点连线按当前弯度画二次贝塞尔（控制点在中垂线上偏移 curvature×边长） */}
                      <div className="mt-1 ml-25 h-8 w-37.5">
                        <svg viewBox="0 0 150 30" className="size-full">
                          <path
                            d={`M 6 15 Q 75 ${15 + edgeCurvature * 56} 144 15`}
                            className="fill-none stroke-chipborder"
                            strokeWidth={1.5}
                          />
                          <circle cx={6} cy={15} r={3.5} className="fill-muted" />
                          <circle cx={144} cy={15} r={3.5} className="fill-muted" />
                        </svg>
                      </div>
                    </>
                  )
                : null}
              <SettingsSliderRow label="连线粗细" min={0.5} max={3} step={0.5} value={edgeWidth} onChange={setEdgeWidth} />
              <SettingsSliderRow label="连线透明度" min={0.2} max={1} step={0.05} value={edgeDim} onChange={setEdgeDim} />
            </SettingsSection>
          </div>
          <div className="flex flex-none justify-end border-t border-chipborder/40 px-5 py-2.5">
            <Button variant="ghost" className="gap-2 px-3 py-1.5 text-xs" onClick={resetLayout}>
              <RotateCcw size={12} />
              重置布局
            </Button>
          </div>
        </ModalShell>,
        document.body,
      )}
      {overlay === null
        ? (
            <div className="pointer-events-none absolute bottom-3 left-3 z-10 rounded-md border border-chipborder bg-panel px-2 py-1 text-2xs text-faint">
              {display.papers}
              {' '}
              论文 ·
              {display.tags}
              {' '}
              标签
            </div>
          )
        : null}
    </div>
  )
}
