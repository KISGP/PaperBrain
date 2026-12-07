import { listen } from '@renderer/lib/ipc'
import { logger } from '@renderer/lib/logger'
import { type AnnotationCardOrder } from '@shared/types'
import { useCallback, useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'

/**
 * @description 读取当前 PDF 各页的手动排布，提交拖动或恢复操作并处理同步刷新。
 */
export default function useAnnotationCardLayouts({ key, paperId, fileName }: { key: string, paperId: string, fileName: string }) {
  const [saved, setSaved] = useState<{ key: string, pages: Record<number, AnnotationCardOrder> }>()
  const [loadedKey, setLoadedKey] = useState<string>()
  const [pending, setPending] = useState(() => new Map<string, AnnotationCardOrder | null>())
  const savingRef = useRef(new Set<string>())
  const revisionRef = useRef(0)
  const currentKeyRef = useRef(key)
  currentKeyRef.current = key

  const refresh = useCallback(async (isCurrent: () => boolean = () => true) => {
    if (!paperId || !fileName || currentKeyRef.current !== key)
      return
    const request = ++revisionRef.current
    try {
      const pages = await window.api.listAnnotationCardLayouts(paperId, fileName)
      if (request === revisionRef.current && isCurrent())
        setSaved({ key, pages })
    }
    catch (error) {
      logger().error('[listAnnotationCardLayouts]', String(error))
      if (request === revisionRef.current && isCurrent())
        toast.error('批注卡片排布读取失败')
    }
    finally {
      if (request === revisionRef.current && isCurrent())
        setLoadedKey(key)
    }
  }, [key, paperId, fileName])

  useEffect(() => {
    if (!paperId || !fileName)
      return
    let alive = true
    const refreshIfAlive = () => void refresh(() => alive)
    const stopLayout = listen('annotation-card-layout-changed', ({ payload }) => {
      if (payload.paperId === paperId && payload.fileName === fileName)
        refreshIfAlive()
    })
    const stopSync = listen('sync-progress', ({ payload }) => {
      if (payload === null)
        refreshIfAlive()
    })
    refreshIfAlive()
    return () => {
      alive = false
      stopLayout()
      stopSync()
    }
  }, [paperId, fileName, refresh])

  const save = useCallback(async (page: number, expected: AnnotationCardOrder | null, order: AnnotationCardOrder | null) => {
    const pageKey = `${key}::${page}`
    if (savingRef.current.has(pageKey) || !paperId || !fileName)
      return
    savingRef.current.add(pageKey)
    setPending(previous => new Map(previous).set(pageKey, order))
    try {
      await window.api.saveAnnotationCardLayout(paperId, fileName, page, expected, order)
      setSaved((previous) => {
        if (previous?.key !== key)
          return previous
        const pages = { ...previous.pages }
        if (order)
          pages[page] = order
        else delete pages[page]
        return { key, pages }
      })
    }
    catch (error) {
      logger().error('[saveAnnotationCardLayout]', String(error))
      toast.error(error instanceof Error
        ? error.message
        : '批注卡片排布保存失败')
    }
    finally {
      savingRef.current.delete(pageKey)
      setPending((previous) => {
        const next = new Map(previous)
        next.delete(pageKey)
        return next
      })
      void refresh()
    }
  }, [key, paperId, fileName, refresh])

  return {
    loaded: loadedKey === key || !paperId || !fileName,
    saved: saved?.key === key
      ? saved.pages
      : undefined,
    pending,
    save,
  }
}
