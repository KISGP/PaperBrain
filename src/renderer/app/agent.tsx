import ChatApp from '@renderer/app/components/ChatApp'
import { initPdfTheme } from '@renderer/features/pdf/lib/pdfTheme'
import { installAppContextMenu } from '@renderer/lib/appContextMenu'
import { initUiTypography } from '@renderer/lib/fonts'
import { initLogger } from '@renderer/lib/logger'
import { initUiMotion } from '@renderer/lib/motion'
import { ThemeEffects } from '@renderer/themes/layout'
import { initUiTheme } from '@renderer/themes/runtime'
import { createRoot } from 'react-dom/client'
import '@renderer/themes/index.css'
import '@renderer/themes/shared/katex.css'

void initUiTypography()
void initUiTheme()
initUiMotion()
void initPdfTheme()

initLogger('agent-chat')

installAppContextMenu()

createRoot(document.getElementById('root')!).render(
  <>
    <ThemeEffects />
    <ChatApp />
  </>,
)
