import { createHash } from 'node:crypto'
import { hasReservedFileChar } from '@shared/lib/sanitize'

/**
 * @description 校验远端提供的单段路径名（zip 条目段与上传路径段共用）。
 */
export function isSafeRemotePart(part: string): boolean {
  return !!part && part !== '.' && part !== '..' && !hasReservedFileChar(part) && !/[. ]$/.test(part) && !isWindowsDeviceName(part)
}

/**
 * @description 判断路径片段是否为 Windows 设备名，扩展名不解除保留。
 */
export function isWindowsDeviceName(part: string): boolean {
  return /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])$/i.test(part.split('.')[0].trimEnd())
}

/**
 * @description 计算文件内容哈希（基线与对比统一用 sha1）。
 */
export function hashContent(content: Buffer): string {
  return createHash('sha1').update(content).digest('hex')
}
