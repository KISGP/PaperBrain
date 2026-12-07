import { join } from 'node:path'
import { app } from 'electron'
import { existsSync } from 'fs-extra'

/**
 * @description 应用图标（resources/icons/icon.ico；打包后放 resourcesPath）。
 */
export function resolveIcon(): string {
  const dev = join(app.getAppPath(), 'resources', 'icons', 'icon.ico')
  if (existsSync(dev))
    return dev
  const packed = join(process.resourcesPath ?? '', 'icons', 'icon.ico')
  return existsSync(packed)
    ? packed
    : ''
}
