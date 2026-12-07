/**
 * @description 用户主动取消操作的跨进程错误标识。
 */

export const CANCELLED_ERROR_CODE = 'CANCELLED'

/**
 * @description 用户主动结束操作。
 */
export class CancelledError extends Error {
  readonly code = CANCELLED_ERROR_CODE

  /**
   * @description 构造带稳定取消标识的用户提示。
   */
  constructor(message: string) {
    super(message)
    this.name = 'CancelledError'
  }
}

/**
 * @description 通过跨进程保留的错误码识别主动取消。
 */
export function isCancelledError(error: unknown): error is Error & { code: typeof CANCELLED_ERROR_CODE } {
  return error instanceof Error && 'code' in error && error.code === CANCELLED_ERROR_CODE
}

/**
 * @description 授权结果在隔离上下文之间的可序列化表示。
 */
export type AuthorizationReply<T>
  = | { ok: true, value: T }
    | { ok: false, code: typeof CANCELLED_ERROR_CODE, message: string }

/**
 * @description 在调用方的上下文还原授权结果或主动取消错误。
 */
export function unwrapAuthorization<T>(reply: AuthorizationReply<T>): T {
  if (!reply.ok)
    throw new CancelledError(reply.message)
  return reply.value
}
