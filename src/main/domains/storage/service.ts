import type { Deps } from '../../app/backend'
import type { DbHandle } from '../../infra/db/client'
import {
  dirname,
  isAbsolute,
  join,
  parse,
  relative,
  resolve,
  sep,
} from 'node:path'
import { app } from 'electron'
import log from 'electron-log/main'
// 存储位置迁移：目标校验、冻结写入、复制、核对、配置落盘。
// 时序 = 先复制后重启：取消全部在途后台写链（翻译/下载/复制链/修复泵）→ IPC 写命令被拒 →
// SQLite 已 checkpoint → 复制期间源目录静止（total_changes 核对守卫）；配置只在复制与核对
// 成功后改写，失败或取消一律留在原位置。
import {
  copyFile,
  existsSync,
  mkdir,
  readdirSync,
  rm,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from 'fs-extra'
import { setStorageFrozen } from '../../infra/freeze'
import {
  readStorageConfig,
  writeStorageConfig,
} from '../../infra/storageConfig'
import { closeAllTabs } from '../../tabs'
import * as chatWindow from '../../windows/chatWindow'
import { cancelAllDownloads } from '../download'

const migLog = log.scope('storage')

/**
 * @description 复制外的磁盘余量缓冲（复制期间系统其他写入的兜底）。
 */
const FREE_SPACE_MARGIN = 100 * 1024 * 1024

/**
 * @description SQLite 旁路文件不复制（<库名>.sqlite-wal / -shm）：checkpoint 后库文件自洽，新位置首次打开时重建。
 */
const SKIP_SUFFIX_RE = /-wal$|-shm$/i

/**
 * @description 判定是否 SQLite 旁路文件（主库与 chats.sqlite 等独立库一并覆盖）。
 */
function isSqliteSideFile(name: string): boolean {
  return name.toLowerCase().endsWith('.sqlite')
    ? false
    : SKIP_SUFFIX_RE.test(name)
}

/**
 * @description 在用户所选上级文件夹下自动创建的数据文件夹名（预览弹窗里可改最终路径）。
 */
const PRESET_DIR_NAME = 'PaperBrain'

/**
 * @description 在所选上级文件夹下生成预设子文件夹的默认目标路径。
 * @param parent 用户通过目录选择器选中的上级文件夹绝对路径。
 * @returns 上级文件夹 + 预设子文件夹名的绝对路径。
 */
export function suggestedTarget(parent: string): string {
  return join(parent, PRESET_DIR_NAME)
}

/**
 * @description 目标位置探测结果：源体积/文件数与目标磁盘剩余空间（确认弹窗展示用）。
 */
export interface StorageProbe {
  target: string
  files: number
  bytes: number
  freeBytes: number
}

/**
 * @description 迁移进度事件载荷：phase=copy 复制中 / verify 核对中 / done 完成待重启。
 */
export interface MigrationProgress {
  phase: 'copy' | 'verify' | 'done'
  files: number
  bytes: number
  totalFiles: number
  totalBytes: number
}

let busy = false
let locked = false
let cancelRequested = false

/**
 * @description 迁移是否处于写锁状态（IPC 除 storage 自身命令外一律拒绝）。
 */
export function migrationLocked(): boolean {
  return locked
}

/**
 * @description 请求取消进行中的迁移：复制循环在下一个文件前退出并按失败路径回滚。
 * @remarks 未在迁移中调用无副作用。
 */
export function requestMigrationCancel(): void {
  if (busy)
    cancelRequested = true
}

/**
 * @description 取目录最近的存在祖先（目标尚未创建时用于探测所属磁盘）。
 */
function nearestExisting(dir: string): string {
  let cur = dir
  for (;;) {
    if (existsSync(cur))
      return cur
    const parent = dirname(cur)
    if (parent === cur)
      return cur
    cur = parent
  }
}

/**
 * @description 取目录所属磁盘的可用字节数；探测失败返回 Infinity（不拦截，复制中途失败仍会回滚）。
 */
function freeBytesAt(dir: string): number {
  try {
    const st = statfsSync(nearestExisting(dir))
    return Number(st.bavail) * Number(st.bsize)
  }
  catch {
    return Number.POSITIVE_INFINITY
  }
}

/**
 * @description 校验目标目录并归一为绝对路径。
 * @param dataDir 当前存储根。
 * @param target 用户选择的目标路径。
 * @returns 归一后的绝对路径。
 * @remarks 拒绝非绝对路径、磁盘根、与当前位置相同、位于当前位置内部或作为其上级目录的路径。
 * 目标已存在时必须是空文件夹。符号链接不计入复制范围。
 */
function normalizeTarget(dataDir: string, target: string): string {
  if (!target || !isAbsolute(target))
    throw new Error('请选择绝对路径作为存储位置')
  const current = resolve(dataDir)
  const t = resolve(target)
  // Windows 路径大小写不敏感：比较与包含判断统一按小写进行
  const isWin = process.platform === 'win32'
  const cmpCurrent = isWin
    ? current.toLowerCase()
    : current
  const cmpTarget = isWin
    ? t.toLowerCase()
    : t
  if (cmpTarget === cmpCurrent)
    throw new Error('目标位置与当前位置相同')
  if (t === parse(t).root)
    throw new Error('不能直接使用磁盘根目录，请在其中新建文件夹')
  const inside = relative(cmpCurrent, cmpTarget)
  if (inside && !inside.startsWith('..') && !isAbsolute(inside)) {
    throw new Error('目标位置不能位于当前存储位置内部')
  }
  const contains = relative(cmpTarget, cmpCurrent)
  if (contains && !contains.startsWith('..') && !isAbsolute(contains)) {
    throw new Error('目标位置不能是当前存储位置的上级目录')
  }
  if (existsSync(t)) {
    if (!statSync(t).isDirectory())
      throw new Error('目标位置不是文件夹')
    if (readdirSync(t).length > 0)
      throw new Error('目标文件夹非空，请选择空文件夹或新建一个')
  }
  return t
}

/**
 * @description 复制清单条目（相对路径 + 字节数）。
 */
interface FileEntry { rel: string, size: number }

/**
 * @description 实测目标位置可写：在目标自身（不存在时取其最近存在祖先）写入并删除一个临时文件。
 * @param dir 目标绝对路径。
 * @remarks 写权限在 Windows 上无法用 access 可靠判断，只能实际写一次；临时文件立即删除。
 */
function assertWritable(dir: string): void {
  const base = existsSync(dir)
    ? dir
    : nearestExisting(dir)
  const testFile = join(base, `.pb-write-test-${process.pid}-${Date.now()}`)
  try {
    writeFileSync(testFile, '')
    rmSync(testFile, { force: true })
  }
  catch {
    throw new Error('所选位置没有写入权限，请换一个文件夹')
  }
}

/**
 * @description 递归列出目录内的普通文件与总字节数（只读元数据，不读文件内容）。
 * @param root 根目录（必须存在）。
 * @returns files 相对路径清单；bytes 总字节数。
 * @remarks 跳过符号链接与 SQLite 旁路文件（-wal/-shm）。
 */
function listFiles(root: string): { files: FileEntry[], bytes: number } {
  const files: FileEntry[] = []
  let bytes = 0
  const visit = (dir: string, prefix: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isSymbolicLink())
        continue
      if (!prefix && isSqliteSideFile(e.name))
        continue
      const rel = prefix
        ? `${prefix}${sep}${e.name}`
        : e.name
      const abs = join(dir, e.name)
      if (e.isDirectory()) {
        visit(abs, rel)
      }
      else if (e.isFile()) {
        const size = statSync(abs).size
        files.push({ rel, size })
        bytes += size
      }
    }
  }
  visit(root, '')
  return { files, bytes }
}

/**
 * @description 探测目标位置：校验可达性并统计源体积、文件数与剩余空间。
 * @param dataDir 当前存储根。
 * @param target 目标路径。
 * @returns 归一后的目标与体积统计。
 * @remarks 目标空间不足（源体积 + 100MB 缓冲）直接抛错。
 */
export function probeTarget(dataDir: string, target: string): StorageProbe {
  const t = normalizeTarget(dataDir, target)
  assertWritable(t)
  const { files, bytes } = listFiles(dataDir)
  const freeBytes = freeBytesAt(t)
  if (freeBytes < bytes + FREE_SPACE_MARGIN) {
    throw new Error('目标磁盘剩余空间不足，请清理后重试')
  }
  return {
    target: t,
    files: files.length,
    bytes,
    freeBytes,
  }
}

/**
 * @description 把源库 WAL 落盘并截断：此后主库文件自洽，可直接复制。
 * @remarks checkpoint 报告仍有活动连接时抛错（宁可中止也不复制可能不一致的库）。
 */
function checkpoint(handle: DbHandle): void {
  const res = handle.raw.pragma('wal_checkpoint(TRUNCATE)') as Array<{
    busy?: number
  }>
  const busyCount = Array.isArray(res)
    ? Number(res[0]?.busy ?? 0)
    : 0
  if (busyCount)
    throw new Error('数据库仍有活动连接，暂时无法迁移')
}

/**
 * @description @description 等待若干毫秒（让关闭标签触发的自动保存 IPC 落盘）。
 */
function delay(ms: number): Promise<void> {
  return new Promise(r => setTimeout(r, ms))
}

/**
 * @description 连接累计变更行数（INSERT/UPDATE/DELETE 总计）：复制前后对比即「库是否被动过」。
 */
function totalChanges(handle: DbHandle): number {
  return Number(handle.raw.pragma('total_changes', { simple: true }))
}

/**
 * @description 执行迁移：冻结全部写入 → 复制 → 核对 → 改写配置。
 * @param deps 后端依赖（读写路径、提取引擎、agent 服务与事件广播）。
 * @param target 目标路径（未校验）。
 * @returns 复制与核对通过后的确认对象；配置已指向新位置，调用方负责重启应用。
 * @remarks 成功时写锁保持到进程退出；失败或取消时删除目标副本、恢复原配置与原位置运行。
 */
export async function migrateStorage(
  deps: Deps,
  target: string,
): Promise<{ ok: true }> {
  if (busy)
    throw new Error('已有迁移正在进行')
  const dataDir = deps.core.dataDir
  const probe = probeTarget(dataDir, target)
  const src = listFiles(dataDir)
  const storedConfig = readStorageConfig()
  if (storedConfig.kind !== 'ok') {
    throw new Error('存储位置配置不可用，无法开始迁移')
  }
  const cfg = storedConfig.config
  const emit = deps.emit
  busy = true
  cancelRequested = false
  try {
    // 冻结顺序：先取消不经 IPC 的在途后台写链并置冻结门（阻新批次），再关承载
    // （触发自动保存），停引擎写入，最后 checkpoint
    deps.trans.cancelAll()
    cancelAllDownloads()
    setStorageFrozen(true)
    const closedDocs = await closeAllTabs()
    if (!closedDocs)
      throw new Error('已取消存储位置迁移')
    for (const docKey of closedDocs) deps.agent.handleDocClosed(docKey)
    chatWindow.closeAll()
    deps.agent.endProcesses()
    deps.extractor.suspend()
    // 检索 worker 持有本机库读写连接：复制前停止（此后按需懒重启）
    deps.librarySearch.dispose()
    await delay(800)
    locked = true
    const changesBefore
      = totalChanges(deps.core.handle) + totalChanges(deps.core.localHandle)
    checkpoint(deps.core.handle)
    // 本机库（任务队列/版面缓存/翻译缓存/术语表/设备设置）与 chats.sqlite 一并落盘：副本自洽，旁路文件不复制
    checkpoint(deps.core.localHandle)
    checkpoint(deps.agent.chatsHandle)

    writeStorageConfig({ ...cfg, pendingCopy: probe.target })
    await mkdir(probe.target, { recursive: true })
    emit('storage-migration-progress', {
      phase: 'copy',
      files: 0,
      bytes: 0,
      totalFiles: src.files.length,
      totalBytes: src.bytes,
    } satisfies MigrationProgress)

    let doneFiles = 0
    let doneBytes = 0
    let lastEmit = 0
    for (const f of src.files) {
      if (cancelRequested)
        throw new Error('迁移已取消')
      const dest = join(probe.target, f.rel)
      await mkdir(dirname(dest), { recursive: true })
      await copyFile(join(dataDir, f.rel), dest)
      doneFiles += 1
      doneBytes += f.size
      const now = Date.now()
      if (now - lastEmit > 120) {
        lastEmit = now
        emit('storage-migration-progress', {
          phase: 'copy',
          files: doneFiles,
          bytes: doneBytes,
          totalFiles: src.files.length,
          totalBytes: src.bytes,
        } satisfies MigrationProgress)
      }
    }

    if (cancelRequested)
      throw new Error('迁移已取消')

    // 冻结核对：复制期间任一库仍有写入（后台写链漏网）即中止——宁可重试也不带不一致的副本切换
    if (totalChanges(deps.core.handle) + totalChanges(deps.core.localHandle) !== changesBefore) {
      throw new Error('迁移期间数据仍有写入，已中止迁移')
    }

    emit('storage-migration-progress', {
      phase: 'verify',
      files: doneFiles,
      bytes: doneBytes,
      totalFiles: src.files.length,
      totalBytes: src.bytes,
    } satisfies MigrationProgress)
    const copied = listFiles(probe.target)
    if (
      copied.files.length !== src.files.length
      || copied.bytes !== src.bytes
    ) {
      throw new Error(
        `复制核对不一致：源 ${src.files.length} 个文件 / ${src.bytes} 字节，目标 ${copied.files.length} 个 / ${copied.bytes} 字节`,
      )
    }

    writeStorageConfig({ dataDir: probe.target, previousDir: dataDir })
    migLog.info(`存储位置迁移完成: ${dataDir} → ${probe.target}`)
    emit('storage-migration-progress', {
      phase: 'done',
      files: doneFiles,
      bytes: doneBytes,
      totalFiles: src.files.length,
      totalBytes: src.bytes,
    } satisfies MigrationProgress)
    busy = false
    // 配置已落盘：由主进程定时重启，不依赖渲染层再发命令（完成瞬间渲染层异常也不会卡在写锁里）
    setTimeout(() => {
      app.relaunch()
      app.quit()
    }, 1200)
    return { ok: true }
  }
  catch (err) {
    migLog.warn(`存储位置迁移失败: ${String((err as Error)?.message ?? err)}`)
    try {
      await rm(probe.target, { recursive: true, force: true })
    }
    catch (e) {
      migLog.warn(
        `目标副本清理失败（可手动删除）: ${probe.target}: ${String((e as Error)?.message ?? e)}`,
      )
    }
    // 失败收尾各步独立兜底：任何一步抛错都不能跳过解冻/解锁——否则冻结门与迁移写锁
    // 常开（除白名单外全部 IPC 被拒、提取停摆），只能重启进程
    try {
      writeStorageConfig(cfg)
    }
    catch (e) {
      migLog.error(`迁移失败回写存储位置配置失败: ${String((e as Error)?.message ?? e)}`)
    }
    try {
      deps.extractor.resume()
    }
    catch (e) {
      migLog.error(`迁移失败恢复提取引擎失败: ${String((e as Error)?.message ?? e)}`)
    }
    setStorageFrozen(false)
    locked = false
    busy = false
    cancelRequested = false
    throw err
  }
}
