import { randomUUID } from 'node:crypto'
import { lstatSync, unlinkSync } from 'node:fs'
import { isAbsolute, relative, sep } from 'node:path'
import { type Core } from '@main/infra/core'
import { writeDurably } from '@main/infra/db/durability'
import { checkDraft, documentOwner, remapDocuments } from '@main/infra/documentFiles'
import { checkedFilePath, copyExclusive, matchesFilePrefix } from '@main/infra/files/operations'
import { fileFingerprint, fileVersion, physicalIdentity } from '@main/infra/files/version'
import { attachmentPath, attachmentsRoot } from '@main/infra/paths'
import { isRecord } from '@main/infra/records'

const KEY = 'sync-path-recovery'

interface PathChange {
  kind: 'move' | 'delete'
  from: string
  to: string
  source: string
  target: string | null
  targetIdentity?: string
}

/**
 * @description 普通同步在文库事务前记录的物理文件切换。
 */
export interface PathRecoveryPlan {
  id: string
  finished: boolean
  files: PathChange[]
}

/**
 * @description 将磁盘路径转换为可跨存储根恢复的附件相对路径。
 */
function relativePath(core: Core, path: string): string {
  const rel = relative(attachmentsRoot(core.dataDir), path).split(sep).join('/')
  const [item, ...parts] = rel.split('/')
  if (!item || !parts.length || rel.startsWith('..') || isAbsolute(rel) || attachmentPath(core, item, parts.join('/')) !== path)
    throw new Error('同步恢复路径无效')
  return rel
}

/**
 * @description 校验持久化路径的条目边界并拒绝链接目录。
 */
function resolvePath(core: Core, rel: string, createParents = false): string {
  const [item, ...parts] = rel.split('/')
  if (!item || !parts.length)
    throw new Error('同步恢复路径无效')
  const path = attachmentPath(core, item, parts.join('/'))
  const checked = checkedFilePath(attachmentsRoot(core.dataDir), [item, ...parts], createParents)
  if (path !== checked)
    throw new Error('同步恢复路径越界')
  return path
}

/**
 * @description 判断是否有待完成的普通同步文件操作。
 */
export function hasPathRecovery(core: Core): boolean {
  return !!core.localHandle.raw.prepare('SELECT 1 FROM settings WHERE key=?').get(KEY)
}

/**
 * @description 创建本轮普通同步的文件恢复计划。
 */
export function newPathRecoveryPlan(): PathRecoveryPlan {
  return { id: `path:${randomUUID()}`, finished: false, files: [] }
}

/**
 * @description 将文件操作意图及其阶段写入设备库。
 */
function savePlan(core: Core, plan: PathRecoveryPlan): void {
  writeDurably(core.localHandle, () => core.localHandle.raw.prepare(
    'INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
  ).run(KEY, JSON.stringify(plan)))
}

/**
 * @description 先记录意图，再排他暂存副本，原文件保留到文库提交完成。
 */
export function stagePathChange(core: Core, plan: PathRecoveryPlan, kind: PathChange['kind'], from: string, to: string): boolean {
  if (!lstatSync(from, { throwIfNoEntry: false }))
    return false
  const sourcePath = relativePath(core, from)
  const targetPath = relativePath(core, to)
  resolvePath(core, sourcePath)
  resolvePath(core, targetPath, true)
  const source = fileFingerprint(from)
  if (!source)
    return false
  checkDraft(from)
  checkDraft(to)
  if (kind === 'move' && documentOwner(to))
    throw new Error('同步移动目标仍有编辑会话，请先关闭目标文档')
  if (fileFingerprint(to))
    throw new Error('同步文件目标已被占用，请重新同步')
  const entry: PathChange = {
    kind,
    from: sourcePath,
    to: targetPath,
    source,
    target: null,
  }
  plan.files.push(entry)
  savePlan(core, plan)
  try {
    if (fileFingerprint(from) !== source)
      throw new Error('同步文件来源已变化')
    const installed = copyExclusive(from, to, (identity) => {
      entry.targetIdentity = identity
      savePlan(core, plan)
    })
    if (fileVersion(to) !== installed || fileFingerprint(from) !== source)
      throw new Error('同步文件暂存期间内容已变化')
    entry.target = fileFingerprint(to)
    savePlan(core, plan)
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      plan.files.pop()
      savePlan(core, plan)
    }
    throw error
  }
  return true
}

/**
 * @description 在文库记录变更的同一事务中写入提交标记。
 */
export function markPathChangesCommitted(core: Core, plan: PathRecoveryPlan): void {
  if (!plan.files.length)
    return
  core.handle.raw.prepare('INSERT INTO sync_conflict_commit(slot,resolution_id) VALUES (1,?)').run(plan.id)
}

/**
 * @description 按文库提交标记补完或撤销普通同步的文件操作。
 * @remarks 无法确认归属时保留两侧文件和计划，等待用户处理后重试。
 */
export function recoverPathChanges(core: Core): void {
  const row = core.localHandle.raw.prepare('SELECT value FROM settings WHERE key=?').get(KEY) as { value: string } | undefined
  if (!row)
    return
  const value: unknown = JSON.parse(row.value)
  if (!isRecord(value) || typeof value.id !== 'string' || !/^path:[a-f0-9-]{36}$/u.test(value.id)
    || typeof value.finished !== 'boolean' || !Array.isArray(value.files)
    || !value.files.every((file: unknown) => isRecord(file) && (file.kind === 'move' || file.kind === 'delete')
      && typeof file.from === 'string' && typeof file.to === 'string' && typeof file.source === 'string'
      && (file.target === null || typeof file.target === 'string')
      && (file.targetIdentity === undefined || typeof file.targetIdentity === 'string'))) {
    throw new Error('普通同步文件恢复计划无效，请保留本机数据')
  }
  const plan = value as unknown as PathRecoveryPlan
  const marker = core.handle.raw.prepare('SELECT resolution_id FROM sync_conflict_commit WHERE slot=1').get() as { resolution_id: string } | undefined
  if (marker && marker.resolution_id !== plan.id)
    throw new Error('同步文件恢复标记与计划不一致')
  const committed = plan.finished || marker?.resolution_id === plan.id
  if (!plan.finished) {
    const files = committed
      ? plan.files
      : [...plan.files].reverse()
    for (const entry of files) {
      const from = resolvePath(core, entry.from)
      const to = resolvePath(core, entry.to)
      checkDraft(from)
      checkDraft(to)
      const source = fileFingerprint(from)
      const target = fileFingerprint(to)
      const expected = entry.target ?? entry.source
      if (!committed) {
        if (!target)
          continue
        const targetStat = lstatSync(to, { bigint: true })
        if (!entry.target && entry.targetIdentity && physicalIdentity(targetStat) === entry.targetIdentity
          && source === entry.source && matchesFilePrefix(from, to) && fileFingerprint(to) === target) {
          unlinkSync(to)
          continue
        }
        if (source !== entry.source || target !== expected)
          throw new Error(`同步回滚文件已变化，请保留两侧内容：${entry.from}`)
        unlinkSync(to)
      }
      else if (entry.kind === 'move') {
        if (target !== expected || (source && source !== entry.source))
          throw new Error(`同步移动文件已变化，请保留两侧内容：${entry.from}`)
        if (source)
          unlinkSync(from)
        remapDocuments([
          { from, to },
        ])
      }
      else {
        if ((target && target !== expected) || (source && (source !== entry.source || !target)))
          throw new Error(`同步删除文件已变化，请保留恢复内容：${entry.from}`)
        if (source)
          unlinkSync(from)
        if (target)
          unlinkSync(to)
      }
    }
    if (committed) {
      plan.finished = true
      savePlan(core, plan)
    }
  }
  if (marker) {
    writeDurably(core.handle, () => core.handle.raw.prepare(
      'DELETE FROM sync_conflict_commit WHERE slot=1 AND resolution_id=?',
    ).run(plan.id))
  }
  writeDurably(core.localHandle, () => core.localHandle.raw.prepare('DELETE FROM settings WHERE key=?').run(KEY))
}
