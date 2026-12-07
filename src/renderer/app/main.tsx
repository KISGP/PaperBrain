import type { ZoteroConnectorBindFailure } from '@shared/zotero'
import App from '@renderer/app/components/App'
import AppToaster from '@renderer/app/components/AppToaster'
import { installAppContextMenu } from '@renderer/lib/appContextMenu'
import { initUiTypography } from '@renderer/lib/fonts'
import { emit, listen } from '@renderer/lib/ipc'
import { initLogger } from '@renderer/lib/logger'
import { initUiMotion } from '@renderer/lib/motion'
import { initUiTheme } from '@renderer/lib/theme'
import { themedToastOptions } from '@renderer/lib/toast'
import { ZOTERO_CONNECTOR_BIND_FAILURE_EVENT, ZOTERO_CONNECTOR_READY_EVENT } from '@shared/zotero'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import toast from 'react-hot-toast'
import '@renderer/styles/index.css'

void initUiTypography()
void initUiTheme()
initUiMotion()

initLogger('main-ui')

installAppContextMenu()

function connectorFailureReason({ code, isWindows }: ZoteroConnectorBindFailure): string {
  switch (code) {
    case 'EADDRINUSE':
      return isWindows
        ? '端口不可用，可能被其他应用占用，或由 Windows／WSL 预留'
        : '端口不可用，可能被其他应用占用'
    case 'EACCES':
    case 'EPERM':
      return '系统拒绝监听'
    case 'EADDRNOTAVAIL':
      return '本地地址不可用'
    default:
      if (code)
        return `无法监听本地端口（${code}）`
      return '无法监听本地端口'
  }
}

listen(ZOTERO_CONNECTOR_BIND_FAILURE_EVENT, ({ payload }) => {
  const id = ZOTERO_CONNECTOR_BIND_FAILURE_EVENT
  if (!payload) {
    toast.dismiss(id)
    return
  }
  const { address, port, retry } = payload
  const retryMessage = retry.state === 'scheduled'
    ? `将在 ${retry.delayMs / 1000} 秒后重试，最多 ${retry.limit} 次`
    : retry.state === 'exhausted'
      ? '已停止自动重试'
      : '不会自动重试'
  toast.error(
    `Zotero Connector 无法监听 ${address}:${port}：${connectorFailureReason(payload)}。${retryMessage}。`,
    { id, duration: 8000 },
  )
})
emit(ZOTERO_CONNECTOR_READY_EVENT)

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { refetchOnWindowFocus: false, staleTime: 30_000, retry: 0 },
  },
})

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={queryClient}>
    <App />
    <AppToaster
      position="top-center"
      gutter={8}
      containerStyle={{ top: '3.75rem' }}
      toastOptions={{ duration: 2600, ...themedToastOptions }}
    />
  </QueryClientProvider>,
)
