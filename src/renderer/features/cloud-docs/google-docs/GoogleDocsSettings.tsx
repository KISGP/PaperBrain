import { Button } from '@renderer/components/ui/Button'
import { Input } from '@renderer/components/ui/Input'
import CloudDocsAccountCard, { type CloudDocsAccountState } from '@renderer/features/cloud-docs/CloudDocsAccountCard'
import { cloudDocsQueryKeys } from '@renderer/features/cloud-docs/queryKeys'
import { cn } from '@renderer/lib/cn'
import { type SvgIconSource } from '@renderer/lib/svgIcon'
import { GoogleDocsSettings as skin } from '@renderer/themes/parts/cloudDocs'
import { isCancelledError, unwrapAuthorization } from '@shared/cancelledError'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Eraser, ExternalLink, KeyRound, LogOut, RefreshCw, Save, Settings, X } from 'lucide-react'
import { type ReactNode, useId, useRef, useState } from 'react'
import toast from 'react-hot-toast'

export default function GoogleDocsSettings({ icon }: { icon: SvgIconSource }) {
  const client = useQueryClient()
  const configId = useId()
  const configButtonRef = useRef<HTMLButtonElement>(null)
  const [configOpen, setConfigOpen] = useState(false)
  const [clientIdDraft, setClientIdDraft] = useState<string>()
  const [clientSecretDraft, setClientSecretDraft] = useState<string>()
  const status = useQuery({
    queryKey: cloudDocsQueryKeys.google.status,
    queryFn: () => window.api.googleDocsStatus(),
    retry: false,
  })
  const clientId = clientIdDraft ?? status.data?.clientId ?? ''
  const clientIdChanged = clientId.trim() !== (status.data?.clientId ?? '')
  const hasClientSecret = !clientIdChanged && status.data?.hasClientSecret
  const clientSecretChange = clientSecretDraft === ''
    ? ''
    : clientSecretDraft?.trim() || undefined
  const settingsChanged = clientIdChanged || clientSecretChange !== undefined
  const saveClient = useMutation({
    mutationFn: () => window.api.googleDocsSetClientId(clientId.trim(), clientSecretChange),
    onSuccess: async (nextStatus) => {
      await client.cancelQueries({ queryKey: cloudDocsQueryKeys.google.status })
      setConfigOpen(false)
      setClientIdDraft(undefined)
      setClientSecretDraft(undefined)
      client.setQueryData(cloudDocsQueryKeys.google.status, nextStatus)
      toast.success('已保存 Google OAuth 配置。')
    },
    onError: error => toast.error(error instanceof Error
      ? error.message
      : '无法保存 Google OAuth 配置。'),
  })
  const connect = useMutation({
    mutationFn: async () => unwrapAuthorization(await window.api.googleDocsConnect()),
    onSuccess: async (connection) => {
      await client.cancelQueries({ queryKey: cloudDocsQueryKeys.google.status })
      client.setQueryData(cloudDocsQueryKeys.google.status, (previous) => {
        if (!previous)
          return previous
        return { ...previous, connection }
      })
      void client.invalidateQueries({
        queryKey: cloudDocsQueryKeys.google.documents,
      })
    },
    onError: (error) => {
      if (!isCancelledError(error)) {
        toast.error(error instanceof Error
          ? error.message
          : '无法连接 Google 账号。')
      }
    },
  })
  const cancel = useMutation({
    mutationFn: () => window.api.googleDocsCancel(),
    onError: error => toast.error(error instanceof Error
      ? error.message
      : '无法取消 Google 授权。'),
  })
  const disconnect = useMutation({
    mutationFn: () => window.api.googleDocsDisconnect(),
    onSuccess: async ({ revoked }) => {
      await client.cancelQueries({ queryKey: cloudDocsQueryKeys.google.status })
      client.setQueryData(cloudDocsQueryKeys.google.status, previous => previous
        ? { ...previous, connection: null }
        : previous)
      client.removeQueries({
        queryKey: cloudDocsQueryKeys.google.documents,
      })
      toast(revoked
        ? '已断开 Google 连接。'
        : '本机连接已清除；请在 Google 账号设置中确认撤销授权。')
    },
    onError: error => toast.error(error instanceof Error
      ? error.message
      : '无法断开 Google 连接。'),
  })
  const connection = status.data?.connection
  const configured = status.data?.configured === true
  const busy = saveClient.isPending || connect.isPending || cancel.isPending || disconnect.isPending

  function closeConfig() {
    setClientIdDraft(undefined)
    setClientSecretDraft(undefined)
    saveClient.reset()
    setConfigOpen(false)
    configButtonRef.current?.focus()
  }

  let accountState: CloudDocsAccountState = 'disconnected'
  let accountTitle = 'Google 账号'
  let description: ReactNode
  let actions: ReactNode

  if (status.isPending) {
    accountState = 'loading'
  }
  else if (status.isError) {
    accountState = 'error'
    actions = (
      <>
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => disconnect.mutate()}>
          <Eraser />
          清除本机连接
        </Button>
        <Button variant="ghost" size="sm" disabled={status.isFetching || busy} onClick={() => void status.refetch()}>
          <RefreshCw />
          重试
        </Button>
      </>
    )
  }
  else if (connection) {
    accountState = 'connected'
    accountTitle = connection.name
    description = connection.email
    actions = (
      <Button variant="ghost" size="sm" disabled={busy} onClick={() => disconnect.mutate()}>
        <LogOut />
        断开连接
      </Button>
    )
  }
  else if (connect.isPending) {
    accountState = 'waiting'
    description = '请在浏览器中登录 Google 并确认授权。'
    actions = (
      <Button variant="ghost" size="sm" disabled={cancel.isPending} onClick={() => cancel.mutate()}>
        <X />
        {cancel.isPending ? '正在取消…' : '取消授权'}
      </Button>
    )
  }
  else {
    description = configured
      ? '授权后可浏览 Google Docs。'
      : '先配置 Google 桌面应用的 OAuth 凭证，再连接账号。'
    actions = (
      <>
        <Button
          ref={configButtonRef}
          type="button"
          variant={configured || configOpen
            ? 'ghost'
            : 'default'}
          size="sm"
          aria-controls={configOpen ? configId : undefined}
          aria-expanded={configOpen}
          disabled={busy}
          onClick={() => configOpen
            ? closeConfig()
            : setConfigOpen(true)}
        >
          <Settings />
          {configOpen ? '取消配置' : '配置 Google OAuth'}
        </Button>
        {configured && !configOpen
          ? (
              <Button size="sm" disabled={settingsChanged || busy} onClick={() => connect.mutate()}>
                <ExternalLink />
                连接 Google
              </Button>
            )
          : null}
      </>
    )
  }

  return (
    <CloudDocsAccountCard provider="Google Docs" icon={icon} title={accountTitle} state={accountState} description={description} actions={actions}>
      {accountState === 'disconnected' && configOpen
        ? (
            <form
              id={configId}
              aria-label="Google OAuth 配置"
              className={skin.form}
              onSubmit={(event) => {
                event.preventDefault()
                if (!busy && settingsChanged)
                  saveClient.mutate()
              }}
            >
              <div className={skin.container}>
                <label className={cn('block', skin.label)} htmlFor="google-docs-client-id">Google OAuth Client ID</label>
                <Input
                  id="google-docs-client-id"
                  autoComplete="off"
                  spellCheck={false}
                  value={clientId}
                  disabled={busy}
                  onChange={(event) => {
                    setClientIdDraft(event.target.value)
                    if (!event.target.value.trim())
                      setClientSecretDraft(undefined)
                  }}
                  placeholder="粘贴 Google Cloud 中的桌面应用 Client ID"
                />
              </div>
              <div className={skin.container}>
                <div className={cn('flex flex-wrap items-center justify-between', skin.container2)}>
                  <label className={skin.label} htmlFor="google-docs-client-secret">Google OAuth Client Secret</label>
                  {hasClientSecret && clientSecretDraft !== ''
                    ? (
                        <Button type="button" variant="ghost" size="xs" disabled={busy} onClick={() => setClientSecretDraft('')}>
                          <KeyRound />
                          清除密钥
                        </Button>
                      )
                    : null}
                </div>
                <Input
                  id="google-docs-client-secret"
                  type="password"
                  autoComplete="new-password"
                  spellCheck={false}
                  value={clientSecretDraft ?? ''}
                  disabled={busy || !clientId.trim()}
                  onChange={event => setClientSecretDraft(event.target.value || undefined)}
                  placeholder={clientSecretDraft === ''
                    ? '密钥将在保存后清除'
                    : hasClientSecret
                      ? '已保存，输入新密钥可替换'
                      : '粘贴同一个桌面应用的 Client Secret'}
                />
                <p className={skin.secondary}>密钥加密保存在本机。</p>
              </div>
              <div className={cn('flex flex-wrap justify-end', skin.container2)}>
                <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={closeConfig}>取消</Button>
                <Button type="submit" size="sm" disabled={busy || !settingsChanged}>
                  <Save />
                  {saveClient.isPending ? '保存中…' : '保存配置'}
                </Button>
              </div>
            </form>
          )
        : null}
    </CloudDocsAccountCard>
  )
}
