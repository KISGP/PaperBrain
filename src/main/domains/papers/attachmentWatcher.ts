import { existsSync, lstatSync } from 'node:fs'
import { extname, relative, sep } from 'node:path'
import { getAttachmentByItem, renameAttachmentRow } from '@main/domains/attachments'
import { paperIds } from '@main/domains/papers/repos/papers'
import { type Core, type Emitter } from '@main/infra/core'
import { documentOwner, registerDocument } from '@main/infra/documentFiles'
import { attachmentPath, attachmentsRoot } from '@main/infra/paths'
import { sanitizeId } from '@shared/lib/sanitize'
import { type FSWatcher, watch } from 'chokidar'
import log from 'electron-log/main'
import { mkdirSync } from 'fs-extra'

const watcherLog = log.scope('attachments-watcher')

/**
 * @description 递归监听附件根目录，并将文件变化合并为论文级刷新事件。
 * @param core PaperBrain 存储上下文。
 * @param emit 主进程事件广播器。
 */
export class AttachmentWatcher {
  private readonly identities = new Map<string, string>()
  private readonly removed = new Map<string, string>()
  private ready = false
  private readonly core: Core
  private readonly root: string
  private readonly watcher: FSWatcher
  private readonly emit: Emitter
  private paperIdsByFolder = new Map<string, string | null>()
  private readonly paperTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly changedFilesByPaper = new Map<string, Set<string>>()
  private readonly unknownFolderTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private closed = false

  /**
   * @description 创建附件目录监听器，并载入论文附件目录索引。
   * @param core PaperBrain 存储上下文。
   * @param emit 主进程事件广播器。
   */
  constructor(core: Core, emit: Emitter) {
    this.core = core
    this.root = attachmentsRoot(core.dataDir)
    this.emit = emit
    mkdirSync(this.root, { recursive: true })
    this.refreshPaperFolders(core)
    this.watcher = watch(this.root, {
      ignoreInitial: false,
      followSymlinks: false,
      awaitWriteFinish: { stabilityThreshold: 600, pollInterval: 100 },
      ignored: (path) => {
        const relativePath = relative(this.root, path)
        return relativePath !== '' && relativePath.split(sep).some(part => part.startsWith('.'))
      },
    })
    this.watcher.once('ready', () => {
      this.ready = true
    })
    this.watcher.on('all', (event, path) => {
      if (event === 'unlink') {
        const identity = this.identities.get(path)
        if (identity)
          this.removed.set(path, identity)
        this.identities.delete(path)
      }
      else if (event === 'add' || event === 'change') {
        const identity = this.identity(path)
        if (identity)
          this.identities.set(path, identity)
        else
          this.identities.delete(path)
      }
      if (this.ready || (event !== 'add' && event !== 'addDir'))
        this.handleChange(core, path)
    })
    this.watcher.on('error', (error) => {
      watcherLog.error(`附件目录监听失败: ${error instanceof Error
        ? error.message
        : String(error)}`)
    })
  }

  /**
   * @description 仅跟随拥有稳定身份且无硬链接的普通文件。
   */
  private identity(path: string): string | undefined {
    try {
      const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false })
      if (stat?.isFile() && stat.nlink === 1n && stat.ino && stat.birthtimeNs > 0n)
        return [stat.dev, stat.ino, stat.birthtimeNs].join(':')
    }
    catch (error) {
      watcherLog.warn('文件身份读取失败', error)
    }
    return undefined
  }

  /**
   * @description 仅在同一条目内配对消失的旧路径和唯一的新路径，提交前复核磁盘。
   */
  private moves(paperId: string, names: string[]): Array<{ from: string, to: string }> {
    const moves: Array<{ from: string, to: string }> = []
    const targets = new Map<string, string[]>()
    for (const name of names) {
      try {
        const id = this.identities.get(attachmentPath(this.core, paperId, name))
        if (id) {
          targets.set(id, [
            ...targets.get(id) ?? [],
            name,
          ])
        }
      }
      catch (error) {
        watcherLog.warn('跳过无效附件路径', error)
      }
    }
    for (const from of names) {
      try {
        const oldPath = attachmentPath(this.core, paperId, from)
        const id = this.removed.get(oldPath)
        this.removed.delete(oldPath)
        if (!id || existsSync(oldPath))
          continue
        const candidates = targets.get(id)
        if (candidates?.length !== 1)
          continue
        const to = candidates[0]
        const path = attachmentPath(this.core, paperId, to)
        if (this.identity(path) !== id || extname(from).toLowerCase() !== extname(to).toLowerCase() || documentOwner(path))
          continue
        const row = getAttachmentByItem(this.core.handle, paperId, from)
        if (row) {
          if (getAttachmentByItem(this.core.handle, paperId, to))
            continue
          renameAttachmentRow(this.core.handle, row.id, to)
        }
        const owner = documentOwner(oldPath)
        if (owner) {
          registerDocument(path, owner.id, owner.dirty ? 'dirty' : 'clean')
          registerDocument(oldPath, owner.id, 'release')
        }
        moves.push({ from, to })
      }
      catch (error) {
        watcherLog.warn('附件路径迁移失败', error)
      }
    }
    return moves
  }

  /**
   * @description 停止监听并清理待处理的刷新定时器。
   * @returns 监听器关闭完成后兑现。
   */
  close(): Promise<void> {
    this.closed = true
    for (const timer of this.paperTimers.values()) clearTimeout(timer)
    for (const timer of this.unknownFolderTimers.values()) clearTimeout(timer)
    this.identities.clear()
    this.removed.clear()
    this.paperTimers.clear()
    this.changedFilesByPaper.clear()
    this.unknownFolderTimers.clear()
    return this.watcher.close()
  }

  /**
   * @description 根据磁盘事件定位论文，并合并短时连续变化。
   * @param core PaperBrain 存储上下文。
   * @param path Chokidar 提供的变化路径。
   */
  private handleChange(core: Core, path: string): void {
    if (this.closed)
      return
    const relativePath = relative(this.root, path)
    if (!relativePath || relativePath.startsWith(`..${sep}`))
      return
    const parts = relativePath.split(sep)
    if (parts.length < 2 || parts.some(part => part.startsWith('.')))
      return

    const paperId = this.paperIdsByFolder.get(parts[0])
    if (typeof paperId === 'string') {
      this.schedulePaperRefresh(paperId, parts.slice(1).join('/'))
      return
    }
    this.scheduleUnknownFolderRefresh(core, parts[0])
  }

  /**
   * @description 重建论文 id 与磁盘目录名的索引；重复目录名会标记为不确定。
   * @param core PaperBrain 存储上下文。
   */
  private refreshPaperFolders(core: Core): void {
    try {
      const folders = new Map<string, string | null>()
      for (const id of paperIds(core.handle)) {
        if (!id)
          continue
        const folder = sanitizeId(id, 'item')
        if (folders.has(folder) && folders.get(folder) !== id) {
          folders.set(folder, null)
        }
        else if (!folders.has(folder)) {
          folders.set(folder, id)
        }
      }
      this.paperIdsByFolder = folders
    }
    catch (error) {
      watcherLog.error(`论文附件目录索引刷新失败: ${String((error as Error)?.message ?? error)}`)
    }
  }

  /**
   * @description 合并同一论文短时间内的多个文件系统事件。
   * @param paperId 受影响论文 id。
   * @param fileName 附件目录内的变化路径。
   */
  private schedulePaperRefresh(paperId: string, fileName?: string): void {
    if (fileName) {
      let changedFiles = this.changedFilesByPaper.get(paperId)
      if (!changedFiles) {
        changedFiles = new Set()
        this.changedFilesByPaper.set(paperId, changedFiles)
      }
      changedFiles.add(fileName)
    }
    const previous = this.paperTimers.get(paperId)
    if (previous)
      clearTimeout(previous)
    this.paperTimers.set(
      paperId,
      setTimeout(() => {
        this.paperTimers.delete(paperId)
        const fileNames = Array.from(this.changedFilesByPaper.get(paperId) ?? [])
        this.changedFilesByPaper.delete(paperId)
        if (!this.closed) {
          const payload: { paperId: string, fileNames?: string[] } = { paperId }
          if (fileNames.length)
            payload.fileNames = fileNames
          this.emit('attachments-changed', {
            ...payload,
            moves: this.moves(paperId, fileNames),
          })
        }
      }, 850),
    )
  }

  /**
   * @description 延迟检查尚未登记的附件目录，以覆盖新论文创建与目录写入的时序差。
   * @param core PaperBrain 存储上下文。
   * @param folder 磁盘目录名。
   */
  private scheduleUnknownFolderRefresh(core: Core, folder: string): void {
    if (this.unknownFolderTimers.has(folder))
      return
    this.unknownFolderTimers.set(
      folder,
      setTimeout(() => {
        this.unknownFolderTimers.delete(folder)
        if (this.closed)
          return
        this.refreshPaperFolders(core)
        const paperId = this.paperIdsByFolder.get(folder)
        if (typeof paperId === 'string')
          this.schedulePaperRefresh(paperId)
      }, 300),
    )
  }
}
