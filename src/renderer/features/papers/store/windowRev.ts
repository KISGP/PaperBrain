/**
 * @description 论文窗口纪元：结构性变更（增删、成员关系、批量操作）后递增，所有窗口查询重置到首屏并按可视区重新取数。
 */

import { create } from 'zustand'

interface PaperWindowRevState {
  /** 纪元号（窗口查询键的一部分） */
  rev: number
  /** 行级补丁计数（缓存就地更新后用于重建行映射） */
  patch: number
  bump: () => void
  bumpPatch: () => void
}

/**
 * @description 窗口纪元状态（供窗口查询订阅；只承载失效信号，不存业务数据）。
 */
export const usePaperWindowRev = create<PaperWindowRevState>(set => ({
  rev: 0,
  patch: 0,
  bump: () => set(s => ({ rev: s.rev + 1 })),
  bumpPatch: () => set(s => ({ patch: s.patch + 1 })),
}))

/**
 * @description 递增窗口纪元：论文集合或排序依据发生结构性变化时调用。
 */
export function bumpPaperWindow(): void {
  usePaperWindowRev.getState().bump()
}

/**
 * @description 递增行级补丁计数：窗口缓存就地更新后，行映射按新数据重建。
 */
export function bumpPaperPatch(): void {
  usePaperWindowRev.getState().bumpPatch()
}
