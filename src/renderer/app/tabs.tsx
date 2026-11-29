import { createRoot } from 'react-dom/client'
import { Toaster } from 'react-hot-toast'
import { installAppContextMenu } from '@/lib/appContextMenu'
import { initUiTypography } from '@/lib/fonts'
import { initLogger } from '@/lib/logger'
import { initUiMotion } from '@/lib/motion'
import { initUiTheme } from '@/lib/theme'
import { themedToastOptions } from '@/lib/toast'
import TabsApp from './components/TabsApp'
import '@/styles/index.css'

void initUiTypography()
void initUiTheme()
initUiMotion()

initLogger('tabs-shell')

installAppContextMenu()

createRoot(document.getElementById('root')!).render(
  <>
    <TabsApp />
    <Toaster position="top-center" toastOptions={themedToastOptions} />
  </>,
)
