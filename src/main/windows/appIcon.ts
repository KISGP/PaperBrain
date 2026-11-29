import { join } from 'node:path'
import { app } from 'electron'
// 应用图标路径解析：dev 读项目根 resources/icons，打包后读 resourcesPath。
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
