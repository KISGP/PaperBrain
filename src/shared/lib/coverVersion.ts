/**
 * @description 以附件身份、字节数与修改时间识别封面版本，文件改名不影响预览。
 */
export function coverVersion(file: { id: unknown, size?: unknown, mtimeMs?: unknown }): string {
  const version = JSON.stringify([file.id, file.size, file.mtimeMs])
  return String(file.id).startsWith('latex:')
    ? `latex:${version}`
    : version
}

/**
 * @description 从已与当前附件核对的编译封面版本取出入口标识。
 */
export function latexCoverId(version: string): string {
  const fields: unknown = JSON.parse(version.slice('latex:'.length))
  if (!Array.isArray(fields) || typeof fields[0] !== 'string' || !fields[0].startsWith('latex:'))
    throw new Error('编译封面版本无效')
  return fields[0]
}
