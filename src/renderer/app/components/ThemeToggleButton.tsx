import { Button } from '@renderer/components/ui/Button'
import { cn } from '@renderer/lib/cn'
import { isUiMotionReduced } from '@renderer/lib/motion'
import { saveSetting } from '@renderer/lib/settings'
import { TopBar as skin } from '@renderer/themes/parts/app'
import { broadcastUiTheme, useResolvedTheme } from '@renderer/themes/runtime'
import gsap from 'gsap'
import { useEffect, useRef, useState } from 'react'

/* 太阳字形：圆心 + 8 条光线（独立 path，缩场时各自向自身 bbox 中心收缩） */
const SUN_PATHS = [
  'M12.4058 17.7625C15.1672 17.7625 17.4058 15.5239 17.4058 12.7625C17.4058 10.0011 15.1672 7.76251 12.4058 7.76251C9.64434 7.76251 7.40576 10.0011 7.40576 12.7625C7.40576 15.5239 9.64434 17.7625 12.4058 17.7625Z',
  'M12.4058 1.76251V3.76251',
  'M12.4058 21.7625V23.7625',
  'M4.62598 4.98248L6.04598 6.40248',
  'M18.7656 19.1225L20.1856 20.5425',
  'M1.40576 12.7625H3.40576',
  'M21.4058 12.7625H23.4058',
  'M4.62598 20.5425L6.04598 19.1225',
  'M18.7656 6.40248L20.1856 4.98248',
]
const MOON_PATH
  = 'M21.1918 13.2013C21.0345 14.9035 20.3957 16.5257 19.35 17.8781C18.3044 19.2305 16.8953 20.2571 15.2875 20.8379C13.6797 21.4186 11.9398 21.5294 10.2713 21.1574C8.60281 20.7854 7.07479 19.9459 5.86602 18.7371C4.65725 17.5283 3.81774 16.0003 3.4457 14.3318C3.07367 12.6633 3.18451 10.9234 3.76526 9.31561C4.346 7.70783 5.37263 6.29868 6.72501 5.25307C8.07739 4.20746 9.69959 3.56862 11.4018 3.41132C10.4052 4.75958 9.92564 6.42077 10.0503 8.09273C10.175 9.76469 10.8957 11.3364 12.0812 12.5219C13.2667 13.7075 14.8384 14.4281 16.5104 14.5528C18.1823 14.6775 19.8435 14.1979 21.1918 13.2013Z'

/**
 * @description 形变总时长（s）；描边画入/画出与 scale 走同一代理值，scale 过 0.6 后描边才开始动（值映射 [0.6,1]→[0,1]）。
 */
const MORPH_DURATION = 0.7

/**
 * @description 主题图标：双字形互补形变——收场方全程缩场且描边先收回，进场方全程放大且描边后段画入。
 *  motion 的 pathLength 经 pathLength="1" + strokeDasharray 归一化后由 gsap 补间 strokeDashoffset 等价实现。
 */
function ThemeMorphIcon({ dark }: { dark: boolean }) {
  const sunRefsRef = useRef<Array<SVGPathElement | null>>([])
  const moonRef = useRef<SVGPathElement | null>(null)
  const prevDarkRef = useRef<boolean | null>(null)

  useEffect(() => {
    const suns = sunRefsRef.current.filter((el): el is SVGPathElement => !!el)
    const moon = moonRef.current
    if (!moon)
      return
    const outs = dark
      ? suns
      : [moon]
    const ins = dark
      ? [moon]
      : suns
    /* 挂载（含 StrictMode 双跑）直接落位不动画；仅真实亮暗翻转才起补间 */
    const first = prevDarkRef.current == null
    const changed = !first && prevDarkRef.current !== dark
    prevDarkRef.current = dark
    if (first || !changed || isUiMotionReduced()) {
      gsap.set(outs, { scale: 0, transformOrigin: '50% 50%' })
      gsap.set(ins, { scale: 1, transformOrigin: '50% 50%' })
      /* dashoffset 直写 style：gsap 会按现有值的小数精度格式化，整数现值会把小数取整成 0/1 跳变 */
      for (const el of outs) el.style.strokeDashoffset = '1'
      for (const el of ins) el.style.strokeDashoffset = '0'
      return
    }
    const tl = gsap.timeline()
    /* 单代理值驱动（0=亮 → 1=暗）：sun/moon 的 scale 与描边都从同一值实时派生；
       scale 经 gsap，dashoffset 直写 style */
    const proxy = {
      v: dark ? 0 : 1,
    }
    tl.to(proxy, {
      v: dark ? 1 : 0,
      duration: MORPH_DURATION,
      ease: 'power2.out',
      onUpdate: () => {
        const v = proxy.v
        const moonDraw = Math.min(1, Math.max(0, (v - 0.6) / 0.4))
        const sunDraw = Math.min(1, Math.max(0, (0.4 - v) / 0.4))
        gsap.set(moon, { scale: v })
        moon.style.strokeDashoffset = String(1 - moonDraw)
        for (const el of suns) {
          gsap.set(el, { scale: 1 - v })
          el.style.strokeDashoffset = String(1 - sunDraw)
        }
      },
    })
    return () => {
      tl.kill()
    }
  }, [dark])

  return (
    <svg
      width={15}
      height={15}
      viewBox="0 0 25 25"
      fill="none"
      aria-hidden="true"
      className="theme-transition-toggle-icon"
    >
      {SUN_PATHS.map((d, i) => (
        <path
          key={d}
          ref={(el) => {
            sunRefsRef.current[i] = el
          }}
          d={d}
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          pathLength={1}
          style={{ strokeDasharray: 1 }}
        />
      ))}
      <path
        ref={moonRef}
        d={MOON_PATH}
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        pathLength={1}
        style={{ strokeDasharray: 1 }}
      />
    </svg>
  )
}

export default function ThemeToggleButton() {
  const dark = useResolvedTheme() === 'dark'
  const [saving, setSaving] = useState(false)
  const label = dark ? '切换到浅色主题' : '切换到深色主题'

  async function toggleTheme() {
    if (saving)
      return
    const next = dark ? 'light' : 'dark'
    setSaving(true)
    try {
      // 跟随系统时也按实际深浅切换，整页淡变会遮住日月动画。
      if (await saveSetting({ theme: next }))
        await broadcastUiTheme(next, false)
    }
    finally {
      setSaving(false)
    }
  }

  return (
    <Button
      variant="ghost"
      type="button"
      className={cn('group-icon cursor-pointer [-webkit-app-region:no-drag]', skin.iconBtn)}
      aria-label={label}
      title={label}
      disabled={saving}
      onClick={() => void toggleTheme()}
    >
      <ThemeMorphIcon dark={dark} />
    </Button>
  )
}
