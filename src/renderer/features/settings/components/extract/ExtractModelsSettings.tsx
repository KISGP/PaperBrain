import { Button } from '@renderer/components/ui/Button'
import SectionCard from '@renderer/components/ui/SectionCard'
import { useModelDownloads } from '@renderer/features/extract/store/modelDownloads'
import { GroupCaption, SettingRow } from '@renderer/features/settings/ui'
import { ExtractModelsSettings as skin } from '@renderer/themes/parts/settings'
import { EXTRACT_MODEL_LABELS, type ExtractModelId } from '@shared/extractModels'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Download, FolderOpen, LoaderCircle } from 'lucide-react'
import { useState } from 'react'
import toast from 'react-hot-toast'

const queryKey = ['extract-models-status']
const models = Object.keys(EXTRACT_MODEL_LABELS) as ExtractModelId[]

export default function ExtractModelsSettings() {
  const qc = useQueryClient()
  const statusQuery = useQuery({
    queryKey,
    queryFn: () => window.api.extractModelsStatus(),
  })
  const [picking, setPicking] = useState(false)
  const [starting, setStarting] = useState<ExtractModelId[]>([])
  const [errors, setErrors] = useState<Partial<Record<ExtractModelId, string>>>({})
  const modelTasks = useModelDownloads(state => state.tasks)
  const startModelDownload = useModelDownloads(state => state.start)
  const status = statusQuery.data
  const anyDownload = starting.length > 0 || models.some(id => !!modelTasks[id] || !!status?.models[id].download)

  const chooseDirectory = async () => {
    setPicking(true)
    try {
      const { canceled } = await window.api.extractModelsPickDirectory()
      if (!canceled) {
        setErrors({})
        await qc.invalidateQueries({ queryKey })
      }
    }
    catch (error) {
      toast.error(error instanceof Error
        ? error.message
        : String(error))
    }
    finally {
      setPicking(false)
    }
  }

  const download = async (id: ExtractModelId) => {
    startModelDownload(id)
    setStarting(current => [...current, id])
    setErrors(current => ({ ...current, [id]: undefined }))
    try {
      await window.api.extractModelDownload(id)
    }
    catch (error) {
      setErrors(current => ({
        ...current,
        [id]: error instanceof Error
          ? error.message
          : String(error),
      }))
    }
    finally {
      useModelDownloads.getState().clear(id)
      setStarting(current => current.filter(item => item !== id))
      await qc.invalidateQueries({ queryKey })
    }
  }

  return (
    <>
      <GroupCaption>模型下载</GroupCaption>
      <SectionCard>
        <SettingRow
          label="模型目录"
          note={status
            ? (
                <span className="break-all">
                  {status.directory}
                  {status.configured ? '' : '（默认）'}
                </span>
              )
            : statusQuery.isError ? '读取目录失败' : '正在读取目录'}
          control={(
            <Button type="button" variant="ghost" disabled={picking || anyDownload} onClick={() => void chooseDirectory()}>
              <FolderOpen />
              选择目录
            </Button>
          )}
        />
        {models.map((id) => {
          const asset = status?.models[id]
          const progress = modelTasks[id] ?? asset?.download
          const error = errors[id]
          return (
            <SettingRow
              key={id}
              label={EXTRACT_MODEL_LABELS[id]}
              note={progress
                ? '正在下载'
                : error
                  ? (
                      <span className={skin.spanTextDangerText}>
                        下载失败：
                        {error}
                      </span>
                    )
                  : !asset
                      ? (
                          statusQuery.isError ? '读取状态失败' : '正在检查'
                        )
                      : undefined}
              control={progress
                ? (
                    <Button type="button" variant="ghost" disabled aria-label={`正在下载${EXTRACT_MODEL_LABELS[id]}`}>
                      <LoaderCircle className={skin.LoaderCircle} />
                      正在下载
                    </Button>
                  )
                : asset?.installed
                  ? undefined
                  : (
                      <Button
                        type="button"
                        variant="ghost"
                        aria-label={`下载${EXTRACT_MODEL_LABELS[id]}`}
                        disabled={!asset || picking || starting.includes(id)}
                        onClick={() => void download(id)}
                      >
                        <Download />
                        {error ? '重试' : '下载'}
                      </Button>
                    )}
            />
          )
        })}
      </SectionCard>
    </>
  )
}
