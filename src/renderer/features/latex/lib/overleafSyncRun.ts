import { type OverleafSyncPause } from '@shared/overleaf'
import { createStore, type StoreApi } from 'zustand/vanilla'

/**
 * @description Overleaf 同步流程所处阶段；idle 之外视为同步进行中。
 */
export type LatexOverleafSyncPhase = 'idle' | 'checking' | 'planning' | 'confirm' | 'executing'

/**
 * @description 工作区的 Overleaf 同步运行状态，顶栏同步入口与同步面板共用。
 */
export interface LatexOverleafSyncRunState {
  // 顶栏与面板同步入口投递的触发序号。
  runToken: number
  // 同步面板已处理的触发序号；工作区重挂载后不重放旧触发。
  handledToken: number
  // 同步流程所处阶段。
  phase: LatexOverleafSyncPhase
  // 上次检查后仍需处理的文件数。
  pending: number
  // 空闲时的最近结果和执行中的进度。
  outcome: 'none' | 'current' | 'failed' | 'expired' | OverleafSyncPause['paused']
  progress: string
  edited: boolean
}

/**
 * @description 创建工作区级的 Overleaf 同步运行状态存储。
 * @returns 初始空闲且无待处理触发的存储。
 */
export function createOverleafSyncRunStore(): StoreApi<LatexOverleafSyncRunState> {
  return createStore<LatexOverleafSyncRunState>(() => ({
    runToken: 0,
    handledToken: 0,
    phase: 'idle',
    pending: 0,
    outcome: 'none',
    progress: '',
    edited: false,
  }))
}
