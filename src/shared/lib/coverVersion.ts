/**
 * @description 以附件身份、字节数与修改时间识别封面版本，文件改名不影响预览。
 */
export function coverVersion(file: { id: unknown, size?: unknown, mtimeMs?: unknown }): string {
  const version = JSON.stringify([file.id, file.size, file.mtimeMs])
  return String(file.id).startsWith('latex:')
    ? `latex:${version}`
    : version
}
