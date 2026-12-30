import { Button } from '@renderer/components/ui/Button'
import MathText from '@renderer/components/ui/MathText'
import ModalShell from '@renderer/components/ui/ModalShell'
import { Textarea } from '@renderer/components/ui/Textarea'
import { DialogFooter } from '@renderer/components/widget/DialogFooter'
import { OVERLAY_Z } from '@renderer/styles/overlayZ'
import { type Paper } from '@shared/types'
import { LoaderCircle, Pencil, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import toast from 'react-hot-toast'

export function TitleTranslationCell({ paper }: { paper: Paper }) {
  const [edit, setEdit] = useState<{ title: string, previous: string, value: string }>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const title = paper.title ?? ''
  const previous = paper.titleTranslation ?? ''
  const run = async () => {
    if (busy)
      return
    setBusy(true)
    try {
      await window.api.translatePaperTitle(paper.id, edit?.title ?? title, edit?.previous ?? previous, edit?.value)
      setEdit(undefined)
      setFailed(false)
    }
    catch (error) {
      if (!edit)
        setFailed(true)
      toast.error(error instanceof Error
        ? error.message
        : String(error))
    }
    finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="group/translation flex min-w-0 flex-1 items-center text-sm"
      onClick={(e) => {
        if (edit || (e.target instanceof Element && e.target.closest('button')))
          e.stopPropagation()
      }}
      onKeyDown={e => e.stopPropagation()}
    >
      {previous && (
        <span className="min-w-0 flex-1 truncate" title={previous}>
          <MathText text={previous} />
        </span>
      )}
      {title.trim() && (
        <div className={previous && !busy && !failed
          ? 'flex w-0 overflow-hidden group-focus-within/translation:w-auto group-hover/translation:w-auto'
          : 'flex'}
        >
          <Button
            variant="ghost"
            size={previous ? 'icon-xs' : 'xs'}
            disabled={busy}
            aria-label={busy
              ? '正在翻译'
              : previous ? '重新翻译' : '翻译标题'}
            title={failed
              ? '重试翻译'
              : previous ? '重新翻译' : '翻译标题'}
            onClick={() => void run()}
          >
            {busy
              ? <LoaderCircle className="animate-spin" />
              : previous
                ? <RefreshCw />
                : failed ? '重试' : '翻译'}
          </Button>
          {previous && (
            <Button
              variant="ghost"
              size="icon-xs"
              disabled={busy}
              title="编辑译文"
              aria-label="编辑译文"
              onClick={() => setEdit({ title, previous, value: previous })}
            >
              <Pencil />
            </Button>
          )}
        </div>
      )}
      {edit && (
        <ModalShell z={OVERLAY_Z.modal} ariaLabel="编辑标题译文" panelClassName="w-[32rem] p-5" onDismiss={() => setEdit(undefined)} escClose>
          <h2 className="font-semibold">编辑标题译文</h2>
          <p className="my-3 text-sm wrap-break-word text-muted">{edit.title}</p>
          <Textarea
            aria-label="标题译文"
            rows={4}
            value={edit.value}
            onChange={e => setEdit({ ...edit, value: e.target.value })}
          />
          <DialogFooter
            className="mt-4"
            cancel={{
              onClick: () => setEdit(undefined),
            }}
            confirm={{
              label: '保存',
              disabled: busy || edit.value.trim() === edit.previous,
              onClick: () => void run(),
            }}
          />
        </ModalShell>
      )}
    </div>
  )
}
