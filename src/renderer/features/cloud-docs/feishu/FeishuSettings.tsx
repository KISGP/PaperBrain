import type { CloudDocsAccountState } from '@renderer/features/cloud-docs/CloudDocsAccountCard'
import type { ReactNode } from 'react'
import { Button } from '@renderer/components/ui/Button'
import { ModalPresence } from '@renderer/components/ui/ModalShell'
import ConfirmDialog from '@renderer/components/widget/ConfirmDialog'
import CloudDocsAccountCard from '@renderer/features/cloud-docs/CloudDocsAccountCard'
import { cloudDocsQueryKeys } from '@renderer/features/cloud-docs/queryKeys'
import { cn } from '@renderer/lib/cn'
import { isCancelledError, unwrapAuthorization } from '@shared/cancelledError'
import { FEISHU_REDIRECT_URI } from '@shared/cloudDocs/feishu'
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Copy, Eraser, ExternalLink, LoaderCircle, LogOut, PlugZap, RefreshCw, RotateCcw, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { renderSVG } from 'uqr'

function showErrorToast(error: unknown, fallback: string) {
  toast.error(error instanceof Error && error.message
    ? error.message
    : fallback)
}

function AuthorizationProgress({ step }: { step: 1 | 2 }) {
  return (
    <ol
      aria-label="连接进度"
      className={cn(
        'grid min-h-20 w-full max-w-53 flex-1 grid-cols-1 grid-rows-[1fr_auto_1fr_auto_1fr] before:col-start-1 before:row-start-2 before:row-end-5 before:my-3.5 before:ml-2.5 before:w-px before:-translate-x-1/2',
        step === 2
          ? 'before:bg-accent-line'
          : 'before:bg-chipborder',
      )}
    >
      {['绑定应用', '授权账号'].map((label, index) => {
        const number = index + 1
        const current = number === step
        const complete = number < step
        return (
          <li key={label} aria-current={current ? 'step' : undefined} className="relative col-start-1 flex min-h-7 items-center gap-1.75 first:row-start-2 last:row-start-4">
            <span
              aria-hidden="true"
              className={cn(
                'grid size-5 shrink-0 place-items-center rounded-full border bg-panel-soft text-2xs',
                current || complete
                  ? 'border-accent-line text-accent'
                  : 'border-chipborder text-muted',
                current && 'bg-blue-soft',
              )}
            >
              {complete
                ? <Check aria-hidden="true" size={11} />
                : number}
            </span>
            <span
              className={cn(
                'min-w-0 flex-1 rounded-md px-2 py-1.5 text-sm leading-4',
                current
                  ? 'bg-blue-soft font-medium text-accent'
                  : 'text-muted',
              )}
            >
              {complete
                ? <span className="sr-only">已完成：</span>
                : null}
              {label}
            </span>
          </li>
        )
      })}
    </ol>
  )
}

export default function FeishuSettings({ icon }: { icon: string }) {
  const client = useQueryClient()
  const status = useQuery({
    queryKey: cloudDocsQueryKeys.feishu.status,
    queryFn: async () => {
      try {
        return await window.api.feishuStatus()
      }
      catch (error) {
        showErrorToast(error, '无法读取飞书连接状态。')
        throw error
      }
    },
    retry: false,
  })
  const [resetIntent, setResetIntent] = useState<'application' | 'connection' | null>(null)
  const connecting = useIsMutating({ mutationKey: cloudDocsQueryKeys.feishu.connect }) > 0
  const registrationErrorShownRef = useRef(false)
  const registration = useQuery({
    queryKey: cloudDocsQueryKeys.feishu.registration,
    queryFn: async () => {
      try {
        const progress = await window.api.feishuRegistrationStatus()
        registrationErrorShownRef.current = false
        return progress
      }
      catch (error) {
        if (!registrationErrorShownRef.current) {
          registrationErrorShownRef.current = true
          showErrorToast(error, '无法读取飞书授权进度。')
        }
        throw error
      }
    },
    enabled: status.isSuccess && !status.data,
    refetchInterval: connecting ? 800 : false,
    retry: false,
  })
  const connect = useMutation({
    mutationKey: cloudDocsQueryKeys.feishu.connect,
    mutationFn: async (mode: 'register' | 'browser') => unwrapAuthorization(await window.api.feishuRegister(mode === 'browser')),
    onMutate: () => {
      registrationErrorShownRef.current = false
    },
    onSuccess: async (connection) => {
      await client.cancelQueries({ queryKey: cloudDocsQueryKeys.feishu.status })
      client.setQueryData(cloudDocsQueryKeys.feishu.status, connection)
    },
    onError: (error) => {
      if (isCancelledError(error)) {
        toast('已取消飞书连接。')
        return
      }
      showErrorToast(error, '无法连接飞书。')
    },
    onSettled: () => void client.invalidateQueries({ queryKey: cloudDocsQueryKeys.feishu.registration }),
  })
  const openRegistration = useMutation({
    mutationFn: () => window.api.feishuOpenRegistration(),
    onError: error => showErrorToast(error, '无法打开飞书授权页。'),
  })
  const cancel = useMutation({
    mutationFn: () => window.api.feishuCancelConnect(),
    onError: error => showErrorToast(error, '无法取消飞书连接。'),
  })
  const disconnect = useMutation({
    mutationFn: (forgetApplication: boolean) => window.api.feishuDisconnect(forgetApplication),
    onSuccess: async (hasApplication) => {
      await client.cancelQueries({ queryKey: cloudDocsQueryKeys.feishu.status })
      client.setQueryData(cloudDocsQueryKeys.feishu.status, null)
      client.removeQueries({
        queryKey: cloudDocsQueryKeys.feishu.data,
      })
      client.setQueryData(cloudDocsQueryKeys.feishu.registration, { hasApplication })
      setResetIntent(null)
      connect.reset()
      cancel.reset()
      openRegistration.reset()
    },
    onError: (error, forgetApplication) => {
      const fallback = forgetApplication && resetIntent === 'application'
        ? '无法清除应用绑定。'
        : forgetApplication
          ? '无法重置飞书连接。'
          : '无法退出飞书账号。'
      showErrorToast(error, fallback)
    },
  })
  const progress = registration.data
  const registering = connecting && connect.variables === 'register'
  const registrationUrl = registering ? progress?.url : undefined
  const authorizationStep = progress?.step === 'authorize' || (!progress?.step && progress?.hasApplication)
    ? 2
    : 1
  const qrImage = useMemo(() => {
    if (!registrationUrl)
      return null
    try {
      return `data:image/svg+xml,${encodeURIComponent(renderSVG(registrationUrl, { border: 4 }))}`
    }
    catch {
      return null
    }
  }, [registrationUrl])
  useEffect(() => {
    if (registrationUrl && !qrImage)
      toast.error('无法生成飞书授权二维码。', { id: 'feishu-qr-render-error' })
  }, [registrationUrl, qrImage])

  const disconnected = status.isSuccess && !status.data && !connecting
  const showReset = disconnected && Boolean(progress?.hasApplication)
  const showBrowserFallback = showReset && connect.error !== null && !isCancelledError(connect.error)
  const connectLabel = progress?.hasApplication === false
    ? '绑定飞书应用'
    : progress?.hasApplication
      ? '授权飞书账号'
      : '连接飞书账号'

  function openResetDialog(intent: 'application' | 'connection') {
    disconnect.reset()
    setResetIntent(intent)
  }

  /**
   * @description 复制文本到剪贴板并以 toast 反馈结果。
   */
  function copyText(text: string, message: string) {
    if (!navigator.clipboard) {
      toast.error('当前环境不支持复制')
      return
    }
    void navigator.clipboard.writeText(text).then(
      () => toast.success(message),
      () => toast.error('复制失败'),
    )
  }

  let accountState: CloudDocsAccountState = 'disconnected'
  let accountTitle = '飞书账号'
  let description: ReactNode
  let actions: ReactNode

  if (status.isPending) {
    accountState = 'loading'
  }
  else if (status.isError) {
    accountState = 'error'
    actions = (
      <>
        <Button variant="ghost" size="sm" disabled={status.isFetching || disconnect.isPending} onClick={() => openResetDialog('connection')}>
          <RotateCcw />
          重置飞书连接
        </Button>
        <Button variant="ghost" size="sm" disabled={status.isFetching || disconnect.isPending} onClick={() => void status.refetch()}>
          <RefreshCw aria-hidden="true" />
          重试
        </Button>
      </>
    )
  }
  else if (status.data) {
    accountState = 'connected'
    accountTitle = status.data.name
    description = '飞书账号'
    actions = (
      <Button variant="ghost" size="sm" disabled={disconnect.isPending} onClick={() => disconnect.mutate(false)}>
        <LogOut aria-hidden="true" />
        断开连接
      </Button>
    )
  }
  else if (connecting) {
    accountState = 'waiting'
    if (!registering) {
      description = '请在浏览器中登录飞书并确认授权。'
      actions = (
        <Button variant="ghost" size="sm" disabled={cancel.isPending} onClick={() => cancel.mutate()}>
          <X />
          {cancel.isPending ? '正在取消…' : '取消授权'}
        </Button>
      )
    }
  }
  else {
    description = '授权后可浏览和编辑云空间文档，并查看知识库。'
    actions = (
      <>
        {showReset
          ? (
              <Button variant="ghost" size="sm" disabled={disconnect.isPending} onClick={() => openResetDialog('application')}>
                <Eraser />
                清除应用绑定
              </Button>
            )
          : null}
        <Button
          size="sm"
          disabled={registration.isPending || disconnect.isPending}
          onClick={() => {
            cancel.reset()
            disconnect.reset()
            openRegistration.reset()
            connect.mutate('register')
          }}
        >
          <PlugZap />
          {connectLabel}
        </Button>
      </>
    )
  }

  return (
    <>
      <CloudDocsAccountCard
        provider="飞书云文档"
        icon={icon}
        title={accountTitle}
        state={accountState}
        description={description}
        actions={actions}
      >
        {accountState === 'waiting' && registering
          ? (
              <div className="border-t border-hairline bg-panel-soft px-4">
                <div className="grid grid-cols-[minmax(0,1fr)_11.875rem] items-start gap-8 py-4.5 @max-[27rem]:grid-cols-1 @max-[27rem]:gap-3.5">
                  <div className="flex min-w-0 flex-col self-stretch">
                    <h2 className="text-xl leading-tight font-semibold text-text">
                      {authorizationStep === 2
                        ? '在飞书中确认授权'
                        : '用手机飞书扫码'}
                    </h2>
                    <p className="mt-1.5 text-base leading-5 text-muted">
                      {authorizationStep === 2
                        ? '确认后，PaperBrain 会自动完成飞书账号授权。'
                        : '扫码后，按飞书提示选择或创建应用。'}
                    </p>
                    <AuthorizationProgress step={authorizationStep} />
                    {progress?.userCode
                      ? (
                          <div className="flex items-center gap-1.5 text-xs text-muted">
                            确认码
                            {' '}
                            <code className="rounded bg-chipbg px-1.5 py-0.5 text-text select-all">{progress.userCode}</code>
                            <Button
                              variant="ghost"
                              size="icon-xs"
                              aria-label="复制确认码"
                              onClick={() => copyText(progress.userCode ?? '', '已复制确认码')}
                            >
                              <Copy aria-hidden="true" />
                            </Button>
                          </div>
                        )
                      : null}
                  </div>
                  <div className="grid aspect-square w-43.5 max-w-full place-items-center justify-self-center">
                    {qrImage
                      ? (
                          <div className="size-full rounded-md bg-white p-1.75 shadow-pb">
                            <img className="size-full object-contain" src={qrImage} alt="飞书授权二维码" />
                          </div>
                        )
                      : registrationUrl
                        ? <p className="px-3 text-center text-sm text-muted">请在浏览器中打开授权页。</p>
                        : (
                            <div role="status" className="flex flex-col items-center gap-2 text-center text-sm text-muted">
                              <LoaderCircle aria-hidden="true" className="animate-spin" size={20} />
                              正在生成二维码…
                            </div>
                          )}
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-hairline py-2.25">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-auto px-0 py-1 text-left whitespace-normal"
                    disabled={!registrationUrl || openRegistration.isPending}
                    onClick={() => openRegistration.mutate()}
                  >
                    在浏览器打开
                    <ExternalLink aria-hidden="true" className="ml-0.5 size-3.5" />
                  </Button>
                  <Button variant="ghost" size="sm" className="ml-auto" disabled={cancel.isPending} onClick={() => cancel.mutate()}>
                    <X />
                    {cancel.isPending ? '正在取消…' : '取消连接'}
                  </Button>
                </div>
              </div>
            )
          : null}
        {showBrowserFallback
          ? (
              <div className="mx-4 mb-3 flex flex-wrap items-center justify-between gap-3 rounded-md bg-panel-soft px-3 py-2.5">
                <div className="min-w-0 flex-1 text-xs leading-5 text-muted">
                  <p>请在飞书开发者后台登记回调地址。</p>
                  <div className="flex items-center gap-1.5">
                    <code className="min-w-0 break-all text-text">{FEISHU_REDIRECT_URI}</code>
                    <Button variant="ghost" size="icon-xs" aria-label="复制回调地址" onClick={() => copyText(FEISHU_REDIRECT_URI, '已复制回调地址')}>
                      <Copy aria-hidden="true" />
                    </Button>
                  </div>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={disconnect.isPending}
                  onClick={() => {
                    cancel.reset()
                    openRegistration.reset()
                    connect.mutate('browser')
                  }}
                >
                  <ExternalLink />
                  改用浏览器授权
                </Button>
              </div>
            )
          : null}
      </CloudDocsAccountCard>

      <ModalPresence>
        {resetIntent
          ? (
              <ConfirmDialog
                title={
                  resetIntent === 'application'
                    ? '清除应用绑定'
                    : '重置飞书连接'
                }
                confirmText={
                  resetIntent === 'application'
                    ? '清除绑定'
                    : '重置连接'
                }
                busy={disconnect.isPending}
                onCancel={() => {
                  if (!disconnect.isPending)
                    setResetIntent(null)
                }}
                onConfirm={() => disconnect.mutate(true)}
              >
                <p className="mt-3 text-sm text-muted">
                  {resetIntent === 'application'
                    ? '这会清除本机保存的飞书应用绑定。下次连接时需要重新绑定应用。'
                    : '这会清除本机保存的飞书账号授权和应用绑定。下次连接时需要重新绑定应用并重新授权账号。'}
                </p>
              </ConfirmDialog>
            )
          : null}
      </ModalPresence>
    </>
  )
}
