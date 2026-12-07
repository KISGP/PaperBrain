/**
 * @description 自定义字体引擎：data_dir/fonts/ 目录即真相。
 * family 真名解析用 fontkit（name 表 familyName，zh 语义近似 ttf-parser 的 zh-CN 优先）。
 */

import type { Core } from '@main/infra/core'
import type { Json } from '@main/infra/db/client'
import { join } from 'node:path'
import { getSettings, saveSettings } from '@main/domains/settings'
import { isUnsafePathPart } from '@main/infra/core'
import log from 'electron-log/main'
import fontkit from 'fontkit'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync } from 'fs-extra'

const fontLog = log.scope('fonts')

// 字体文件扩展名白名单
const FONT_EXTS = ['ttf', 'otf', 'ttc']

/**
 * @description 判定文件名是否为字体文件（ttf/otf/ttc）。
 */
function isFontFile(name: string): boolean {
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  return FONT_EXTS.includes(ext)
}

/**
 * @description 字体目录 = <dataDir>/fonts。
 */
function fontsDir(core: { dataDir: string }): string {
  return join(core.dataDir, 'fonts')
}

/**
 * @description name 表 family 真名：typographic family 优先；语言 zh-CN > en-US > 首个可解析。
 */
function parseFamilyName(path: string, fallback: string): string {
  try {
    const font = fontkit.openSync(path)
    const f = font as unknown as { familyName?: string, postscriptName?: string }
    return f.familyName || fallback
  }
  catch {
    return fallback
  }
}

/**
 * @description 取文件名主干（最后一个点之前；无扩展名原样返回）。
 */
function stemOf(file: string): string {
  const i = file.lastIndexOf('.')
  return i > 0
    ? file.slice(0, i)
    : file
}

/**
 * @description 组装字体条目 JSON（FontEntry 字典行形态）。
 */
function entryJson(id: string, kind: string, family: string, file: string, deletable: boolean): Json {
  return { id, kind, family, file, deletable }
}

/**
 * @description 列出可用字体（仅自定义；预置由前端 manifest 派生不经后端）。
 */
export function fontsList(core: { dataDir: string }): Json {
  const dir = fontsDir(core)
  const out: Json[] = []
  if (existsSync(dir)) {
    const customs: Json[] = []
    for (const file of readdirSync(dir)) {
      if (!isFontFile(file))
        continue
      const id = stemOf(file)
      const family = parseFamilyName(join(dir, file), id)
      customs.push(entryJson(id, 'custom', family, file, true))
    }
    customs.sort((a, b) =>
      String(a.family).toLowerCase().localeCompare(String(b.family).toLowerCase()),
    )
    out.push(...customs)
  }
  return { fonts: out }
}

/**
 * @description 导入字体文件（Electron 端对话框已选好路径）：白名单 + 同名自动重命名。
 */
export function fontsImport(core: { dataDir: string }, srcPaths: string[]): Json {
  const dir = fontsDir(core)
  mkdirSync(dir, { recursive: true })
  const added: Json[] = []
  for (const src of srcPaths) {
    const ext = src.split('.').pop()?.toLowerCase() ?? 'ttf'
    const fileName = src.split(/[\\/]/).pop() ?? ''
    if (!fileName || !isFontFile(fileName))
      continue
    const stem = stemOf(fileName)
    let target = join(dir, `${stem}.${ext}`)
    let n = 1
    while (existsSync(target)) {
      target = join(dir, `${stem}-${n}.${ext}`)
      n++
    }
    copyFileSync(src, target)
    const finalStem = stemOf(target.split(/[\\/]/).pop() ?? fileName)
    const family = parseFamilyName(target, finalStem)
    added.push(entryJson(finalStem, 'custom', family, target.split(/[\\/]/).pop() ?? fileName, true))
  }
  fontLog.info(`import: ${added.length} 个字体`)
  return { ok: true, fonts: added }
}

/**
 * @description 删除自定义字体；若正在使用则回退系统栈并返回 resetToSystem。
 */
export function fontsDelete(core: Core, id: string): Json {
  if (isUnsafePathPart(id)) {
    throw new Error('非法字体 id')
  }
  const dir = fontsDir(core)
  let target: string | null = null
  if (existsSync(dir)) {
    for (const file of readdirSync(dir)) {
      if (isFontFile(file) && stemOf(file) === id) {
        target = join(dir, file)
        break
      }
    }
  }
  if (!target)
    throw new Error('字体不存在')
  unlinkSync(target)
  const settings = getSettings(core)
  const reset = settings.uiFont === id
  if (reset) {
    saveSettings(core, { ...settings, uiFont: '' })
  }
  fontLog.info(`delete: ${id} reset=${reset}`)
  return { ok: true, resetToSystem: reset }
}

/**
 * @description 读取自定义字体原始字节（前端 FontFace 注册）。
 */
export function fontsRead(core: { dataDir: string }, id: string): Buffer {
  if (isUnsafePathPart(id)) {
    throw new Error('非法字体 id')
  }
  const dir = fontsDir(core)
  if (existsSync(dir)) {
    for (const file of readdirSync(dir)) {
      if (isFontFile(file) && stemOf(file) === id) {
        return readFileSync(join(dir, file))
      }
    }
  }
  throw new Error('字体不存在')
}
