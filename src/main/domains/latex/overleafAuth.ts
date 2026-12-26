/**
 * @description Overleaf 账号连接：加密凭据存储、手动 Cookie 验证与 OverleafClient 工厂。
 */

import { type OverleafClient } from '@aloth/olcli'
import { type Core } from '@main/infra/core'
import { defineSecureSetting } from '@main/infra/secureSettings'
import { OVERLEAF_SESSION_EXPIRED_MESSAGE } from '@shared/overleaf'
import log from 'electron-log/main'

const authLog = log.scope('latex-overleaf')

/** 官方 Overleaf 站点地址。 */
export const DEFAULT_OVERLEAF_BASE_URL = 'https://www.overleaf.com'

/**
 * @description 手动粘贴登录支持的 Overleaf 会话 Cookie 名称。
 */
const OVERLEAF_COOKIE_NAME = 'overleaf_session2'

/**
 * @description 已保存的 Overleaf 账号凭据。
 */
interface OverleafAccount {
  /** 会话 cookie 值。 */
  cookie: string
  /** 账号邮箱（连接时从页面读取，展示用）。 */
  email?: string
}

/**
 * @description 校验并规整解密后的账号凭据。
 */
function parseAccount(value: unknown): OverleafAccount {
  if (
    typeof value === 'object'
    && value !== null
    && typeof (value as OverleafAccount).cookie === 'string'
    && (value as OverleafAccount).cookie
  ) {
    const raw = value as OverleafAccount
    return {
      cookie: raw.cookie,
      ...(typeof raw.email === 'string' && raw.email
        ? { email: raw.email }
        : {}),
    }
  }
  throw new Error('账号凭据结构无效')
}

const accountSetting = defineSecureSetting(
  'latex_overleaf_account',
  parseAccount,
  '无法读取本机 Overleaf 连接，请重新连接。',
)

/**
 * @description 从原始 Cookie 值、名称和值或 Cookie 请求头提取 Overleaf 会话。
 * @param raw 用户粘贴的 Cookie 内容。
 * @returns 官方站会话 Cookie 值。
 * @remarks Cookie 请求头或分号分隔清单必须包含 `overleaf_session2`。
 */
function parseSessionCookieInput(raw: string): string {
  const unquote = (value: string): string => {
    const trimmed = value.trim()
    const quote = trimmed[0]
    return (quote === '"' || quote === '\'') && trimmed.endsWith(quote)
      ? trimmed.slice(1, -1).trim()
      : trimmed
  }
  let input = unquote(raw)
  if (!input)
    throw new Error('请粘贴 Overleaf 会话 Cookie')
  if (/^overleaf\.sid\s*=/i.test(input))
    throw new Error('仅支持官方 Overleaf 的 overleaf_session2 Cookie')

  const hasHeaderPrefix = /^cookie:\s*/i.test(input)
  if (hasHeaderPrefix)
    input = input.replace(/^cookie:\s*/i, '')

  if (hasHeaderPrefix || input.includes(';')) {
    for (const pair of input.split(';')) {
      const separator = pair.indexOf('=')
      if (separator < 0)
        continue
      const cookieName = pair.slice(0, separator).trim()
      if (cookieName !== OVERLEAF_COOKIE_NAME)
        continue
      const cookie = unquote(pair.slice(separator + 1))
      if (!cookie)
        throw new Error('Overleaf 会话 Cookie 值不能为空')
      return cookie
    }
    throw new Error('Cookie 内容中未找到 overleaf_session2')
  }

  const namedCookie = input.match(/^overleaf_session2\s*=(.*)$/)
  const cookie = unquote(namedCookie
    ? namedCookie[1]
    : input)
  if (!cookie)
    throw new Error('Overleaf 会话 Cookie 值不能为空')
  return cookie
}

/**
 * @description 读取已保存账号；未连接返回 null，凭据损坏降级为未连接并记日志。
 */
export async function readOverleafAccount(core: Core): Promise<OverleafAccount | null> {
  try {
    return await accountSetting.read(core, true) ?? null
  }
  catch (error) {
    authLog.warn(`读取 Overleaf 凭据失败: ${error instanceof Error
      ? error.message
      : String(error)}`)
    return null
  }
}

/**
 * @description 读取账号的对外状态视图（不含 cookie）。
 */
export async function getOverleafAccountStatus(core: Core): Promise<{ connected: boolean, email?: string }> {
  const account = await readOverleafAccount(core)
  if (!account)
    return { connected: false }
  return {
    connected: true,
    ...(account.email
      ? { email: account.email }
      : {}),
  }
}

/**
 * @description 清除已保存账号（保留绑定与同步日志）。
 */
export function disconnectOverleafAccount(core: Core): void {
  accountSetting.clear(core)
}

/**
 * @description 把客户端调用抛出的会话过期原始错误转成稳定消息。
 * @param error 客户端调用抛出的任意值。
 * @returns 错误名为 SessionExpiredError 时换成携带稳定消息的错误，其余错误原样返回。
 */
function toSessionExpiredError(error: unknown): Error {
  if (!(error instanceof Error))
    return new Error(String(error))
  return error.name === 'SessionExpiredError'
    ? new Error(OVERLEAF_SESSION_EXPIRED_MESSAGE)
    : error
}

/**
 * @description 包装客户端，使会话过期在任何一次远端调用上都转成稳定消息。
 * @param client 已完成会话校验的客户端。
 * @returns 各方法行为不变、异步调用因会话过期失败时改抛稳定消息的客户端。
 * @remarks 会话可能在客户端构造校验之后的调用中过期；IPC 错误契约只透传 message，渲染层按稳定消息识别。
 */
function withSessionExpiry(client: OverleafClient): OverleafClient {
  // 上传由同步层明确提供目录 ID，禁止 olcli 在目录失效后改投根目录。
  const strictUpload = new Proxy(client, {
    get(target, property, receiver) {
      if (property === 'getRootFolderId' || property === 'probeRootFolderId')
        throw new Error('Overleaf 上传目录已变化，请重新同步')
      return Reflect.get(target, property, receiver) as unknown
    },
  })
  return new Proxy(client, {
    get(target, property, receiver) {
      const member: unknown = Reflect.get(target, property, receiver)
      if (typeof member !== 'function')
        return member
      return (...args: unknown[]) => {
        const context = property === 'uploadFile'
          ? strictUpload
          : target
        const result = (member as (...memberArgs: unknown[]) => unknown).apply(context, args)
        return result instanceof Promise
          ? result.catch((error: unknown) => {
              throw toSessionExpiredError(error)
            })
          : result
      }
    },
  })
}

/**
 * @description 用已保存凭据创建 Overleaf 客户端；未连接或会话过期时抛错。
 * @remarks 客户端构造时需一次页面往返抓取 CSRF；构造及其后任意一次远端调用上检测到会话过期，都抛出 `OVERLEAF_SESSION_EXPIRED_MESSAGE`。
 */
export async function createOverleafClient(core: Core): Promise<OverleafClient> {
  const account = await readOverleafAccount(core)
  if (!account)
    throw new Error('尚未连接 Overleaf 账号')
  try {
    const { OverleafClient } = await import('@aloth/olcli')
    const client = await OverleafClient.fromSessionCookie(account.cookie, DEFAULT_OVERLEAF_BASE_URL, OVERLEAF_COOKIE_NAME)
    return withSessionExpiry(client)
  }
  catch (error) {
    throw toSessionExpiredError(error)
  }
}

/**
 * @description 验证用户粘贴的 Overleaf Cookie，成功后加密保存凭据。
 * @param core 存储上下文。
 * @param rawCookie 用户粘贴的会话 Cookie。
 * @returns 验证成功时返回账号邮箱。
 * @remarks 仅在 Overleaf 接受 Cookie 并返回项目页后保存凭据。
 */
export async function connectOverleafAccount(
  core: Core,
  rawCookie: string,
): Promise<{ email?: string }> {
  const cookie = parseSessionCookieInput(rawCookie)
  const { OverleafClient } = await import('@aloth/olcli')
  let client: OverleafClient
  try {
    client = await OverleafClient.fromSessionCookie(cookie, DEFAULT_OVERLEAF_BASE_URL, OVERLEAF_COOKIE_NAME)
  }
  catch (error) {
    if (error instanceof Error && error.name === 'SessionExpiredError')
      throw new Error('Cookie 无效或已过期，请重新获取 Overleaf 会话 Cookie')
    throw error
  }

  const account: OverleafAccount = {
    cookie,
    ...(client.accountEmail
      ? { email: client.accountEmail }
      : {}),
  }
  await accountSetting.write(core, account)
  if (account.email)
    return { email: account.email }
  return {}
}
