import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'

/**
 * @description 流式计算文件摘要。
 * @param path 本机文件路径。
 * @returns 小写十六进制摘要。
 */
export async function hashFile(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}
