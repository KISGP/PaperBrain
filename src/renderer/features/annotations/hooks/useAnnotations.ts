import type { Annotation, AnnotationKind, AnnotationSegment } from '@shared/types'
import { DEFAULT_ANN_COLOR } from '@shared/lib/annColors'
// 批注数据域：anns 按 docKey 缓存 + IPC CRUD + 合并（阅读序重排）+ 批量删除。
import { useCallback, useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { listen } from '@/lib/ipc'
import { logger } from '@/lib/logger'

/**
 * @description 缓存阅读器批注并同步标注的本地操作与文库拉取结果。
 */
export default function useAnnotations(active: { key: string, paperId: string, fileName: string }) {
  const [anns, setAnns] = useState<Record<string, Annotation[]>>({})
  const annsRef = useRef(anns)
  annsRef.current = anns

  useEffect(() => {
    const { key, paperId, fileName } = active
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
  }, [active.key, active.paperId, active.fileName])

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
        const key = `${paperId}::${fileName}`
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
      const key = `${paperId}::${fileName}`
      const list = (anns[key] || []).filter(a => ids.includes(a.id))
      if (list.length < 2)
        return
      // 合并段与评论按阅读顺序重排。anns 数组是创建顺序，后创建但位置靠前的段会排错，导致引导线/卡片锚点指向靠后的段。
      // 页内顺序不能简单按 y 排（双栏论文右栏靠上的段 y 比左栏靠下的小）：先把本页各段的 x 区间并成簇（间隙 ≤3% 页宽视为同簇）
      // ——一个簇 = 单栏/通栏，簇内按 y 排；多个簇 = 多栏，左簇整列在前、右簇在后。
      const parts = list.flatMap(a =>
        (a.segments ?? []).map(s => ({ s, comment: a.comment || '' })),
      )
      const minQuadY = (s: AnnotationSegment) => Math.min(...(s.quads ?? []).map(v => v.y))
      const minQuadX = (s: AnnotationSegment) => Math.min(...(s.quads ?? []).map(v => v.x))
      const maxQuadRight = (s: AnnotationSegment) => Math.max(...(s.quads ?? []).map(v => v.x + v.w))
      const GUTTER = 0.03 // 栏间沟宽度阈值（归一化页宽）
      const byPage = new Map<number, typeof parts>()
      for (const o of parts) {
        const arr = byPage.get(o.s.page) || []
        arr.push(o)
        byPage.set(o.s.page, arr)
      }
      const ordered: typeof parts = []
      for (const page of [
        ...byPage.keys(),
      ].sort((a, b) => a - b)) {
        const items = byPage.get(page)!
        // x 区间贪心并簇（按簇 minX 递增扩展）
        const clusters: { minX: number, maxX: number, items: typeof items }[] = []
        for (const it of [...items].sort((p, q) => minQuadX(p.s) - minQuadX(q.s))) {
          const lo = minQuadX(it.s)
          const hi = maxQuadRight(it.s)
          const c = clusters.find(cl => lo <= cl.maxX + GUTTER)
          if (c) {
            c.minX = Math.min(c.minX, lo)
            c.maxX = Math.max(c.maxX, hi)
            c.items.push(it)
          }
          else {
            clusters.push({
              minX: lo,
              maxX: hi,
              items: [it],
            })
          }
        }
        clusters.sort((a, b) => a.minX - b.minX)
        for (const c of clusters) {
          c.items.sort((p, q) => minQuadY(p.s) - minQuadY(q.s) || minQuadX(p.s) - minQuadX(q.s))
        }
        for (const c of clusters) {
          for (const it of c.items) {
            ordered.push(it)
          }
        }
      }
      const segs: AnnotationSegment[] = ordered.map(o => o.s)
      const comment = ordered
        .map(o => o.comment)
        .filter(Boolean)
        .join('\n\n')
      // 合并允许混合类型：kind/style/color 取创建顺序第一条（list[0]）
      const color = list[0].color || DEFAULT_ANN_COLOR
      const kind = list[0].kind === 'underline'
        ? 'underline'
        : 'highlight'
      const style = list[0].style === 'squiggly'
        ? 'squiggly'
        : null
      try {
        const merged = await window.api.addAnnotation({
          paperId,
          fileName,
          color,
          comment,
          kind,
          style,
          segments: segs,
        })
        // 合并两段式（合并行已建 → 逐条删原行）：任一原行删除失败即回滚——
        // 删掉合并行、保留原批注，终态只有「合并成功」或「原样保留」两种，不留半成品重复
        for (const a of list) {
          const ok = await window.api.deleteAnnotation(a.id).catch(() => false)
          if (!ok) {
            await window.api.deleteAnnotation(merged.id).catch((e) => {
              logger().error(
                '[mergeAnnotations] 回滚失败',
                e instanceof Error
                  ? e.stack
                  : String(e),
              )
            })
            toast.error('合并失败，原批注已保留')
            return
          }
        }
        setAnns(m => ({
          ...m,
          [key]: [
            ...(m[key] || []).filter(a => !ids.includes(a.id)),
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
    addAnnotation,
    updateAnnotation,
    deleteAnnotation,
    mergeAnnotations,
    deleteAnnotations,
  }
}
