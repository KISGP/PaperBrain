import { statSync } from 'node:fs'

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
