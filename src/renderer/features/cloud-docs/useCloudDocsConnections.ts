import { cloudDocsQueryKeys } from '@renderer/features/cloud-docs/queryKeys'
import { CLOUD_DOCS_NAV } from '@renderer/lib/sidebarNav'
import { CLOUD_DOCS_PROVIDER } from '@shared/cloudDocs/provider'
import { useQuery } from '@tanstack/react-query'

/**
 * @description 读取云文档连接状态和已连接的服务入口。
 * @returns 连接状态未确认时为 undefined，入口按侧栏顺序返回。
 */
export function useCloudDocsConnections() {
  const feishu = useQuery({
    queryKey: cloudDocsQueryKeys.feishu.status,
    queryFn: () => window.api.feishuStatus(),
    select: connection => connection !== null,
  })
  const tencent = useQuery({
    queryKey: cloudDocsQueryKeys.tencent.status,
    queryFn: () => window.api.tencentDocsStatus(),
    select: status => status.connected,
  })
  const google = useQuery({
    queryKey: cloudDocsQueryKeys.google.status,
    queryFn: () => window.api.googleDocsStatus(),
    select: status => status.connection !== null,
  })
  const connections = {
    [CLOUD_DOCS_PROVIDER.feishu]: feishu.data,
    [CLOUD_DOCS_PROVIDER.tencent]: tencent.data,
    [CLOUD_DOCS_PROVIDER.google]: google.data,
  }
  const connectedProviders = CLOUD_DOCS_NAV.filter(({ id }) => connections[id] === true)

  return { connections, connectedProviders }
}
