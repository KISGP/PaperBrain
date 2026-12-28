import useAnnotations from '@renderer/features/annotations/hooks/useAnnotations'
import { type ActiveDoc } from '@renderer/features/pdf/lib/activeDoc'
import { DEFAULT_ANN_COLOR } from '@shared/lib/annColors'
import { type Annotation, type AnnotationKind, type AnnotationSegment } from '@shared/types'
import { useCallback, useState } from 'react'

/**
 * @description 为当前文档绑定批注操作并跟踪最近创建的笔迹。
 */
export function usePdfAnnotations(active: ActiveDoc) {
  const [lastCreatedInk, setLastCreatedInk] = useState<{ id: string, page: number } | null>(null)
  const [lastColor, setLastColor] = useState<string>(DEFAULT_ANN_COLOR)
  const {
    anns,
    loaded: annotationsLoaded,
    addAnnotation,
    updateAnnotation,
    deleteAnnotation,
    mergeAnnotations,
    deleteAnnotations,
  } = useAnnotations(active)
  const { paperId: pid, fileName: fname, key: docKey } = active
  const onCreateCb = useCallback(
    async (seg: AnnotationSegment, color: string, kind: AnnotationKind) => {
      if (!pid || !fname)
        return null
      return addAnnotation(pid, fname, seg, color, kind)
    },
    [pid, fname, addAnnotation],
  )
  const onUpdateCb = useCallback(
    (id: string, patch: { comment?: string, color?: string, segments?: AnnotationSegment[] }) => {
      if (!pid || !fname)
        return Promise.resolve(false)
      return updateAnnotation(docKey, id, patch)
    },
    [pid, fname, docKey, updateAnnotation],
  )
  // 画笔聚合提交：不打聚焦提示（聚合频繁落卡，抢焦点会打断连续涂写）
  const onCreatePenCb = useCallback(
    async (seg: AnnotationSegment, color: string) => {
      if (!pid || !fname)
        return null
      return addAnnotation(pid, fname, seg, color, 'ink')
    },
    [pid, fname, addAnnotation],
  )
  const onInkCreatedCb = useCallback((annotation: Annotation) => {
    const page = annotation.segments?.[0]?.page
    if (typeof page === 'number' && Number.isFinite(page))
      setLastCreatedInk({ id: annotation.id, page })
  }, [])
  const onInkAutoSelectedCb = useCallback((id: string) => {
    setLastCreatedInk(current => current?.id === id
      ? null
      : current)
  }, [])
  // 标注列表：类型/样式 patch（改为高亮/下划线、下划线直线/波浪）
  const onUpdateMetaCb = useCallback(
    (id: string, patch: { kind?: string, style?: string | null }) => {
      if (pid && fname)
        void updateAnnotation(docKey, id, patch)
    },
    [pid, fname, docKey, updateAnnotation],
  )
  // 创建取色（激活态直建/浮条点色）→ 更新会话内记忆色（工具栏激活钮着色与浮条选中环共用）
  const onPickColorCb = useCallback((color: string) => {
    setLastColor(color)
  }, [])
  const onDeleteCb = useCallback(
    (id: string) => {
      if (pid && fname)
        void deleteAnnotation(docKey, id)
    },
    [pid, fname, docKey, deleteAnnotation],
  )
  // 侧栏标注列表回调（稳定引用配合 AnnotationList 的 React.memo：几何状态更新不再波及列表）
  const onMergeCb = useCallback(
    (ids: string[]) => {
      if (pid && fname)
        void mergeAnnotations(pid, fname, ids)
    },
    [pid, fname, mergeAnnotations],
  )
  const onDeleteManyCb = useCallback(
    (ids: string[]) => {
      if (pid && fname)
        void deleteAnnotations(docKey, ids)
    },
    [pid, fname, docKey, deleteAnnotations],
  )
  const onUpdateColorCb = useCallback(
    (id: string, color: string) => {
      if (pid && fname)
        void updateAnnotation(docKey, id, { color })
    },
    [pid, fname, docKey, updateAnnotation],
  )
  const onUpdateCommentCb = useCallback(
    (id: string, comment: string) => {
      if (pid && fname)
        void updateAnnotation(docKey, id, { comment })
    },
    [pid, fname, docKey, updateAnnotation],
  )

  return {
    anns,
    annotationsLoaded,
    addAnnotation,
    updateAnnotation,
    lastCreatedInk,
    lastColor,
    onCreateCb,
    onUpdateCb,
    onCreatePenCb,
    onInkCreatedCb,
    onInkAutoSelectedCb,
    onUpdateMetaCb,
    onPickColorCb,
    onDeleteCb,
    onMergeCb,
    onDeleteManyCb,
    onUpdateColorCb,
    onUpdateCommentCb,
  }
}
