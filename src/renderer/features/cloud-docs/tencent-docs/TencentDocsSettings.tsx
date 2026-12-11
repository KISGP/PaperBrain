import { Button } from '@renderer/components/ui/Button'
import CloudDocsAccountCard, { type CloudDocsAccountState } from '@renderer/features/cloud-docs/CloudDocsAccountCard'
import { cloudDocsQueryKeys } from '@renderer/features/cloud-docs/queryKeys'
import { type SvgIconSource } from '@renderer/lib/svgIcon'
import { isCancelledError, unwrapAuthorization } from '@shared/cancelledError'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, ExternalLink, LogOut, RefreshCw, X } from 'lucide-react'
import { type ReactNode } from 'react'

export default function TencentDocsSettings({ icon }: { icon: SvgIconSource }) {
  const client = useQueryClient()
  const status = useQuery({
    queryKey: cloudDocsQueryKeys.tencent.status,
    queryFn: () => window.api.tencentDocsStatus(),
    retry: false,
  })
  const mcpAction = useMutation({
    mutationFn: async (intent: 'authorize' | 'finish' | 'disconnect') => {
      if (intent === 'authorize')
        return window.api.tencentDocsAuthorize()
      if (intent === 'finish')
        return unwrapAuthorization(await window.api.tencentDocsFinishAuthorization())
      return window.api.tencentDocsDisconnect()
    },
    onSuccess: (_, intent) => {
      if (intent === 'disconnect' || intent === 'finish') {
        client.removeQueries({
          queryKey: cloudDocsQueryKeys.tencent.documents,
        })
        client.removeQueries({
          queryKey: cloudDocsQueryKeys.tencent.smartDocuments,
        })
      }
    },
    onSettled: () => client.invalidateQueries({ queryKey: cloudDocsQueryKeys.tencent.status }),
  })

  let accountState: CloudDocsAccountState = 'disconnected'
  let description: ReactNode
  let actions: ReactNode

  if (status.isPending) {
    accountState = 'loading'
  }
  else if (status.isError) {
    accountState = 'error'
    description = <span role="alert">{status.error.message}</span>
    actions = (
      <Button variant="ghost" size="sm" disabled={status.isFetching} onClick={() => void status.refetch()}>
        <RefreshCw aria-hidden="true" />
        重试
      </Button>
    )
  }
  else if (status.data.connected) {
    accountState = 'connected'
    description = '可浏览文档、创建智能文档、追加正文和上传 Markdown 附件。'
    actions = (
      <Button variant="ghost" size="sm" disabled={mcpAction.isPending} onClick={() => mcpAction.mutate('disconnect')}>
        <LogOut aria-hidden="true" />
        断开连接
      </Button>
    )
  }
  else if (status.data.authorizing) {
    accountState = 'waiting'
    description = '在浏览器中完成授权后，点击「我已授权」。'
    actions = (
      <>
        <Button variant="ghost" size="sm" disabled={mcpAction.isPending} onClick={() => mcpAction.mutate('disconnect')}>
          <X />
          取消授权
        </Button>
        <Button variant="ghost" size="sm" disabled={mcpAction.isPending} onClick={() => mcpAction.mutate('authorize')}>
          <ExternalLink aria-hidden="true" />
          重新打开授权
        </Button>
        <Button size="sm" disabled={mcpAction.isPending} onClick={() => mcpAction.mutate('finish')}>
          <Check />
          我已授权
        </Button>
      </>
    )
  }
  else {
    description = '使用微信或 QQ 登录并授权 PaperBrain 访问腾讯文档。'
    actions = (
      <Button size="sm" disabled={mcpAction.isPending} onClick={() => mcpAction.mutate('authorize')}>
        <ExternalLink aria-hidden="true" />
        连接腾讯文档
      </Button>
    )
  }

  return (
    <CloudDocsAccountCard provider="腾讯文档" icon={icon} title="腾讯文档账号" state={accountState} description={description} actions={actions}>
      {mcpAction.isPending
        ? <p role="status" className="border-t border-hairline bg-panel-soft px-4 py-2.5 text-sm text-muted">正在处理腾讯文档连接…</p>
        : mcpAction.isError && !isCancelledError(mcpAction.error)
          ? <p role="alert" className="border-t border-hairline bg-panel-soft px-4 py-2.5 text-sm text-danger-text">{mcpAction.error.message}</p>
          : null}
    </CloudDocsAccountCard>
  )
}
