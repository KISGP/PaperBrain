import { type BigIntStats, lstatSync, statSync } from 'node:fs'

/**
 * @description 同时检查文件身份、长度和高精度时间，识别原地写入与同路径替换。
 */
export function fileVersion(path: string): string {
  return statVersion(statSync(path, { bigint: true }))
}

/**
 * @description 将已打开文件的属性转换为与路径读取一致的版本格式。
 * @returns 包含身份、长度和高精度时间的版本。
 */
export function statVersion(st: BigIntStats): string {
  return [
    st.ino,
    st.size,
    st.mtimeNs,
    st.ctimeNs,
  ].join(':')
}

/**
 * @description Windows 重用旧路径时可能继承原文件的创建时间，跨改名使用卷和文件编号。
 */
export function physicalIdentity(stat: BigIntStats): string {
  if (process.platform === 'win32' && stat.ino)
    return [stat.dev, stat.ino].join(':')
  return [stat.dev, stat.ino, stat.birthtimeNs].join(':')
}

/**
 * @description 读取普通文件的稳定签名，改名和硬链接不会改变签名。
 * @returns 缺失时返回 null。
 */
export function fileFingerprint(path: string): string | null {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  if (!stat)
    return null
  if (!stat.isFile())
    throw new Error('目标不是普通文件')
  return [
    physicalIdentity(stat),
    stat.size,
    stat.mtimeNs,
  ].join(':')
}
