/**
 * @description 阅读器侧栏「大纲」tab：PDF 内嵌书签树（由 PDF 文档 Worker 解析并解析 dest）。
 * 点击条目跳转到章节位置（页码 + 页内纵向比例，复用标注的页内定位语义）；
 * 无内嵌书签 → outline 为 null，侧栏显示空态提示。默认全展开，可手动收起，切文档重置。
 */

import { Button } from '@renderer/components/ui/Button'
import { type OutlineNode } from '@renderer/features/pdf/pdfWorker/pdfDocTypes'
import { cn } from '@renderer/lib/cn'
import { Outline as skin } from '@renderer/themes/parts/pdf'
import { ChevronRight, ListTree } from 'lucide-react'
import React, { useState } from 'react'

export type { OutlineNode }

function OutlineTree({
  nodes,
  path,
  collapsedSet,
  onToggle,
  onJump,
  depth,
}: {
  nodes: OutlineNode[]
  path: string
  collapsedSet: Set<string>
  onToggle: (p: string) => void
  onJump: (n: OutlineNode) => void
  depth: number
}) {
  return (
    <>
      {nodes.map((n, i) => {
        const key = path
          ? `${path}-${i}`
          : `${i}`
        const hasChildren = n.children.length > 0
        const collapsed = collapsedSet.has(key)
        const jumpable = n.page >= 1
        return (
          <React.Fragment key={key}>
            <div
              className={
                cn(
                  'group flex items-center',
                  skin.action,
                  (jumpable ? 'cursor-pointer' : 'cursor-default'),
                )

              }
              style={{ paddingLeft: 6 + depth * 14 }}
              onClick={() => jumpable && onJump(n)}
              title={n.title}
            >
              {hasChildren
                ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-2xs"
                      className="flex-none"
                      aria-label={collapsed ? '展开' : '收起'}
                      onClick={(e) => {
                        e.stopPropagation()
                        onToggle(key)
                      }}
                    >
                      <ChevronRight
                        className={cn(skin.ChevronRight, !collapsed && skin.ChevronRight2)}
                      />
                    </Button>
                  )
                : (
                    <span className={cn('flex-none', skin.label)} aria-hidden />
                  )}
              <span className={cn('min-w-0 flex-1', skin.label2)}>
                {n.title}
              </span>
              {jumpable && (
                <span className={cn('flex-none', skin.hint)}>{n.page}</span>
              )}
            </div>
            {hasChildren && !collapsed && (
              <OutlineTree
                nodes={n.children}
                path={key}
                collapsedSet={collapsedSet}
                onToggle={onToggle}
                onJump={onJump}
                depth={depth + 1}
              />
            )}
          </React.Fragment>
        )
      })}
    </>
  )
}

export default function Outline({
  outline,
  onJump,
  loading,
  extracting,
  progress,
  error,
  onExtract,
}: {
  outline: OutlineNode[] | null
  onJump: (n: OutlineNode) => void
  loading: boolean
  extracting: boolean
  progress: { page: number, totalPages: number } | null
  error: string | null
  onExtract: () => void
}) {
  // 收起状态按节点路径记录；默认全展开，切文档随组件重挂自然重置
  const [collapsedSet, setCollapsedSet] = useState<Set<string>>(() => new Set())
  const toggle = (p: string) =>
    setCollapsedSet((prev) => {
      const n = new Set(prev)
      if (n.has(p))
        n.delete(p)
      else n.add(p)
      return n
    })

  return (
    <div
      className={cn('flex size-full flex-none flex-col overflow-y-auto', skin.panel)}
      aria-label="PDF 大纲"
    >
      {!outline || outline.length === 0
        ? (
            <div className={cn('flex flex-1 flex-col items-center justify-center text-center', skin.container)}>
              <div className={skin.hint2} aria-live="polite">
                {loading
                  ? '正在读取大纲…'
                  : extracting
                    ? progress?.totalPages
                      ? `正在提取大纲（${progress.page}/${progress.totalPages}）`
                      : '正在提取大纲…'
                    : '此 PDF 无内嵌大纲'}
              </div>
              {!loading && !extracting && (
                <Button type="button" size="sm" variant="ghost" onClick={onExtract}>
                  <ListTree />
                  提取大纲
                </Button>
              )}
              {error && !extracting && (
                <div className={cn('max-w-full wrap-break-word', skin.divTextDangerText)} role="alert">
                  {error}
                </div>
              )}
            </div>
          )
        : (
            <OutlineTree
              nodes={outline}
              path=""
              collapsedSet={collapsedSet}
              onToggle={toggle}
              onJump={onJump}
              depth={0}
            />
          )}
    </div>
  )
}
