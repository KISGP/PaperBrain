/**
 * @description 附件集合缓存单点（列表行与 Inspector 附件区共读同一份）：读侧直接订阅本 store，
 * 所有增删改入口统一走 invalidateAttachments 重读 listAttachments——双缓存靠约定式
 * 手工双写同步的形态就此消灭。重读不清空已缓存条目：列表展开行正在显示这份数据，
 * 先清后拉会让可见的文件行闪成「正在读取附件…」再复原。
 */

import { type AttachmentFile } from '@shared/types'
import { create } from 'zustand'

export interface AttachEntry {
  status: 'loading' | 'ok' | 'err'
  files: AttachmentFile[]
  directories: string[]
  folder: string
  error?: string
}

// 同一论文的并发读取合并；读取期间发生的变更合并为一次后续重读。
const pendingLoads = new Map<string, { done: Promise<void>, invalidated: boolean }>()

interface AttachmentsState {
  /** 论文 id → 附件清单态（列表行与详情附件区同源） */
  byId: Record<string, AttachEntry>
  // 拉取论文附件清单；变更触发的重读需覆盖已经发出的读取。
  load: (id: string, invalidated?: boolean) => Promise<void>
}

export const useAttachmentsStore = create<AttachmentsState>((set, get) => ({
  byId: {},
  load: async (id, invalidated = false) => {
    const pending = pendingLoads.get(id)
    if (pending) {
      if (invalidated)
        pending.invalidated = true
      return pending.done
    }
    let finish!: () => void
    const done = new Promise<void>((resolve) => {
      finish = resolve
    })
    pendingLoads.set(id, { done, invalidated: false })
    const cached = get().byId[id]?.status === 'ok'
    if (!cached) {
      set(s => ({
        byId: {
          ...s.byId,
          [id]: {
            status: 'loading',
            files: [],
            directories: [],
            folder: '',
          },
        },
      }))
    }
    try {
      if (!window.api || typeof window.api.listAttachments !== 'function') {
        throw new Error('当前环境不支持附件读取')
      }
      const res = await window.api.listAttachments(id)
      if (res && 'error' in res && res.error)
        throw new Error(res.error)
      set(s => ({
        byId: {
          ...s.byId,
          [id]: {
            status: 'ok',
            files: res?.files || [],
            directories: res?.directories || [],
            folder: res?.folder || '',
          },
        },
      }))
    }
    catch (e) {
      if (cached) {
        // 静默重读失败：旧数据继续显示，不打断列表
        console.warn(`附件重读失败（保留旧数据）${id}:`, e)
      }
      else {
        set(s => ({
          byId: {
            ...s.byId,
            [id]: {
              status: 'err',
              files: [],
              directories: [],
              folder: '',
              error: String((e as Error)?.message || e),
            },
          },
        }))
      }
    }
    finally {
      const invalidatedWhileLoading = pendingLoads.get(id)?.invalidated
      pendingLoads.delete(id)
      try {
        if (invalidatedWhileLoading)
          await get().load(id)
      }
      finally {
        finish()
      }
    }
  },
}))

/**
 * @description 附件集合变更后的统一刷新入口：重读该论文附件（列表行与 Inspector 同源生效）。
 * @param id 论文 id。
 * @remarks 若读取在途，当前请求结束后再重读一次。
 */
export function invalidateAttachments(id: string): void {
  void useAttachmentsStore.getState().load(id, true)
}
