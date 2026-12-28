import AppToaster from '@renderer/app/components/AppToaster'
import ReaderApp from '@renderer/app/components/ReaderApp'
import { initPdfTheme } from '@renderer/features/pdf/lib/pdfTheme'
import { installAppContextMenu } from '@renderer/lib/appContextMenu'
import { initUiTypography } from '@renderer/lib/fonts'
import { initLogger } from '@renderer/lib/logger'
import { initUiMotion } from '@renderer/lib/motion'
import { initUiTheme } from '@renderer/lib/theme'
import { themedToastOptions } from '@renderer/lib/toast'
import { createRoot } from 'react-dom/client'
import '@renderer/styles/index.css'
import '@renderer/styles/katex.css'

void initUiTypography()
void initUiTheme()
initUiMotion()
void initPdfTheme()

initLogger('reader')

installAppContextMenu()

createRoot(document.getElementById('root')!).render(
  <>
    <ReaderApp />
    <AppToaster position="top-center" toastOptions={themedToastOptions} />
  </>,
)
