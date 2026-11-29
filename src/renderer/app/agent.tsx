import { createRoot } from 'react-dom/client'
import { installAppContextMenu } from '@/lib/appContextMenu'
import { initUiTypography } from '@/lib/fonts'
import { initLogger } from '@/lib/logger'
import { initUiMotion } from '@/lib/motion'
import { initPdfTheme } from '@/lib/pdfTheme'
import { initUiTheme } from '@/lib/theme'
import ChatApp from './components/ChatApp'
import '@/styles/index.css'

void initUiTypography()
void initUiTheme()
initUiMotion()
void initPdfTheme()

initLogger('agent-chat')

installAppContextMenu()

createRoot(document.getElementById('root')!).render(<ChatApp />)
