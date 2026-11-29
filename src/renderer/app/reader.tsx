import { createRoot } from 'react-dom/client'
import { Toaster } from 'react-hot-toast'
import ReaderApp from '@/features/reader/index'
import { installAppContextMenu } from '@/lib/appContextMenu'
import { initUiTypography } from '@/lib/fonts'
import { initLogger } from '@/lib/logger'
import { initUiMotion } from '@/lib/motion'
import { initPdfTheme } from '@/lib/pdfTheme'
import { initUiTheme } from '@/lib/theme'
import { themedToastOptions } from '@/lib/toast'
import '@/styles/index.css'

void initUiTypography()
void initUiTheme()
initUiMotion()
void initPdfTheme()

initLogger('reader')

installAppContextMenu()

createRoot(document.getElementById('root')!).render(
  <>
    <ReaderApp />
    <Toaster position="top-center" toastOptions={themedToastOptions} />
  </>,
)
