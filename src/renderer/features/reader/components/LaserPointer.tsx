/**
 * @description 激光笔指读层，交互与视觉对齐 Excalidraw 官方激光笔：光标 = 手持激光笔 SVG data URL（浏览器级跟随，明/暗两版）；
 * 按住拖动出轨迹、松手整段衰减——轨迹点存 [x, y, 采样时刻]，每帧裁掉头部衰减到零压力的点，再把「尾距/年龄双衰减」写进压力槽后
 * 经 perfect-freehand getStroke（thinning=1，半径 = size × easing(压力)）生成变宽填充轮廓，
 * 单个 SVG path 每帧重设 d，轨迹全部衰减即停 rAF（静止时零持续开销）。
 * 只接管页面滚动容器：捕获阶段拦截按下/点击/右键（防选择、防链接跳转、防批注菜单），滚轮与滚动条零干预——滚页等原生滚动全部保留，工具栏/侧栏/面板始终可点。
 */

import type { RefObject } from 'react'
import { getSvgPathFromStroke } from '@renderer/lib/penStroke'
import { getStroke } from 'perfect-freehand'
import { useEffect, useRef } from 'react'

/**
 * @description 轨迹颜色：Excalidraw 默认激光红。
 */
const LASER_COLOR = 'red'

/**
 * @description 轨迹点年龄衰减时限（ms）：超过后该点宽度归零。
 */
const DECAY_TIME = 1000
/**
 * @description 尾距衰减段长（采样点数）：距末点该段数内的点宽度线性收窄至零。
 */
const DECAY_LENGTH = 50
/**
 * @description 输入平滑系数（Excalidraw laser-trails 同值）。
 */
const STREAMLINE = 0.4
/**
 * @description 基准半径（px）：thinning=1 且 easing=identity 时半径 = size × 压力槽值。
 */
const LASER_SIZE = 2
/**
 * @description 采样最小间距（屏幕像素）：更密的移动点直接丢弃，控制轮廓规模。
 */
const MIN_SAMPLE_DIST = 2

/**
 * @description easeOut 四次幂缓出（0→1），衰减映射用。
 */
function laserEaseOut(k: number): number {
  return 1 - (1 - k) ** 4
}

/**
 * @description 激光光标 SVG：28×28 手持激光笔图标，热点默认左上（笔尖发光处）。
 */
const LASER_CURSOR_SVG_TAG
  = `<svg viewBox="0 0 24 24" stroke-width="1" width="28" height="28" xmlns="http://www.w3.org/2000/svg">`
/**
 * @description 暗色主题下的白色衬底（防止图标融入深底）。
 */
const LASER_CURSOR_BG
  = `<path d="M6.164 11.755a5.314 5.314 0 0 1-4.932-5.298 5.314 5.314 0 0 1 5.311-5.311 5.314 5.314 0 0 1 5.307 5.113l8.773 8.773a3.322 3.322 0 0 1 0 4.696l-.895.895a3.322 3.322 0 0 1-4.696 0l-8.868-8.868Z" style="fill:#fff"/>`
const LASER_CURSOR_ICON
  = `<path stroke="#1b1b1f" fill="#fff" d="m7.868 11.113 7.773 7.774a2.359 2.359 0 0 0 1.667.691 2.368 2.368 0 0 0 2.357-2.358c0-.625-.248-1.225-.69-1.667L11.201 7.78 9.558 9.469l-1.69 1.643v.001Zm10.273 3.606-3.333 3.333m-3.25-6.583 2 2m-7-7 3 3M3.664 3.625l1 1M2.529 6.922l1.407-.144m5.735-2.932-1.118.866M4.285 9.823l.758-1.194m1.863-6.207-.13 1.408"/>`

/**
 * @description 生成激光光标 data URL（dark = 是否带白色衬底的暗色主题版）。
 */
function laserCursorUrl(dark: boolean): string {
  const body = `${LASER_CURSOR_SVG_TAG}${dark ? LASER_CURSOR_BG : ''}${LASER_CURSOR_ICON}</svg>`
  return `data:image/svg+xml,${encodeURIComponent(body)}`
}

/**
 * @description 轨迹段：原始采样点 [客户端 x, 客户端 y, 采样时刻]。
 */
interface LaserTrail {
  pts: Array<[number, number, number]>
}

/**
 * @description 逐点双衰减压力槽：尾距（距末点的采样点数）与年龄（距今毫秒数）双 easeOut 取小。
 */
function decayPressure(ts: number, index: number, total: number, now: number): number {
  const t = Math.max(0, 1 - (now - ts) / DECAY_TIME)
  const l
    = (DECAY_LENGTH - Math.min(DECAY_LENGTH, total - 1 - index))
      / DECAY_LENGTH
  return Math.min(laserEaseOut(l), laserEaseOut(t))
}

/**
 * @description 轨迹段是否仍有可见点（末点年龄未到衰减时限）。
 */
function trailAlive(t: LaserTrail, now: number): boolean {
  const last = t.pts[t.pts.length - 1]
  return !!last && now - last[2] < DECAY_TIME
}

/**
 * @description 裁掉轨迹头部已衰减到零压力的点，返回其余点的压力槽点列。
 * @param t 轨迹段；其点列被就地裁剪。
 * @param now 当前时刻（performance.now()）。
 * @returns 带压力点列，全部衰减后为空数组。
 * @remarks 压力沿轨迹单调不减，零压力点恒为前缀。轮廓生成的半径有 0.01px 下限，零压力点留在输入里会沿衰减段画出极细线条。
 */
function livePoints(t: LaserTrail, now: number): Array<[number, number, number]> {
  const { pts } = t
  const live = pts.map(([x, y, ts], i): [number, number, number] => [
    x,
    y,
    decayPressure(ts, i, pts.length, now),
  ])
  let dead = 0
  while (dead < live.length && live[dead][2] === 0)
    dead += 1
  if (dead > 0) {
    pts.splice(0, dead)
    live.splice(0, dead)
  }
  return live
}

/**
 * @description 激光笔手写轨迹渲染组件（手绘抖动由 perfect-freehand 轮廓生成）。
 * @param containerRef 页面滚动容器（ReaderPdf 的 pagesRef）；其上挂捕获阶段指针拦截与光标样式。
 */
export default function LaserPointer({ containerRef }: { containerRef: RefObject<HTMLDivElement | null> }) {
  const pathRef = useRef<SVGPathElement>(null)

  useEffect(() => {
    const path = pathRef.current
    const container = containerRef.current
    if (!path || !container)
      return

    const dark
      = typeof document !== 'undefined'
        && document.documentElement.dataset.theme === 'dark'

    const strokeOptions = {
      size: LASER_SIZE,
      thinning: 1,
      smoothing: 0.5,
      streamline: STREAMLINE,
      simulatePressure: false,
      easing: laserEaseOut,
    } as const

    let raf = 0
    let running = false
    let pressing = false
    /** 按住中的当前轨迹段；松手后转入 pastTrails 继续衰减 */
    let currentTrail: LaserTrail | null = null
    const pastTrails: LaserTrail[] = []

    /**
     * @description 单帧：对当前段与全部存活松手段各算一次轮廓（先裁掉零压力点，衰减值进压力槽），非空者序列化进 path 的 d。
     *  按住期间恒续帧，否则仅在还有存活段时续帧，全部耗尽停表。
     */
    const draw = () => {
      const now = performance.now()
      const parts: string[] = []
      if (currentTrail) {
        const d = getSvgPathFromStroke(getStroke(livePoints(currentTrail, now), strokeOptions))
        if (d)
          parts.push(d)
      }
      for (let i = pastTrails.length - 1; i >= 0; i--) {
        const t = pastTrails[i]
        if (!trailAlive(t, now)) {
          pastTrails.splice(i, 1)
          continue
        }
        const d = getSvgPathFromStroke(getStroke(livePoints(t, now), strokeOptions))
        if (d)
          parts.push(d)
      }
      const d = parts.join(' ').trim()
      if (d)
        path.setAttribute('d', d)
      else path.removeAttribute('d')
      if (currentTrail || pastTrails.length) {
        raf = requestAnimationFrame(draw)
      }
      else {
        running = false
      }
    }

    /** 确保动画循环在跑（按下/松手续段时唤起，无内容时由 draw 自行停表） */
    const wake = () => {
      if (!running) {
        running = true
        raf = requestAnimationFrame(draw)
      }
    }

    /**
     * @description 左键按下：开新轨迹段并接管指针（capture 保证拖出容器也持续收点）；其余键仅拦截。
     *  目标为容器自身（空白缝隙/滚动条派发场景）时不拦截，保证滚动条拖拽等原生行为。
     */
    const onPointerDown = (e: PointerEvent) => {
      if (e.target === container)
        return
      e.preventDefault()
      e.stopPropagation()
      if (e.button !== 0)
        return
      pressing = true
      try {
        container.setPointerCapture(e.pointerId)
      }
      catch {
        /* pointer 已释放等异常不阻塞出轨迹 */
      }
      currentTrail = {
        pts: [
          [
            e.clientX,
            e.clientY,
            performance.now(),
          ],
        ],
      }
      wake()
    }

    /** 按住移动：按最小间距节流采样进当前段（capture 下拖到页面区外仍持续收点；点列已全部衰减时不节流） */
    const onPointerMove = (e: PointerEvent) => {
      if (!pressing || !currentTrail)
        return
      const pts = currentTrail.pts
      const last = pts[pts.length - 1]
      if (last) {
        const dx = e.clientX - last[0]
        const dy = e.clientY - last[1]
        if (dx * dx + dy * dy < MIN_SAMPLE_DIST * MIN_SAMPLE_DIST)
          return
      }
      pts.push([
        e.clientX,
        e.clientY,
        performance.now(),
      ])
      wake()
    }

    /** 松手：当前段收尾转衰减段，继续动画直到耗尽（capture 与 window 兜底可能各触发一次，二次调用自然空转） */
    const endTrail = () => {
      if (!pressing && !currentTrail)
        return
      pressing = false
      if (currentTrail) {
        pastTrails.push(currentTrail)
        currentTrail = null
        wake()
      }
    }

    /**
     * @description 点击系/右键/双击拦截：指读态下页面区不触发链接跳转、批注菜单与选择语义。
     *  目标为容器自身（滚动条/空白缝隙）时放行。
     */
    const onBlock = (e: Event) => {
      if (e.target === container)
        return
      e.preventDefault()
      e.stopPropagation()
    }

    // 光标：容器加类 + CSS 变量传 data URL（全局规则 .pb-laser-active 强制覆盖子元素自带光标）
    container.classList.add('pb-laser-active')
    container.style.setProperty('--pb-laser-cursor', `url("${laserCursorUrl(dark)}")`)

    container.addEventListener('pointerdown', onPointerDown, true)
    container.addEventListener('pointermove', onPointerMove, true)
    container.addEventListener('pointerup', endTrail, true)
    container.addEventListener('pointercancel', endTrail, true)
    container.addEventListener('mousedown', onBlock, true)
    container.addEventListener('click', onBlock, true)
    container.addEventListener('auxclick', onBlock, true)
    container.addEventListener('dblclick', onBlock, true)
    container.addEventListener('contextmenu', onBlock, true)
    window.addEventListener('pointerup', endTrail)
    window.addEventListener('pointercancel', endTrail)
    return () => {
      container.classList.remove('pb-laser-active')
      container.style.removeProperty('--pb-laser-cursor')
      container.removeEventListener('pointerdown', onPointerDown, true)
      container.removeEventListener('pointermove', onPointerMove, true)
      container.removeEventListener('pointerup', endTrail, true)
      container.removeEventListener('pointercancel', endTrail, true)
      container.removeEventListener('mousedown', onBlock, true)
      container.removeEventListener('click', onBlock, true)
      container.removeEventListener('auxclick', onBlock, true)
      container.removeEventListener('dblclick', onBlock, true)
      container.removeEventListener('contextmenu', onBlock, true)
      window.removeEventListener('pointerup', endTrail)
      window.removeEventListener('pointercancel', endTrail)
      cancelAnimationFrame(raf)
    }
  }, [containerRef])

  return (
    <svg className="pointer-events-none fixed inset-0 z-50 size-full">
      <path ref={pathRef} fill={LASER_COLOR} />
    </svg>
  )
}
