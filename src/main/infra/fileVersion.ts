import { type BigIntStats, statSync } from 'node:fs'

/**
 * @description 同时检查文件身份、长度和高精度时间，识别原地写入与同路径替换。
 */
export function fileVersion(path: string): string {
  const st = statSync(path, { bigint: true })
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
