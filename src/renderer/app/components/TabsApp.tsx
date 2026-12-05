import type { ExternalTabIcon, ReaderTabIcon, ReaderTabItem, ShellSplit, SplitSlot } from '@shared/readerTabs'
import type { AttachmentRevealTarget } from '@shared/types'
import { opensInReader } from '@shared/lib/attachmentKinds'
import { EXTERNAL_TAB_ICON, TABS_CHANGED_EVENT } from '@shared/readerTabs'
import gsap from 'gsap'
import { Flip } from 'gsap/Flip'
import { ArrowLeftRight, Columns2, File, Paperclip, X } from 'lucide-react'
// 阅读窗壳：标签条 + 分屏（选择器/分隔条拖拽交换）+ 窗控。每个标签是独立 WebContentsView
// （主进程 tabs 域管理），本壳负责页签渲染、窗内拖拽重排（分屏组条目整体换位）、
// 拖出/拖入手势与拖入预览（拖拽浮层本体绘制在主进程的置顶叠加层里，可浮出窗口不被裁切）；
// 单页签窗的页签支持菜单交互，窗口从标签栏空白区域拖动。
// 动效统一 gsap（重排用 Flip 插件）；减少动效档下脚本动效即时结算。
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { Button } from '@/components/ui/Button'
import FileIcon from '@/components/ui/FileIcon'
import ReaderLoading from '@/features/reader/components/ReaderLoading'
import { useIpcEvents } from '@/hooks/useIpcEvents'
import { cn } from '@/lib/cn'
import { isUiMotionReduced } from '@/lib/motion'
import WindowControls from './WindowControls'

gsap.registerPlugin(Flip)

/**
 * @description 标签条条目：普通标签，或分屏组（左右两槽合并渲染的一个页签，标题取焦点半）。
 */
type StripEntry
  = | ({ kind: 'tab' } & ReaderTabItem)
    | {
      kind: 'split'
      leftId: string
      rightId: string
      leftTitle: string
      rightTitle: string
      leftIcon?: ReaderTabIcon
      rightIcon?: ReaderTabIcon
      focusedSlot: SplitSlot
    }

/**
 * @description 外部页签图标的渲染资源。
 */
const EXTERNAL_TAB_ICON_SRC = {
  [EXTERNAL_TAB_ICON.feishu]: './assets/feishu.svg',
  [EXTERNAL_TAB_ICON.tencent]: './assets/tencent.svg',
} satisfies Record<ExternalTabIcon, string>

function TabIcon({ icon }: { icon?: ReaderTabIcon }) {
  const className = 'flex-none select-none'
  if (!icon)
    return <File size={13} className={className} />
  if (icon.kind === 'file')
    return <FileIcon fileName={icon.fileName} size={13} className={className} />
  return (
    <img
      src={EXTERNAL_TAB_ICON_SRC[icon.id]}
      alt=""
      aria-hidden
      draggable={false}
      width={13}
      height={13}
      className={className}
    />
  )
}

/**
 * @description 条目在标签条中的键：普通页签 = id；分屏组条目 = 左槽 id（拖拽/占位/收拢动画按此定位）。
 */
function entryKey(e: StripEntry): string {
  return e.kind === 'split'
    ? e.leftId
    : e.id
}
/**
 * @description 拖入 ghost 预览状态（closing = 正在播放退场）。
 */
interface AttachPreview { title: string, closing?: boolean }

/**
 * @description 标题溢出羽化：右缘 14px 渐隐代替省略号截断（文字未溢出时渐隐区为空白，视觉无感）。
 */
const TITLE_FADE
  = 'min-w-0 flex-1 overflow-hidden whitespace-nowrap [mask-image:linear-gradient(to_right,black_calc(100%_-_14px),transparent)]'

/**
 * @description 页签条目宽（Chrome 语义）：默认 240px、左对齐不铺满，放不下按 flex-shrink 均分收缩，下限 56px。
 */
const ENTRY_W = 'w-60 min-w-14'

/**
 * @description 标签条高度——必须与主进程 tabs 域的 TABBAR_H 一致。
 */
const TABBAR_H = 44
/**
 * @description 分屏分隔缝宽度——必须与主进程 tabs 域的 DIVIDER_W 一致。
 */
const DIVIDER_W = 6
/**
 * @description 拖入 ghost 预览的页签宽度上限（与渲染样式一致）。
 */
const TAB_MAX_W = 180
/** 按下位移超过该屏幕距离（px）判定为拖拽；阈值内松手按点击聚焦。 */
const DRAG_THRESHOLD = 10
/**
 * @description 分屏比例边界（与主进程 setSplitRatio 的 clamp 一致）。
 */
const RATIO_MIN = 0.1
const RATIO_MAX = 0.9
/**
 * @description 分屏比例的偏好键（壳窗 origin 的 localStorage）。
 */
const SPLIT_RATIO_KEY = 'pb:splitRatio'
/**
 * @description 动效时长（减少动效时归零）。
 */
function ms(v: number): number {
  return isUiMotionReduced()
    ? 0
    : v
}

interface LocalDrag {
  /** 条目键（普通页签 = id；分屏组条目 = leftId） */
  id: string
  /** 当前插入位置（displayEntries 中的 index） */
  overIndex: number
}

export default function TabsApp() {
  const [tabs, setTabs] = useState<ReaderTabItem[]>([])
  /** 分屏信息（null = 未分屏；leftId/rightId 供条目合并与比例记忆） */
  const [splitInfo, setSplitInfo] = useState<ShellSplit | null>(null)
  /** 拖入 ghost 预览（别的窗口正拖标签悬停到本窗标签条） */
  const [attachPreview, setAttachPreview] = useState<AttachPreview | null>(null)
  const [localDrag, setLocalDrag] = useState<LocalDrag | null>(null)
  /** 分屏左右比例（本地先行渲染，emit 主进程同步 bounds；持久化在本层 localStorage） */
  const [splitRatio, setSplitRatio] = useState(0.5)
  const tabsRef = useRef<ReaderTabItem[]>([])
  tabsRef.current = tabs
  // Pointer Capture 宿主：标签条根容器（跨页签列表重渲染恒存）
  const barRef = useRef<HTMLDivElement>(null)
  /** 页签元素引用（重排时测中点） */
  const tabElsRef = useRef(new Map<string, HTMLElement>())
  /** Flip 起点：任何会改变页签位置的 setState 之前同步记录 */
  const flipStateRef = useRef<ReturnType<typeof Flip.getState> | null>(null)
  /**
   * @description 活动中的 Flip 时间线：新 Flip 开始前先把上一个 progress(1) 正常结算——
   *  overwrite 强杀未完成的 Flip 会把半程补偿 transform 冻在页签上（视觉宽度≠布局宽度的挤压假象）。
   */
  const activeFlipRef = useRef<gsap.core.Timeline | null>(null)
  /** 已渲染过的页签 id（识别新增页签做入场动效） */
  const prevIdsRef = useRef<string[]>([])
  /** 正在播放关闭收拢动效的页签（期间排除出 Flip/重复关闭） */
  const closingRef = useRef(new Set<string>())
  /** 拖拽松手后待落位的页签 id（下一帧做收拢动效） */
  const settleRef = useRef<string | null>(null)
  /** 拖入预览元素 */
  const previewRef = useRef<HTMLDivElement>(null)
  /** 本地拖拽状态的同步镜像（main 的手势结束通知可能先于 React 渲染到达） */
  const localDragRef = useRef<LocalDrag | null>(null)
  /** 当前手势的事件解绑函数（main 可提前结束手势） */
  const dragCleanupRef = useRef<(() => void) | null>(null)

  /** 设置本地拖拽状态（ref 同步） */
  const updateLocalDrag = (v: LocalDrag | null): void => {
    localDragRef.current = v
    setLocalDrag(v)
  }

  /** 记录当前页签布局（Flip 起点）：先把活动中的 Flip 正常结算，避免把半程 inline 变形记为起点 */
  const captureFlip = () => {
    if (isUiMotionReduced())
      return
    activeFlipRef.current?.progress(1)
    const els = [
      ...tabElsRef.current.entries(),
    ]
      .filter(([id, el]) => !closingRef.current.has(id) && el.isConnected)
      .map(([, el]) => el)
    if (els.length)
      flipStateRef.current = Flip.getState(els)
  }

  /** 每次提交后播放待处理的 Flip（其余页签滑到新槽位，而不是瞬移） */
  useLayoutEffect(() => {
    const state = flipStateRef.current
    if (!state)
      return
    flipStateRef.current = null
    if (isUiMotionReduced())
      return
    activeFlipRef.current?.progress(1)
    const tl = Flip.from(state, {
      duration: 0.14,
      ease: 'power3.out',
      prune: true,
      overwrite: 'auto',
    })
    activeFlipRef.current = tl
    tl.eventCallback('onComplete', () => {
      if (activeFlipRef.current === tl)
        activeFlipRef.current = null
    })
  })

  const splitInfoRef = useRef<ShellSplit | null>(splitInfo)
  splitInfoRef.current = splitInfo

  useIpcEvents(() => {
    const un = window.api.on(TABS_CHANGED_EVENT, ({ payload: pl }) => {
      captureFlip()
      const nextTabs = Array.isArray(pl?.tabs)
        ? pl.tabs
        : []
      const activeDrag = localDragRef.current
      if (activeDrag && !nextTabs.some(tab => tab.id === activeDrag.id))
        updateLocalDrag(null)
      setTabs(nextTabs)
      if (pl?.split && !splitInfoRef.current) {
        // 进入分屏：恢复偏好比例（无偏好则用主进程默认），主进程随后按 emit 的比例重排
        const stored = Number(window.localStorage.getItem(SPLIT_RATIO_KEY))
        if (Number.isFinite(stored) && stored >= RATIO_MIN && stored <= RATIO_MAX && Math.abs(stored - pl.split.ratio) > 1e-4) {
          setSplitRatio(stored)
          window.api.emit('tab-split-ratio', { ratio: stored })
        }
        else {
          setSplitRatio(pl.split.ratio)
        }
      }
      setSplitInfo(pl?.split ?? null)
    })
    const unPreview = window.api.on('tab-attach-preview', (e) => {
      const pl = e.payload
      if (pl.active) {
        setAttachPreview({
          title: String(pl.title ?? ''),
        })
      }
      else {
        setAttachPreview(v => (v
          ? { ...v, closing: true }
          : null))
      }
    })
    const unReveal = window.api.on('tab-reveal-request', (e) => {
      const request = e.payload
      const target: AttachmentRevealTarget = request.target
      window.api
        .revealAttachment(request.paperId, request.name, target)
        .then((result) => {
          if (result?.error)
            toast.error(result.error)
        })
        .catch(error => toast.error(String((error as Error)?.message ?? error)))
    })
    window.api.emit('shell-ready')
    return [un, unPreview, unReveal]
  })

  /** 分屏比例镜像 ref（tabs-changed 回调与 divider 拖拽松手时读取当帧值） */
  const splitRatioRef = useRef(splitRatio)
  splitRatioRef.current = splitRatio
  /** 分屏信息镜像 ref（tabs-changed 回调内读取当帧值） */

  // 页签已从列表消失（外部关闭）→ 清掉收拢标记，避免残留
  useEffect(() => {
    for (const id of closingRef.current) {
      if (!tabs.some(t => t.id === id))
        closingRef.current.delete(id)
    }
  }, [tabs])

  /** 新增页签入场：淡入 + 轻微过冲（其余页签已由 Flip 让位） */
  useLayoutEffect(() => {
    const ids = tabs.map(t => t.id)
    const prev = prevIdsRef.current
    prevIdsRef.current = ids
    if (!prev.length)
      return // 初次挂载（壳启动补齐列表）不做入场动效
    for (const id of ids) {
      if (prev.includes(id))
        continue
      const el = tabElsRef.current.get(id)
      if (!el)
        continue
      gsap.killTweensOf(el)
      gsap.fromTo(
        el,
        { opacity: 0, scale: 0.94, y: -3 },
        {
          opacity: 1,
          scale: 1,
          y: 0,
          duration: ms(0.2),
          ease: 'back.out(1.6)',
          clearProps: 'transform,opacity',
        },
      )
    }
  }, [tabs])

  /** 拖拽落位：松手后页签从略大尺寸收回（衔接跟手 ghost） */
  useLayoutEffect(() => {
    const id = settleRef.current
    if (!id)
      return
    settleRef.current = null
    const el = tabElsRef.current.get(id)
    if (!el || !el.isConnected)
      return
    gsap.killTweensOf(el)
    gsap.fromTo(
      el,
      { scale: 1.04 },
      {
        scale: 1,
        duration: ms(0.16),
        ease: 'back.out(1.8)',
        clearProps: 'transform',
      },
    )
  })

  /** 拖入预览：出现淡入缩放，离开淡出后再卸载；虚线框由 CSS 呼吸 */
  useLayoutEffect(() => {
    const el = previewRef.current
    if (!attachPreview || !el)
      return
    gsap.killTweensOf(el)
    if (attachPreview.closing) {
      gsap.to(el, {
        opacity: 0,
        scale: 0.97,
        duration: ms(0.12),
        ease: 'power2.in',
        onComplete: () => setAttachPreview(null),
      })
    }
    else {
      gsap.fromTo(
        el,
        { opacity: 0, scale: 0.96 },
        {
          opacity: 0.6,
          scale: 1,
          duration: ms(0.16),
          ease: 'power2.out',
        },
      )
    }
  }, [attachPreview])

  /** 标签条条目：分屏时左右两槽合并为一个组条目（位置取左槽在顺序表中的位置） */
  const entries = useMemo<StripEntry[]>(() => {
    const byId = new Map(tabs.map(t => [t.id, t]))
    const split = splitInfo
    if (!split) {
      return tabs.map(t => ({
        kind: 'tab',
        ...t,
      }))
    }
    const out: StripEntry[] = []
    for (const t of tabs) {
      if (t.id === split.rightId)
        continue
      if (t.id === split.leftId) {
        const left = byId.get(split.leftId)
        const right = byId.get(split.rightId)
        out.push({
          kind: 'split',
          leftId: split.leftId,
          rightId: split.rightId,
          leftTitle: left?.title ?? '',
          rightTitle: right?.title ?? '',
          leftIcon: left?.icon,
          rightIcon: right?.icon,
          focusedSlot: split.focusedSlot,
        })
        continue
      }
      out.push({
        kind: 'tab',
        ...t,
      })
    }
    return out
  }, [tabs, splitInfo])

  /** 渲染顺序：拖动中把被拖条目（普通页签或分屏组条目）临时插到 overIndex（其他条目实时让位） */
  const displayEntries = useMemo(() => {
    if (!localDrag)
      return entries
    const from = entries.findIndex(e => entryKey(e) === localDrag.id)
    if (from < 0)
      return entries
    const arr = entries.slice()
    const [item] = arr.splice(from, 1)
    arr.splice(Math.min(localDrag.overIndex, arr.length), 0, item)
    return arr
  }, [entries, localDrag])

  /** 条目镜像 ref（松手提交重排时读取当帧条目） */
  const entriesRef = useRef<StripEntry[]>(entries)
  entriesRef.current = entries

  /** 分隔条拖拽：比例实时本地预览 + emit 主进程重排；松手写入偏好 */
  const startDividerDrag = (ev: React.PointerEvent) => {
    if (ev.button !== 0)
      return
    const el = ev.currentTarget as HTMLElement
    let pointerId: number
    try {
      pointerId = ev.pointerId
      el.setPointerCapture(pointerId)
    }
    catch {
      return
    }
    const move = (e: PointerEvent) => {
      const usable = window.innerWidth - DIVIDER_W
      const ratio = Math.min(RATIO_MAX, Math.max(RATIO_MIN, e.clientX / usable))
      setSplitRatio(ratio)
      window.api.emit('tab-split-ratio', { ratio })
    }
    const up = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      try {
        el.releasePointerCapture(pointerId)
      }
      catch {
        /* ignore */
      }
      window.localStorage.setItem(SPLIT_RATIO_KEY, String(splitRatioRef.current))
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
  }

  /**
   * @description 关闭条目：先宽度收拢淡出，再通知主进程真正关闭（其余页签连续跟随位移）。
   *  分屏组条目收拢后发 tab-split-close 一次关两标签（各自走完整钩子）。
   */
  const closeEntryAnimated = (entry: StripEntry) => {
    const key = entry.kind === 'split'
      ? entry.leftId
      : entry.id
    const emitClose = () => {
      if (entry.kind === 'split')
        window.api.emit('tab-split-close', { leftId: entry.leftId, rightId: entry.rightId })
      else window.api.emit('tab-close', { tabId: entry.id })
    }
    if (closingRef.current.has(key))
      return
    const el = tabElsRef.current.get(key)
    if (isUiMotionReduced() || !el) {
      emitClose()
      return
    }
    closingRef.current.add(key)
    gsap.killTweensOf(el)
    gsap.set(el, { pointerEvents: 'none' })
    gsap.to(el, {
      width: 0,
      paddingLeft: 0,
      paddingRight: 0,
      opacity: 0,
      duration: 0.17,
      ease: 'power2.in',
      onComplete: () => {
        closingRef.current.delete(key)
        const alive
          = entry.kind === 'split'
            ? tabsRef.current.some(t => t.id === entry.leftId || t.id === entry.rightId)
            : tabsRef.current.some(t => t.id === entry.id)
        if (alive)
          emitClose()
      },
    })
  }

  /** 提交重排（壳内松手 / 主进程结束手势共用）：按条目顺序重排平铺标签数组，组条目展开为相邻两 id */
  const commitReorder = (tabId: string, overIndex: number) => {
    const current = entriesRef.current
    if (!current.some(e => entryKey(e) === tabId))
      return // 已离壳（拖出到别窗）
    const arr = current.slice()
    const from = arr.findIndex(e => entryKey(e) === tabId)
    if (from < 0)
      return
    const [item] = arr.splice(from, 1)
    arr.splice(Math.min(overIndex, arr.length), 0, item)
    settleRef.current = tabId
    const order = arr.flatMap(e => (e.kind === 'split'
      ? [e.leftId, e.rightId]
      : [e.id]))
    const byId = new Map(tabsRef.current.map(t => [t.id, t]))
    setTabs(order.map(id => byId.get(id)!).filter(Boolean)) // 占位框→页签同位替换，避免松手回跳
    window.api.emit('tab-reorder', { order })
  }

  // 主进程结束手势（光标进入 PDF 区域时壳收不到 pointerup）：清本地手势并按需提交重排
  useIpcEvents(() => [
    window.api.on('tab-drag-finish', (e) => {
      const pl = e.payload
      const tabId = String(pl.tabId ?? '')
      dragCleanupRef.current?.()
      dragCleanupRef.current = null
      const ld = localDragRef.current
      if (!ld || ld.id !== tabId)
        return
      if (!pl.detached)
        commitReorder(ld.id, ld.overIndex)
      updateLocalDrag(null)
    }),
  ])

  /**
   * @description 页签/组条目按下：窗内拖动=重排（条目跟手+让位）；普通页签拖出标签条由主进程 detach=拆成新窗跟手。
   *  组条目带 group 标记且永不拖出（松手在条外=弹回原位）。手势事件挂在标签条容器上
   *  （Pointer Capture）——页签重渲染不影响事件流；单页签窗的页签不进入本手势。
   * @param tabId 被拖动的页签或组条目标识。
   * @param isGroup 分屏组条目整体拖拽：id 取组条目的 leftId，重排提交展开为相邻两 id。
   * @param ev 开始拖动的指针事件。
   */
  const startTabDrag = (tabId: string, isGroup: boolean, ev: React.PointerEvent) => {
    if (ev.button !== 0 || tabsRef.current.length === 1)
      return
    const bar = barRef.current
    const el = tabElsRef.current.get(tabId)
    if (!bar || !el)
      return
    let pointerId: number
    try {
      pointerId = ev.pointerId
      bar.setPointerCapture(pointerId)
    }
    catch {
      return
    }
    const rect = el.getBoundingClientRect()
    // 组条目：记录按在哪半个标题上（松手未拖动时切焦点槽；capture 下 click 不再派发到 span）
    const slotEl = isGroup
      ? (ev.target as HTMLElement).closest('[data-slot]')
      : null
    const pressedSlot = slotEl?.getAttribute('data-slot')
    const startClientX = ev.clientX
    const startClientY = ev.clientY
    const startScreenX = ev.screenX
    const startScreenY = ev.screenY
    let dragging = false
    let overIndex = tabsRef.current.findIndex(t => t.id === tabId)
    /** 最近一次已知光标 screen 坐标（捕获丢失/失焦结算用） */
    let lastScreenX = startScreenX
    let lastScreenY = startScreenY
    let finished = false
    let detachGesture: (() => void) | null = null

    /** 按光标 x 与各页签中点比较，计算插入 index */
    const computeOverIndex = (clientX: number): number => {
      const others = [
        ...tabElsRef.current.entries(),
      ].filter(([id]) => id !== tabId)
      let idx = 0
      for (const [, node] of others) {
        const r = node.getBoundingClientRect()
        const mid = r.left + r.width / 2
        if (clientX > mid)
          idx++
      }
      return idx
    }

    const move = (e: PointerEvent) => {
      if (!dragging) {
        if (Math.hypot(e.screenX - startScreenX, e.screenY - startScreenY) <= DRAG_THRESHOLD)
          return
        dragging = true
        // 浮层元数据：标题（分屏组取双标题）+ 宽度 + 光标相对页签左上角的抓取偏移
        const splitEntry = isGroup
          ? entriesRef.current.find(x => x.kind === 'split' && x.leftId === tabId)
          : null
        const fallbackTitle = tabsRef.current.find(x => x.id === tabId)?.title ?? ''
        const titles
          = splitEntry && splitEntry.kind === 'split'
            ? [splitEntry.leftTitle, splitEntry.rightTitle]
            : [fallbackTitle]
        window.api.emit('tab-drag-start', {
          tabId,
          group: isGroup || undefined,
          ghost: {
            titles,
            w: rect.width,
            gx: startClientX - rect.left,
            gy: startClientY - rect.top,
          },
        })
      }
      const nextOver = computeOverIndex(e.clientX)
      if (nextOver !== overIndex) {
        captureFlip() // 记录让位前布局，提交后 Flip 滑到新槽位
        overIndex = nextOver
      }
      lastScreenX = e.screenX
      lastScreenY = e.screenY
      window.api.emit('tab-drag-move', { sx: e.screenX, sy: e.screenY })
      updateLocalDrag({ id: tabId, overIndex })
    }
    /**
     * @description 结束拖拽手势（pointerup / pointercancel / 窗口失焦共用，幂等）：
     *  已成手势 → 按传入坐标结算落位；否则按点击语义派发。
     * @param sx 结算 screen x。
     * @param sy 结算 screen y。
     * @param click 点击派发（仅未成手势时区分）。
     */
    const finish = (sx: number, sy: number, click: boolean): void => {
      if (finished)
        return
      finished = true
      detachGesture?.()
      if (dragging) {
        // 窗内落位：乐观提交重排顺序（出界场景该标签已离壳，commitReorder 内部跳过）
        commitReorder(tabId, overIndex)
        updateLocalDrag(null)
        window.api.emit('tab-drag-end', { sx, sy })
        return
      }
      if (!click)
        return
      if (!isGroup) {
        window.api.emit('tab-focus', { tabId })
      }
      else if (pressedSlot === 'left' || pressedSlot === 'right') {
        // 组条目按标题半松手 = 切焦点槽；按组条目其他区域松手 = 无动作
        window.api.emit('tab-split-focus', { slot: pressedSlot })
      }
    }
    const up = (e: PointerEvent) => {
      finish(e.screenX, e.screenY, true)
    }
    // 捕获丢失 / 窗口失焦（如松手点落在桌面上未被送达）：按上次已知位置结算，防止手势卡死
    const cancel = (): void => {
      finish(lastScreenX, lastScreenY, false)
    }
    const onBlur = (): void => cancel()
    detachGesture = () => {
      finished = true
      bar.removeEventListener('pointermove', move)
      bar.removeEventListener('pointerup', up)
      bar.removeEventListener('pointercancel', cancel)
      window.removeEventListener('blur', onBlur)
      try {
        bar.releasePointerCapture(pointerId)
      }
      catch {
        /* ignore */
      }
      dragCleanupRef.current = null
    }
    dragCleanupRef.current?.() // 兜底结束上一次可能残留的手势
    dragCleanupRef.current = detachGesture
    bar.addEventListener('pointermove', move)
    bar.addEventListener('pointerup', up)
    bar.addEventListener('pointercancel', cancel)
    window.addEventListener('blur', onBlur)
  }

  /** 单页签窗：页签不参与标签手势，窗口从标签栏空白区域拖动 */
  const solo = tabs.length === 1
  const loadingTabs = tabs.filter(tab => tab.loading && (splitInfo
    ? tab.id === splitInfo.leftId || tab.id === splitInfo.rightId
    : tab.active))

  /* ---------- 附件选择：当前焦点标签所属论文的附件清单（原生菜单，条目点击经主进程回发） ---------- */
  const focusedTab = tabs.find(t => t.active) ?? null
  const attachPaperId = focusedTab?.paperId
  /** LaTeX 工作区标签与外部页签无「所属论文附件」语义，按钮置灰禁用 */
  const attachDisabled = !attachPaperId || focusedTab?.latexWorkspace != null
  const attachButtonRef = useRef<HTMLButtonElement>(null)
  /** 按主窗附件点击同一分流打开：可进阅读窗的类型开/聚焦阅读标签，其余交系统默认程序 */
  const openAttachmentEntry = (paperId: string, fileName: string) => {
    const request = opensInReader(fileName)
      ? window.api.openReader(paperId, fileName)
      : window.api.openAttachment(paperId, fileName)
    request.catch(e => toast.error(String((e as Error)?.message ?? e)))
  }
  useIpcEvents(() => [
    // 原生菜单条目点击由主进程回发：壳层 DOM 只占标签条条带，自绘弹层伸进内容区必被 view 遮挡
    window.api.on('tab-attachment-open', (e) => {
      openAttachmentEntry(e.payload.paperId, e.payload.fileName)
    }),
  ])

  return (
    <div
      ref={barRef}
      className="flex h-full w-full select-none items-stretch bg-win"
      style={{ height: TABBAR_H }}
    >
      {/* 拖拽区 + 页签 */}
      <div
        data-drag-region
        className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden px-2"
        style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
      >
        {displayEntries.map((entry) => {
          const key = entryKey(entry)
          const dragged = localDrag?.id === key
          if (dragged) {
            // 占位：保持布局空间（跟手 ghost 浮层另渲染）
            return <div key={key} className={cn('h-[2rem] rounded-md border border-dashed border-chipborder', ENTRY_W)} />
          }
          if (entry.kind === 'split') {
            // 分屏组条目：左右两槽合并渲染，双标题并排（羽化溢出），点标题半=切焦点槽；
            // 整体可拖拽换位（重排提交展开为相邻两 id），但永不拖出
            const halfCls = (focused: boolean) =>
              `${TITLE_FADE} cursor-pointer ${focused ? 'text-text' : 'text-faint hover:text-muted'}`
            return (
              <div
                key={key}
                ref={(node) => {
                  if (node)
                    tabElsRef.current.set(key, node)
                  else tabElsRef.current.delete(key)
                }}
                onContextMenu={(e) => {
                  e.preventDefault()
                  window.api.emit('tab-context-menu', {
                    tabId: key,
                    selectionText: window.getSelection()?.toString() ?? '',
                    screenX: e.screenX,
                    screenY: e.screenY,
                  })
                }}
                onPointerDown={(e) => {
                  e.stopPropagation()
                  startTabDrag(entry.leftId, true, e)
                }}
                className={
                  `flex h-[2rem] items-center gap-1.5 overflow-hidden rounded-md border-0 bg-panel px-2.5 text-sm text-text shadow-pb ${
                    ENTRY_W}`
                }
                style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
              >
                <Columns2 size={11} className="flex-none text-accent" />
                {/* 槽位切换走 data-slot + 按下记录（pointerup 派发）：capture 会把 click 重定向到
                    标签条容器，span 的 onClick 在手势按下后不再触发 */}
                <TabIcon icon={entry.leftIcon} />
                <span
                  className={halfCls(entry.focusedSlot === 'left')}
                  title={entry.leftTitle}
                  data-slot="left"
                >
                  {entry.leftTitle}
                </span>
                <span className="h-4 w-px flex-none bg-hairline" aria-hidden />
                <TabIcon icon={entry.rightIcon} />
                <span
                  className={halfCls(entry.focusedSlot === 'right')}
                  title={entry.rightTitle}
                  data-slot="right"
                >
                  {entry.rightTitle}
                </span>
                <Button
                  type="button"
                  aria-label="关闭分屏"
                  variant="ghost"
                  size="icon-xs"
                  className="size-4 p-0 [&_svg]:size-3 flex-none"
                  onClick={(e) => {
                    e.stopPropagation()
                    closeEntryAnimated(entry)
                  }}
                  onPointerDown={e => e.stopPropagation()}
                >
                  <X size={11} />
                </Button>
              </div>
            )
          }
          return (
            <div
              key={key}
              ref={(node) => {
                if (node)
                  tabElsRef.current.set(key, node)
                else tabElsRef.current.delete(key)
              }}
              onContextMenu={(e) => {
                e.preventDefault()
                window.api.emit('tab-context-menu', {
                  tabId: key,
                  selectionText: window.getSelection()?.toString() ?? '',
                  screenX: e.screenX,
                  screenY: e.screenY,
                })
              }}
              onPointerDown={(e) => {
                e.stopPropagation()
                startTabDrag(entry.id, false, e)
              }}
              className={
                `group flex h-[2rem] items-center gap-1 overflow-hidden rounded-md border-0 px-2.5 text-sm transition-colors duration-150 ${
                  solo ? '' : 'cursor-pointer '
                }${ENTRY_W
                } ${
                  entry.active
                    ? 'bg-panel text-text shadow-pb'
                    : 'bg-transparent text-muted hover:bg-hover hover:text-text'}`
              }
              style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
              title={entry.title}
            >
              <TabIcon icon={entry.icon} />
              <span className={TITLE_FADE}>{entry.title}</span>
              <Button
                type="button"
                aria-label={`关闭 ${entry.title}`}
                variant="ghost"
                size="icon-xs"
                className="size-4 p-0 [&_svg]:size-3 flex-none"
                onClick={(e) => {
                  e.stopPropagation()
                  closeEntryAnimated(entry)
                }}
                onPointerDown={e => e.stopPropagation()}
              >
                <X size={11} />
              </Button>
            </div>
          )
        })}
        {/* 拖入 ghost 预览：别的窗口正拖标签悬停本窗标签条 */}
        {attachPreview
          ? (
              <div
                ref={previewRef}
                className="attach-pulse flex h-[2rem] max-w-[11.25rem] flex-none items-center gap-1 rounded-md border border-dashed border-accent bg-panel/60 px-2.5 text-sm text-muted opacity-60"
                style={{ width: TAB_MAX_W }}
              >
                <span className={TITLE_FADE}>{attachPreview.title}</span>
              </div>
            )
          : null}
        {/* 标签右侧固定拖拽区：保证有空间拖动窗口 */}
        <div className="w-8 flex-none self-stretch" data-drag-region aria-hidden />
      </div>

      {/* 交换左右视图：分屏时才显示（与分屏按钮并排，贴窗控） */}
      {splitInfo != null
        ? (
            <Button
              variant="ghost"
              type="button"
              aria-label="交换左右视图"
              title="交换左右视图"
              className="flex w-[2.625rem] h-full rounded-none flex-none cursor-pointer items-center justify-center border-0 bg-transparent p-0 text-muted transition-colors hover:bg-hover hover:text-text"
              onClick={() => window.api.emit('tab-split-swap')}
            >
              <ArrowLeftRight size={15} />
            </Button>
          )
        : null}

      {/* 附件选择器：当前焦点标签所属论文的附件清单（LaTeX 工作区/外部页签置灰；列表走原生菜单） */}
      <Button
        variant="ghost"
        type="button"
        ref={attachButtonRef}
        aria-label="附件"
        aria-haspopup="menu"
        title={attachDisabled ? '当前标签无所属论文附件' : '附件'}
        disabled={attachDisabled}
        className={
          `flex w-[2.625rem] h-full rounded-none flex-none cursor-pointer items-center justify-center border-0 bg-transparent p-0 transition-colors ${
            attachDisabled
              ? 'text-faint disabled:pointer-events-auto disabled:cursor-default disabled:hover:bg-transparent disabled:hover:text-faint'
              : 'text-muted hover:bg-hover hover:text-text'}`
        }
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        onClick={() => {
          const rect = attachButtonRef.current?.getBoundingClientRect()
          window.api.emit('tab-attachments-picker', {
            x: Math.round(rect?.left ?? 0),
            y: Math.round((rect?.bottom ?? 0) + 2),
          })
        }}
      >
        <Paperclip size={15} />
      </Button>

      {/* 分屏按钮：根容器独立项、与窗控三键同构（通栏高度内部居中；选择器走原生菜单） */}
      <Button
        variant="ghost"
        type="button"
        aria-label="分屏"
        title={splitInfo != null
          ? '分屏选项'
          : '分屏'}
        className={
          `flex w-[2.625rem] h-full rounded-none flex-none cursor-pointer items-center justify-center border-0 bg-transparent p-0 transition-colors ${
            splitInfo != null
              ? 'text-accent hover:bg-active'
              : 'text-muted hover:bg-hover hover:text-text'}`
        }
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        onClick={() => window.api.emit('tab-split-picker')}
      >
        <Columns2 size={15} />
      </Button>

      {loadingTabs.length > 0
        ? (
            <div
              className="pointer-events-none fixed inset-x-0 bottom-0 grid"
              style={{
                top: TABBAR_H,
                gridTemplateColumns: splitInfo
                  ? `minmax(0, ${splitRatio}fr) minmax(0, ${1 - splitRatio}fr)`
                  : undefined,
                columnGap: splitInfo ? DIVIDER_W : undefined,
              }}
            >
              {loadingTabs.map(tab => (
                <div
                  key={tab.id}
                  className={tab.id === splitInfo?.rightId
                    ? 'col-start-2'
                    : 'col-start-1'}
                >
                  <ReaderLoading />
                </div>
              ))}
            </div>
          )
        : null}

      {/* 分屏分隔条：两 view 之间的缝隙（主进程按比例给双槽留缝），壳层负责拖拽与交换 */}
      {splitInfo != null
        ? (
            <div
              className="group fixed z-40 flex cursor-col-resize items-center justify-center"
              style={{
                // fixed 元素百分比含块是视口：calc 随窗口缩放实时成立，无需监听 resize
                left: `calc((100vw - ${DIVIDER_W}px) * ${splitRatio})`,
                top: TABBAR_H,
                width: DIVIDER_W,
                height: `calc(100vh - ${TABBAR_H}px)`,
              }}
              onPointerDown={startDividerDrag}
              onDoubleClick={() => window.api.emit('tab-split-swap')}
              title="拖拽调整比例 · 双击交换左右"
            >
              <div className="h-full w-px bg-hairline transition-colors group-hover:bg-accent" />
              {/* 双击分隔条 = 交换左右（交换按钮在标签栏右上，壳层 UI 伸进内容区必被 view 遮挡） */}
            </div>
          )
        : null}

      {/* 窗控 */}
      <WindowControls />
    </div>
  )
}
