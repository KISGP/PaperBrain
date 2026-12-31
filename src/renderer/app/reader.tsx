import AppToaster from '@renderer/app/components/AppToaster'
import ReaderApp from '@renderer/app/components/ReaderApp'
import { initPdfTheme } from '@renderer/features/pdf/lib/pdfTheme'
import { installAppContextMenu } from '@renderer/lib/appContextMenu'
import { initUiTypography } from '@renderer/lib/fonts'
import { listen } from '@renderer/lib/ipc'
import { initLogger } from '@renderer/lib/logger'
import { initUiMotion } from '@renderer/lib/motion'
import { themedToastOptions } from '@renderer/lib/toast'
import { ThemeEffects, useReaderTabHeight } from '@renderer/themes/layout'
import { initUiTheme } from '@renderer/themes/runtime'
import { TABBAR_H } from '@shared/readerTabs'
import { createRoot } from 'react-dom/client'
import '@renderer/themes/index.css'
import '@renderer/themes/shared/katex.css'

listen('reader-tab-overlay', ({ payload }) => {
  const height = payload.active ? TABBAR_H : 0
  document.documentElement.style.setProperty('--reader-tab-height', `${String(height)}px`)
  useReaderTabHeight.setState(height)
})
void initUiTypography()
void initUiTheme()
initUiMotion()
void initPdfTheme()

initLogger('reader')

installAppContextMenu()

createRoot(document.getElementById('root')!).render(
  <>
    <ThemeEffects />
    <ReaderApp />
    <AppToaster position="top-center" toastOptions={themedToastOptions} />
  </>,
)
