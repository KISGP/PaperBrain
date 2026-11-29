import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CircleAlert, FolderOpen } from 'lucide-react'
// 存储位置设置卡：展示当前路径并提供打开、更改与恢复默认入口。
// 更改流程 = 选上级文件夹 → 预览弹窗（最终路径可编辑、实时校验）→ 全窗进度遮罩 → 主进程自动重启；
// 迁移期间主进程拒绝一切写命令，遮罩不可交互。
import { useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { Button } from '@/components/ui/Button'
import ModalShell from '@/components/ui/ModalShell'
import SectionCard from '@/components/ui/SectionCard'
import { cn } from '@/lib/cn'
import { logger } from '@/lib/logger'
import { FIELD_CLS } from '@/styles/formField'
import { OVERLAY_Z } from '@/styles/overlayZ'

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
 * @description 迁移进度事件载荷（主进程 storage-migration-progress）。
 */
interface Progress {
  phase: 'copy' | 'verify' | 'done'
  files: number
  bytes: number
  totalFiles: number
  totalBytes: number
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

const BTN_CLS
  = 'flex h-8 flex-none cursor-pointer items-center gap-1.5 rounded-md border border-chipborder bg-panel px-3 text-base text-text transition-colors hover:bg-hover'

export default function StorageLocationCard() {
  const qc = useQueryClient()
  const info = useQuery({
    queryKey: ['storage-info'],
    queryFn: () => window.api.storageGet(),
  })
  const [phase, setPhase] = useState<Phase>('idle')
  const [parent, setParent] = useState('')
  const [pathInput, setPathInput] = useState('')
  const [probe, setProbe] = useState<Probe | null>(null)
  const [probeError, setProbeError] = useState('')
  const [probing, setProbing] = useState(false)
  const [starting, setStarting] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const [progress, setProgress] = useState<Progress | null>(null)
  const [error, setError] = useState('')
  const [canceling, setCanceling] = useState(false)
  // 校验顺序号：路径连续修改时丢弃过期探测结果
  const probeSeq = useRef(0)

  // 迁移进度：常驻订阅，避免迁移开始与订阅建立之间的竞态
  useEffect(() => {
    const off = window.api.on('storage-migration-progress', (e) => {
      const p = e.payload as Progress | null
      if (p)
        setProgress(p)
    })
    return off
  }, [])

  // 预览弹窗内的路径实时校验：300ms 防抖（探测只读元数据并实测写权限）
  useEffect(() => {
    if (phase !== 'confirm')
      return
    probeSeq.current += 1
    const seq = probeSeq.current
    const value = pathInput.trim()
    if (!value) {
      setProbe(null)
      setProbeError('')
      setProbing(false)
      return
    }
    setProbing(true)
    const timer = setTimeout(() => {
      void window.api
        .storageProbe(value)
        .then((p) => {
          if (seq !== probeSeq.current)
            return
          setProbe(p)
          setProbeError('')
        })
        .catch((e) => {
          if (seq !== probeSeq.current)
            return
          setProbe(null)
          setProbeError(String((e as Error)?.message || e))
        })
        .finally(() => {
          if (seq === probeSeq.current)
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
    setPathInput('')
    setRestoring(false)
    setProbe(null)
    setProbeError('')
    setPhase('confirm')
  }

  /** 弹窗内「选择文件夹」：原生目录选择 → 用预设子文件夹路径预填，后续可编辑 */
  const chooseFolder = async () => {
    try {
      const res = await window.api.storagePickDir()
      if (res.canceled || !res.path)
        return
      setParent(res.path)
      setPathInput(res.suggested)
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
    setPathInput(def)
    setRestoring(true)
    setProbe(null)
    setProbeError('')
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
      setProbe(null)
      setPathInput('')
      setParent('')
      setCanceling(false)
      void qc.invalidateQueries({
        queryKey: ['storage-info'],
      })
    }
  }

  const closeConfirm = () => {
    setPhase('idle')
    setProbe(null)
    setProbeError('')
    setPathInput('')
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
        <div className="flex items-start gap-6 py-3">
          <div className="min-w-0 flex-1">
            <div className="text-md text-text">存储位置</div>
            <div className="mt-1 break-all text-sm leading-[1.5] text-muted">
              {data?.dataDir ?? '读取中…'}
            </div>
            {data && !data.isDefault
              ? (
                  <Button
                    variant="link"
                    type="button"
                    className="mt-1 cursor-pointer border-0 bg-transparent p-0 text-sm text-accent hover:underline"
                    onClick={openRestore}
                  >
                    恢复默认位置
                  </Button>
                )
              : null}
            {error
              ? (
                  <div className="mt-1 break-all text-sm leading-[1.5] text-danger-text">
                    {error}
                  </div>
                )
              : null}
          </div>
          <div className="flex flex-none items-center gap-2">
            <Button
              variant="ghost"
              type="button"
              className={BTN_CLS}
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
              <FolderOpen size={15} strokeWidth={1.75} />
              打开当前位置
            </Button>
            <Button variant="ghost" type="button" className={BTN_CLS} onClick={openChange}>
              更改位置
            </Button>
          </div>
        </div>
      </SectionCard>

      {phase === 'confirm'
        ? (
            <ModalShell
              z={OVERLAY_Z.flow}
              ariaLabelledBy="storage-migrate-title"
              panelClassName="w-[32rem] p-5"
            >
              <div
                id="storage-migrate-title"
                className="text-lg font-semibold text-text"
              >
                {restoring ? '恢复默认存储位置' : '更改存储位置'}
              </div>
              <p className="mt-1.5 text-sm leading-[1.6] text-muted">
                {restoring
                  ? '将数据迁移回默认存储位置，路径可修改。'
                  : '选择存放文件夹后会在其下自动创建 PaperBrain 文件夹，最终路径可修改。'}
              </p>
              {parent
                ? (
                    <div className="mt-2 flex items-start gap-1.5 text-sm text-faint">
                      <FolderOpen
                        size={13}
                        strokeWidth={2}
                        className="mt-[2px] flex-none"
                      />
                      <span className="min-w-0 break-all text-muted">{parent}</span>
                    </div>
                  )
                : null}
              <label
                htmlFor="storage-target-path"
                className="mt-4 block text-sm font-semibold text-muted"
              >
                数据文件夹
              </label>
              <div className="mt-1.5 flex items-center gap-2">
                <input
                  id="storage-target-path"
                  value={pathInput}
                  onChange={e => setPathInput(e.target.value)}
                  spellCheck={false}
                  placeholder="完整路径"
                  className={cn(FIELD_CLS, 'min-w-0 flex-1 text-base')}
                />
                <Button
                  variant="ghost"
                  type="button"
                  className={BTN_CLS}
                  onClick={() => void chooseFolder()}
                >
                  <FolderOpen size={14} strokeWidth={1.75} />
                  {parent || restoring
                    ? '重新选择'
                    : '选择文件夹'}
                </Button>
              </div>
              <div className="mt-2 min-h-[1.125rem] text-sm leading-[1.5]">
                {probing
                  ? (
                      <span className="text-faint">正在校验目标位置…</span>
                    )
                  : probeError
                    ? (
                        <span className="flex items-start gap-1 text-danger-text">
                          <CircleAlert size={12} className="mt-[2px] flex-none" />
                          <span className="min-w-0 break-all">{probeError}</span>
                        </span>
                      )
                    : probe
                      ? (
                          <span className="break-all text-muted">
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
                              <span className="text-faint">
                                请选择存放文件夹，或直接输入完整路径。
                              </span>
                            )
                          : null}
              </div>
              <div className="mt-5 flex justify-end gap-2">
                <Button
                  variant="outline"
                  type="button"
                  className="h-8 cursor-pointer rounded-md border border-chipborder bg-transparent px-3 text-sm text-text transition-colors hover:bg-hover active:bg-active"
                  onClick={closeConfirm}
                >
                  取消
                </Button>
                <Button
                  variant="default"
                  type="button"
                  disabled={starting || !pathInput.trim()}
                  className="h-8 cursor-pointer rounded-md border border-primary bg-primary px-3 text-sm text-primary-text transition-colors hover:brightness-105 active:brightness-95 disabled:cursor-default disabled:opacity-60"
                  onClick={() => void startMigrate()}
                >
                  {starting ? '正在校验…' : '开始迁移'}
                </Button>
              </div>
            </ModalShell>
          )
        : null}

      {phase === 'migrating' || phase === 'done'
        ? (
            <ModalShell
              z={OVERLAY_Z.flowStacked}
              backdropClassName="bg-black/40"
              panelClassName="w-[26.25rem] p-5"
            >
              <div className="text-md font-semibold text-text">
                {phase === 'done'
                  ? '迁移完成'
                  : '正在迁移存储'}
              </div>
              <div className="mt-1 break-all text-sm text-muted">
                {probe?.target}
              </div>
              <div className="mt-4 h-1.5 w-full overflow-hidden rounded-full bg-chipbg">
                <div
                  className="h-full rounded-full bg-primary transition-[width] duration-150"
                  style={{ width: `${phase === 'done'
                    ? 100
                    : percent}%` }}
                />
              </div>
              <div className="mt-2 text-sm text-muted">
                {phase === 'done'
                  ? '正在重启应用…'
                  : progress?.phase === 'verify'
                    ? '正在核对复制结果…'
                    : progress
                      ? `${Math.floor((progress.bytes / Math.max(1, progress.totalBytes)) * 100)}% · ${progress.files} / ${progress.totalFiles} 文件 · ${formatBytes(progress.bytes)} / ${formatBytes(progress.totalBytes)}`
                      : '正在准备…'}
              </div>
              <div className="mt-5 flex items-center justify-end gap-3">
                {phase === 'migrating'
                  ? (
                      <Button
                        variant="outline"
                        type="button"
                        disabled={canceling}
                        className="cursor-pointer rounded-md border border-chipborder bg-transparent px-3 py-1.25 text-sm text-text hover:bg-hover active:bg-active disabled:cursor-default disabled:opacity-60"
                        onClick={cancelMigrate}
                      >
                        {canceling ? '正在取消…' : '取消迁移'}
                      </Button>
                    )
                  : null}
              </div>
            </ModalShell>
          )
        : null}
    </>
  )
}
