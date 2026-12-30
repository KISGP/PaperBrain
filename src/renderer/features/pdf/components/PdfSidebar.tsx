/**
 * @description 阅读器左侧统一侧边栏：大纲｜缩略图｜标注 三 tab，在栏内切换（无各自的唤出按钮）。
 * 工具栏单按钮只负责整个侧栏的开关；tab 选择会话内记忆（由 usePdfSidebar 持有）。
 * tab 内容切换带方向感知的横向滑动过渡（0.22s；减少动效档下直接切换）。
 */

import Tabs from '@renderer/components/ui/Tabs'
import AnnotationList from '@renderer/features/annotations/components/AnnotationList'
import Outline from '@renderer/features/pdf/components/Outline'
import Thumbnails from '@renderer/features/pdf/components/Thumbnails'
import { type PdfDocClient } from '@renderer/features/pdf/pdfWorker/pdfClient'
import { type OutlineNode } from '@renderer/features/pdf/pdfWorker/pdfDocTypes'
import { cn } from '@renderer/lib/cn'
import { isUiMotionReduced } from '@renderer/lib/motion'
import { PdfSidebar as skin } from '@renderer/themes/parts/pdf'
import { type AnnColor } from '@shared/lib/annColors'
import { type Annotation } from '@shared/types'
import gsap from 'gsap'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'

export type SidebarTab = 'outline' | 'thumbs' | 'anns'

const TAB_ORDER: Record<SidebarTab, number> = {
  outline: 0,
  thumbs: 1,
  anns: 2,
}
const SLIDE_DUR = 0.22

function PdfSidebar({
  tab,
  onTab,
  sidebarShown,
  mountThumbnails,
  client,
  paperId,
  pageSizes,
  page,
  onJumpPage,
  outline,
  outlineLoading,
  outlineExtracting,
  outlineProgress,
  outlineError,
  onExtractOutline,
  onJumpOutline,
  annotations,
  userColors,
  onJumpAnnotation,
  onMerge,
  onDeleteMany,
  onUpdateColor,
  onUpdateMeta,
  onUpdateComment,
}: {
  tab: SidebarTab
  onTab: (t: SidebarTab) => void
  sidebarShown: boolean
  mountThumbnails: boolean
  /** PDF 文档 Worker 客户端（缩略图渲染） */
  client: PdfDocClient
  paperId: string
  pageSizes: { w: number, h: number }[]
  page: number
  onJumpPage: (n: number) => void
  outline: OutlineNode[] | null
  outlineLoading: boolean
  outlineExtracting: boolean
  outlineProgress: { page: number, totalPages: number } | null
  outlineError: string | null
  onExtractOutline: () => void
  onJumpOutline: (n: OutlineNode) => void
  annotations: Annotation[]
  /** 标注色板（settings 整表；透传批注列表改色菜单） */
  userColors: AnnColor[]
  onJumpAnnotation: (a: Annotation) => void
  onMerge: (ids: string[]) => void
  onDeleteMany: (ids: string[]) => void
  onUpdateColor: (id: string, color: string) => void
  onUpdateMeta: (
    id: string,
    patch: { kind?: string, style?: string | null },
  ) => void
  onUpdateComment: (id: string, comment: string) => void
}) {
  // tab 切换滑动过渡的状态机：current 常驻渲染，leaving 在过渡期间挂载、动画完卸载
  const [anim, setAnim] = useState<{
    current: SidebarTab
    leaving: SidebarTab | null
    dir: 1 | -1
  }>({ current: tab, leaving: null, dir: 1 })
  const prevTabRef = useRef<SidebarTab>(tab)
  const curRef = useRef<HTMLDivElement | null>(null)
  const leaveRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (tab === prevTabRef.current)
      return
    const dir: 1 | -1 = TAB_ORDER[tab] > TAB_ORDER[prevTabRef.current]
      ? 1
      : -1
    setAnim({ current: tab, leaving: prevTabRef.current, dir })
    prevTabRef.current = tab
  }, [tab])

  useLayoutEffect(() => {
    const leaving = anim.leaving
    if (!leaving) {
      gsap.set(curRef.current, { xPercent: 0 })
      return
    }
    const cur = curRef.current
    const leave = leaveRef.current
    const settle = () =>
      setAnim(r => (r.leaving === leaving
        ? { ...r, leaving: null }
        : r))
    if (
      !cur
      || !leave
      || isUiMotionReduced()
    ) {
      settle()
      return
    }
    // dir=1（切到右侧 tab）：新面板从右侧滑入、旧面板向左滑出；dir=-1 相反
    gsap.set(cur, { xPercent: 100 * anim.dir })
    gsap.set(leave, { xPercent: 0 })
    const enterTween = gsap.to(cur, { xPercent: 0, duration: SLIDE_DUR, ease: 'power2.out' })
    const leaveTween = gsap.to(leave, {
      xPercent: -100 * anim.dir,
      duration: SLIDE_DUR,
      ease: 'power2.out',
      onComplete: settle,
    })
    return () => {
      enterTween.kill()
      leaveTween.kill()
    }
  }, [anim])

  const panel = (t: SidebarTab) =>
    t === 'outline'
      ? (
          <Outline
            outline={outline}
            onJump={onJumpOutline}
            loading={outlineLoading}
            extracting={outlineExtracting}
            progress={outlineProgress}
            error={outlineError}
            onExtract={onExtractOutline}
          />
        )
      : t === 'thumbs'
        ? mountThumbnails && (
          <Thumbnails
            client={client}
            pageSizes={pageSizes}
            page={page}
            onJump={onJumpPage}
            active={sidebarShown && tab === 'thumbs'}
          />
        )
        : (
            <AnnotationList
              key={paperId}
              annotations={annotations}
              userColors={userColors}
              onJump={onJumpAnnotation}
              onMerge={onMerge}
              onDeleteMany={onDeleteMany}
              onUpdateColor={onUpdateColor}
              onUpdateMeta={onUpdateMeta}
              onUpdateComment={onUpdateComment}
            />
          )

  return (
    <div className="pdf-sidebar-body flex size-full flex-none flex-col">
      {/* tab 头 */}
      <div className={cn('flex flex-none', skin.divBorderB)}>
        <Tabs
          items={[
            { id: 'outline', label: '大纲' },
            { id: 'thumbs', label: '缩略图' },
            {
              id: 'anns',
              label: (
                <>
                  标注
                  {annotations.length > 0 && (
                    <span className={skin.hint}>{annotations.length}</span>
                  )}
                </>
              ),
            },
          ]}
          value={tab}
          onChange={onTab}
          label="侧栏视图"
          className={skin.Tabs}
          cursorClassName={skin.Tabs2}
          itemClassName={skin.Tabs3}
        />
      </div>

      {/* tab 内容：横向滑动过渡（方向感知：切到右侧 tab 整体左移，切回左侧整体右移） */}
      <div className="pdf-sidebar-content relative min-h-0 flex-1 overflow-hidden">
        {anim.leaving !== null && (
          <div key={anim.leaving} ref={leaveRef} className="absolute inset-0" inert>
            {panel(anim.leaving)}
          </div>
        )}
        <div key={anim.current} ref={curRef} className="absolute inset-0">
          {panel(anim.current)}
        </div>
      </div>
    </div>
  )
}

export default PdfSidebar
