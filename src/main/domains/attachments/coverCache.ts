import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { type Core } from '@main/infra/core'
import { papers } from '@main/infra/db/drizzle'
import { latexCoverId } from '@shared/lib/coverVersion'
import { app } from 'electron'
import log from 'electron-log/main'

const logger = log.scope('cover-cache')
const limit = 1024 ** 3
const target = 800 * 1024 ** 2
const week = 7 * 86400000
const pattern = /^([a-f0-9]{64})\.v\d+\.(?:latex\.(?:([a-f0-9]{64})\.)?)?[a-f0-9]{64}\.webp$/
const temporary = /^[a-f0-9-]{36}\.tmp$/
let generation = 0
let barrier = Promise.resolve()
const jobs = new Map<string, Promise<void>>()
let indexing: Promise<Map<string, Set<string>>> | undefined
let index: Map<string, Set<string>> | undefined
let timer: ReturnType<typeof setTimeout> | undefined
let lastUse = 0

/**
 * @description 摘要限定文件名字符集，避免将外部标识直接拼入路径。
 */
function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

/**
 * @description 仅在独立缓存目录内读写，拒绝链接目录。
 */
async function directory(): Promise<string> {
  const root = join(app.getPath('userData'), 'thumbnails')
  await mkdir(root, { recursive: true })
  if (!(await lstat(root)).isDirectory())
    throw new Error('封面缓存目录无效')
  return root
}

/**
 * @description 同一论文按序操作，其他论文仅在手动清空期间等待。
 */
function run<T>(key: string, task: (root: string) => Promise<T>, background = false): Promise<T> {
  if (!background)
    lastUse = Date.now()
  const work = Promise.all([
    barrier,
    jobs.get(key),
  ]).then(directory).then(task)
  const done = work.then(() => {}).catch(error => logger.warn('封面缓存操作失败', error))
  jobs.set(key, done)
  void done.then(() => {
    if (jobs.get(key) === done)
      jobs.delete(key)
  })
  return work
}

/**
 * @description 读取受管理的文件名，按论文聚合，忽略目录内其他文件。
 */
async function scan(root: string): Promise<Map<string, Set<string>>> {
  const files = new Map<string, Set<string>>()
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isFile())
      continue
    const key = pattern.exec(entry.name)?.[1] ?? (temporary.test(entry.name)
      ? 'tmp'
      : null)
    if (!key)
      continue
    const names = files.get(key) ?? new Set<string>()
    names.add(entry.name)
    files.set(key, names)
  }
  return files
}

/**
 * @description 首次并发写入共享一次目录索引构建。
 */
async function fileIndex(root: string) {
  if (!index) {
    indexing ??= scan(root).finally(() => {
      indexing = undefined
    })
    index = await indexing
  }
  return index
}

/**
 * @description 删除同一论文的过期版本，保留当前版本。
 */
async function removeOld(root: string, key: string, keep?: string, preservePreview = false): Promise<void> {
  const files = await fileIndex(root)
  const names = files.get(key)
  if (!names)
    return
  for (const name of names) {
    if (name !== keep && !(preservePreview && name.includes('.latex.'))) {
      await rm(join(root, name), { force: true })
      names.delete(name)
    }
  }
  if (!names.size)
    files.delete(key)
}

/**
 * @description 校验 WebP 文件头、容器长度与缩略图大小上限。
 */
function valid(bytes: Buffer): boolean {
  return bytes.length >= 20 && bytes.length <= 2 ** 21
    && bytes.toString('ascii', 0, 4) === 'RIFF'
    && bytes.readUInt32LE(4) === bytes.length - 8
    && bytes.toString('ascii', 8, 12) === 'WEBP'
}

/**
 * @description 为指定论文和文件版本生成缓存文件名。
 */
function nameFor(id: string, version: string): string {
  const kind = version.startsWith('latex:')
    ? `latex.${digest(latexCoverId(version))}.`
    : ''
  return `${digest(id)}.v1.${kind}${digest(version)}.webp`
}

/**
 * @description 命中时更新时间供容量淘汰使用，返回清除代次以拦截迟到的写入。
 */
export function readCover(id: string, version: string | string[]) {
  const epoch = generation
  return run(digest(id), async (root) => {
    // 旧缓存没有入口标识，无法确认归属时不回读。
    let name: string | undefined
    if (Array.isArray(version)) {
      const owners = new Set(version.map(digest))
      name = Array.from((await fileIndex(root)).get(digest(id)) ?? []).find(file => owners.has(pattern.exec(file)?.[2] ?? ''))
    }
    else {
      name = nameFor(id, version)
    }
    if (!name)
      return { epoch, bytes: null }
    const path = join(root, name)
    try {
      const info = await lstat(path)
      if (!info.isFile())
        throw new Error('封面路径不是普通文件')
      const bytes = info.size <= 2 ** 21
        ? await readFile(path)
        : null
      if (!bytes || !valid(bytes)) {
        logger.warn('清理损坏的封面', name)
        await rm(path, { force: true })
        return { epoch, bytes: null }
      }
      const now = new Date()
      if (now.getTime() - info.mtimeMs >= 3600000)
        await utimes(path, now, now).catch(error => logger.warn('更新封面访问时间失败', error))
      return { epoch, bytes }
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw error
      return { epoch, bytes: null }
    }
  })
}

/**
 * @description 先写同目录临时文件，再原子替换。写入前重新检查源文件版本。
 */
export function writeCover(id: string, version: string, epoch: number, bytes: Uint8Array, current: () => string | null) {
  if (bytes.byteLength > 2 ** 21 || !valid(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)))
    throw new Error('封面数据无效')
  return run(digest(id), async (root) => {
    if (generation !== epoch || current() !== version)
      return
    const name = nameFor(id, version)
    const tmp = join(root, `${randomUUID()}.tmp`)
    try {
      await writeFile(tmp, bytes, { flag: 'wx' })
      if (generation !== epoch || current() !== version)
        return
      await rename(tmp, join(root, name))
      const files = await fileIndex(root)
      const key = digest(id)
      const names = files.get(key) ?? new Set<string>()
      names.add(name)
      files.set(key, names)
      await removeOld(root, key, name, !version.startsWith('latex:'))
    }
    finally {
      await rm(tmp, { force: true })
    }
  })
}

/**
 * @description 论文或附件删除后仅清除失效封面，清理失败不影响原操作。
 */
export function purgeCover(id: string, version?: string | null): void {
  void run(digest(id), root => removeOld(root, digest(id), version
    ? nameFor(id, version)
    : undefined, version !== undefined))
}

/**
 * @description 汇总磁盘占用，手动清除时使在途写入失效。
 */
export function coverStorage(clear: boolean) {
  if (!clear)
    return measureStorage()
  generation++
  const clearing = Promise.all([
    barrier,
    ...jobs.values(),
  ]).then(directory).then(async (root) => {
    index = await scan(root)
    for (const key of index.keys())
      await removeOld(root, key)
    return 0
  })
  barrier = clearing.then(() => {}).catch(error => logger.warn('清除封面失败', error))
  return clearing
}

/**
 * @description 大目录分批读取文件属性，文件同时被移除时跳过。
 */
async function* metadata(root: string, files: Map<string, Set<string>>) {
  const names = Array.from(files.values()).flatMap(group => [...group])
  for (let i = 0; i < names.length; i += 32) {
    const batch = await Promise.all(names.slice(i, i + 32).map(async (name) => {
      try {
        const info = await lstat(join(root, name))
        return info.isFile()
          ? { name, size: info.size, time: info.mtimeMs }
          : null
      }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
          throw error
        return null
      }
    }))
    for (const entry of batch) {
      if (entry)
        yield entry
    }
    await new Promise<void>(resolve => setImmediate(resolve))
  }
}

/**
 * @description 统计只读取文件属性，不阻塞其他论文的封面请求。
 */
async function measureStorage() {
  await Promise.all([
    barrier,
    ...jobs.values(),
  ])
  const root = await directory()
  let size = 0
  for await (const file of metadata(root, await scan(root)))
    size += file.size
  return size
}

/**
 * @description 仅删除扫描后没有被重新写入或访问的文件。
 */
async function discard(name: string, time: number, epoch: number) {
  const key = pattern.exec(name)?.[1] ?? 'tmp'
  return run(key, async (root) => {
    if (epoch !== generation)
      return false
    const path = join(root, name)
    try {
      const info = await lstat(path)
      if (info.mtimeMs !== time || !info.isFile())
        return false
      await rm(path, { force: true })
      index?.get(key)?.delete(name)
      return true
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw error
      return false
    }
  }, true)
}

/**
 * @description 每周只扫描元数据，图片完整性由实际读取与解码检查。
 */
async function maintain(core: Core, epoch: number) {
  await barrier
  const root = await directory()
  const marker = join(root, '.last-cleanup')
  const last = await lstat(marker).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT')
      throw error
    return null
  })
  if (last && Date.now() - last.mtimeMs < week)
    return
  const files = await scan(root)
  if (generation !== epoch)
    return
  const live = new Set<string>()
  if (files.size) {
    for (const row of core.handle.db.select({ id: papers.id }).from(papers).all())
      live.add(digest(row.id))
  }
  const entries: Array<{ name: string, size: number, time: number }> = []
  let size = 0
  for await (const entry of metadata(root, files)) {
    if (generation !== epoch)
      return
    const key = pattern.exec(entry.name)?.[1]
    if (!key && Date.now() - entry.time < 3600000)
      continue
    if (!key || !live.has(key) || !entry.name.includes('.v1.') || entry.size > 2 ** 21 || entry.size < 20) {
      await discard(entry.name, entry.time, epoch)
      continue
    }
    size += entry.size
    entries.push(entry)
  }
  if (size > limit) {
    for (const entry of entries.sort((a, b) => a.time - b.time)) {
      if (size <= target || epoch !== generation)
        break
      if (await discard(entry.name, entry.time, epoch))
        size -= entry.size
    }
  }
  if (epoch === generation) {
    await rm(marker, { force: true })
    await writeFile(marker, '', { flag: 'wx' })
  }
}

/**
 * @description 在封面访问空闲时启动后台维护。
 */
export function scheduleCoverCleanup(core: Core): void {
  timer = setTimeout(() => {
    if (Date.now() - lastUse < 30000) {
      scheduleCoverCleanup(core)
      return
    }
    void maintain(core, generation).catch(error => logger.warn('封面维护失败', error))
  }, 30000)
  timer.unref()
}

/**
 * @description 后端关闭时取消尚未开始的维护。
 */
export function stopCoverCleanup(): void {
  clearTimeout(timer)
  generation++
  index = undefined
}
