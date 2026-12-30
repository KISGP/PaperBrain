/**
 * @description 图表区：figures 查询 + 两级分组（类型→来源 PDF）+ 提取任务进度 + Zmage 图集预览。
 */

import { Button } from '@renderer/components/ui/Button'
import FigureThumb from '@renderer/features/papers/inspector/components/FigureThumb'
import { Section } from '@renderer/features/papers/inspector/components/primitives'
import { figureCaption, figureImageUrl } from '@renderer/features/papers/inspector/lib/figureUtils'
import { useFigureJobs } from '@renderer/features/papers/store/figureJobs'
import { cn } from '@renderer/lib/cn'
import { FiguresSection as skin } from '@renderer/themes/parts/papers'
import { type FigureItem } from '@shared/types'
import { useQuery } from '@tanstack/react-query'
import { ImageDown } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef } from 'react'
import toast from 'react-hot-toast'
import Zmage from 'react-zmage'

export default function FiguresSection({
  paperId,
  open,
  showThumbs,
  collapsed,
  mainIsPdf,
  onToggle,
}: {
  paperId: string
  open: boolean
  showThumbs: boolean
  collapsed: boolean
  mainIsPdf: boolean
  onToggle: () => void
}) {
  // 自动提取的图表（状态式补齐：figures-extracted 事件触发失效重取）
  const figuresQuery = useQuery({
    queryKey: ['figures', paperId],
    queryFn: () => window.api.listFigures(paperId),
    enabled: !!paperId,
  })
  const figures = useMemo(() => figuresQuery.data?.figures ?? [], [figuresQuery.data])
  // 两级分组：类型（Figure/Table）→ 来源 PDF；gallery 为预览翻页顺序（与界面一致）
  const figureGroups = useMemo(() => {
    const byKind: Record<string, FigureItem[]> = {}
    for (const f of figures) (byKind[f.kind] = byKind[f.kind] || []).push(f)
    const defs = [
      { kind: 'figure', label: 'Figure' },
      { kind: 'table', label: 'Table' },
    ]
    return defs
      .map(({ kind, label }) => {
        const items = byKind[kind] ?? []
        const byPdf: Array<{ pdfName: string, items: FigureItem[] }> = []
        for (const f of items) {
          const g = byPdf.find(p => p.pdfName === f.pdfName)
          if (g) {
            g.items.push(f)
          }
          else {
            byPdf.push({
              pdfName: f.pdfName,
              items: [f],
            })
          }
        }
        return { kind, label, byPdf }
      })
      .filter(g => g.byPdf.length > 0)
  }, [figures])
  const gallery = useMemo(
    () => figureGroups.flatMap(g => g.byPdf.flatMap(p => p.items)),
    [figureGroups],
  )

  const previewCloseRef = useRef<(() => void) | null>(null)
  const closePreview = useCallback(() => {
    previewCloseRef.current?.()
    previewCloseRef.current = null
  }, [])
  // 选择切换/抽屉收起/图表列表变化时关闭预览
  useEffect(() => {
    closePreview()
  }, [paperId, open, figures, closePreview])
  // 卸载时关闭预览
  useEffect(() => () => closePreview(), [closePreview])

  // 图集预览：直接给 pbimg:// 原图地址，浏览器按需加载/解码
  const openGallery = useCallback(
    (figureId: string) => {
      closePreview()
      const items = gallery.map(f => ({
        figure: f,
        url: figureImageUrl(f, false),
      }))
      const index = items.findIndex(it => it.figure.id === figureId)
      if (index < 0)
        return
      previewCloseRef.current = Zmage.browsing({
        src: items[index].url,
        set: items.map(it => ({
          src: it.url,
          alt: figureCaption(it.figure),
          caption: figureCaption(it.figure),
        })),
        defaultPage: index,
        backdrop: 'var(--preview-overlay)',
        zIndex: 200,
        controller: {
          color:
            getComputedStyle(document.documentElement)
              .getPropertyValue('--color-win')
              .trim() || '#ffffff',
          pagination: items.length > 1,
          rotate: true,
          zoom: true,
          close: true,
          download: false,
        },
        onBrowsing: (browsing) => {
          if (!browsing)
            previewCloseRef.current = null
        },
      })
    },
    [gallery, closePreview],
  )
  // 图表提取进行中状态（事件驱动）
  const figureJob = useFigureJobs(st => (paperId ? st.byPaper[paperId] : undefined))
  const extracting = !!figureJob

  return (
    <Section
      label="图表"
      collapsible
      collapsed={collapsed}
      onToggle={onToggle}
      action={(
        <Button
          variant="ghost"
          type="button"
          size="xs"
          disabled={extracting || !mainIsPdf}
          className={cn('h-5', skin.action)}
          onClick={() => {
            if (!paperId || !mainIsPdf)
              return
            toast('已开始提取图表', { icon: '🖼️' })
            useFigureJobs.getState().setPending(paperId)
            window.api.extractFigures(paperId).catch((e) => {
              toast(String((e as Error)?.message || e), { icon: '❌' })
              useFigureJobs.getState().setIdle(paperId)
            })
          }}
        >
          <ImageDown />
          {extracting
            ? `提取中 ${figureJob.page}/${figureJob.totalPages} 页`
            : figures.length > 0
              ? '重新提取'
              : '提取图表'}
        </Button>
      )}
    >
      {extracting && figureJob
        ? (
            <div className={skin.container}>
              <div className={cn('flex items-center justify-between', skin.secondary)}>
                <span className={cn('min-w-0', skin.label)}>
                  {figureJob.totalPages > 0
                    ? `提取中：${figureJob.pdfName}`
                    : '已入队，等待提取…'}
                </span>
                <span className={cn('flex-none', skin.label2)}>
                  {figureJob.totalPages > 0
                    ? `${figureJob.page}/${figureJob.totalPages} 页 · ${figureJob.figures} 张`
                    : ''}
                </span>
              </div>
              <div className={cn('h-1.5 w-full overflow-hidden', skin.divBgHairline)}>
                <div
                  className={cn('h-full', skin.divBgAccent)}
                  style={{
                    width:
                  `${Math.round((figureJob.page / Math.max(1, figureJob.totalPages)) * 100)}%`,
                  }}
                />
              </div>
              {figureJob.failed
                ? (
                    <div className={skin.divTextDangerText}>上一来源提取失败，已跳过</div>
                  )
                : null}
            </div>
          )
        : null}
      {figureGroups.length > 0
        ? (
            figureGroups.map(({ kind, label, byPdf }) => (
              <div key={kind} className={skin.container2}>
                <div className={skin.label3}>{label}</div>
                {byPdf.map(({ pdfName, items: fs }) => (
                  <div key={pdfName} className={skin.container3}>
                    <div className={skin.hint} title={pdfName}>
                      {pdfName}
                    </div>
                    <div className={cn('grid grid-cols-3', skin.container4)}>
                      {fs.map(f => (
                        <FigureThumb
                          key={f.id}
                          figure={f}
                          src={showThumbs
                            ? figureImageUrl(f, true)
                            : undefined}
                          onOpen={() => openGallery(f.id)}
                        />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            ))
          )
        : (
            <div className={skin.hint2}>
              {mainIsPdf
                ? '尚无提取的图表。'
                : '主文件不是 PDF，无法提取图表。'}
            </div>
          )}
    </Section>
  )
}
