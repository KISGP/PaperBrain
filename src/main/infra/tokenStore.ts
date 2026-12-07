import type { Core } from '@main/infra/core'

/**
 * @description 令牌轮换的持久化和供应商端点。
 */
interface TokenStoreOptions<T> {
  setting: {
    loadRaw: (core: Core) => string | undefined
    decrypt: (raw: string) => Promise<T>
    write: (core: Core, value: T, beforeCommit: () => void) => Promise<void>
  }
  refresh: (core: Core, current: T, assertCurrent: () => void) => Promise<T>
  missingMessage: string
  expiredMessage: string
  changedMessage: string
  mapRefreshError?: (error: unknown) => unknown
}

/**
 * @description 创建跨调用共享的令牌读取和轮换入口。
 * @remarks 轮换按设备库和密文快照去重；断开或换号后拒绝提交迟到的轮换结果。
 */
export function createTokenStore<T extends { expiresAt: number, refreshExpiresAt?: number }>(options: TokenStoreOptions<T>) {
  const { setting } = options
  const refreshing = new WeakMap<Core, Map<string, Promise<T>>>()
  return async function get(core: Core, force = false): Promise<T> {
    const raw = setting.loadRaw(core)
    if (raw === undefined)
      throw new Error(options.missingMessage)
    let pending = refreshing.get(core)
    const existing = pending?.get(raw)
    if (existing)
      return existing
    const current = await setting.decrypt(raw)
    if (setting.loadRaw(core) !== raw)
      return get(core, force)
    pending = refreshing.get(core)
    const inFlight = pending?.get(raw)
    if (inFlight)
      return inFlight
    const now = Date.now()
    if (!force && current.expiresAt > now + 60_000)
      return current
    if (current.refreshExpiresAt !== undefined && current.refreshExpiresAt <= now)
      throw new Error(options.expiredMessage)
    if (!pending) {
      pending = new Map()
      refreshing.set(core, pending)
    }
    const assertCurrent = () => {
      if (setting.loadRaw(core) !== raw)
        throw new Error(options.changedMessage)
    }
    const promise = (async () => {
      assertCurrent()
      const updated = await options.refresh(core, current, assertCurrent)
      await setting.write(core, updated, assertCurrent)
      return updated
    })().catch((error: unknown) => {
      throw options.mapRefreshError
        ? options.mapRefreshError(error)
        : error
    })
    pending.set(raw, promise)
    try {
      return await promise
    }
    finally {
      pending.delete(raw)
    }
  }
}
