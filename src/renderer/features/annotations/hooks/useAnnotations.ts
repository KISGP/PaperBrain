/**
 * @description 批注数据域：anns 按 docKey 缓存 + IPC CRUD + 合并（阅读序重排）+ 批量删除。
 */

import { listen } from '@renderer/lib/ipc'
import { logger } from '@renderer/lib/logger'
import { paperDocKey } from '@shared/docKey'
import { type Annotation, type AnnotationKind, type AnnotationSegment } from '@shared/types'
import { useCallback, useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'

/**
 * @description 缓存阅读器批注并同步标注的本地操作与文库拉取结果。
 */
export default function useAnnotations(active: { key: string, paperId: string, fileName: string }) {
  const { key, paperId, fileName } = active
  const [anns, setAnns] = useState<Record<string, Annotation[]>>({})
  const [loadedKey, setLoadedKey] = useState<string>()
  const annsRef = useRef(anns)
  const mergingRef = useRef(new Set<string>())
  annsRef.current = anns

  useEffect(() => {
    if (!paperId || !fileName)
      return
    let revision = 0
    const refresh = async () => {
      const request = ++revision
      const previous = annsRef.current[key]
      try {
        const list = await window.api.listAnnotations(paperId, fileName)
        if (revision !== request)
          return
        setAnns((state) => {
          const current = state[key]
          if (!current || current === previous)
            return { ...state, [key]: list }
          // 读取途中完成的本地编辑保留在本次快照之上。
          const before = new Map((previous ?? []).map(item => [item.id, item]))
          const next = new Map(list.map(item => [item.id, item]))
          for (const item of current) {
            if (before.get(item.id) !== item)
              next.set(item.id, item)
            before.delete(item.id)
          }
          for (const id of before.keys()) next.delete(id)
          return {
            ...state,
            [key]: [
              ...next.values(),
            ],
          }
        })
      }
      catch (error) {
        logger().error('[listAnnotations]', String(error))
        if (revision === request)
          toast.error('批注加载失败')
      }
      finally {
        if (revision === request)
          setLoadedKey(key)
      }
    }
    const unlisten = listen('sync-progress', ({ payload }) => {
      if (payload === null)
        void refresh()
    })
    void refresh()
    return () => {
      revision++
      unlisten()
    }
  }, [key, paperId, fileName])

  const addAnnotation = useCallback(
    async (
      paperId: string,
      fileName: string,
      seg: AnnotationSegment,
      color: string,
      kind: AnnotationKind,
    ) => {
      try {
        // page 由后端取 segments[0].page；segments 是唯一几何（无包围盒列）
        const a = await window.api.addAnnotation({
          paperId,
          fileName,
          color,
          comment: '',
          kind,
          // style 缺省（NULL）= 直线；波浪由右键「下划线样式」切换
          segments: [seg],
        })
        const key = paperDocKey(paperId, fileName)
        setAnns(m => ({
          ...m,
          [key]: [
            ...(m[key] || []),
            a,
          ],
        }))
        return a
      }
      catch (e) {
        logger().error('[addAnnotation]', e instanceof Error
          ? e.stack
          : String(e))
        toast.error('标注保存失败')
        return null
      }
    },
    [],
  )

  const updateAnnotation = useCallback(
    async (
      key: string,
      id: string,
      patch: {
        comment?: string
        color?: string
        kind?: string
        style?: string | null
        segments?: AnnotationSegment[]
      },
    ): Promise<boolean> => {
      try {
        const a = await window.api.updateAnnotation(id, patch)
        setAnns(m => ({
          ...m,
          [key]: (m[key] || []).map(x => (x.id === id
            ? a
            : x)),
        }))
        return true
      }
      catch {
        toast.error('保存失败')
        return false
      }
    },
    [],
  )

  const deleteAnnotation = useCallback(async (key: string, id: string) => {
    try {
      await window.api.deleteAnnotation(id)
      setAnns(m => ({
        ...m,
        [key]: (m[key] || []).filter(x => x.id !== id),
      }))
    }
    catch {
      toast.error('删除失败')
    }
  }, [])

  const mergeAnnotations = useCallback(
    async (paperId: string, fileName: string, ids: string[]) => {
      const key = paperDocKey(paperId, fileName)
      const list = (anns[key] || []).filter(a => ids.includes(a.id))
      if (list.length < 2 || list.length !== ids.length || mergingRef.current.has(key))
        return
      if (list.some(a => a.kind === 'text')) {
        toast.error('文字标注不能合并')
        return
      }
      mergingRef.current.add(key)
      try {
        const merged = await window.api.mergeAnnotations(paperId, fileName, list.map(item => item.id))
        setAnns(m => ({
          ...m,
          [key]: [
            ...(m[key] || []).filter(a => !ids.includes(a.id) && a.id !== merged.id),
            merged,
          ],
        }))
        toast.success('已合并为一条批注')
      }
      catch (e) {
        logger().error('[mergeAnnotations]', e instanceof Error
          ? e.stack
          : String(e))
        toast.error('合并失败')
      }
      finally {
        mergingRef.current.delete(key)
      }
    },
    [anns],
  )

  /** 批量删除（标注列表按钮条）：逐条删，成功的才从内存态移除 */
  const deleteAnnotations = useCallback(async (key: string, ids: string[]) => {
    const ok: string[] = []
    for (const id of ids) {
      try {
        if (await window.api.deleteAnnotation(id))
          ok.push(id)
      }
      catch {
        /* 单条失败继续 */
      }
    }
    if (ok.length < ids.length)
      toast.error(`有 ${ids.length - ok.length} 条删除失败`)
    if (ok.length) {
      setAnns(m => ({
        ...m,
        [key]: (m[key] || []).filter(a => !ok.includes(a.id)),
      }))
    }
  }, [])

  return {
    anns,
    loaded: loadedKey === key || !paperId || !fileName,
    addAnnotation,
    updateAnnotation,
    deleteAnnotation,
    mergeAnnotations,
    deleteAnnotations,
  }
}
