/**
 * @description 存储迁移冻结门：迁移复制期间主进程内不经 IPC 的后台写入链（附件复制、启动修复泵等）
 * 经此统一感知冻结态——新增后台写入链在批次边界检查本标志即可纳入冻结语义。
 * 只阻「发起新写入」，已在途的单个磁盘写入无法收回，由迁移的 total_changes 核对兜底。
 */

let frozen = false

/**
 * @description 置位/解除冻结门（storage/service 迁移流程调用；失败回滚路径必须解除）。
 */
export function setStorageFrozen(v: boolean): void {
  frozen = v
}

/**
 * @description 当前是否处于迁移冻结态（写类后台链在批次边界检查，冻结即放弃后续批次）。
 */
export function isStorageFrozen(): boolean {
  return frozen
}
