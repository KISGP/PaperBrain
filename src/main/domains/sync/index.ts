/**
 * @description sync 域出口门面：跨域查询的同步运行态在此收敛，其他域不得深入本域内部模块。
 */

export { commands } from './commands'

export { isConflictResolutionBlocked } from './engine/conflictCommit'
export { readIntentionallyMissingAttachments, writeIntentionallyMissingAttachments } from './engine/state'
export { recoverConflictResolutionOnStartup, startScheduler } from './service'
export { isSyncRunning } from '@main/domains/sync/service'
