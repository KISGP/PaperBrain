import AppToaster from '@renderer/app/components/AppToaster'
import TabsApp from '@renderer/app/components/TabsApp'
import { installAppContextMenu } from '@renderer/lib/appContextMenu'
import { initUiTypography } from '@renderer/lib/fonts'
import { initLogger } from '@renderer/lib/logger'
import { initUiMotion } from '@renderer/lib/motion'
import { themedToastOptions } from '@renderer/lib/toast'
import { initUiTheme } from '@renderer/themes/runtime'
import { createRoot } from 'react-dom/client'
import '@renderer/themes/index.css'

const overlay = new URLSearchParams(window.location.search).has('overlay')

void initUiTypography()
void initUiTheme()
initUiMotion()

initLogger('tabs-shell')

installAppContextMenu()

createRoot(document.getElementById('root')!).render(
  <>
    <TabsApp overlay={overlay} />
    <AppToaster position="top-center" toastOptions={themedToastOptions} />
  </>,
)
