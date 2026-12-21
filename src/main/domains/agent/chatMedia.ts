/**
 * @description 聊天输入图片的受管文件存储；数据库只保存内容哈希、MIME 与文本块。
 */

import { createHash } from 'node:crypto'
import { dirname, resolve } from 'node:path'
import { svcLog } from '@main/domains/agent/types'
import { type PromptPart } from '@shared/types'
import { ensureDir, readdir, readFile, remove, writeFile } from 'fs-extra'

type StoredPart
  = | { type: 'text', text: string }
    | { type: 'image', mediaId: string, mimeType: string }

const MAX_CHAT_IMAGE_BYTES = 20 * 1024 * 1024
const MEDIA_ID_RE = /^[a-f0-9]{64}$/
const BASE64_RE = /^(?:[A-Z0-9+/]{4})*(?:[A-Z0-9+/]{2}==|[A-Z0-9+/]{3}=)?$/i

/**
 * @description 构造并校验聊天图片的磁盘路径。
 * @param dataDir chats 数据根目录。
 * @param mediaId 图片内容的 SHA-256 标识。
 * @returns chats-media 目录下的图片文件路径。
 * @throws mediaId 不是合法 SHA-256 标识或路径越界时抛错。
 */
function mediaPath(dataDir: string, mediaId: string): string {
  if (!MEDIA_ID_RE.test(mediaId))
    throw new TypeError('聊天图片引用无效')
  const folder = resolve(dataDir, 'chats-media')
  const path = resolve(folder, `${mediaId}.bin`)
  if (dirname(path).toLowerCase() !== folder.toLowerCase())
    throw new TypeError('聊天图片路径越界')
  return path
}

/**
 * @description 将用户图片内容校验、按内容哈希写入 chats-media，并返回不含图片字节的消息块。
 * @param dataDir chats 数据根目录。
 * @param parts 发送给 Agent 的原始文本与图片块。
 * @returns 数据库可保存的消息块数组。
 * @throws 图片 MIME、Base64 或大小不符合聊天附件约束时抛错。
 */
export async function storeChatInputParts(dataDir: string, parts: PromptPart[] | null | undefined): Promise<string | null> {
  if (!parts?.length)
    return null
  const stored: StoredPart[] = []
  for (const part of parts) {
    if (part.type === 'text') {
      if (typeof part.text !== 'string')
        throw new TypeError('聊天文本块无效')
      stored.push({ type: 'text', text: part.text })
      continue
    }
    if (part.type !== 'image' || typeof part.data !== 'string' || typeof part.mimeType !== 'string')
      throw new TypeError('聊天图片块无效')
    if (!part.mimeType.startsWith('image/') || part.mimeType.length > 128 || !BASE64_RE.test(part.data))
      throw new TypeError('聊天图片格式无效')
    const bytes = Buffer.from(part.data, 'base64')
    if (!bytes.length || bytes.length > MAX_CHAT_IMAGE_BYTES)
      throw new TypeError('聊天图片不能超过 20 MB')
    const mediaId = createHash('sha256').update(bytes).digest('hex')
    const path = mediaPath(dataDir, mediaId)
    await ensureDir(dirname(path))
    try {
      await writeFile(path, bytes, { flag: 'wx' })
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST')
        throw error
      let existing: Buffer | undefined
      try {
        existing = await readFile(path)
      }
      catch (readError) {
        if ((readError as NodeJS.ErrnoException).code !== 'ENOENT')
          throw readError
      }
      if (!existing || createHash('sha256').update(existing).digest('hex') !== mediaId) {
        svcLog.warn(`聊天图片 ${mediaId.slice(0, 12)} 文件损坏，使用本次输入修复`)
        await writeFile(path, bytes)
      }
    }
    stored.push({ type: 'image', mediaId, mimeType: part.mimeType })
  }
  return JSON.stringify(stored)
}

/**
 * @description 从持久化块恢复文字与图片；损坏或缺失的图片会记日志并略过，文字仍可展示。
 * @param dataDir chats 数据根目录。
 * @param raw 数据库中的 input_parts JSON。
 * @returns 可供界面显示和历史重建的消息块。
 */
export async function restoreChatInputParts(dataDir: string, raw: string | null): Promise<PromptPart[] | null> {
  if (!raw)
    return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  }
  catch (error) {
    svcLog.warn(`聊天输入块 JSON 损坏，忽略图片载荷：${error instanceof Error
      ? error.message
      : String(error)}`)
    return null
  }
  if (!Array.isArray(parsed)) {
    svcLog.warn('聊天输入块格式损坏，忽略图片载荷')
    return null
  }
  const restored: PromptPart[] = []
  for (const value of parsed as unknown[]) {
    if (!value || typeof value !== 'object')
      continue
    const part = value as Record<string, unknown>
    if (part.type === 'text' && typeof part.text === 'string') {
      restored.push({ type: 'text', text: part.text })
      continue
    }
    if (part.type !== 'image' || typeof part.mediaId !== 'string' || typeof part.mimeType !== 'string') {
      svcLog.warn('聊天输入块项格式损坏，已忽略')
      continue
    }
    try {
      if (!part.mimeType.startsWith('image/') || part.mimeType.length > 128)
        throw new TypeError('图片 MIME 无效')
      const bytes = await readFile(mediaPath(dataDir, part.mediaId))
      const digest = createHash('sha256').update(bytes).digest('hex')
      if (digest !== part.mediaId)
        throw new TypeError('图片校验失败')
      restored.push({
        type: 'image',
        data: bytes.toString('base64'),
        mimeType: part.mimeType,
      })
    }
    catch (error) {
      svcLog.warn(`聊天图片 ${String(part.mediaId).slice(0, 12)} 无法恢复：${error instanceof Error
        ? error.message
        : String(error)}`)
    }
  }
  return restored.length ? restored : null
}

/**
 * @description 删除数据库不再引用的聊天图片文件。
 * @param dataDir chats 数据根目录。
 * @param rawParts 数据库当前保存的 input_parts JSON 集合。
 * @returns 清理完成。
 * @remarks 文件名先校验 SHA-256 格式，再逐个通过 mediaPath 校验目录边界。
 */
export async function collectOrphanChatMedia(dataDir: string, rawParts: string[]): Promise<void> {
  const referenced = new Set<string>()
  for (const raw of rawParts) {
    if (!raw)
      continue
    try {
      const values = JSON.parse(raw) as unknown
      if (!Array.isArray(values))
        continue
      for (const value of values as unknown[]) {
        if (!value || typeof value !== 'object')
          continue
        const part = value as Record<string, unknown>
        if (part.type === 'image' && typeof part.mediaId === 'string' && MEDIA_ID_RE.test(part.mediaId))
          referenced.add(part.mediaId)
      }
    }
    catch (error) {
      svcLog.warn(`聊天图片引用损坏，清理时忽略：${error instanceof Error
        ? error.message
        : String(error)}`)
    }
  }
  const folder = resolve(dataDir, 'chats-media')
  try {
    const names = await readdir(folder)
    await Promise.all(names.map(async (name) => {
      const match = /^([a-f0-9]{64})\.bin$/.exec(name)
      if (!match || referenced.has(match[1]))
        return
      try {
        await remove(mediaPath(dataDir, match[1]))
      }
      catch (error) {
        svcLog.warn(`聊天孤儿图片清理失败 ${match[1].slice(0, 12)}：${error instanceof Error
          ? error.message
          : String(error)}`)
      }
    }))
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      svcLog.warn(`聊天图片目录读取失败：${error instanceof Error
        ? error.message
        : String(error)}`)
    }
  }
}
