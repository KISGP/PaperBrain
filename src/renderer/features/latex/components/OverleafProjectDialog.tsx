import { Button } from '@renderer/components/ui/Button'
import { Input } from '@renderer/components/ui/Input'
import ModalShell from '@renderer/components/ui/ModalShell'
import Radio from '@renderer/components/ui/Radio'
import Segmented from '@renderer/components/ui/Segmented'
import { DialogFooter } from '@renderer/components/widget/DialogFooter'
import { OVERLEAF_NOT_CONNECTED_HINT } from '@renderer/features/latex/lib/overleafLabels'
import { overleafProjectsQueryOptions, overleafStatusQueryOptions } from '@renderer/features/latex/lib/overleafQueries'
import { emit } from '@renderer/lib/ipc'
import { OVERLAY_Z } from '@renderer/styles/overlayZ'
import { type OverleafProjectImportResult, type OverleafProjectSummary } from '@shared/overleaf'
import { useQuery } from '@tanstack/react-query'
import { LoaderCircle } from 'lucide-react'
import { useId, useRef, useState } from 'react'

/**
 * @description 从论文附件列表创建或下载 Overleaf 项目的方式。
 */
type ProjectMode = 'create' | 'bind'

const MODE_OPTIONS: ReadonlyArray<{ label: string, value: ProjectMode }> = [
  { label: '新建项目', value: 'create' },
  { label: '绑定已有项目', value: 'bind' },
]

export default function OverleafProjectDialog({
  paperId,
  onImported,
  onClose,
}: {
  paperId: string
  onImported: (result: OverleafProjectImportResult) => void
  onClose: () => void
}) {
  const titleId = useId()
  const [mode, setMode] = useState<ProjectMode>('create')
  const [name, setName] = useState('')
  const [selectedId, setSelectedId] = useState('')
  const [created, setCreated] = useState<OverleafProjectSummary>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submittingRef = useRef(false)
  const account = useQuery({
    ...overleafStatusQueryOptions,
    refetchOnMount: 'always',
  })
  const connected = account.isSuccess && account.data.connected
  const projects = useQuery({
    ...overleafProjectsQueryOptions,
    enabled: connected && mode === 'bind',
    staleTime: 0,
  })
  const selected = projects.isSuccess
    ? projects.data.find(project => project.id === selectedId)
    : undefined
  const canSubmit = connected && (mode === 'create'
    ? Boolean(created ?? name.trim())
    : Boolean(selected))

  const submit = async () => {
    if (!canSubmit || submittingRef.current)
      return
    submittingRef.current = true
    setBusy(true)
    setError('')
    let project = mode === 'create'
      ? created
      : selected
    let result: OverleafProjectImportResult
    try {
      if (!project) {
        project = await window.api.latexOverleafProjectCreate(name.trim())
        setCreated(project)
      }
      result = await window.api.latexOverleafProjectImport(paperId, project.id, project.name)
    }
    catch (failure) {
      const message = failure instanceof Error
        ? failure.message
        : String(failure)
      setError(project && mode === 'create'
        ? `「${project.name}」已在 Overleaf 创建。本机导入失败：${message}`
        : `${mode === 'create'
          ? '项目创建'
          : '项目导入'}失败：${message}`)
      return
    }
    finally {
      submittingRef.current = false
      setBusy(false)
    }
    onImported(result)
  }

  return (
    <ModalShell
      z={OVERLAY_Z.modal}
      onDismiss={busy ? undefined : onClose}
      dismissOnBackdrop
      escClose
      ariaLabelledBy={titleId}
      panelClassName="w-[28rem] p-5"
    >
      <h2 id={titleId} className="text-md font-semibold text-text">新建 Overleaf 项目</h2>
      <form
        className="mt-4 space-y-3"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        {account.isPending
          ? <p className="text-sm text-muted" role="status">正在读取 Overleaf 账号状态…</p>
          : account.isError
            ? (
                <div className="flex items-center justify-between gap-3 text-sm text-muted">
                  <span role="alert">读取 Overleaf 账号状态失败。</span>
                  <Button variant="ghost" size="sm" disabled={account.isFetching} onClick={() => void account.refetch()}>重试</Button>
                </div>
              )
            : !connected
                ? <p className="text-sm text-muted">{OVERLEAF_NOT_CONNECTED_HINT}</p>
                : (
                    <>
                      <fieldset disabled={busy || Boolean(created)}>
                        <Segmented
                          label="Overleaf 项目操作"
                          value={mode}
                          options={MODE_OPTIONS}
                          onChange={(value) => {
                            setMode(value)
                            setError('')
                          }}
                        />
                      </fieldset>
                      {mode === 'create'
                        ? (
                            <label className="block space-y-1 text-sm text-text">
                              <span>项目名称</span>
                              <Input
                                autoFocus
                                value={created?.name ?? name}
                                onChange={event => setName(event.currentTarget.value)}
                                disabled={busy || Boolean(created)}
                                placeholder="输入项目名称"
                              />
                            </label>
                          )
                        : projects.isPending
                          ? <p className="text-sm text-muted" role="status">正在读取 Overleaf 项目…</p>
                          : projects.isError
                            ? (
                                <div className="flex items-center justify-between gap-3 text-sm text-muted">
                                  <span role="alert">读取 Overleaf 项目失败。</span>
                                  <Button variant="ghost" size="sm" disabled={projects.isFetching} onClick={() => void projects.refetch()}>重试</Button>
                                </div>
                              )
                            : projects.data.length === 0
                              ? <p className="text-sm text-muted">当前账号没有可绑定的项目。</p>
                              : (
                                  <fieldset className="min-w-0" disabled={busy}>
                                    <legend className="mb-1 text-sm text-text">选择 Overleaf 项目</legend>
                                    <div className="max-h-48 overflow-y-auto rounded-md border border-hairline p-1">
                                      {projects.data.map(project => (
                                        <label key={project.id} className="flex min-w-0 cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm text-text hover:bg-hover">
                                          <Radio
                                            name={`${titleId}-project`}
                                            checked={selectedId === project.id}
                                            onChange={(checked) => {
                                              if (checked) {
                                                setSelectedId(project.id)
                                                setError('')
                                              }
                                            }}
                                            className="shrink-0"
                                          />
                                          <span className="truncate" title={project.name}>{project.name}</span>
                                        </label>
                                      ))}
                                    </div>
                                  </fieldset>
                                )}
                    </>
                  )}
        {error && <p className="text-sm wrap-break-word text-danger-text" role="alert">{error}</p>}
        <DialogFooter
          cancel={{ onClick: onClose, disabled: busy }}
          confirm={account.isSuccess && !connected
            ? {
                label: '打开 LaTeX 设置',
                onClick: () => {
                  onClose()
                  emit('open-settings', { section: 'latex' })
                },
              }
            : {
                label: busy
                  ? '正在处理…'
                  : created
                    ? '重试导入'
                    : mode === 'create'
                      ? '创建并绑定'
                      : '下载并绑定',
                icon: busy
                  ? <LoaderCircle className="animate-spin" />
                  : undefined,
                submit: true,
                disabled: busy || !canSubmit,
              }}
        />
      </form>
    </ModalShell>
  )
}
