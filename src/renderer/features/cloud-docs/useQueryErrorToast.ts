import { useEffect } from 'react'
import toast from 'react-hot-toast'

/**
 * @description 查询进入失败状态时显示错误提示。
 */
export function useQueryErrorToast({ error, isError }: { error: Error | null, isError: boolean }): void {
  useEffect(() => {
    if (isError && error)
      toast.error(error.message)
  }, [error, isError])
}
