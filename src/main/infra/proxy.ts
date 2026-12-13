/**
 * @description 应用级网络代理：统一出口。所有 Node 侧 HTTP 请求经 appFetch 发起，
 * 由专用非持久 session 承载代理设置；留空跟随系统代理。
 */

import { type ProxyConfig, type Session, session } from 'electron'

/** 承载代理设置的专用非持久 session */
let appSession: Session | null = null
let configuredProxy = ''
let proxyApplied = false
const rendererSessions = new Set<Session>()
let pendingProxyUpdate = Promise.resolve()

/**
 * @description 取（惰性创建）统一出口 session。
 */
function netSession(): Session {
  if (!appSession)
    appSession = session.fromPartition('app-net', { cache: false })
  return appSession
}

/**
 * @description 将代理地址转换为 Chromium 配置，留空时跟随系统代理。
 */
function proxyConfig(value: string): ProxyConfig {
  return value
    ? { proxyRules: value, proxyBypassRules: '<local>' }
    : { mode: 'system' }
}

/**
 * @description 串行更新代理，避免初始化渲染会话时漏掉并发的设置变更。
 */
function queueProxyUpdate(update: () => Promise<void>): Promise<void> {
  pendingProxyUpdate = pendingProxyUpdate.then(update, update)
  return pendingProxyUpdate
}

/**
 * @description 为独立渲染会话应用当前代理，并将其纳入后续设置更新。
 * @remarks 首次导航前须等待配置生效。
 */
export function applyRendererProxy(target: Session): Promise<void> {
  return queueProxyUpdate(async () => {
    if (proxyApplied && rendererSessions.has(target))
      return
    await target.setProxy(proxyConfig(configuredProxy))
    rendererSessions.add(target)
  })
}

/**
 * @description 更新统一出口、默认会话及已注册的独立渲染会话的应用级代理。
 * @param value 代理地址（http://… 或 socks5://…）；空串表示跟随系统代理。
 */
export function setAppProxy(value: string): Promise<void> {
  const proxy = (value ?? '').trim()
  return queueProxyUpdate(async () => {
    if (proxyApplied && configuredProxy === proxy)
      return
    configuredProxy = proxy
    proxyApplied = false
    const config = proxyConfig(proxy)
    await netSession().setProxy(config)
    await session.defaultSession.setProxy(config)
    for (const target of rendererSessions)
      await target.setProxy(config)
    proxyApplied = true
  })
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
 * @description 判断访问指定地址时是否存在生效的代理（应用级或系统代理）。
 * @param url 目标地址。
 * @returns 需要经代理时为 true；解析失败按无代理处理。
 * @remarks 直连路径无法使用代理会话时，调用方据此改走 `appFetch`。
 */
export async function hasProxyFor(url: string): Promise<boolean> {
  if (configuredProxy)
    return true
  try {
    const rules = await netSession().resolveProxy(url)
    return !/^DIRECT\b/i.test(rules.trim())
  }
  catch {
    return false
  }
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
    await probe.setProxy(proxyConfig(p))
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
