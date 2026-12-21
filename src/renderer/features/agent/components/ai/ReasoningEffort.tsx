import gsap from 'gsap'
import { type PointerEvent as ReactPointerEvent, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'

const TRACK = 224
const HEIGHT = 30
const RADIUS = HEIGHT / 2
const BUMP_H = 18
const REST_W = 25.5
const DRAG_W = 31.5
const REST_H = 25.5
const EDGE_PAD = (HEIGHT - REST_H) / 2
const SHELL = 'color-mix(in srgb, var(--color-chipborder) 50%, var(--color-panel))'
const SHELL_END = 'color-mix(in srgb, var(--color-chipborder) 36%, var(--color-panel))'
const SHELL_LINE = 'color-mix(in srgb, var(--color-muted) 14%, transparent)'

function animateLabel(element: HTMLSpanElement | null) {
  if (!element || document.documentElement.dataset.motion === 'reduce' || window.matchMedia('(prefers-reduced-motion: reduce)').matches)
    return
  const animation = gsap.fromTo(element, { filter: 'blur(2.5px)', opacity: 0.35 }, {
    filter: 'blur(0px)',
    opacity: 1,
    duration: 0.2,
    ease: 'power2.out',
  })
  return () => {
    animation.kill()
  }
}

function clamp(n: number, min: number, max: number) {
  return Math.min(max, Math.max(min, n))
}

function centerFor(value: number, max: number) {
  const span = TRACK - RADIUS * 2
  return RADIUS + (value / max) * span
}

function easeOut(t: number) {
  return 1 - (1 - t) ** 3
}

const LEFT_SHOULDER = 23.572

const TEXT_SIDE = 20

const PHI_MAX = 0.6
const PHI_REACH = 36

function plateauFor(textW: number) {
  return Math.max(8, textW + TEXT_SIDE * 2 - LEFT_SHOULDER * 2)
}

function smoothstep(t: number) {
  const x = clamp(t, 0, 1)
  return x * x * (3 - 2 * x)
}

function capFoot(side: -1 | 1, phi: number) {
  const crown = side === -1
    ? RADIUS
    : TRACK - RADIUS
  return {
    x: crown + side * RADIUS * Math.sin(phi),
    y: BUMP_H + RADIUS * (1 - Math.cos(phi)),
  }
}

function shellGeom(cx: number, plateauW: number) {
  const crownL = RADIUS
  const crownR = TRACK - RADIUS
  let topL = cx - plateauW / 2
  let topR = topL + plateauW
  let phiL = 0
  let phiR = 0

  const overflowL = crownL - (topL - LEFT_SHOULDER)
  if (overflowL > 0) {
    phiL = PHI_MAX * smoothstep(overflowL / PHI_REACH)
    const foot = capFoot(-1, phiL)
    const minTopL = foot.x + LEFT_SHOULDER * Math.cos(phiL)
    if (topL < minTopL) {
      topR += minTopL - topL
      topL = minTopL
    }
  }

  const overflowR = topR + LEFT_SHOULDER - crownR
  if (overflowR > 0) {
    phiR = PHI_MAX * smoothstep(overflowR / PHI_REACH)
    const foot = capFoot(1, phiR)
    const maxTopR = foot.x - LEFT_SHOULDER * Math.cos(phiR)
    if (topR > maxTopR) {
      topL -= topR - maxTopR
      topR = maxTopR
    }
  }

  // 轨道两端的弧线会压缩标签空间，向内补足宽度。
  const insetL = phiL > 0
    ? LEFT_SHOULDER * (1 - Math.cos(phiL))
    : 0
  const insetR = phiR > 0
    ? LEFT_SHOULDER * (1 - Math.cos(phiR))
    : 0
  topR += insetL
  topL -= insetR

  return {
    topL,
    topR,
    phiL,
    phiR,
    insetL,
    insetR,
  }
}

function shoulderCmds(
  footX: number,
  footY: number,
  platX: number,
  platY: number,
  phi: number,
  dir: 1 | -1,
) {
  const xScale = Math.abs(platX - footX) / LEFT_SHOULDER
  const yScale = Math.max(0.001, (footY - platY) / 20)
  const tangent = { x: dir * Math.cos(phi), y: -Math.sin(phi) }
  const map = (lx: number, ly: number) => ({
    x: footX + dir * lx * xScale,
    y: footY + (ly - 20) * yScale,
  })
  const h1 = 5.398 * xScale
  const p0 = { x: footX, y: footY }
  const c1 = { x: footX + tangent.x * h1, y: footY + tangent.y * h1 }
  const c2 = map(10.012, 16.114)
  const p1 = map(10.93, 10.794)
  const c3 = map(11.916, 4.577)
  const c4 = map(17.277, 0)
  const p3 = { x: platX, y: platY }
  const fmt = (p: { x: number, y: number }) => `${p.x.toFixed(2)} ${p.y.toFixed(2)}`
  if (dir === 1)
    return `C${fmt(c1)} ${fmt(c2)} ${fmt(p1)}C${fmt(c3)} ${fmt(c4)} ${fmt(p3)}`
  return `C${fmt(c4)} ${fmt(c3)} ${fmt(p1)}C${fmt(c2)} ${fmt(c1)} ${fmt(p0)}`
}

function shellPath(cx: number, open: number, plateauW: number) {
  const trackTop = BUMP_H
  const trackBot = BUMP_H + HEIGHT
  const crownL = RADIUS
  const crownR = TRACK - RADIUS
  if (open < 0.012) {
    return `M${crownL} ${trackTop}H${crownR}A${RADIUS} ${RADIUS} 0 0 1 ${crownR} ${trackBot}H${crownL}A${RADIUS} ${RADIUS} 0 0 1 ${crownL} ${trackTop}Z`
  }

  const bumpTop = BUMP_H * (1 - open)
  const { topL, topR, phiL, phiR } = shellGeom(cx, plateauW)
  const cmds = [`M${crownL} ${trackBot}`]

  if (phiL > 0.001) {
    const foot = capFoot(-1, phiL)
    cmds.push(`A${RADIUS} ${RADIUS} 0 0 1 ${foot.x.toFixed(2)} ${foot.y.toFixed(2)}`)
    cmds.push(shoulderCmds(foot.x, foot.y, topL, bumpTop, phiL, 1))
  }
  else {
    cmds.push(`A${RADIUS} ${RADIUS} 0 0 1 ${crownL} ${trackTop}`)
    const footL = topL - LEFT_SHOULDER
    if (footL > crownL + 0.4)
      cmds.push(`H${footL.toFixed(2)}`)
    cmds.push(shoulderCmds(footL, trackTop, topL, bumpTop, 0, 1))
  }

  if (topR > topL + 0.4)
    cmds.push(`H${topR.toFixed(2)}`)

  if (phiR > 0.001) {
    const foot = capFoot(1, phiR)
    cmds.push(shoulderCmds(foot.x, foot.y, topR, bumpTop, phiR, -1))
    cmds.push(`A${RADIUS} ${RADIUS} 0 0 1 ${crownR} ${trackBot}`)
  }
  else {
    const footR = topR + LEFT_SHOULDER
    cmds.push(shoulderCmds(footR, trackTop, topR, bumpTop, 0, -1))
    if (footR < crownR - 0.4)
      cmds.push(`H${crownR}`)
    cmds.push(`A${RADIUS} ${RADIUS} 0 0 1 ${crownR} ${trackBot}`)
  }

  cmds.push(`H${crownL}Z`)
  return cmds.join('')
}

// 轨道、标签和滑块共用同一时间轴，打断动画时从上一帧继续。
function useTween(target: number, duration: number, delay = 0, direct: number | null = null) {
  const [value, setValue] = useState(target)
  const lastRef = useRef(target)
  useEffect(() => {
    if (direct !== null) {
      lastRef.current = direct
      return
    }
    const from = lastRef.current

    const reduce = document.documentElement.dataset.motion === 'reduce' || window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const start = performance.now() + delay
    let frame: number
    const animate = (now: number) => {
      const t = reduce
        ? 1
        : clamp((now - start) / duration, 0, 1)
      lastRef.current = from + (target - from) * easeOut(t)
      setValue(lastRef.current)
      if (t < 1)
        frame = requestAnimationFrame(animate)
    }
    frame = requestAnimationFrame(animate)
    return () => cancelAnimationFrame(frame)
  }, [target, duration, delay, direct])
  if (direct !== null && direct !== value)
    setValue(direct)
  return direct ?? value
}

interface ReasoningEffortProps {
  model: string
  levels: readonly { name: string, value: string }[]
  value: number
  disabled: boolean
  onPreview: (index: number) => void
  onCommit: (index: number) => void
}

export function ReasoningEffort({ model, levels, value, disabled, onPreview, onCommit }: ReasoningEffortProps) {
  const max = levels.length - 1
  const labelRef = useRef<HTMLDivElement>(null)
  const [textW, setTextW] = useState(64)
  const [drag, setDrag] = useState<number | null>(null)
  const dragging = drag !== null
  const open = useTween(Number(dragging), 220)
  const reveal = useTween(Number(dragging), dragging ? 132 : 90, dragging ? 85 : 0)
  const plateauW = useTween(plateauFor(textW), 90)
  const gradId = useId()
  const display = clamp(useTween(value, 220, 0, drag), 0, max)
  const pointerRef = useRef<number | null>(null)
  function move(event: ReactPointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect()
    const x = (event.clientX - rect.left) * TRACK / rect.width
    const next = clamp((x - RADIUS) / (TRACK - HEIGHT), 0, 1) * max

    setDrag(next)

    onPreview(Math.round(next))
    return Math.round(next)
  }
  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (disabled || event.button !== 0 || pointerRef.current !== null)
      return
    event.currentTarget.setPointerCapture(event.pointerId)
    pointerRef.current = event.pointerId
    move(event)
  }
  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (pointerRef.current === event.pointerId)
      move(event)
  }
  function onPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    if (pointerRef.current !== event.pointerId)
      return
    pointerRef.current = null
    const next = move(event)
    setDrag(null)
    onCommit(next)
  }
  function cancel(event: ReactPointerEvent<HTMLDivElement>) {
    if (pointerRef.current !== event.pointerId)
      return
    pointerRef.current = null
    setDrag(null)
    onPreview(value)
  }
  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (disabled || dragging)
      return
    let next = value
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp')
      next = Math.min(max, value + 1)
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown')
      next = Math.max(0, value - 1)
    else if (event.key === 'Home')
      next = 0
    else if (event.key === 'End')
      next = max
    else return
    event.preventDefault()
    if (next !== value)
      onCommit(next)
  }

  const center = centerFor(display, max)
  const thumbW = REST_W + (DRAG_W - REST_W) * open
  const thumbH = REST_H
  const outerPad = EDGE_PAD
  let thumbLeft = center - thumbW / 2
  let thumbRight = thumbLeft + thumbW
  if (thumbLeft < outerPad) {
    thumbLeft = outerPad
    thumbRight = thumbLeft + thumbW
  }
  if (thumbRight > TRACK - outerPad) {
    thumbRight = TRACK - outerPad
    thumbLeft = thumbRight - thumbW
  }
  const fillW = Math.min(TRACK, thumbRight + EDGE_PAD)
  const active = Math.round(display)
  const level = levels[active].name

  const plateau = shellGeom(center, plateauW)
  const labelX
    = (plateau.topL + plateau.topR) / 2 + (plateau.insetL - plateau.insetR) / 2

  useLayoutEffect(() => {
    const w = labelRef.current?.getBoundingClientRect().width ?? 0
    if (w > 0)
      setTextW(w)
  }, [level, model])

  return (
    <div

      className="relative mx-auto touch-none select-none"
      style={{ width: TRACK, height: BUMP_H + HEIGHT }}

      data-dragging={dragging ? 'true' : 'false'}
    >
      <svg
        className="pointer-events-none absolute inset-0 block size-full overflow-visible"
        viewBox={`0 0 ${TRACK} ${BUMP_H + HEIGHT}`}
        aria-hidden
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={SHELL} />
            <stop offset="1" stopColor={SHELL_END} />
          </linearGradient>
        </defs>
        <path
          d={shellPath(center, open, plateauW)}
          fill={`url(#${gradId})`}
          stroke={SHELL_LINE}
          strokeWidth="0.5"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <div
        ref={labelRef}
        aria-hidden
        className="pointer-events-none absolute top-[2.5px] z-2 text-[10.5px] leading-3.5 font-medium tracking-[-0.01em] whitespace-nowrap"
        style={{
          left: labelX,
          opacity: reveal,
          filter: reveal > 0.98
            ? undefined
            : `blur(${((1 - reveal) * 3).toFixed(2)}px)`,
          transform: `translate(-50%, ${3 * (1 - open)}px)`,
        }}
      >
        <span key={level} ref={animateLabel} className="flex gap-0.75">
          <span className="max-w-20.5 overflow-hidden text-ellipsis text-text">{model}</span>
          <span className="max-w-20.5 overflow-hidden text-ellipsis text-muted">{level}</span>
        </span>
      </div>
      <div
        aria-disabled={disabled}
        className={`absolute inset-x-0 bottom-0 rounded-full outline-accent focus-visible:outline-1 focus-visible:outline-offset-2 ${disabled
          ? 'cursor-default'
          : dragging ? 'cursor-grabbing' : 'cursor-grab'}`}
        style={{ height: HEIGHT }}
        role="slider"
        tabIndex={0}
        aria-label="推理等级"
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={dragging ? active : value}
        aria-valuetext={levels[dragging ? active : value]?.name}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={cancel}
        onLostPointerCapture={cancel}
        onKeyDown={onKeyDown}
      >
        <div
          className="pointer-events-none absolute inset-y-0 left-0 rounded-full"
          style={{
            width: fillW,
            background: 'linear-gradient(90deg, var(--color-primary), color-mix(in srgb, var(--color-primary) 86%, black))',
            boxShadow: 'inset 0 1px 1px rgb(255 255 255 / 16%)',
          }}
        />
        <div
          className="pointer-events-none absolute top-1/2 z-2 rounded-full bg-[linear-gradient(180deg,#fff,#f5f5f5)] shadow-[0_1px_2px_rgb(0_0_0/16%)]"
          style={{
            left: thumbLeft,
            width: thumbW,
            height: thumbH,
            marginTop: -thumbH / 2,
          }}
        />
        {levels.map((item, index) => {
          const x = centerFor(index, max)
          const onThumb = x >= thumbLeft + 0.5 && x <= thumbRight - 0.5
          return (
            <span
              key={item.value}
              className="pointer-events-none absolute top-1/2 z-3 ml-[-0.75px] w-[1.5px] -translate-y-1/2 rounded-[1px]"
              data-on-thumb={onThumb ? 'true' : 'false'}
              data-active={index === active && !onThumb
                ? 'true'
                : 'false'}
              style={{
                left: x,
                height: 4.8 + 4.8 * index / max,
                background: onThumb
                  ? 'rgb(0 0 0 / 45%)'
                  : index === active
                    ? 'var(--color-accent-line)'
                    : 'color-mix(in srgb, var(--color-text) 25%, transparent)',
              }}
            />
          )
        })}
      </div>
    </div>
  )
}
