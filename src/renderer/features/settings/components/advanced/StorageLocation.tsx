/**
 * @description 存储位置设置卡：展示当前路径并提供打开、更改与恢复默认入口。
 * 更改流程 = 选上级文件夹 → 预览弹窗（最终路径可编辑、实时校验）→ 全窗进度遮罩 → 主进程自动重启；
 * 迁移期间主进程拒绝一切写命令，遮罩不可交互。
 */

import { Button } from '@renderer/components/ui/Button'
import { Input } from '@renderer/components/ui/Input'
import ModalShell, { ModalPresence } from '@renderer/components/ui/ModalShell'
import SectionCard from '@renderer/components/ui/SectionCard'
import { DialogFooter } from '@renderer/components/widget/DialogFooter'
import { SettingRow } from '@renderer/features/settings/ui'
import { useIpcEvents } from '@renderer/hooks/useIpcEvents'
import { cn } from '@renderer/lib/cn'
import { logger } from '@renderer/lib/logger'
import { StorageLocation as skin } from '@renderer/themes/parts/settings'
import { OVERLAY_Z } from '@renderer/themes/shared/overlayZ'
import { type StorageMigrationProgress } from '@shared/events'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CircleAlert, FolderOpen, RotateCcw } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'

/**
 * @description 迁移前探测结果（预览弹窗的数据源）。
 */
interface Probe {
  target: string
  files: number
  bytes: number
  freeBytes: number
}

/**
 * @description 界面阶段：idle 空闲 / confirm 预览待确认 / migrating 迁移中 / done 完成待重启。
 */
type Phase = 'idle' | 'confirm' | 'migrating' | 'done'

/**
 * @description 字节数转可读文本（1024 进制，保留一位小数）。
 * @param n 字节数；非有限值返回「未知」。
 * @returns 形如 `1.2 GB` 的展示文本。
 */
function formatBytes(n: number): string {
  if (!Number.isFinite(n))
    return '未知'
  if (n <= 0)
    return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = n
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i += 1
  }
  return `${v >= 10 || i === 0
    ? Math.round(v)
    : v.toFixed(1)} ${units[i]}`
}

function CoverCacheRow() {
  const size = useQuery({
    queryKey: ['cover-cache-size'],
    queryFn: () => window.api.coverCacheSize(),
    refetchOnMount: 'always',
    retry: false,
  })
  const clear = useMutation({
    mutationFn: () => window.api.clearCoverCache(),
    onSuccess: () => {
      toast.success('论文封面缓存已清除')
      void size.refetch()
    },
    onError: error => toast.error(`清除封面缓存失败：${error.message}`),
  })
  return (
    <SettingRow
      label="论文封面缓存"
      control={(
        <div className={cn('flex items-center', skin.container)}>
          <span className={skin.secondary}>
            {size.isError
              ? '读取失败'
              : size.data === undefined
                ? '读取中…'
                : formatBytes(size.data)}
          </span>
          <Button variant="ghost" type="button" size="sm" disabled={clear.isPending || size.isFetching} onClick={() => clear.mutate()}>
            {clear.isPending ? '清除中…' : '清除缓存'}
          </Button>
        </div>
      )}
    />
  )
}

export default function StorageLocationCard() {
  const qc = useQueryClient()
  const info = useQuery({
    queryKey: ['storage-info'],
    queryFn: () => window.api.storageGet(),
  })
  const [phase, setPhase] = useState<Phase>('idle')
  const confirming = phase === 'confirm'
  const [parent, setParent] = useState('')
  const [pathInput, setPathInput] = useState('')
  const [probe, setProbe] = useState<Probe | null>(null)
  const [probeError, setProbeError] = useState('')
  const [probing, setProbing] = useState(false)
  const [starting, setStarting] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const [progress, setProgress] = useState<StorageMigrationProgress | null>(null)
  const [error, setError] = useState('')
  const [canceling, setCanceling] = useState(false)
  // 校验顺序号：路径连续修改时丢弃过期探测结果
  const probeSeqRef = useRef(0)

  const updatePathInput = (value: string) => {
    setPathInput(value)
    setProbe(null)
    setProbeError('')
    setProbing(!!value.trim())
  }

  // 迁移进度：常驻订阅，避免迁移开始与订阅建立之间的竞态
  useIpcEvents(() => [
    window.api.on('storage-migration-progress', (e) => {
      if (e.payload)
        setProgress(e.payload)
    }),
  ])

  // 预览弹窗内的路径实时校验：300ms 防抖（探测只读元数据并实测写权限）
  useEffect(() => {
    if (phase !== 'confirm')
      return
    probeSeqRef.current += 1
    const seq = probeSeqRef.current
    const value = pathInput.trim()
    if (!value) {
      return
    }
    const timer = setTimeout(() => {
      void window.api
        .storageProbe(value)
        .then((p) => {
          if (seq !== probeSeqRef.current)
            return
          setProbe(p)
          setProbeError('')
        })
        .catch((e) => {
          if (seq !== probeSeqRef.current)
            return
          setProbe(null)
          setProbeError(String((e as Error)?.message || e))
        })
        .finally(() => {
          if (seq === probeSeqRef.current)
            setProbing(false)
        })
    }, 300)
    return () => {
      clearTimeout(timer)
    }
  }, [pathInput, phase])

  /** 点「更改位置」立即打开弹窗：文件夹选择与路径预览都在弹窗内完成 */
  const openChange = () => {
    setError('')
    setParent('')
    updatePathInput('')
    setRestoring(false)
    setPhase('confirm')
  }

  /** 弹窗内「选择文件夹」：原生目录选择 → 用预设子文件夹路径预填，后续可编辑 */
  const chooseFolder = async () => {
    try {
      const res = await window.api.storagePickDir()
      if (res.canceled || !res.path)
        return
      setParent(res.path)
      updatePathInput(res.suggested)
      setRestoring(false)
    }
    catch (e) {
      const msg = String((e as Error)?.message || e)
      logger().error(`[storage] pick dir failed: ${msg}`)
      toast.error(msg)
    }
  }

  /** 「恢复默认位置」：弹窗预填默认路径 */
  const openRestore = () => {
    const def = info.data?.defaultDir
    if (!def)
      return
    setError('')
    setParent('')
    updatePathInput(def)
    setRestoring(true)
    setPhase('confirm')
  }

  /** 确认迁移：先按当前输入重新探测（用户可能刚改过路径），通过后进入遮罩并执行 */
  const startMigrate = async () => {
    const value = pathInput.trim()
    if (!value || starting)
      return
    setStarting(true)
    setProbeError('')
    let p: Probe
    try {
      p = await window.api.storageProbe(value)
      setProbe(p)
    }
    catch (e) {
      setStarting(false)
      setProbe(null)
      setProbeError(String((e as Error)?.message || e))
      return
    }
    setStarting(false)
    setPhase('migrating')
    setProgress(null)
    setCanceling(false)
    try {
      await window.api.storageMigrate(p.target)
      // 主进程在写锁保持期间延时重启，这里只负责展示完成态
      setPhase('done')
    }
    catch (e) {
      const msg = String((e as Error)?.message || e)
      logger().error(`[storage] migrate failed: ${msg}`)
      setError(msg)
      setPhase('idle')
      updatePathInput('')
      setParent('')
      setCanceling(false)
      void qc.invalidateQueries({
        queryKey: ['storage-info'],
      })
    }
  }

  const closeConfirm = () => {
    setPhase('idle')
    updatePathInput('')
    setParent('')
  }

  const cancelMigrate = () => {
    setCanceling(true)
    void window.api.storageMigrateCancel().catch(() => {})
  }

  const data = info.data
  const percent
    = progress && progress.totalBytes > 0
      ? Math.min(100, Math.floor((progress.bytes / progress.totalBytes) * 100))
      : 0

  return (
    <>
      <SectionCard>
        <div className={cn('flex items-start', skin.container2)}>
          <div className="min-w-0 flex-1">
            <div className={skin.container3}>存储位置</div>
            <div className={cn('break-all', skin.secondary2)}>
              {data?.dataDir ?? '读取中…'}
            </div>
            {data && !data.isDefault
              ? (
                  <Button
                    variant="ghost"
                    type="button"
                    size="sm"
                    className={skin.action}
                    onClick={openRestore}
                  >
                    <RotateCcw />
                    恢复默认位置
                  </Button>
                )
              : null}
            {error
              ? (
                  <div className={cn('break-all', skin.divTextDangerText)}>
                    {error}
                  </div>
                )
              : null}
          </div>
          <div className={cn('flex flex-none items-center', skin.container4)}>
            <Button
              variant="ghost"
              type="button"
              onClick={() => {
                void window.api
                  .storageOpen()
                  .catch(e =>
                    logger().error(
                      '[storage] open location failed',
                      e instanceof Error
                        ? e.stack
                        : String(e),
                    ),
                  )
              }}
            >
              <FolderOpen strokeWidth={1.75} />
              打开当前位置
            </Button>
            <Button
              variant="ghost"
              type="button"
              onClick={openChange}
            >
              <FolderOpen strokeWidth={1.75} />
              更改位置
            </Button>
          </div>
        </div>
        <CoverCacheRow />
      </SectionCard>

      <ModalPresence>
        {phase !== 'idle'
          ? (
              <ModalShell
                z={confirming ? OVERLAY_Z.flow : OVERLAY_Z.flowStacked}
                ariaLabelledBy="storage-migrate-title"
                backdropClassName={confirming ? undefined : skin.ModalShell}
                panelClassName={confirming
                  ? `w-[32rem] ${skin.ModalShell2}`
                  : `w-[26.25rem] ${skin.ModalShell2}`}
              >
                {confirming
                  ? (
                      <>
                        <div
                          id="storage-migrate-title"
                          className={skin.heading}
                        >
                          {restoring ? '恢复默认存储位置' : '更改存储位置'}
                        </div>
                        <p className={skin.secondary3}>
                          {restoring
                            ? '将数据迁移回默认存储位置，路径可修改。'
                            : '选择存放文件夹后会在其下自动创建 PaperBrain 文件夹，最终路径可修改。'}
                        </p>
                        {parent
                          ? (
                              <div className={cn('flex items-start', skin.hint)}>
                                <FolderOpen
                                  size={13}
                                  strokeWidth={2}
                                  className={cn('flex-none', skin.FolderOpen)}
                                />
                                <span className={cn('min-w-0 break-all', skin.secondary4)}>{parent}</span>
                              </div>
                            )
                          : null}
                        <label
                          htmlFor="storage-target-path"
                          className={cn('block', skin.label)}
                        >
                          数据文件夹
                        </label>
                        <div className={cn('flex items-center', skin.container5)}>
                          <Input
                            id="storage-target-path"
                            value={pathInput}
                            onChange={e => updatePathInput(e.target.value)}
                            spellCheck={false}
                            placeholder="完整路径"
                            className="min-w-0 flex-1"
                          />
                          <Button
                            variant="ghost"
                            type="button"
                            className="flex-none"
                            onClick={() => void chooseFolder()}
                          >
                            <FolderOpen strokeWidth={1.75} />
                            {parent || restoring
                              ? '重新选择'
                              : '选择文件夹'}
                          </Button>
                        </div>
                        <div className={cn('min-h-4.5', skin.container6)}>
                          {probing
                            ? (
                                <span className={skin.hint2}>正在校验目标位置…</span>
                              )
                            : probeError
                              ? (
                                  <span className={cn('flex items-start', skin.spanTextDangerText)}>
                                    <CircleAlert size={12} className={cn('flex-none', skin.CircleAlert)} />
                                    <span className="min-w-0 break-all">{probeError}</span>
                                  </span>
                                )
                              : probe
                                ? (
                                    <span className={cn('break-all', skin.secondary4)}>
                                      待复制
                                      {' '}
                                      {probe.files}
                                      {' '}
                                      个文件 ·
                                      {' '}
                                      {formatBytes(probe.bytes)}
                                      {' '}
                                      ·
                                      目标磁盘剩余
                                      {' '}
                                      {formatBytes(probe.freeBytes)}
                                    </span>
                                  )
                                : !pathInput.trim()
                                    ? (
                                        <span className={skin.hint2}>
                                          请选择存放文件夹，或直接输入完整路径。
                                        </span>
                                      )
                                    : null}
                        </div>
                        <DialogFooter
                          className={skin.DialogFooter}
                          cancel={{ onClick: closeConfirm }}
                          confirm={{
                            label: starting ? '正在校验…' : '开始迁移',
                            onClick: () => void startMigrate(),
                            disabled: starting || !pathInput.trim(),
                          }}
                        />
                      </>
                    )
                  : (
                      <>
                        <div id="storage-migrate-title" className={skin.heading2}>
                          {phase === 'done'
                            ? '迁移完成'
                            : '正在迁移存储'}
                        </div>
                        <div className={cn('break-all', skin.secondary5)}>
                          {probe?.target}
                        </div>
                        <div className={cn('h-1.5 w-full overflow-hidden', skin.container7)}>
                          <div
                            className={cn('h-full', skin.container8)}
                            style={{ width: `${phase === 'done'
                              ? 100
                              : percent}%` }}
                          />
                        </div>
                        <div className={skin.secondary6}>
                          {phase === 'done'
                            ? '正在重启应用…'
                            : progress?.phase === 'verify'
                              ? '正在核对复制结果…'
                              : progress
                                ? `${Math.floor((progress.bytes / Math.max(1, progress.totalBytes)) * 100)}% · ${progress.files} / ${progress.totalFiles} 文件 · ${formatBytes(progress.bytes)} / ${formatBytes(progress.totalBytes)}`
                                : '正在准备…'}
                        </div>
                        <div className={cn('flex items-center justify-end', skin.container9)}>
                          {phase === 'migrating'
                            ? (
                                <Button
                                  variant="ghost"
                                  type="button"
                                  size="sm"
                                  className={skin.action2}
                                  disabled={canceling}
                                  onClick={cancelMigrate}
                                >
                                  {canceling ? '正在取消…' : '取消迁移'}
                                </Button>
                              )
                            : null}
                        </div>
                      </>
                    )}
              </ModalShell>
            )
          : null}
      </ModalPresence>
    </>
  )
}
