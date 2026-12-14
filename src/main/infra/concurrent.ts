/**
 * @description 限制并发下载数量；失败后停止派发并等待所有在途操作退出，再向调用方抛错。
 */
export async function forEachConcurrent<T>(items: T[], limit: number, visit: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const run = async (): Promise<void> => {
    try {
      while (next < items.length)
        await visit(items[next++])
    }
    catch (error) {
      next = items.length
      throw error
    }
  }
  const results = await Promise.allSettled(Array.from({
    length: Math.min(limit, items.length),
  }, run))
  const failed = results.find(result => result.status === 'rejected')
  if (failed)
    throw failed.reason
}
