import { type DbHandle } from '@main/infra/db/client'
import { writeDurably } from '@main/infra/db/durability'
import { isRecord } from '@main/infra/records'
import log from 'electron-log/main'

/**
 * @description 记录可能已改变任一侧的路径。仅在确认两侧一致或操作成功后与基线一并解除保护。
 */
export class OverleafRecovery {
  private readonly key: string
  private readonly pending: Map<string, string>

  constructor(private readonly handle: DbHandle, paperId: string, root: string, projectId: string) {
    this.key = `overleaf-pending:${JSON.stringify([paperId, root, projectId])}`
    const row = handle.raw.prepare('SELECT value FROM settings WHERE key=?').get(this.key) as { value: string } | undefined
    try {
      const data: unknown = row
        ? JSON.parse(row.value)
        : {}
      if (!isRecord(data) || Object.values(data).some(value => typeof value !== 'string'))
        throw new Error('待核实路径格式无效')
      this.pending = new Map(Object.entries(data as Record<string, string>))
    }
    catch (error) {
      log.error('Overleaf 恢复记录损坏', error)
      throw new Error('无法读取上次同步的恢复记录，已暂停写入')
    }
  }

  /**
   * @description 当前未确认的文件和操作阶段。
   */
  get entries(): ReadonlyMap<string, string> {
    return this.pending
  }

  /**
   * @description 任何实际修改之前先持久化，失败时中止该文件操作。
   */
  begin(path: string, runId: number, stage: string): void {
    this.pending.set(path, `${runId}:${stage}`)
    writeDurably(this.handle, () => this.save())
  }

  /**
   * @description 仅由保存基线的同一事务调用。
   */
  finish(paths: Iterable<string>): void {
    for (const path of paths)
      this.pending.delete(path)
    this.save()
  }

  /**
   * @description 设备库按论文、工作区和项目隔离记录。
   */
  private save(): void {
    if (this.pending.size === 0) {
      this.handle.raw.prepare('DELETE FROM settings WHERE key=?').run(this.key)
      return
    }
    this.handle.raw.prepare('INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run(this.key, JSON.stringify(Object.fromEntries(this.pending)))
  }
}
