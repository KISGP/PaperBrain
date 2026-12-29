/**
 * @description 查询 Overleaf 在线状态，获取项目快照、目录和文档内容。
 * @remarks 远端压缩包由快照线程解包，落盘前逐段校验路径。
 */

import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { type FolderEntry, type OverleafClient } from '@aloth/olcli'
import { DEFAULT_OVERLEAF_BASE_URL } from '@main/domains/latex/overleafAuth'
import { type AttachmentDigests, isSafeRemotePart } from '@main/domains/latex/overleafFiles'
import { appFetch } from '@main/infra/proxy'
import { OVERLEAF_SESSION_EXPIRED_MESSAGE, type OverleafSyncPause } from '@shared/overleaf'
import log from 'electron-log/main'
import { mkdtempSync, rmSync } from 'fs-extra'

const syncLog = log.scope('latex-overleaf')

/**
 * @description 只有在线名单明确包含本人且没有其他账号时才放行自动同步。
 * @remarks olcli 未公开在线查询，集中使用其内部协议。受限账号也会收到空名单。
 */
export async function checkOverleafPresence(client: OverleafClient, projectId: string): Promise<OverleafSyncPause | null> {
  const unknown: OverleafSyncPause = { paused: 'presenceUnknown' }
  const self = client.accountUserId
  if (!self?.trim()) {
    syncLog.warn('无法识别 Overleaf 当前账号，暂停自动同步')
    return unknown
  }
  const socket = client as unknown as {
    openProjectSocket: (id: string, options: { retryOn429: boolean }) => Promise<unknown>
    socketRpc: (session: unknown, event: string, args: never[]) => Promise<unknown[]>
    closeProjectSocket: (session: unknown) => Promise<void>
  }
  try {
    const session = await socket.openProjectSocket(projectId, { retryOn429: false })
    try {
      const [users] = await socket.socketRpc(session, 'clientTracking.getConnectedUsers', [])
      const ids = new Set<string>()
      if (Array.isArray(users)) {
        for (const user of users as unknown[]) {
          if (!user || typeof user !== 'object' || !('user_id' in user)
            || typeof user.user_id !== 'string' || !user.user_id.trim()) {
            syncLog.warn('Overleaf 在线用户缺少身份，暂停自动同步')
            return unknown
          }
          ids.add(user.user_id)
        }
      }
      if (!ids.has(self)) {
        syncLog.warn('无法确认 Overleaf 在线名单，暂停自动同步')
        return unknown
      }
      return ids.size > 1
        ? { paused: 'collaborators' }
        : null
    }
    finally {
      await socket.closeProjectSocket(session)
    }
  }
  catch (error) {
    syncLog.warn('Overleaf 在线查询失败，暂停自动同步', error instanceof Error
      ? error.name
      : 'unknown')
    return unknown
  }
}

/**
 * @description 清理本次下载产生的临时目录或尚未导入完成的工作区。
 */
export function removeImportDirectory(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true })
  }
  catch (error) {
    syncLog.warn(`清理 Overleaf 目录失败 ${path}: ${String(error)}`)
  }
}

// 仅保留最近工作区的大附件摘要。写入前仍需复读原文件。
let recentScan: { root: string, digests: AttachmentDigests } | undefined

// 仅暂存最近一个项目，服务端禁止缓存或未返回强校验标识时始终重新下载。
let archiveCache: { projectId: string, etag: string, bytes: Buffer } | undefined

/**
 * @description 每轮向 Overleaf 验证项目版本。只有服务端确认同一强 ETag 才复用压缩包。
 */
async function downloadSyncArchive(client: OverleafClient, projectId: string) {
  const session = client.getSessionCookiePair()
  if (!session)
    throw new Error(OVERLEAF_SESSION_EXPIRED_MESSAGE)
  const cached = archiveCache?.projectId === projectId
    ? archiveCache
    : undefined
  const headers = new Headers({ Cookie: `${session.name}=${session.value}` })
  headers.set('Cache-Control', 'no-cache, no-store')
  if (cached)
    headers.set('If-None-Match', cached.etag)
  const response = await appFetch(`${DEFAULT_OVERLEAF_BASE_URL}/project/${encodeURIComponent(projectId)}/download/zip`, {
    headers,
    redirect: 'manual',
    signal: AbortSignal.timeout(90_000),
  })
  const etag = response.headers.get('etag')
  if (cached && response.status === 304 && etag === cached.etag)
    return Buffer.from(cached.bytes)
  if (response.status === 401 || response.status === 403)
    throw new Error(OVERLEAF_SESSION_EXPIRED_MESSAGE)
  if (response.status === 304 || response.status === 0 || (response.status >= 300 && response.status < 400))
    return client.downloadProject(projectId)
  if (!response.ok)
    throw new Error(`Overleaf 项目下载失败（HTTP ${response.status}）`)
  if (response.headers.get('content-type')?.includes('text/html'))
    throw new Error('Overleaf 项目下载返回 HTML，请检查账号和项目访问权限')
  const bytes = Buffer.from(await response.arrayBuffer())
  if (etag?.startsWith('"') && etag.endsWith('"') && bytes.length <= 32 * 1024 * 1024
    && !response.headers.get('cache-control')?.toLowerCase().includes('no-store')) {
    archiveCache = {
      projectId,
      etag,
      bytes: Buffer.from(bytes),
    }
  }
  else {
    archiveCache = undefined
  }
  return bytes
}

/**
 * @description 将项目压缩包交给工作线程解压、计算两侧摘要并暂存差异文件。
 * @remarks 未传入本地工作区时为完整导入，返回目录由调用方清理。
 */
export async function snapshotRemoteProject(client: OverleafClient, projectId: string, root?: string) {
  const bytes = root
    ? await downloadSyncArchive(client, projectId)
    : await client.downloadProject(projectId)
  const dir = mkdtempSync(join(tmpdir(), 'paperbrain-overleaf-'))
  try {
    const worker = new Worker(join(__dirname, 'overleafWorker.js'), {
      workerData: {
        bytes,
        dir,
        root,
        previous: recentScan && recentScan.root === root
          ? recentScan.digests
          : new Map(),
      },
      transferList: bytes.buffer instanceof ArrayBuffer && bytes.byteLength === bytes.buffer.byteLength
        ? [bytes.buffer]
        : [],
    })
    const result = await new Promise<{
      blank: Set<string>
      files: Record<string, string>
      localFiles: Record<string, string>
      localText: Map<string, string>
      remoteText: Map<string, string>
      digests: AttachmentDigests
      texts: Map<string, string>
    }>((resolve, reject) => {
      worker.once('message', resolve)
      worker.once('error', reject)
      worker.once('exit', code => reject(new Error(`Overleaf 快照线程退出，退出码 ${code}`)))
    })
    if (root)
      recentScan = { root, digests: result.digests }
    return { dir, ...result }
  }
  catch (error) {
    if (archiveCache?.projectId === projectId)
      archiveCache = undefined
    removeImportDirectory(dir)
    throw error
  }
}

/**
 * @description 从 Overleaf 文档下载端点读取当前文档内容。
 * @param client 已登录的 Overleaf 客户端。
 * @param projectId Overleaf 项目 id。
 * @param documentId Overleaf 文档 id。
 * @returns 文档原始字节。
 * @remarks 文档下载端点返回纯文本；olcli 的 downloadFile 仍请求不带 download 后缀的旧 JSON 路径。
 */
export async function downloadOverleafDocument(client: OverleafClient, projectId: string, documentId: string): Promise<Buffer> {
  const sessionCookie = client.getSessionCookiePair()
  if (!sessionCookie)
    throw new Error(OVERLEAF_SESSION_EXPIRED_MESSAGE)

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 10_000)
  try {
    const response = await appFetch(
      `${DEFAULT_OVERLEAF_BASE_URL}/project/${encodeURIComponent(projectId)}/doc/${encodeURIComponent(documentId)}/download`,
      {
        headers: {
          Cookie: `${sessionCookie.name}=${sessionCookie.value}`,
        },
        signal: controller.signal,
      },
    )
    const finalPath = response.url
      ? new URL(response.url).pathname
      : ''
    const contentType = response.headers.get('content-type')?.toLowerCase() ?? ''
    if (response.redirected && finalPath === '/login')
      throw new Error(OVERLEAF_SESSION_EXPIRED_MESSAGE)
    if (!response.ok)
      throw new Error(`Overleaf 文档下载失败（HTTP ${response.status}）`)
    if (contentType.includes('text/html'))
      throw new Error('Overleaf 文档下载返回了 HTML，请检查账号连接和项目访问权限。')
    return Buffer.from(await response.arrayBuffer())
  }
  catch (error) {
    if (controller.signal.aborted)
      throw new Error('读取 Overleaf 文档超时')
    throw error
  }
  finally {
    clearTimeout(timeout)
  }
}

/**
 * @description 读取并校验精确路径，避免按文件名匹配到其他目录。
 */
export async function readRemoteTree(client: OverleafClient, projectId: string) {
  const info = await client.getProjectInfo(projectId)
  const folders = Object.create(null) as Record<string, string>
  const entities = new Map<string, { id: string, type: 'doc' | 'file' | 'folder' }>()
  const visit = (folder: FolderEntry, prefix: string): void => {
    if (!folder._id)
      throw new Error('无法确认 Overleaf 目录标识')
    folders[prefix.slice(0, -1)] = folder._id
    for (const [type, entries] of [
      ['doc', folder.docs],
      ['file', folder.fileRefs],
      ['folder', folder.folders],
    ] as const) {
      for (const entry of entries) {
        const path = prefix + entry.name
        if (!entry._id || !isSafeRemotePart(entry.name) || entities.has(path))
          throw new Error('Overleaf 远端目录树无效，请重新同步。')
        entities.set(path, { id: entry._id, type })
      }
    }
    for (const child of folder.folders)
      visit(child, `${prefix + child.name}/`)
  }
  if (info.rootFolder.length !== 1)
    throw new Error('无法确认 Overleaf 远端目录，请重新同步。')
  visit(info.rootFolder[0], '')
  return { entities, folders }
}
