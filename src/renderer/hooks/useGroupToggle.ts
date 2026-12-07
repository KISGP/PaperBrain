/**
 * @description 行级「加入分组…」子菜单的进出组回调：勾选即提交，失败 toast（载荷刷新由 useApp 动作负责）。
 */

import { useApp } from '@renderer/app/hooks/useApp'
import { type Paper } from '@shared/types'
import { useCallback } from 'react'
import toast from 'react-hot-toast'

/**
 * @description 返回 (paper, groupId, joined) 回调：joined=true 提交移出，否则加入。
 */
export function useGroupToggle() {
  const { addToGroup, removeFromGroup } = useApp()
  return useCallback(
    (paper: Paper, groupId: string, joined: boolean): void => {
      const action = joined
        ? removeFromGroup(groupId, paper.id)
        : addToGroup(groupId, [paper.id])
      action.catch(e => toast.error(String((e as Error)?.message || e)))
    },
    [addToGroup, removeFromGroup],
  )
}
