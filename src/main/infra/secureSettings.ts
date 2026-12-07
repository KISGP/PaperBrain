import { type Core } from '@main/infra/core'
import { isRecord } from '@main/infra/records'
import { safeStorage } from 'electron'
import log from 'electron-log/main'

/**
 * @description 从设备库读取设置字符串。
 */
export function readLocalSetting(core: Core, key: string): string | undefined {
  const row = core.localHandle.raw.prepare('SELECT value FROM settings WHERE key = ?').get(key)
  if (row === undefined)
    return undefined
  if (isRecord(row) && typeof row.value === 'string')
    return row.value
  log.scope('secure-settings').warn('设备设置行格式无效', key)
  return undefined
}

/**
 * @description 同步写入设备设置，缺省值表示删除。
 */
export function writeLocalSetting(core: Core, key: string, value?: string): void {
  if (value === undefined) {
    core.localHandle.raw.prepare('DELETE FROM settings WHERE key = ?').run(key)
    return
  }
  core.localHandle.raw.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
  ).run(key, value)
}

/**
 * @description 使用系统凭据存储加密文本，返回 Base64 密文。
 */
export async function encryptSecureText(value: string): Promise<string> {
  return (await safeStorage.encryptStringAsync(value)).toString('base64')
}

/**
 * @description 解密 Base64 密文并返回系统密钥轮换状态。
 */
export function decryptSecureText(raw: string): ReturnType<typeof safeStorage.decryptStringAsync> {
  return safeStorage.decryptStringAsync(Buffer.from(raw, 'base64'))
}

/**
 * @description 定义设备库加密设置；域解析器校验解密后的业务字段。
 * @remarks 文本模式直接加密原文；准备和提交写入可分离以支持事务及快照检查。
 */
export function defineSecureSetting<T>(key: string, parse: (value: unknown) => T, invalidMessage: string, format: 'json' | 'text' = 'json') {
  const loadRaw = (core: Core) => readLocalSetting(core, key)
  function decrypt(raw: string): Promise<T>
  function decrypt(raw: string, tolerateCorruption: boolean): Promise<T | undefined>
  async function decrypt(raw: string, tolerateCorruption = false): Promise<T | undefined> {
    try {
      const { result } = await decryptSecureText(raw)
      const value: unknown = format === 'text'
        ? result
        : JSON.parse(result)
      return parse(value)
    }
    catch {
      log.scope('secure-settings').warn('无法读取本机加密设置', key)
      if (tolerateCorruption)
        return undefined
      throw new Error(invalidMessage)
    }
  }
  const prepare = (value: T) => encryptSecureText(format === 'text'
    ? String(value)
    : JSON.stringify(value))
  const commit = (core: Core, raw: string) => writeLocalSetting(core, key, raw)
  return {
    loadRaw,
    decrypt,
    prepare,
    commit,
    async read(core: Core, tolerateCorruption = false): Promise<T | undefined> {
      const raw = loadRaw(core)
      if (raw === undefined)
        return undefined
      return decrypt(raw, tolerateCorruption)
    },
    async write(core: Core, value: T, beforeCommit?: () => void): Promise<void> {
      const raw = await prepare(value)
      beforeCommit?.()
      commit(core, raw)
    },
    clear: (core: Core) => writeLocalSetting(core, key),
  }
}
