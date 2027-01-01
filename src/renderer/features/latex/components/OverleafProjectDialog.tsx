import { Button } from '@renderer/components/ui/Button'
import { Input } from '@renderer/components/ui/Input'
import ModalShell from '@renderer/components/ui/ModalShell'
import Radio from '@renderer/components/ui/Radio'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import Segmented from '@renderer/components/ui/Segmented'
import { DialogFooter } from '@renderer/components/widget/DialogFooter'
import { OVERLEAF_NOT_CONNECTED_HINT } from '@renderer/features/latex/lib/overleafLabels'
import { overleafProjectsQueryOptions, overleafStatusQueryOptions } from '@renderer/features/latex/lib/overleafQueries'
import { cn } from '@renderer/lib/cn'
import { emit } from '@renderer/lib/ipc'
import { OverleafProjectDialog as skin } from '@renderer/themes/parts/latex'
import { OVERLAY_Z } from '@renderer/themes/shared/overlayZ'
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
      panelClassName={`w-[28rem] ${skin.ModalShell}`}
    >
      <h2 id={titleId} className={skin.h2}>新建 Overleaf 项目</h2>
      <form
        className={skin.form}
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        {account.isPending
          ? <p className={skin.secondary} role="status">正在读取 Overleaf 账号状态…</p>
          : account.isError
            ? (
                <div className={cn('flex items-center justify-between', skin.secondary2)}>
                  <span role="alert">读取 Overleaf 账号状态失败。</span>
                  <Button variant="ghost" size="sm" disabled={account.isFetching} onClick={() => void account.refetch()}>重试</Button>
                </div>
              )
            : !connected
                ? <p className={skin.secondary}>{OVERLEAF_NOT_CONNECTED_HINT}</p>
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
                            <label className={cn('block', skin.label)}>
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
                          ? <p className={skin.secondary} role="status">正在读取 Overleaf 项目…</p>
                          : projects.isError
                            ? (
                                <div className={cn('flex items-center justify-between', skin.secondary2)}>
                                  <span role="alert">读取 Overleaf 项目失败。</span>
                                  <Button variant="ghost" size="sm" disabled={projects.isFetching} onClick={() => void projects.refetch()}>重试</Button>
                                </div>
                              )
                            : projects.data.length === 0
                              ? <p className={skin.secondary}>当前账号没有可绑定的项目。</p>
                              : (
                                  <fieldset className="min-w-0" disabled={busy}>
                                    <legend className={skin.legend}>选择 Overleaf 项目</legend>
                                    <ScrollPane className={cn('max-h-48 **:data-radix-scroll-area-viewport:max-h-48', skin.container)}>
                                      {projects.data.map(project => (
                                        <label key={project.id} className={cn('flex min-w-0 cursor-pointer items-center', skin.label2)}>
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
                                          <span className={skin.label3} title={project.name}>{project.name}</span>
                                        </label>
                                      ))}
                                    </ScrollPane>
                                  </fieldset>
                                )}
                    </>
                  )}
        {error && <p className={cn('wrap-break-word', skin.pTextDangerText)} role="alert">{error}</p>}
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
                  ? <LoaderCircle className={skin.LoaderCircle} />
                  : undefined,
                submit: true,
                disabled: busy || !canSubmit,
              }}
        />
      </form>
    </ModalShell>
  )
}
