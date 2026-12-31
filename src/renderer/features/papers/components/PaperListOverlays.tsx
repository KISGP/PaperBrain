import type useAttachments from '@renderer/features/papers/hooks/useAttachments'
import { ModalPresence } from '@renderer/components/ui/ModalShell'
import ConfirmDialog from '@renderer/components/widget/ConfirmDialog'
import OverleafProjectDialog from '@renderer/features/latex/components/OverleafProjectDialog'
import { overleafBindingsQueryOptions } from '@renderer/features/latex/lib/overleafQueries'
import BatchBar from '@renderer/features/papers/components/BatchBar'
import DeleteConfirmDialog from '@renderer/features/papers/components/DeleteConfirmDialog'
import { PaperDeleteDialog } from '@renderer/features/papers/components/PaperDeleteDialog'
import TranslateRangeDialog from '@renderer/features/papers/components/TranslateRangeDialog'
import { type PaperSelection } from '@renderer/features/papers/hooks/usePaperSelection'
import { cn } from '@renderer/lib/cn'
import { useUiStore } from '@renderer/store/store'
import { PaperList as skin } from '@renderer/themes/parts/papers'
import { type BulkPaperSpec } from '@shared/types'
import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import toast from 'react-hot-toast'

export type PaperListDialog
  = | { kind: 'deletePaper', paperId: string }
    | { kind: 'deleteSelection', spec: BulkPaperSpec, count: number }
    | { kind: 'deleteFolder', paperId: string, path: string }
    | { kind: 'translate', attachmentId: string, fileName: string }
    | { kind: 'overleaf', paperId: string }

export default function PaperListOverlays({
  dialog,
  setDialog,
  selection,
  attachments,
  deletePaper,
  bulkDelete,
  allowMultipleExpanded,
}: {
  dialog: PaperListDialog | null
  setDialog: (dialog: PaperListDialog | null) => void
  selection: PaperSelection
  attachments: ReturnType<typeof useAttachments>
  deletePaper: (id: string) => Promise<boolean>
  bulkDelete: (spec: BulkPaperSpec) => Promise<number>
  allowMultipleExpanded: boolean
}) {
  const { selectCount, bulkSpec, clearSelect, removeFromSelection } = selection
  const { deletePrompt, dontAsk, setDontAsk, setDeletePrompt, confirmDelete, load, translateFile } = attachments
  const activatePaper = useUiStore(s => s.activatePaper)
  const queryClient = useQueryClient()
  const [busy, setBusy] = useState(false)
  const close = () => setDialog(null)

  async function confirmRemoval() {
    if (!dialog || busy)
      return
    setBusy(true)
    try {
      switch (dialog.kind) {
        case 'deletePaper':
          if (!await deletePaper(dialog.paperId))
            return
          removeFromSelection(dialog.paperId)
          break
        case 'deleteSelection': {
          const deleted = await bulkDelete(dialog.spec)
          toast.success(`已删除 ${deleted} 篇论文`)
          clearSelect()
          break
        }
        case 'deleteFolder': {
          const result = await window.api.deleteAttachmentFolder(dialog.paperId, dialog.path)
          if (result?.error) {
            toast.error(result.error)
            return
          }
          toast.success('文件夹已移入回收站')
          void load(dialog.paperId)
          break
        }
        default:
          return
      }
      close()
    }
    catch (error) {
      toast.error(error instanceof Error
        ? error.message
        : String(error))
    }
    finally {
      setBusy(false)
    }
  }

  return (
    <>
      {selectCount > 0 && (
        <BatchBar
          spec={bulkSpec}
          count={selectCount}
          deleting={busy}
          onDelete={() => setDialog({ kind: 'deleteSelection', spec: bulkSpec, count: selectCount })}
          onClear={clearSelect}
        />
      )}
      <ModalPresence>
        {(dialog?.kind === 'deletePaper' || dialog?.kind === 'deleteSelection') && (
          <PaperDeleteDialog
            count={dialog.kind === 'deletePaper'
              ? 1
              : dialog.count}
            busy={busy}
            onConfirm={() => void confirmRemoval()}
            onCancel={close}
          />
        )}
      </ModalPresence>
      <ModalPresence>
        {dialog?.kind === 'deleteFolder' && (
          <ConfirmDialog
            title="删除文件夹？"
            confirmText="移入回收站"
            busy={busy}
            onConfirm={() => void confirmRemoval()}
            onCancel={close}
          >
            <div className={cn('break-all', skin.container7)}>{dialog.path}</div>
          </ConfirmDialog>
        )}
      </ModalPresence>
      <ModalPresence>
        {dialog?.kind === 'translate' && (
          <TranslateRangeDialog
            key={dialog.attachmentId}
            fileName={dialog.fileName}
            onCancel={close}
            onConfirm={(pageRange) => {
              translateFile(dialog.attachmentId, pageRange)
              close()
            }}
          />
        )}
      </ModalPresence>
      <ModalPresence>
        {deletePrompt && (
          <DeleteConfirmDialog
            prompt={deletePrompt}
            dontAsk={dontAsk}
            onDontAsk={setDontAsk}
            onCancel={() => setDeletePrompt(null)}
            onConfirm={confirmDelete}
          />
        )}
      </ModalPresence>
      <ModalPresence>
        {dialog?.kind === 'overleaf' && (
          <OverleafProjectDialog
            key={dialog.paperId}
            paperId={dialog.paperId}
            onClose={close}
            onImported={({ directory, fileName }) => {
              close()
              activatePaper(dialog.paperId, allowMultipleExpanded)
              void queryClient.invalidateQueries({ queryKey: overleafBindingsQueryOptions.queryKey })
              toast.success(`已导入并绑定「${directory}」`)
              void window.api.openReader(dialog.paperId, fileName).catch((error: unknown) => {
                toast.error(`打开 LaTeX 工作区失败：${error instanceof Error
                  ? error.message
                  : String(error)}`)
              })
            }}
          />
        )}
      </ModalPresence>
    </>
  )
}
