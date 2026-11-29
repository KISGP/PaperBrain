import type { Session } from 'electron'
// 应用级网络代理：统一出口。所有 Node 侧 HTTP 请求经 appFetch 发起，
// 由专用非持久 session 承载代理设置；留空跟随系统代理。
import { session } from 'electron'

/** 承载代理设置的专用非持久 session */
let appSession: Session | null = null
/** 代理设置上次成功应用到的值（null=尚未应用） */
let applied: string | null = null

/**
 * @description 取（惰性创建）统一出口 session。
 */
function netSession(): Session {
  if (!appSession)
    appSession = session.fromPartition('app-net', { cache: false })
  return appSession
}

/**
 * @description 应用/更新应用级代理：留空走系统代理，非空用给定规则（localhost 直连）。
 *   同时作用于统一出口 session 与默认 session（覆盖渲染层资源请求）。
 * @param value 代理地址（http://… 或 socks5://…）；空串表示跟随系统代理。
 */
export async function setAppProxy(value: string): Promise<void> {
  const p = (value ?? '').trim()
  if (applied === p)
    return
  const conf = p
    ? { proxyRules: p, proxyBypassRules: '<local>' }
    : { mode: 'system' as const }
  await netSession().setProxy(conf)
  await session.defaultSession.setProxy(conf)
  applied = p
}

/**
 * @description 经应用统一出口发起 HTTP 请求（遵守应用级代理设置）。
 * @param url 请求地址。
 * @param init fetch 初始化（method/headers/body/signal 等）。
 * @returns 标准 Response。
 */
export async function appFetch(url: string, init?: RequestInit): Promise<Response> {
  return netSession().fetch(url, init)
}

/**
 * @description 代理连通性探测结果。
 */
export interface ProxyProbe { ok: boolean, status?: number, ms?: number, error?: string }

/**
 * @description 用给定代理值临时探测一个轻量 URL，验证代理是否可用（不改动全局 session）。
 * @param value 代理地址；空串表示跟随系统代理。
 * @param url 探测地址（默认 204 端点）。
 * @param timeoutMs 超时毫秒。
 * @returns ok + 状态码/耗时，或错误信息。
 */
export async function probeProxy(
  value: string,
  url = 'https://www.gstatic.com/generate_204',
  timeoutMs = 8000,
): Promise<ProxyProbe> {
  const p = (value ?? '').trim()
  const probe = session.fromPartition('app-net-probe', { cache: false })
  try {
    await probe.setProxy(p
      ? { proxyRules: p, proxyBypassRules: '<local>' }
      : { mode: 'system' as const })
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const start = Date.now()
    const res = await probe.fetch(url, { method: 'GET', signal: controller.signal })
    clearTimeout(timer)
    return { ok: res.ok || res.status === 204, status: res.status, ms: Date.now() - start }
  }
  catch (e) {
    return {
      ok: false,
      error: String((e as Error)?.message || e),
    }
  }
}
