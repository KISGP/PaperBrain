import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { Toaster } from 'react-hot-toast'
import { installAppContextMenu } from '@/lib/appContextMenu'
import { initUiTypography } from '@/lib/fonts'
import { initLogger } from '@/lib/logger'
import { initUiMotion } from '@/lib/motion'
import { initUiTheme } from '@/lib/theme'
import { themedToastOptions } from '@/lib/toast'
import App from './components/App'
import '@/styles/index.css'

void initUiTypography()
void initUiTheme()
initUiMotion()

initLogger('main-ui')

installAppContextMenu()

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { refetchOnWindowFocus: false, staleTime: 30_000, retry: 0 },
  },
})

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={queryClient}>
    <App />
    <Toaster
      position="top-center"
      gutter={8}
      toastOptions={{ duration: 2600, ...themedToastOptions }}
    />
  </QueryClientProvider>,
)
