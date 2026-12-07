/**
 * @description 检索源出站 HTTP 公共件：统一 UA 与联系邮箱，请求走应用级代理出口。
 */

import { appFetch } from '@main/infra/proxy'
import { scopedUa } from '@shared/lib/userAgent'

// 出站请求统一 User-Agent（各搜索源共享）
const UA = scopedUa('paper search')

// Crossref / OpenAlex 礼貌池与 NCBI E-utilities 的联系邮箱
export const CONTACT_EMAIL = 'paperbrain@example.com'

/**
 * @description GET 请求取 JSON（统一 UA）；非 2xx 抛错（带 host 与状态码）。
 * @param url 目标地址。
 * @param signal 取消信号。
 * @param headers 追加请求头（与默认 UA 头合并，不整体覆盖）。
 * @returns 解析后的 JSON 体。
 */
export async function getJson(url: string, signal?: AbortSignal, headers?: Record<string, string>): Promise<unknown> {
  const r = await appFetch(url, {
    headers: { 'user-agent': UA, ...headers },
    signal,
  })
  if (!r.ok)
    throw new Error(`${new URL(url).host} 返回状态 ${r.status}`)
  return r.json()
}

/**
 * @description GET 请求取文本（统一 UA）；不按状态抛错，状态码随返回值由源自行判定。
 * @param url 目标地址。
 * @param signal 取消信号。
 * @param headers 追加请求头（与默认 UA 头合并，不整体覆盖）。
 * @returns 状态码与响应文本。
 */
export async function getText(url: string, signal?: AbortSignal, headers?: Record<string, string>): Promise<{ status: number, text: string }> {
  const r = await appFetch(url, {
    headers: { 'user-agent': UA, ...headers },
    signal,
  })
  return { status: r.status, text: await r.text() }
}

/**
 * @description 解析 200 体 JSON；被代理或网关篡改的 HTML 报人话而非裸 SyntaxError。
 * @param text 响应文本。
 * @param sourceLabel 错误文案里的源名（如「PubMed」）。
 * @returns 解析后的 JSON 对象。
 */
export function parseJsonBody(text: string, sourceLabel: string): Record<string, unknown> {
  try {
    return JSON.parse(text) as Record<string, unknown>
  }
  catch {
    throw new Error(`${sourceLabel} 响应不是有效 JSON（可能被代理或网关拦截）`)
  }
}
