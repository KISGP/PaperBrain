import { Button } from '@renderer/components/ui/Button'
import MathText from '@renderer/components/ui/MathText'
import PaperCover from '@renderer/features/papers/components/PaperCover'
import { openDefaultAttachment } from '@renderer/features/papers/lib/openDefaultAttachment'
import { paperUrl } from '@renderer/features/papers/lib/paper'
import { cn } from '@renderer/lib/cn'
import { isUiMotionReduced } from '@renderer/lib/motion'
import { authorsSummary } from '@shared/lib/paperOrder'
import { type Paper } from '@shared/types'
import gsap from 'gsap'
import { ExternalLink, FileText, FolderOpen } from 'lucide-react'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'

interface CoverProps {
  paper: Paper
  coverClass: string
  onRevealPaperFolder?: (id: string) => void
}

function CoverBack({ paper, onRevealPaperFolder }: Omit<CoverProps, 'coverClass'>) {
  const url = paperUrl(paper)
  const percent = Math.round((paper.progress ?? 0) * 100)
  return (
    <>
      <div className="min-h-0 flex-1 overflow-hidden">
        <div className="line-clamp-4 text-md leading-snug font-semibold wrap-anywhere">
          <MathText text={paper.title || '无标题'} />
        </div>
        <div className="mt-2 line-clamp-2 text-sm leading-snug wrap-anywhere text-muted">
          {authorsSummary(paper.authors)}
        </div>
        <div className="mt-1 flex gap-2 text-sm text-muted">
          {paper.venue && <span className="truncate">{paper.venue}</span>}
          <span className="shrink-0 tabular-nums">{paper.year}</span>
        </div>
      </div>
      <div className="mb-3 flex-none">
        <div className="mb-1 flex justify-between text-sm text-muted">
          阅读进度
          <span className="tabular-nums">{`${percent}%`}</span>
        </div>
        <div className="h-1 overflow-hidden rounded-full bg-chipbg">
          <div className="h-full rounded-full bg-accent" style={{ width: `${percent}%` }} />
        </div>
      </div>
      <div className="flex flex-none items-center justify-center gap-1 [&_button]:pointer-events-auto">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          title="打开"
          aria-label="打开"
          onClick={() => void openDefaultAttachment(paper.id)}
        >
          <FileText />
        </Button>
        {url && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            title="原文"
            aria-label="原文"
            onClick={() => void window.api.openExternal(url).catch(error => toast.error(String(error)))}
          >
            <ExternalLink />
          </Button>
        )}
        {onRevealPaperFolder && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            title="打开文件夹"
            aria-label="打开文件夹"
            onClick={() => onRevealPaperFolder(paper.id)}
          >
            <FolderOpen />
          </Button>
        )}
      </div>
    </>
  )
}

// 白色论文底色上用周边的淡阴影衬出反光带，背面将光层放在文字和按钮下方。
function CoverGlare({ behind = false }: { behind?: boolean }) {
  return (
    <div
      aria-hidden
      className={cn(
        'pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-200 app-motion-reduce:hidden',
        behind ? '-z-10 group-hover/cover:opacity-60' : 'group-hover/cover:opacity-100',
      )}
      style={{
        backgroundImage: `
          linear-gradient(115deg, transparent 40%, rgb(255 255 255 / 28%) 50%, transparent 59%),
          radial-gradient(circle at var(--glare-x, 50%) var(--glare-y, 50%),
            rgb(255 255 255 / 14%), transparent 20%, rgb(30 48 76 / 10%) 62%, rgb(18 34 58 / 17%))`,
        backgroundSize: '200% 200%, 100% 100%',
        backgroundPosition: 'calc(100% - var(--glare-x, 50%)) calc(100% - var(--glare-y, 50%)), center',
      }}
    />
  )
}

export default function PaperFlipCover({ paper, coverClass, onRevealPaperFolder }: CoverProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const tiltRef = useRef<HTMLDivElement>(null)
  const turnRef = useRef<HTMLDivElement>(null)
  const [face, setFace] = useState<'static' | 'front' | 'back' | 'returning'>('static')
  const ready = face !== 'static'
  const flipped = face === 'back'
  const onReadyChange = useCallback((available: boolean) => {
    if (!available) {
      setFace('static')
    }
    else {
      setFace(current => current === 'static'
        ? 'front'
        : current)
    }
  }, [])

  useLayoutEffect(() => {
    const bounds = rootRef.current
    const surface = tiltRef.current
    const rotor = turnRef.current
    if (!ready || !bounds || !surface || !rotor)
      return

    // 在固定的封面范围内取坐标，倾斜和翻面各自使用一层变换。
    const follow = { duration: 0.26, ease: 'power3.out' }
    let tiltX: ReturnType<typeof gsap.quickTo> | undefined
    let tiltY: ReturnType<typeof gsap.quickTo> | undefined
    const move = (event: PointerEvent) => {
      if (event.pointerType === 'touch' || isUiMotionReduced())
        return
      const rect = bounds.getBoundingClientRect()
      const x = gsap.utils.clamp(0, 1, (event.clientX - rect.left) / rect.width)
      const y = gsap.utils.clamp(0, 1, (event.clientY - rect.top) / rect.height)
      tiltX ??= gsap.quickTo(surface, 'rotationX', follow)
      tiltY ??= gsap.quickTo(surface, 'rotationY', follow)
      tiltX((0.5 - y) * 24)
      tiltY((x - 0.5) * 24)
      surface.style.setProperty('--glare-x', `${x * 100}%`)
      surface.style.setProperty('--glare-y', `${y * 100}%`)
    }
    const enter = (event: PointerEvent) => {
      if (event.pointerType === 'touch' || isUiMotionReduced())
        return
      gsap.to(surface, {
        scale: 1.03,
        duration: 0.28,
        ease: 'power3.out',
        overwrite: 'auto',
      })
      move(event)
    }
    const leave = () => {
      if (!tiltX || !tiltY)
        return
      tiltX(0)
      tiltY(0)
      gsap.to(surface, {
        scale: 1,
        duration: 0.4,
        ease: 'back.out(1.4)',
        overwrite: 'auto',
      })
    }
    bounds.addEventListener('pointerenter', enter)
    bounds.addEventListener('pointermove', move)
    bounds.addEventListener('pointerleave', leave)
    return () => {
      bounds.removeEventListener('pointerenter', enter)
      bounds.removeEventListener('pointermove', move)
      bounds.removeEventListener('pointerleave', leave)
      gsap.killTweensOf([surface, rotor])
      gsap.set([surface, rotor], { clearProps: 'transform' })
    }
  }, [ready])

  const flip = () => {
    // 翻回时保留背面内容，直到正面完全复位。
    setFace(flipped ? 'returning' : 'back')
    gsap.to(turnRef.current, {
      rotationY: flipped ? 0 : 180,
      duration: isUiMotionReduced()
        ? 0
        : 0.58,
      ease: 'back.out(1.1)',
      overwrite: true,
      onComplete: flipped
        ? () => setFace('front')
        : undefined,
    })
  }

  const title = paper.title || '无标题'
  const faceClass = 'absolute inset-0 backface-hidden'
  const hoverClass = ready && 'transition-shadow duration-200 group-hover/cover:shadow-xl app-motion-reduce:shadow-sm'
  return (
    <div
      ref={rootRef}
      className="group/cover relative aspect-[1/1.414] perspective-[1100px]"
      onClick={event => ready && event.stopPropagation()}
    >
      {ready && (
        <button
          type="button"
          className="absolute inset-0 cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          aria-label={`${flipped ? '翻回封面' : '查看论文信息'}：${title}`}
          aria-expanded={flipped}
          onClick={flip}
        />
      )}
      <div ref={tiltRef} className="pointer-events-none absolute inset-0 transform-3d app-motion-reduce:transform-none!">
        <div ref={turnRef} className="absolute inset-0 transform-3d">
          <div className={cn(faceClass, coverClass, hoverClass)}>
            <PaperCover id={paper.id} title={title} onReadyChange={onReadyChange} />
            {ready && <CoverGlare />}
          </div>
          {(flipped || face === 'returning') && (
            <div
              inert={!flipped}
              className={cn(faceClass, coverClass, hoverClass, 'transform-[rotateY(180deg)] flex-col items-stretch overflow-hidden bg-panel p-3 text-text')}
            >
              <CoverGlare behind />
              <CoverBack paper={paper} onRevealPaperFolder={onRevealPaperFolder} />
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
