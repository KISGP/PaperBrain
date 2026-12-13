/**
 * @description 展示全库未引用粘贴图片候选并将所选附件移入系统回收站。
 */

import { Button } from '@renderer/components/ui/Button'
import Checkbox from '@renderer/components/ui/Checkbox'
import ModalShell, { ModalPresence } from '@renderer/components/ui/ModalShell'
import { DialogFooter } from '@renderer/components/widget/DialogFooter'
import { OVERLAY_Z } from '@renderer/styles/overlayZ'
import { type UnreferencedPastedImageCandidate } from '@shared/types'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import toast from 'react-hot-toast'

const QUERY_KEY = ['unreferencedPastedImages']
const EMPTY_CANDIDATES: UnreferencedPastedImageCandidate[] = []

function candidateKey(candidate: UnreferencedPastedImageCandidate): string {
  return `${candidate.paperId}\0${candidate.fileName}`
}

/**
 * @description 全库未引用粘贴图片候选弹窗。
 */
export default function PastedImageCleanupDialog({ open, onClose }: { open: boolean, onClose: () => void }) {
  const queryClient = useQueryClient()
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [deleting, setDeleting] = useState(false)
  const [failures, setFailures] = useState<string[]>([])
  const query = useQuery({
    queryKey: QUERY_KEY,
    queryFn: () => window.api.findUnreferencedPastedImages(),
    enabled: open,
    retry: false,
    refetchOnMount: 'always',
  })
  const candidates = query.data ?? EMPTY_CANDIDATES
  const selectedCandidates = candidates.filter(candidate => selected.has(candidateKey(candidate)))
  const allSelected = candidates.length > 0 && selectedCandidates.length === candidates.length
  const grouped = useMemo(() => {
    const groups = new Map<string, { title: string, candidates: UnreferencedPastedImageCandidate[] }>()
    for (const candidate of candidates) {
      let group = groups.get(candidate.paperId)
      if (!group) {
        group = { title: candidate.paperTitle || '未命名论文', candidates: [] }
        groups.set(candidate.paperId, group)
      }
      group.candidates.push(candidate)
    }
    return [
      ...groups.entries(),
    ]
  }, [candidates])

  const close = () => {
    if (deleting)
      return
    setSelected(new Set())
    setFailures([])
    onClose()
  }

  const toggleAll = () => {
    setSelected(allSelected
      ? new Set()
      : new Set(candidates.map(candidateKey)))
  }

  const cleanSelected = async () => {
    if (deleting || selectedCandidates.length === 0)
      return
    setDeleting(true)
    setFailures([])
    const deleted = new Set<string>()
    const errors: string[] = []
    for (const candidate of selectedCandidates) {
      try {
        const result = await window.api.deleteAttachment(candidate.paperId, candidate.fileName)
        if (result?.error) {
          errors.push(`${candidate.paperTitle || candidate.paperId}：${candidate.fileName}：${result.error}`)
        }
        else {
          deleted.add(candidateKey(candidate))
        }
      }
      catch (error) {
        errors.push(`${candidate.paperTitle || candidate.paperId}：${candidate.fileName}：${error instanceof Error
          ? error.message
          : String(error)}`)
      }
    }
    if (deleted.size) {
      queryClient.setQueryData<UnreferencedPastedImageCandidate[]>(QUERY_KEY, current =>
        (current ?? []).filter(candidate => !deleted.has(candidateKey(candidate))))
      setSelected(current => new Set([...current].filter(key => !deleted.has(key))))
      toast.success(`已将 ${deleted.size} 张图片移入回收站`)
    }
    if (errors.length) {
      setFailures(errors)
      toast.error(`有 ${errors.length} 张图片未能清理`)
    }
    setDeleting(false)
  }

  return (
    <ModalPresence>
      {open && (
        <ModalShell
          z={OVERLAY_Z.modal}
          ariaLabelledBy="pasted-image-cleanup-title"
          onDismiss={close}
          dismissOnBackdrop
          escClose
          panelClassName="flex max-h-[82vh] w-[48rem] flex-col overflow-hidden p-0"
        >
          <div className="flex items-center justify-between border-b border-panel-border px-5 py-4">
            <div id="pasted-image-cleanup-title" className="text-md font-semibold text-text">清理未引用图片</div>
            <Button type="button" variant="ghost" size="sm" onClick={toggleAll} disabled={query.isFetching || candidates.length === 0}>
              {allSelected ? '取消全选' : '全选'}
            </Button>
          </div>
          <div className="px-5 pt-3 text-sm text-muted">
            扫描已保存的 Markdown 笔记和白板内容。清理前请先等待打开中的文档自动保存。
          </div>
          <div className="min-h-36 flex-1 overflow-y-auto px-5 py-4">
            {query.isFetching
              ? <div className="py-10 text-center text-sm text-muted">正在扫描图片引用…</div>
              : query.isError
                ? (
                    <div role="alert" className="py-8 text-center text-sm text-danger">
                      扫描失败：
                      {query.error instanceof Error
                        ? query.error.message
                        : String(query.error)}
                      <div className="mt-3">
                        <Button variant="ghost" size="sm" onClick={() => void query.refetch()}>重试</Button>
                      </div>
                    </div>
                  )
                : candidates.length === 0
                  ? <div className="py-10 text-center text-sm text-muted">没有发现未引用的粘贴图片。</div>
                  : (
                      <div className="space-y-4">
                        {grouped.map(([paperId, group]) => (
                          <section key={paperId} className="overflow-hidden rounded-md border border-panel-border">
                            <div className="truncate border-b border-panel-border bg-chipbg px-3 py-2 text-sm font-medium text-text" title={group.title}>
                              {group.title}
                            </div>
                            <div className="divide-y divide-panel-border">
                              {group.candidates.map((candidate) => {
                                const key = candidateKey(candidate)
                                return (
                                  <label key={key} className="flex cursor-pointer items-center gap-2 px-3 py-2 hover:bg-hover">
                                    <Checkbox
                                      checked={selected.has(key)}
                                      disabled={deleting}
                                      aria-label={`选择 ${candidate.fileName}`}
                                      onChange={(checked) => {
                                        setSelected((current) => {
                                          const next = new Set(current)
                                          if (checked)
                                            next.add(key)
                                          else
                                            next.delete(key)
                                          return next
                                        })
                                      }}
                                    />
                                    <span className="min-w-0 truncate text-sm text-text" title={candidate.fileName}>{candidate.fileName}</span>
                                  </label>
                                )
                              })}
                            </div>
                          </section>
                        ))}
                      </div>
                    )}
            {failures.length > 0 && (
              <div role="alert" className="mt-4 rounded-md border border-danger/30 bg-danger/5 px-3 py-2 text-sm text-danger">
                <div>以下图片未能清理：</div>
                <ul className="mt-1 list-inside list-disc space-y-1">
                  {failures.map(failure => <li key={failure} className="break-all">{failure}</li>)}
                </ul>
              </div>
            )}
          </div>
          <div className="border-t border-panel-border px-5 py-4">
            <DialogFooter
              cancel={{ label: '关闭', onClick: close, disabled: deleting }}
              confirm={{
                label: `移入回收站${selectedCandidates.length
                  ? `（${selectedCandidates.length}）`
                  : ''}`,
                onClick: () => void cleanSelected(),
                disabled: deleting || query.isFetching || selectedCandidates.length === 0,
                destructive: true,
              }}
            />
          </div>
        </ModalShell>
      )}
    </ModalPresence>
  )
}
