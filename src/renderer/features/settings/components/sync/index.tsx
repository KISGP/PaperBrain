import { Button } from '@renderer/components/ui/Button'
import Checkbox from '@renderer/components/ui/Checkbox'
import EmptyHint from '@renderer/components/ui/EmptyHint'
import { Input } from '@renderer/components/ui/Input'
import { NumberInput } from '@renderer/components/ui/NumberInput'
import SectionCard from '@renderer/components/ui/SectionCard'
import Select from '@renderer/components/ui/Select'
import Switch from '@renderer/components/ui/Switch'
import ConfirmDialog from '@renderer/components/widget/ConfirmDialog'
import { GroupCaption, SettingRow } from '@renderer/features/settings/ui'
import { cn } from '@renderer/lib/cn'
import { listen } from '@renderer/lib/ipc'
import { logger } from '@renderer/lib/logger'
import { saveSetting } from '@renderer/lib/settings'
import { type R2ConnectionInput, type S3ConnectionInput, SYNC_INTERVAL_MINUTES, SYNC_MODE_DEFAULT, SYNC_MODE_OPTIONS, SYNC_TARGET_OPTIONS, type SyncConflictResolution, type SyncHistoryEntry, type SyncHistoryItem, type SyncMode, type SyncProgress, type SyncTargetKind, WEBDAV_AUTH_OPTIONS, type WebDavConnectionInput } from '@shared/sync'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ChevronDown,
  Cloud,
  CloudCheck,
  CloudDownload,
  CloudUpload,
  Eye,
  EyeOff,
  RefreshCw,
} from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import toast from 'react-hot-toast'

const EMPTY_DRAFT: WebDavConnectionInput = {
  baseUrl: '',
  root: 'PaperBrain',
  username: '',
  password: '',
  authType: 'password',
}

const EMPTY_S3_DRAFT: S3ConnectionInput = {
  bucket: '',
  region: 'us-east-1',
  endpoint: '',
  forcePathStyle: false,
  prefix: '',
  accessKeyId: '',
  secretAccessKey: '',
  sessionToken: '',
}

const EMPTY_R2_DRAFT: R2ConnectionInput = {
  bucket: '',
  accountId: '',
  endpoint: '',
  prefix: '',
  accessKeyId: '',
  secretAccessKey: '',
}

export default function SyncSettings() {
  const queryClient = useQueryClient()
  const configuration = useQuery({
    queryKey: ['sync-configuration'],
    queryFn: () => window.api.syncGetConfiguration(),
    refetchInterval: 15_000,
  })
  const history = useQuery({
    queryKey: ['sync-history'],
    queryFn: () => window.api.syncGetHistory(),
  })
  const appConfiguration = useQuery({
    queryKey: ['config'],
    queryFn: () => window.api.getConfig(),
  })
  const [expandedProviders, setExpandedProviders] = useState<
    Set<SyncTargetKind>
  >(() => new Set())
  const [draft, setDraft] = useState<WebDavConnectionInput>(EMPTY_DRAFT)
  const [s3Draft, setS3Draft] = useState<S3ConnectionInput>(EMPTY_S3_DRAFT)
  const [r2Draft, setR2Draft] = useState<R2ConnectionInput>(EMPTY_R2_DRAFT)
  const [saving, setSaving] = useState(false)
  const [savingSyncEnabled, setSavingSyncEnabled] = useState(false)
  const [savingTitlebarSetting, setSavingTitlebarSetting] = useState(false)
  const [savingMode, setSavingMode] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [showS3Secrets, setShowS3Secrets] = useState(false)
  const [showR2Secret, setShowR2Secret] = useState(false)
  const [intervalDraft, setIntervalDraft] = useState<number | null>(null)
  const intervalMinutes = intervalDraft
    ?? configuration.data?.intervalMinutes
    ?? SYNC_INTERVAL_MINUTES.def
  const [savingInterval, setSavingInterval] = useState(false)
  const intervalSaveTimerRef = useRef<number | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [syncProgress, setSyncProgress] = useState<SyncProgress | null>(null)
  const syncEventSeenRef = useRef(false)
  const [resolvingConflict, setResolvingConflict] = useState<string | null>(
    null,
  )
  const [rebuilding, setRebuilding] = useState(false)
  const [rebuildConfirmOpen, setRebuildConfirmOpen] = useState(false)
  const initializedTargetIdRef = useRef<string | null>(null)
  const target = configuration.data?.target
  const syncEnabled = configuration.data?.enabled === true
  const mode = configuration.data?.mode ?? SYNC_MODE_DEFAULT
  const showTitlebarSyncButton = appConfiguration.data?.showSyncButton === true
  const intervalIsValid
    = Number.isInteger(intervalMinutes)
      && intervalMinutes >= SYNC_INTERVAL_MINUTES.min
      && intervalMinutes <= SYNC_INTERVAL_MINUTES.max
  const activeSync = syncEventSeenRef.current
    ? syncProgress
    : (configuration.data?.activeSync ?? null)

  useEffect(
    () =>
      listen('sync-progress', ({ payload }) => {
        syncEventSeenRef.current = true
        setSyncProgress(payload)
        if (payload === null) {
          void queryClient.invalidateQueries({
            queryKey: ['sync-history'],
          })
        }
      }),
    [queryClient],
  )

  useEffect(
    () => () => {
      if (intervalSaveTimerRef.current !== null)
        window.clearTimeout(intervalSaveTimerRef.current)
    },
    [],
  )

  useEffect(() => {
    if (configuration.data && !syncEventSeenRef.current)
      setSyncProgress(configuration.data.activeSync)
  }, [configuration.data])

  useEffect(() => {
    if (!target)
      return
    if (initializedTargetIdRef.current === target.targetId)
      return
    initializedTargetIdRef.current = target.targetId
    if (target.kind === 'webdav') {
      setDraft({
        baseUrl: target.baseUrl,
        root: target.root,
        username: target.username,
        authType: target.authType,
        password: target.password,
      })
    }
    else if (target.kind === 's3') {
      setS3Draft({
        bucket: target.bucket,
        region: target.region,
        endpoint: target.endpoint,
        forcePathStyle: target.forcePathStyle,
        prefix: target.prefix,
        accessKeyId: target.accessKeyId,
        secretAccessKey: target.secretAccessKey,
        sessionToken: target.sessionToken,
      })
    }
    else {
      setR2Draft({
        bucket: target.bucket,
        accountId: target.accountId,
        endpoint: target.endpoint,
        prefix: target.prefix,
        accessKeyId: target.accessKeyId,
        secretAccessKey: target.secretAccessKey,
      })
    }
  }, [target])

  const update = <K extends keyof WebDavConnectionInput>(
    key: K,
    value: WebDavConnectionInput[K],
  ) => {
    setDraft((current) => {
      const next = { ...current, [key]: value }
      if (
        key !== 'password'
        && target?.kind === 'webdav'
        && (next.baseUrl !== target.baseUrl
          || next.root !== target.root
          || next.username !== target.username
          || next.authType !== target.authType)
      ) {
        next.password = ''
      }
      return next
    })
  }

  const updateS3 = <K extends keyof S3ConnectionInput>(
    key: K,
    value: S3ConnectionInput[K],
  ) => {
    setS3Draft((current) => {
      const next = { ...current, [key]: value }
      if (
        key !== 'accessKeyId'
        && key !== 'secretAccessKey'
        && key !== 'sessionToken'
        && target?.kind === 's3'
        && (next.bucket !== target.bucket
          || next.region !== target.region
          || next.endpoint !== target.endpoint
          || next.prefix !== target.prefix)
      ) {
        next.accessKeyId = ''
        next.secretAccessKey = ''
        next.sessionToken = ''
      }
      return next
    })
  }

  const updateR2 = <K extends keyof R2ConnectionInput>(
    key: K,
    value: R2ConnectionInput[K],
  ) => {
    setR2Draft((current) => {
      const next = { ...current, [key]: value }
      if (
        key !== 'accessKeyId'
        && key !== 'secretAccessKey'
        && target?.kind === 'r2'
        && (next.bucket !== target.bucket
          || next.accountId !== target.accountId
          || next.endpoint !== target.endpoint
          || next.prefix !== target.prefix)
      ) {
        next.accessKeyId = ''
        next.secretAccessKey = ''
      }
      return next
    })
  }

  const configure = async (configuredProvider: SyncTargetKind) => {
    if (saving)
      return
    setSaving(true)
    try {
      if (configuredProvider === 'webdav') {
        const saved = await window.api.syncConfigureWebDav(draft)
        setDraft({
          baseUrl: saved.baseUrl,
          root: saved.root,
          username: saved.username,
          authType: saved.authType,
          password: saved.password,
        })
      }
      else if (configuredProvider === 's3') {
        const saved = await window.api.syncConfigureS3(s3Draft)
        setS3Draft({
          bucket: saved.bucket,
          region: saved.region,
          endpoint: saved.endpoint,
          forcePathStyle: saved.forcePathStyle,
          prefix: saved.prefix,
          accessKeyId: saved.accessKeyId,
          secretAccessKey: saved.secretAccessKey,
          sessionToken: saved.sessionToken,
        })
      }
      else {
        const saved = await window.api.syncConfigureR2(r2Draft)
        setR2Draft({
          bucket: saved.bucket,
          accountId: saved.accountId,
          endpoint: saved.endpoint,
          prefix: saved.prefix,
          accessKeyId: saved.accessKeyId,
          secretAccessKey: saved.secretAccessKey,
        })
      }
      await queryClient.invalidateQueries({
        queryKey: ['sync-configuration'],
      })
      toast.success(
        `${providerLabel(configuredProvider)} 已验证并设为当前目标`,
      )
    }
    catch (error) {
      const message = error instanceof Error
        ? error.message
        : String(error)
      logger().error(
        `[sync] ${providerLabel(configuredProvider)} 配置失败: ${message}`,
      )
      toast.error(message)
    }
    finally {
      setSaving(false)
    }
  }

  const changeSyncEnabled = async (enabled: boolean) => {
    if (savingSyncEnabled)
      return
    setSavingSyncEnabled(true)
    try {
      const next = await window.api.syncSetEnabled(enabled)
      queryClient.setQueryData(['sync-configuration'], next)
      toast.success(enabled ? '自备存储同步已开启' : '自备存储同步已关闭')
    }
    catch (error) {
      const message = error instanceof Error
        ? error.message
        : String(error)
      logger().error(`[sync] 同步开关保存失败: ${message}`)
      toast.error(message)
    }
    finally {
      setSavingSyncEnabled(false)
    }
  }

  const toggleTitlebarSyncButton = async () => {
    if (savingTitlebarSetting)
      return
    setSavingTitlebarSetting(true)
    const next = !showTitlebarSyncButton
    try {
      if (await saveSetting({ showSyncButton: next })) {
        queryClient.setQueryData(
          ['config'],
          (current: Record<string, unknown> | undefined) => ({
            ...(current ?? {}),
            showSyncButton: next,
          }),
        )
      }
    }
    finally {
      setSavingTitlebarSetting(false)
    }
  }

  const saveInterval = async (nextIntervalMinutes: number) => {
    if (savingInterval || !Number.isInteger(nextIntervalMinutes))
      return
    setSavingInterval(true)
    try {
      const next = await window.api.syncSetInterval(nextIntervalMinutes)
      queryClient.setQueryData(['sync-configuration'], next)
      setIntervalDraft(null)
    }
    catch (error) {
      const message = error instanceof Error
        ? error.message
        : String(error)
      logger().error(`[sync] 自动同步间隔保存失败: ${message}`)
      toast.error(message)
    }
    finally {
      setSavingInterval(false)
    }
  }

  const saveMode = async (nextMode: SyncMode) => {
    if (savingMode || nextMode === mode)
      return
    setSavingMode(true)
    try {
      const next = await window.api.syncSetMode(nextMode)
      queryClient.setQueryData(['sync-configuration'], next)
      toast.success('同步方向已保存')
    }
    catch (error) {
      const message = error instanceof Error
        ? error.message
        : String(error)
      logger().error(`[sync] 同步方向保存失败: ${message}`)
      toast.error(message)
    }
    finally {
      setSavingMode(false)
    }
  }

  const runSync = async () => {
    if (syncing || !target || !syncEnabled)
      return
    setSyncing(true)
    try {
      const result = await window.api.syncRun()
      toast.success(
        result.conflicts
          ? `同步完成，${result.conflicts} 个冲突等待处理`
          : `同步完成：文件上传 ${result.uploadedFiles} 个，下载 ${result.downloadedFiles} 个`,
      )
      await queryClient.invalidateQueries({
        queryKey: ['sync-configuration'],
      })
      await queryClient.invalidateQueries({
        queryKey: ['sync-history'],
      })
    }
    catch (error) {
      const message = error instanceof Error
        ? error.message
        : String(error)
      logger().error(`[sync] 手动同步失败: ${message}`)
      toast.error(message)
      await queryClient.invalidateQueries({
        queryKey: ['sync-configuration'],
      })
      await queryClient.invalidateQueries({
        queryKey: ['sync-history'],
      })
    }
    finally {
      setSyncing(false)
    }
  }

  const resolveConflict = async (
    conflictId: string,
    choice: SyncConflictResolution['choice'],
  ) => {
    if (resolvingConflict || !syncEnabled)
      return
    setResolvingConflict(conflictId)
    try {
      const result = await window.api.syncResolveConflicts([
        { conflictId, choice },
      ])
      toast.success(
        result.conflicts
          ? `已应用选择，仍有 ${result.conflicts} 个冲突待处理`
          : '冲突已处理并完成同步',
      )
      await queryClient.invalidateQueries({
        queryKey: ['sync-configuration'],
      })
      await queryClient.invalidateQueries({
        queryKey: ['sync-history'],
      })
    }
    catch (error) {
      const message = error instanceof Error
        ? error.message
        : String(error)
      logger().error(`[sync] 冲突裁决失败: ${message}`)
      toast.error(message)
      await queryClient.invalidateQueries({
        queryKey: ['sync-configuration'],
      })
      await queryClient.invalidateQueries({
        queryKey: ['sync-history'],
      })
    }
    finally {
      setResolvingConflict(null)
    }
  }

  const rebuildRemote = async () => {
    if (rebuilding)
      return
    setRebuilding(true)
    try {
      const result = await window.api.syncRebuildRemote()
      toast.success(
        `远端已覆盖升级：记录上传 ${result.uploadedRecords} 条，文件上传 ${result.uploadedFiles} 个`,
      )
      setRebuildConfirmOpen(false)
    }
    catch (error) {
      const message = error instanceof Error
        ? error.message
        : String(error)
      logger().error(`[sync] 覆盖升级远端失败: ${message}`)
      toast.error(message)
    }
    finally {
      setRebuilding(false)
      await queryClient.invalidateQueries({
        queryKey: ['sync-configuration'],
      })
      await queryClient.invalidateQueries({
        queryKey: ['sync-history'],
      })
    }
  }

  return (
    <div className="flex flex-col gap-2">
      {configuration.isError
        ? (
            <EmptyHint
              text="读取当前同步配置失败。"
              action={{
                label: '重试',
                onClick: () => void configuration.refetch(),
              }}
            />
          )
        : null}
      <GroupCaption>同步目标</GroupCaption>
      <SectionCard>
        {SYNC_TARGET_OPTIONS.map((option) => {
          const isExpanded = expandedProviders.has(option.value)
          const isCurrent = target?.kind === option.value
          const isEnabled = isCurrent && syncEnabled
          const toggleExpanded = () => {
            setExpandedProviders((current) => {
              const next = new Set(current)
              if (next.has(option.value))
                next.delete(option.value)
              else next.add(option.value)
              return next
            })
          }
          return (
            <div key={option.value} className="py-3">
              <div className="flex items-center gap-2.5">
                <Button
                  variant="ghost"
                  type="button"
                  aria-expanded={isExpanded}
                  onClick={toggleExpanded}
                  className="min-w-0 flex-1 justify-start gap-2.5 p-0 text-left hover:bg-transparent"
                >
                  {option.value === 'webdav'
                    ? (
                        <Cloud
                          aria-hidden="true"
                          className="flex-none text-muted"
                        />
                      )
                    : option.value === 's3'
                      ? (
                          <img
                            src="./assets/s3.svg"
                            alt=""
                            aria-hidden="true"
                            draggable={false}
                            className="sync-target-s3-icon h-4 w-6 flex-none object-contain"
                          />
                        )
                      : (
                          <img
                            src="./assets/r2.svg"
                            alt=""
                            aria-hidden="true"
                            draggable={false}
                            className="h-4 w-6 flex-none object-contain"
                          />
                        )}
                  <span className="flex-none text-md text-text">
                    {option.label}
                  </span>
                </Button>
                <div className="flex flex-none items-center gap-2">
                  <Switch
                    checked={isEnabled}
                    disabled={
                      configuration.isLoading
                      || saving
                      || savingSyncEnabled
                      || Boolean(activeSync)
                    }
                    label={`${option.label} 同步目标`}
                    onChange={() => {
                      if (isCurrent) {
                        void changeSyncEnabled(!isEnabled)
                      }
                      else {
                        setExpandedProviders(current =>
                          new Set(current).add(option.value),
                        )
                      }
                    }}
                  />
                  <Button
                    type="button"
                    aria-expanded={isExpanded}
                    aria-label={`${option.label} 配置`}
                    onClick={toggleExpanded}
                    variant="ghost"
                    size="icon-sm"
                    className="flex-none"
                  >
                    <ChevronDown
                      className={cn(
                        'transition-transform duration-150',
                        isExpanded && 'rotate-180',
                      )}
                    />
                  </Button>
                </div>
              </div>
              {isExpanded
                ? (
                    <div className="mt-2 space-y-4 rounded-md bg-panel-soft px-3 pt-2.5 pb-2 text-sm leading-[1.7] text-muted">
                      {option.value === 'webdav'
                        ? (
                            <>
                              <label className="flex flex-col gap-1.5 text-sm text-text">
                                <span>WebDAV 地址</span>
                                <Input
                                  value={draft.baseUrl}
                                  onChange={event =>
                                    update('baseUrl', event.target.value)}
                                  placeholder="https://dav.example.com/remote.php/dav/files/name"
                                  autoComplete="url"
                                />
                              </label>
                              <label className="flex flex-col gap-1.5 text-sm text-text">
                                <span>远端目录</span>
                                <Input
                                  value={draft.root}
                                  onChange={event =>
                                    update('root', event.target.value)}
                                  placeholder="PaperBrain"
                                  autoComplete="off"
                                />
                              </label>
                              <div className="grid grid-cols-2 gap-3">
                                <label className="flex flex-col gap-1.5 text-sm text-text">
                                  <span>用户名</span>
                                  <Input
                                    value={draft.username}
                                    onChange={event =>
                                      update('username', event.target.value)}
                                    autoComplete="username"
                                  />
                                </label>
                                <label className="flex flex-col gap-1.5 text-sm text-text">
                                  <span>认证方式</span>
                                  <Select
                                    ariaLabel="WebDAV 认证方式"
                                    value={draft.authType}
                                    options={WEBDAV_AUTH_OPTIONS}
                                    onChange={(value) => {
                                      const option = WEBDAV_AUTH_OPTIONS.find(
                                        item => item.value === value,
                                      )
                                      if (option)
                                        update('authType', option.value)
                                    }}
                                  />
                                </label>
                              </div>
                              <SecretField
                                label="密码"
                                value={draft.password}
                                show={showPassword}
                                autoComplete="current-password"
                                onChange={value => update('password', value)}
                                onToggle={() => setShowPassword(visible => !visible)}
                              />
                            </>
                          )
                        : null}

                      {option.value === 's3'
                        ? (
                            <>
                              <div className="grid grid-cols-2 gap-3">
                                <label className="flex flex-col gap-1.5 text-sm text-text">
                                  <span>存储桶</span>
                                  <Input
                                    value={s3Draft.bucket}
                                    onChange={event =>
                                      updateS3('bucket', event.target.value)}
                                    autoComplete="off"
                                  />
                                </label>
                                <label className="flex flex-col gap-1.5 text-sm text-text">
                                  <span>AWS 区域</span>
                                  <Input
                                    value={s3Draft.region}
                                    onChange={event =>
                                      updateS3('region', event.target.value)}
                                    placeholder="us-east-1"
                                    autoComplete="off"
                                  />
                                </label>
                              </div>
                              <label className="flex flex-col gap-1.5 text-sm text-text">
                                <span>S3 端点（可选）</span>
                                <Input
                                  value={s3Draft.endpoint}
                                  onChange={event =>
                                    updateS3('endpoint', event.target.value)}
                                  placeholder="留空时按区域使用 AWS S3 端点"
                                  autoComplete="url"
                                />
                              </label>
                              <label className="flex flex-col gap-1.5 text-sm text-text">
                                <span>桶内前缀（可选）</span>
                                <Input
                                  value={s3Draft.prefix}
                                  onChange={event =>
                                    updateS3('prefix', event.target.value)}
                                  placeholder="留空使用桶根目录"
                                  autoComplete="off"
                                />
                              </label>
                              <label className="flex items-center gap-2 text-sm text-text">
                                <Checkbox
                                  checked={s3Draft.forcePathStyle}
                                  onChange={checked =>
                                    updateS3('forcePathStyle', checked)}
                                />
                                使用路径风格寻址
                              </label>
                              <label className="flex flex-col gap-1.5 text-sm text-text">
                                <span>访问密钥 ID</span>
                                <Input
                                  value={s3Draft.accessKeyId}
                                  onChange={event =>
                                    updateS3('accessKeyId', event.target.value)}
                                  autoComplete="username"
                                />
                              </label>
                              <SecretField
                                label="秘密访问密钥"
                                value={s3Draft.secretAccessKey}
                                show={showS3Secrets}
                                autoComplete="new-password"
                                onChange={value => updateS3('secretAccessKey', value)}
                                onToggle={() => setShowS3Secrets(visible => !visible)}
                              />
                              <SecretField
                                label="会话令牌（可选）"
                                value={s3Draft.sessionToken}
                                show={showS3Secrets}
                                autoComplete="off"
                                onChange={value => updateS3('sessionToken', value)}
                                onToggle={() => setShowS3Secrets(visible => !visible)}
                              />
                            </>
                          )
                        : null}

                      {option.value === 'r2'
                        ? (
                            <>
                              <div className="grid grid-cols-2 gap-3">
                                <label className="flex flex-col gap-1.5 text-sm text-text">
                                  <span>存储桶</span>
                                  <Input
                                    value={r2Draft.bucket}
                                    onChange={event =>
                                      updateR2('bucket', event.target.value)}
                                    autoComplete="off"
                                  />
                                </label>
                                <label className="flex flex-col gap-1.5 text-sm text-text">
                                  <span>Cloudflare 账号 ID（自定义端点时可留空）</span>
                                  <Input
                                    value={r2Draft.accountId}
                                    onChange={event =>
                                      updateR2('accountId', event.target.value)}
                                    autoComplete="off"
                                  />
                                </label>
                              </div>
                              <label className="flex flex-col gap-1.5 text-sm text-text">
                                <span>R2 端点覆盖（可选）</span>
                                <Input
                                  value={r2Draft.endpoint}
                                  onChange={event =>
                                    updateR2('endpoint', event.target.value)}
                                  placeholder="区域化桶可填写专用 S3 API 端点"
                                  autoComplete="url"
                                />
                              </label>
                              <label className="flex flex-col gap-1.5 text-sm text-text">
                                <span>桶内前缀（可选）</span>
                                <Input
                                  value={r2Draft.prefix}
                                  onChange={event =>
                                    updateR2('prefix', event.target.value)}
                                  placeholder="留空使用桶根目录"
                                  autoComplete="off"
                                />
                              </label>
                              <label className="flex flex-col gap-1.5 text-sm text-text">
                                <span>访问密钥 ID</span>
                                <Input
                                  value={r2Draft.accessKeyId}
                                  onChange={event =>
                                    updateR2('accessKeyId', event.target.value)}
                                  autoComplete="username"
                                />
                              </label>
                              <SecretField
                                label="秘密访问密钥"
                                value={r2Draft.secretAccessKey}
                                show={showR2Secret}
                                autoComplete="new-password"
                                onChange={value => updateR2('secretAccessKey', value)}
                                onToggle={() => setShowR2Secret(visible => !visible)}
                              />
                            </>
                          )
                        : null}

                      <Button
                        type="button"
                        onClick={() => void configure(option.value)}
                        disabled={saving || configuration.isLoading || syncing}
                      >
                        <CloudCheck />
                        {saving
                          ? '正在检查…'
                          : `检查并使用 ${providerLabel(option.value)}`}
                      </Button>
                    </div>
                  )
                : null}
            </div>
          )
        })}
      </SectionCard>

      <GroupCaption>同步策略</GroupCaption>
      <SectionCard>
        <SettingRow
          label="同步方向"
          description={
            mode === 'push-only'
              ? '只上传本机变化并覆盖远端对应内容；远端独有内容保留。待处理冲突可按你的选择反向应用。'
              : mode === 'pull-only'
                ? '只下载远端变化并覆盖本机对应内容；本机独有内容保留。待处理冲突可按你的选择反向应用。'
                : '本机和远端双向传递变化；同一内容冲突由你选择。待处理冲突可按你的选择反向应用。'
          }
          control={(
            <Select
              ariaLabel="同步方向"
              value={mode}
              options={SYNC_MODE_OPTIONS}
              disabled={savingMode || configuration.isLoading || syncing}
              onChange={(value) => {
                const option = SYNC_MODE_OPTIONS.find(
                  item => item.value === value,
                )
                if (option)
                  void saveMode(option.value)
              }}
            />
          )}
        />
        <SettingRow
          label="自动同步间隔"
          description="到期后比较本机与远端；无变化时不会传输数据。应用关闭期间错过的计划会在下次启动时补跑。"
          control={(
            <div className="flex w-full items-center justify-end gap-2">
              <NumberInput
                aria-label="自动同步间隔（分钟）"
                min={SYNC_INTERVAL_MINUTES.min}
                max={SYNC_INTERVAL_MINUTES.max}
                step={1}
                value={intervalMinutes}
                disabled={savingInterval || configuration.isLoading}
                onChange={(event) => {
                  const next = Number(event.currentTarget.value)
                  setIntervalDraft(next)
                  if (intervalSaveTimerRef.current !== null)
                    window.clearTimeout(intervalSaveTimerRef.current)
                  if (
                    Number.isInteger(next)
                    && next >= SYNC_INTERVAL_MINUTES.min
                    && next <= SYNC_INTERVAL_MINUTES.max
                  ) {
                    intervalSaveTimerRef.current = window.setTimeout(() => {
                      intervalSaveTimerRef.current = null
                      void saveInterval(next)
                    }, 500)
                  }
                }}
                onBlur={() => {
                  if (intervalSaveTimerRef.current === null)
                    return
                  window.clearTimeout(intervalSaveTimerRef.current)
                  intervalSaveTimerRef.current = null
                  if (intervalIsValid)
                    void saveInterval(intervalMinutes)
                }}
              />
              <span className="shrink-0 text-sm text-muted">分钟</span>
            </div>
          )}
        />
        <SettingRow
          label="在标题栏显示同步按钮"
          description="在主题按钮旁显示立即同步入口。"
          control={(
            <Switch
              checked={showTitlebarSyncButton}
              disabled={savingTitlebarSetting || appConfiguration.isLoading}
              label="在标题栏显示同步按钮"
              onChange={() => void toggleTitlebarSyncButton()}
            />
          )}
        />
      </SectionCard>

      {configuration.data?.schemaGate
        ? (
            <>
              <GroupCaption>远端版本升级</GroupCaption>
              <SectionCard>
                <div className="space-y-2 py-3 text-sm leading-[1.7]">
                  <div className="text-md text-text">
                    远端文库结构版本（v
                    {configuration.data.schemaGate.remoteSchemaVersion}
                    ）低于本机（v
                    {configuration.data.schemaGate.localSchemaVersion}
                    ），自动与手动同步已暂停。
                  </div>
                  <p className="text-muted">
                    覆盖升级会以本机当前文库重建远端清单，替换远端旧版本记录并清空本机共同基准与待处理冲突；其他设备需升级到相同版本后才能继续同步。建议先在所有旧设备完成同步，再执行覆盖升级。
                  </p>
                  <Button
                    type="button"
                    onClick={() => setRebuildConfirmOpen(true)}
                    disabled={rebuilding || Boolean(activeSync)}
                  >
                    <CloudUpload />
                    {rebuilding ? '正在覆盖升级…' : '用本机数据覆盖升级远端'}
                  </Button>
                </div>
              </SectionCard>
            </>
          )
        : null}

      <GroupCaption
        action={(
          <Button
            variant="ghost"
            type="button"
            size="sm"
            className="px-2"
            onClick={() => void runSync()}
            disabled={
              !target
              || !syncEnabled
              || syncing
              || Boolean(activeSync)
              || configuration.isLoading
            }
          >
            <RefreshCw
              className={cn(
                (syncing || Boolean(activeSync)) && 'animate-spin',
              )}
            />
            <span>
              {syncing || activeSync
                ? '同步中'
                : target && !syncEnabled
                  ? '同步已关闭'
                  : '立即同步'}
            </span>
          </Button>
        )}
      >
        最近同步
      </GroupCaption>
      <SectionCard>
        {activeSync
          ? (
              <div
                className="my-2 space-y-1 rounded-md bg-panel-soft p-3 text-xs text-muted"
                role="status"
                aria-live="polite"
              >
                <div className="flex items-center justify-between gap-3">
                  <span>
                    {syncPhaseLabel(activeSync.phase)}
                    ：
                    {activeSync.completed}
                    /
                    {activeSync.total}
                  </span>
                  <span>
                    ↑
                    {' '}
                    {formatBytes(activeSync.bytesUp)}
                    {' '}
                    · ↓
                    {' '}
                    {formatBytes(activeSync.bytesDown)}
                  </span>
                </div>
                {activeSync.total > 0
                  ? (
                      <progress
                        className="h-1.5 w-full"
                        value={Math.min(activeSync.completed, activeSync.total)}
                        max={activeSync.total}
                      />
                    )
                  : null}
                {activeSync.currentItem
                  ? (
                      <div className="truncate" title={activeSync.currentItem}>
                        {activeSync.currentItem}
                      </div>
                    )
                  : null}
              </div>
            )
          : null}
        {history.isLoading
          ? (
              <div className="py-3 text-sm text-faint">正在读取同步历史…</div>
            )
          : history.isError
            ? (
                <EmptyHint
                  text="读取同步历史失败。"
                  action={{
                    label: '重试',
                    onClick: () => void history.refetch(),
                  }}
                />
              )
            : history.data?.length
              ? (
                  <div>
                    {history.data.map(entry => (
                      <details key={entry.runId} className="group py-3">
                        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-4 gap-y-2">
                          <span className="min-w-36 text-sm text-text">
                            {new Date(entry.completedAt).toLocaleString()}
                          </span>
                          <span
                            className="min-w-0 flex-1 truncate text-sm text-text"
                            title={entry.targetLabel}
                          >
                            {providerLabel(entry.targetKind)}
                            {' '}
                            ·
                            {entry.targetLabel}
                          </span>
                          <span
                            className={cn(
                              'text-sm',
                              entry.status === 'failed'
                                ? 'text-danger-text'
                                : entry.status === 'conflicts'
                                  ? 'text-want-text'
                                  : 'text-green',
                            )}
                          >
                            {syncHistoryStatusLabel(entry.status)}
                          </span>
                          <span className="text-xs text-muted">
                            {syncModeLabel(entry.mode)}
                          </span>
                          <span className="text-xs whitespace-nowrap text-muted">
                            {entry.uploadedRecords
                              + entry.downloadedRecords
                              + entry.deletedRecords}
                            {' '}
                            条记录 ·
                            {' '}
                            {entry.uploadedFiles
                              + entry.downloadedFiles
                              + entry.deletedFiles}
                            {' '}
                            个文件
                          </span>
                          <span className="text-xs whitespace-nowrap text-muted">
                            ↑
                            {' '}
                            {formatBytes(entry.bytesUp)}
                            {' '}
                            · ↓
                            {' '}
                            {formatBytes(entry.bytesDown)}
                          </span>
                          <ChevronDown
                            aria-hidden="true"
                            className="size-4 shrink-0 text-muted transition-transform group-open:rotate-180"
                          />
                        </summary>
                        <div className="mt-2 space-y-2 rounded-md bg-panel-soft px-3 pt-2.5 pb-2 text-sm leading-[1.7] text-muted">
                          <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted">
                            <span>
                              记录：上传
                              {' '}
                              {entry.uploadedRecords}
                              {' '}
                              · 下载
                              {' '}
                              {entry.downloadedRecords}
                              {' '}
                              · 删除
                              {entry.deletedRecords}
                            </span>
                            <span>
                              文件：上传
                              {' '}
                              {entry.uploadedFiles}
                              {' '}
                              · 下载
                              {' '}
                              {entry.downloadedFiles}
                              {' '}
                              · 删除
                              {entry.deletedFiles}
                            </span>
                            <span>
                              冲突：
                              {entry.conflicts}
                            </span>
                          </div>
                          {entry.error
                            ? (
                                <div className="text-danger-text">{entry.error}</div>
                              )
                            : null}
                          {entry.items.length
                            ? (
                                <ul>
                                  {entry.items.map(item => (
                                    <li
                                      key={JSON.stringify([
                                        entry.runId,
                                        item.kind,
                                        item.action,
                                        item.label,
                                        item.bytes,
                                      ])}
                                      className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1"
                                    >
                                      <span className="w-24 shrink-0 text-muted">
                                        {syncHistoryActionLabel(item)}
                                      </span>
                                      <span className="min-w-0 flex-1 break-all text-text">
                                        {item.label}
                                      </span>
                                      {item.bytes
                                        ? (
                                            <span className="shrink-0 text-muted">
                                              {formatBytes(item.bytes)}
                                            </span>
                                          )
                                        : null}
                                    </li>
                                  ))}
                                </ul>
                              )
                            : entry.status === 'no-changes'
                              ? (
                                  <div className="text-muted">
                                    本机与远端没有可同步的变化。
                                  </div>
                                )
                              : null}
                        </div>
                      </details>
                    ))}
                  </div>
                )
              : (
                  <div className="py-3 text-sm text-faint">还没有同步记录。</div>
                )}
      </SectionCard>

      {configuration.data?.conflicts.length
        ? (
            <>
              <GroupCaption>
                待处理冲突（
                {configuration.data.conflicts.length}
                ）
              </GroupCaption>
              <SectionCard>
                {configuration.data.conflicts.map(conflict => (
                  <article key={conflict.id} className="space-y-2 py-3">
                    <div className="text-md text-text">
                      {conflict.table === 'annotation_card_layouts' && conflict.displayName
                        ? conflict.displayName
                        : conflict.field === '$content'
                          ? `${conflict.table === 'figure_assets'
                            ? '提取文件'
                            : '附件'} · ${conflict.displayName ?? conflict.primaryKey.map(String).join(' / ')} · 内容`
                          : `${conflict.table} · ${conflict.primaryKey.map(String).join(' / ')} · ${conflict.field === '$record'
                            ? '整条记录'
                            : conflict.field}`}
                    </div>
                    <div className="grid grid-cols-2 gap-2 rounded-md bg-panel-soft px-3 pt-2.5 pb-2 text-sm leading-[1.7] text-muted">
                      <div className="min-w-0 border-r border-hairline pr-3">
                        <div className="mb-1 text-muted">本机</div>
                        <pre className="max-h-28 overflow-auto break-all whitespace-pre-wrap text-text select-text">
                          {formatConflictValue(conflict.local)}
                        </pre>
                      </div>
                      <div className="min-w-0 pl-1">
                        <div className="mb-1 text-muted">远端</div>
                        <pre className="max-h-28 overflow-auto break-all whitespace-pre-wrap text-text select-text">
                          {formatConflictValue(conflict.remote)}
                        </pre>
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => void resolveConflict(conflict.id, 'local')}
                        disabled={resolvingConflict !== null || !syncEnabled}
                      >
                        <CloudDownload />
                        {resolvingConflict === conflict.id
                          ? '正在处理…'
                          : '保留本机'}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => void resolveConflict(conflict.id, 'remote')}
                        disabled={resolvingConflict !== null || !syncEnabled}
                      >
                        <CloudUpload />
                        采用远端
                      </Button>
                    </div>
                  </article>
                ))}
              </SectionCard>
            </>
          )
        : null}

      {rebuildConfirmOpen && configuration.data?.schemaGate
        ? (
            <ConfirmDialog
              title="用本机数据覆盖升级远端？"
              confirmText="覆盖升级"
              busy={rebuilding}
              onConfirm={() => void rebuildRemote()}
              onCancel={() => setRebuildConfirmOpen(false)}
            >
              <div className="mt-2 space-y-2 text-sm leading-[1.7] text-muted">
                <p>
                  将以本机当前文库全量重建远端清单（v
                  {configuration.data.schemaGate.localSchemaVersion}
                  ），替换远端旧版本记录，并清空本机共同基准与待处理冲突；其他设备升级到相同版本前将无法继续同步。
                </p>
                <p>建议先在所有旧设备完成同步后再执行；此操作不可撤销。</p>
              </div>
            </ConfirmDialog>
          )
        : null}
    </div>
  )
}

interface SecretFieldProps {
  label: string
  value: string
  show: boolean
  autoComplete: string
  onChange: (value: string) => void
  onToggle: () => void
}

function SecretField({
  label,
  value,
  show,
  autoComplete,
  onChange,
  onToggle,
}: SecretFieldProps) {
  const inputId = useId()
  return (
    <div className="flex flex-col gap-1.5 text-sm text-text">
      <label htmlFor={inputId}>{label}</label>
      <div className="relative">
        <Input
          id={inputId}
          className="pr-10"
          type={show ? 'text' : 'password'}
          value={value}
          onChange={event => onChange(event.target.value)}
          autoComplete={autoComplete}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="absolute top-1/2 right-1 -translate-y-1/2"
          aria-label={show ? '隐藏凭据' : '显示凭据'}
          aria-pressed={show}
          onClick={onToggle}
        >
          {show
            ? <EyeOff aria-hidden="true" />
            : <Eye aria-hidden="true" />}
        </Button>
      </div>
    </div>
  )
}

function providerLabel(provider: SyncTargetKind): string {
  return (
    SYNC_TARGET_OPTIONS.find(option => option.value === provider)?.label
    ?? provider
  )
}

function syncModeLabel(mode: SyncMode): string {
  return (
    SYNC_MODE_OPTIONS.find(option => option.value === mode)?.label ?? mode
  )
}

function syncHistoryStatusLabel(status: SyncHistoryEntry['status']): string {
  switch (status) {
    case 'completed':
      return '同步完成'
    case 'no-changes':
      return '无变化'
    case 'conflicts':
      return '等待处理冲突'
    case 'failed':
      return '同步失败'
  }
}

function syncHistoryActionLabel(item: SyncHistoryItem): string {
  if (item.action === 'conflict')
    return '待处理冲突'
  if (item.action === 'upload-delete') {
    return item.kind === 'record'
      ? '推送记录删除'
      : '推送文件删除'
  }
  if (item.action === 'download-delete') {
    return item.kind === 'record'
      ? '拉取记录删除'
      : '拉取文件删除'
  }
  if (item.action === 'upload') {
    return item.kind === 'record'
      ? '上传记录'
      : '上传文件'
  }
  return item.kind === 'record'
    ? '下载记录'
    : '下载文件'
}

function formatConflictValue(value: {
  exists: boolean
  value?: unknown
}): string {
  if (!value.exists)
    return '（已删除或不存在）'
  if (
    value.value
    && typeof value.value === 'object'
    && 'hash' in value.value
    && 'size' in value.value
  ) {
    const reference = value.value
    if (
      typeof reference.hash === 'string'
      && typeof reference.size === 'number'
    ) {
      return `${reference.hash} · ${formatBytes(reference.size)}`
    }
  }
  const text = JSON.stringify(value.value, null, 2) ?? 'null'
  return text.length > 2000
    ? `${text.slice(0, 2000)}…`
    : text
}

function syncPhaseLabel(phase: SyncProgress['phase']): string {
  switch (phase) {
    case 'reading':
      return '读取两侧状态'
    case 'merging':
      return '比较并合并变化'
    case 'applying':
      return '应用本机变化'
    case 'preparingFiles':
      return '检查附件变化'
    case 'transferringRecords':
      return '传输记录'
    case 'transferringFiles':
      return '传输附件'
    case 'publishing':
      return '提交远端清单'
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024)
    return `${bytes} B`
  if (bytes < 1024 * 1024)
    return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
