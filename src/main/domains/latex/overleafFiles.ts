import { isUtf8 } from 'node:buffer'
import { createHash } from 'node:crypto'
import { hasReservedFileChar } from '@shared/lib/sanitize'

/** 工作线程按相对路径记录大附件版本与摘要，供下一轮扫描复用。 */
export type AttachmentDigests = Map<string, { version: string, hash: string }>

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

/**
 * @description 计算 UTF-8 源文件统一为 LF 后的摘要。
 * @remarks 仅用于判断文本是否等价，不改写文件、末尾换行或其他空白。
 */
export function normalizedTextHash(path: string, content: Buffer): string | undefined {
  if (!/\.(?:tex|bib|sty|cls|bst|bbl|ltx|dtx|ins|txt|md)$/i.test(path)
    || !content.includes(10) || content.includes(0) || !isUtf8(content)) {
    return undefined
  }
  const lf = content.toString('utf8').replaceAll('\r\n', '\n')
  if (lf.includes('\r'))
    return undefined
  return hashContent(Buffer.from(lf))
}
