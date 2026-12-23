import ChatApp from '@renderer/app/components/ChatApp'
import { installAppContextMenu } from '@renderer/lib/appContextMenu'
import { initUiTypography } from '@renderer/lib/fonts'
import { initLogger } from '@renderer/lib/logger'
import { initUiMotion } from '@renderer/lib/motion'
import { initPdfTheme } from '@renderer/lib/pdfTheme'
import { initUiTheme } from '@renderer/lib/theme'
import { createRoot } from 'react-dom/client'
import '@renderer/styles/index.css'
import '@renderer/styles/katex.css'

void initUiTypography()
void initUiTheme()
initUiMotion()
void initPdfTheme()

initLogger('agent-chat')

installAppContextMenu()

createRoot(document.getElementById('root')!).render(<ChatApp />)
