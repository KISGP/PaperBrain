import type { AttachmentDropSources, AttachmentRevealTarget, Paper } from '@shared/types'
import type { DeletePrompt } from '../components/DeleteConfirmDialog'
import { arxivIdFromUrl } from '@shared/arxiv/domain'
import { opensInReader } from '@shared/lib/attachmentKinds'
import { useQueryClient } from '@tanstack/react-query'
// 附件操作域：列表加载、打开/定位/删除（统计确认）、重命名、外部文件拖入、任务结束自动重读。
import { useCallback, useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { useApp } from '@/app/hooks/useApp'
import { useDownloads } from '@/features/papers/store/downloads'
import { useTranslations } from '@/features/translate/store/index'
import { onDragDropEvent } from '@/lib/ipc'
import { saveSetting } from '@/lib/settings'
import { startArxivPdfDownload } from '@/store/arxivDownload'
import { invalidateAttachments, useAttachmentsStore } from '../store/attachments'

/**
 * @description 提供论文附件列表、文件操作与相关任务回调。
 * @param expandedIds 当前展开论文的 id 集合。
 * @param activatePaper 激活论文行：选中并确保附件列表展开（自动展开场景连带选中）。
 * @param allowMultipleExpanded 是否允许多篇论文同时展开。
 * @returns 附件状态及附件操作回调。
 */
export default function useAttachments(
  expandedIds: Set<string>,
  activatePaper: (id: string, allowMultiple: boolean) => void,
  allowMultipleExpanded: boolean,
) {
  const attach = useAttachmentsStore(s => s.byId)
  const [deletePrompt, setDeletePrompt] = useState<DeletePrompt | null>(null)
  const [dontAsk, setDontAsk] = useState(false)
  const [dropTargetId, setDropTargetId] = useState<string | null>(null)
  const [editing, setEditing] = useState<{ ownerId: string, name: string } | null>(null)
  const dropIdRef = useRef<string | null>(null)
  /** 新建笔记/画布的在飞守卫：请求期间再点直接忽略（双击会建出「笔记 (1).md」第二份空文件） */
  const creatingRef = useRef(false)
  const { settings } = useApp()
  const tasks = useDownloads(s => s.tasks)

  /** 重读一个论文的附件清单（缓存单点在 attachments store，列表行与 Inspector 共读） */
  const load = useCallback((id: string) => useAttachmentsStore.getState().load(id), [])

  const qc = useQueryClient()

  /**
   * @description 附件集合变更后的统一刷新：重读附件缓存单点（列表行与 Inspector 附件区同源生效）。
   * @param id 论文 id。
   * @remarks 所有增删改附件集合的入口（新建笔记/画布、删除、重命名、设主文件、任务落盘）都必须走此函数，禁止旁路自刷。
   */
  const refreshAttachments = useCallback((id: string) => invalidateAttachments(id), [])

  const onFileClick = useCallback((id: string, name: string) => {
    if (!window.api)
      return
    try {
      if (opensInReader(name) && typeof window.api.openReader === 'function') {
        // PDF / Markdown 笔记 / excalidraw 画布：在阅读窗口新标签中打开（文本附件即开即编辑）
        window.api
          .openReader(id, name)
          .catch(e => toast.error(String((e as Error)?.message || e)))
      }
      else if (typeof window.api.openAttachment === 'function') {
        // 其他类型：交给系统默认程序
        window.api
          .openAttachment(id, name)
          .catch(e => toast.error(String((e as Error)?.message || e)))
      }
    }
    catch (e) {
      toast.error(String((e as Error)?.message || e))
    }
  }, [])

  /** 新建笔记：自动命名创建 md 附件后立即进阅读窗编辑，并刷新附件列表；在飞守卫防连点双建 */
  const createNote = useCallback(
    (id: string) => {
      if (!window.api || typeof window.api.createNote !== 'function' || creatingRef.current)
        return
      creatingRef.current = true
      window.api
        .createNote(id)
        .then((res) => {
          if (!res?.name)
            return
          refreshAttachments(id)
          activatePaper(id, allowMultipleExpanded)
          window.api
            .openReader(id, res.name)
            .catch(e => toast.error(String((e as Error)?.message || e)))
        })
        .catch(e => toast.error(String((e as Error)?.message || e)))
        .finally(() => {
          creatingRef.current = false
        })
    },
    [
      expandedIds,
      activatePaper,
      allowMultipleExpanded,
      refreshAttachments,
    ],
  )

  /** 新建画布：自动命名创建 excalidraw 附件后立即进阅读窗编辑，并刷新附件列表；在飞守卫防连点双建 */
  const createCanvas = useCallback(
    (id: string) => {
      if (!window.api || typeof window.api.createCanvas !== 'function' || creatingRef.current)
        return
      creatingRef.current = true
      window.api
        .createCanvas(id)
        .then((res) => {
          if (!res?.name)
            return
          refreshAttachments(id)
          activatePaper(id, allowMultipleExpanded)
          window.api
            .openReader(id, res.name)
            .catch(e => toast.error(String((e as Error)?.message || e)))
        })
        .catch(e => toast.error(String((e as Error)?.message || e)))
        .finally(() => {
          creatingRef.current = false
        })
    },
    [
      expandedIds,
      activatePaper,
      allowMultipleExpanded,
      refreshAttachments,
    ],
  )

  /** 新建 LaTeX 项目：生成 main.tex 并在阅读窗打开工作区；在飞守卫防止重复创建 */
  const createLatexProject = useCallback(
    (id: string) => {
      if (!window.api || creatingRef.current)
        return
      creatingRef.current = true
      window.api
        .latexProjectCreate(id)
        .then((result) => {
          refreshAttachments(id)
          activatePaper(id, allowMultipleExpanded)
          return window.api.openReader(id, result.fileName).then(() => {
            toast.success(`已创建 ${result.directory}`)
          })
        })
        .catch((error: unknown) => {
          toast.error(`创建 LaTeX 项目失败：${String((error as Error)?.message ?? error)}`)
        })
        .finally(() => {
          creatingRef.current = false
        })
    },
    [
      expandedIds,
      activatePaper,
      allowMultipleExpanded,
      refreshAttachments,
    ],
  )

  /** 使用默认应用打开：交由系统默认程序处理该附件（PDF 等被阅读窗截流的类型由此获得外部打开入口） */
  const openWithDefault = useCallback((id: string, name: string) => {
    if (!window.api || typeof window.api.openAttachment !== 'function')
      return
    window.api
      .openAttachment(id, name)
      .catch(e => toast.error(String((e as Error)?.message || e)))
  }, [])

  /** 在资源管理器中定位附件文件或打开附件目录。 */
  const revealAttachment = useCallback((id: string, name: string, target: AttachmentRevealTarget = 'file') => {
    if (!window.api || typeof window.api.revealAttachment !== 'function')
      return
    window.api
      .revealAttachment(id, name, target)
      .then((res) => {
        if (res && 'error' in res && res.error)
          toast.error(res.error)
      })
      .catch(e => toast.error(String((e as Error)?.message || e)))
  }, [])

  /** 设为论文主文件：切换主后刷新该论文附件列表与图表（旧产物清理、新主重提取由后端完成） */
  const setMainFile = useCallback(
    (paperId: string, attachmentId: string) => {
      if (!window.api || typeof window.api.setMainAttachment !== 'function')
        return
      window.api
        .setMainAttachment(paperId, attachmentId)
        .then((res) => {
          if (res && 'error' in res && res.error) {
            toast.error(res.error)
            return
          }
          toast.success('已设为主文件')
          void refreshAttachments(paperId)
          void qc.invalidateQueries({
            queryKey: ['papers'],
          })
          void qc.invalidateQueries({
            queryKey: ['figures'],
          })
        })
        .catch(e => toast.error(String((e as Error)?.message || e)))
    },
    [refreshAttachments, qc],
  )

  /** 执行删除：进系统回收站（可恢复），并同步删除登记表行与图表/标注 */
  const runDelete = useCallback(
    (id: string, name: string) => {
      if (!window.api || typeof window.api.deleteAttachment !== 'function')
        return
      window.api
        .deleteAttachment(id, name)
        .then((res) => {
          if (res && 'error' in res && res.error) {
            toast.error(res.error)
            return
          }
          toast.success('已移入回收站')
          refreshAttachments(id)
        })
        .catch(e => toast.error(String((e as Error)?.message || e)))
    },
    [refreshAttachments],
  )

  /** 删除入口：有图表/标注且开启提醒时先弹确认；统计失败弹无计数版（守卫永不缺席） */
  const deleteFile = useCallback(
    (id: string, name: string) => {
      if (!window.api || typeof window.api.deleteAttachment !== 'function')
        return
      if (settings.attachmentDeleteWarn === false) {
        runDelete(id, name)
        return
      }
      void (async () => {
        try {
          const [anns, figs] = await Promise.all([
            window.api.listAnnotations(id, name),
            window.api.listFigures(id),
          ])
          const annotations = Array.isArray(anns)
            ? anns.length
            : null
          const figures = figs
            ? (figs.figures ?? []).filter(f => f.pdfName === name).length
            : null
          if (annotations == null || figures == null || annotations > 0 || figures > 0) {
            setDontAsk(false)
            setDeletePrompt({ id, name, annotations, figures })
            return
          }
        }
        catch {
          setDontAsk(false)
          setDeletePrompt({
            id,
            name,
            annotations: null,
            figures: null,
          })
          return
        }
        runDelete(id, name)
      })()
    },
    [settings.attachmentDeleteWarn, runDelete],
  )

  const confirmDelete = useCallback(() => {
    const p = deletePrompt
    if (!p)
      return
    setDeletePrompt(null)
    void (async () => {
      if (dontAsk) {
        // 偏好保存失败不影响本次删除（下次再问一次）
        await saveSetting({ attachmentDeleteWarn: false })
        void qc.invalidateQueries({
          queryKey: ['config'],
        })
      }
      runDelete(p.id, p.name)
    })()
  }, [
    deletePrompt,
    dontAsk,
    settings,
    qc,
    runDelete,
  ])

  const retryDownload = useCallback((p: Paper) => {
    const arxivId = arxivIdFromUrl(p.url ?? '')
    if (!arxivId)
      return
    // 任务表已记失败态，此处只吞 rejection 防未处理告警
    void startArxivPdfDownload(p.id, arxivId).catch(() => {})
  }, [])

  /* ---------- 附件重命名（右键菜单 → 行内编辑） ---------- */
  const startRename = useCallback((ownerId: string, name: string) => {
    setEditing({ ownerId, name })
  }, [])
  const cancelRename = useCallback(() => setEditing(null), [])
  const commitRename = useCallback(
    async (ownerId: string, oldName: string, newName: string) => {
      const nn = newName.trim()
      const oldLeaf = oldName.split(/[\\/]/).pop() ?? oldName
      if (!nn || nn === oldLeaf) {
        setEditing(null)
        return
      }
      if (!window.api || typeof window.api.renameAttachment !== 'function')
        return
      try {
        const res = await window.api.renameAttachment(ownerId, oldName, nn)
        if (res?.error) {
          toast.error(res.error)
          return
        }
        toast.success('已重命名')
        setEditing(null)
        refreshAttachments(ownerId)
      }
      catch (e) {
        toast.error(String((e as Error)?.message || e))
      }
    },
    [refreshAttachments],
  )

  /* ---------- 拖拽外部文件到论文行 → 加入该论文附件 ---------- */
  useEffect(() => {
    dropIdRef.current = dropTargetId
  }, [dropTargetId])

  /* 拖放坐标为 clientX/clientY（CSS 像素），直接命中 [data-paper-id] 的行 */
  const rowAt = useCallback((pos: { x: number, y: number } | null | undefined): string | null => {
    if (!pos || typeof document === 'undefined')
      return null
    const el = document.elementFromPoint(pos.x, pos.y) as HTMLElement | null
    const rowEl = el?.closest('[data-paper-id]') as HTMLElement | null
    return rowEl?.getAttribute('data-paper-id') || null
  }, [])

  const handleDrop = useCallback(
    async (id: string, drop: AttachmentDropSources) => {
      if (!window.api || typeof window.api.attachFile !== 'function') {
        toast.error('当前环境不支持拖拽添加')
        return
      }
      try {
        const res = await window.api.attachFile(id, drop.files, drop.directories)
        if (res?.error) {
          toast.error(res.error)
          return
        }
        const n = res?.queued || 0
        const d = res?.directoriesCreated || 0
        const s = res?.skipped?.length || 0
        if (n > 0 || d > 0)
          activatePaper(id, allowMultipleExpanded)
        if (d > 0) {
          invalidateAttachments(id)
          const message = n > 0
            ? `已添加 ${n} 个附件和 ${d} 个文件夹`
            : `已添加 ${d} 个文件夹`
          toast.success(message)
        }
        if (s > 0)
          toast.error(`${s} 个文件被跳过`)
        if (n === 0 && d === 0 && s === 0)
          toast.error('未添加任何附件')
      }
      catch (e) {
        toast.error(String((e as Error)?.message || e))
      }
    },
    [expandedIds, activatePaper, allowMultipleExpanded],
  )

  useEffect(() => {
    let un: (() => void) | undefined
    let disposed = false
    ;(() => {
      try {
        const unlisten = onDragDropEvent((event) => {
          const pl = event.payload || {}
          if (pl.type === 'enter' || pl.type === 'over') {
            setDropTargetId(rowAt(pl.position))
          }
          else if (pl.type === 'drop') {
            const target = pl.targetId
            setDropTargetId(null)
            void pl.sources
              .then((sources) => {
                if (target && (sources.files.length || sources.directories.length))
                  void handleDrop(target, sources)
              })
              .catch((error: unknown) => {
                if (target)
                  toast.error(String((error as Error)?.message ?? error))
              })
          }
          else {
            setDropTargetId(null)
          }
        }, position => rowAt(position) || dropIdRef.current)
        if (disposed)
          unlisten()
        else un = unlisten
      }
      catch {
        /* 事件桥不可用则忽略 */
      }
    })()
    return () => {
      disposed = true
      try {
        if (un)
          un()
      }
      catch {
        /* ignore */
      }
    }
  }, [rowAt, handleDrop])

  /* 下载/复制任务结束后（完成/失败清除），重读所有展开论文的附件列表（表行已同步）。 */
  const hadTask = useRef<Record<string, boolean>>({})
  useEffect(() => {
    for (const id of expandedIds) {
      const present = Object.values(tasks).some(task => task.paperId === id)
      const prev = hadTask.current[id] || false
      if (prev && !present)
        refreshAttachments(id)
      hadTask.current[id] = present
    }
  }, [tasks, expandedIds, refreshAttachments])

  /* 翻译任务结束（译文 PDF 已写盘挂行）同规则重读所有展开论文的附件列表。 */
  const transTasks = useTranslations(s => s.tasks)
  const hadTrans = useRef<Record<string, boolean>>({})
  useEffect(() => {
    for (const id of expandedIds) {
      const present = Object.values(transTasks).some(t => t.paperId === id)
      const prev = hadTrans.current[id] || false
      if (prev && !present)
        refreshAttachments(id)
      hadTrans.current[id] = present
    }
  }, [transTasks, expandedIds, refreshAttachments])

  /** 翻译页码范围确认后，乐观登记进度任务并触发后端编排；失败摘行并 toast */
  const translateFile = useCallback(
    (paperId: string, attachmentId: string, fileName: string, pageRange?: string) => {
      useTranslations.getState().start(attachmentId, paperId, fileName)
      window.api
        .translateAttachment(attachmentId, pageRange)
        .catch((e) => {
          useTranslations.getState().clear(attachmentId)
          toast.error(String((e as Error)?.message || e))
        })
    },
    [],
  )

  /** 附件右键「生成检测标注 PDF」：触发后台生成；完成/失败经事件 toast 并刷新附件列表 */
  const generateLayoutFile = useCallback((paperId: string, attachmentId: string) => {
    window.api.generateLayoutPdf(paperId, attachmentId).catch((e) => {
      toast.error(String((e as Error)?.message || e))
    })
  }, [])

  /** 附件右键「转成 Markdown」：显示提取页数，完成后提示并刷新附件列表 */
  const exportMarkdown = useCallback(
    (paperId: string, attachmentId: string, fileName: string) => {
      const toastId = toast.loading('正在准备 Markdown 导出…')
      const offFigures = window.api.on('figures-progress', (event) => {
        const progress = event.payload as {
          paperId?: string
          pdfName?: string
          page?: number
          totalPages?: number
        }
        if (progress.paperId !== paperId || progress.pdfName !== fileName)
          return
        toast.loading(`正在提取图表与参考文献 ${progress.page ?? 0}/${progress.totalPages ?? 0}`, {
          id: toastId,
        })
      })
      const offFormulas = window.api.on('formulas-progress', (event) => {
        const progress = event.payload as {
          paperId?: string
          pdfName?: string
          page?: number
          totalPages?: number
        }
        if (progress.paperId !== paperId || progress.pdfName !== fileName)
          return
        toast.loading(`正在识别公式 ${progress.page ?? 0}/${progress.totalPages ?? 0}`, {
          id: toastId,
        })
      })
      window.api
        .exportPdfToMarkdown(paperId, attachmentId)
        .then((result) => {
          toast.success(`Markdown 已生成：${result.fileName}`, { id: toastId })
          refreshAttachments(paperId)
        })
        .catch(e => toast.error(String((e as Error)?.message || e), { id: toastId }))
        .finally(() => {
          offFigures()
          offFormulas()
        })
    },
    [refreshAttachments],
  )

  useEffect(() => {
    const offs = [
      window.api.on('layout-pdf-ready', (e) => {
        const p = e.payload as { paperId: string, fileName: string }
        toast.success(`检测标注 PDF 已生成：${p.fileName}`)
        refreshAttachments(p.paperId)
      }),
      window.api.on('layout-pdf-failed', (e) => {
        const p = e.payload as { error: string }
        toast.error(`检测标注 PDF 生成失败：${p.error}`)
      }),
    ]
    return () => offs.forEach(off => off())
  }, [refreshAttachments])

  return {
    attach,
    editing,
    deletePrompt,
    dontAsk,
    setDontAsk,
    dropTargetId,
    load,
    setEditing,
    setDeletePrompt,
    onFileClick,
    createNote,
    createCanvas,
    createLatexProject,
    translateFile,
    generateLayoutFile,
    exportMarkdown,
    openWithDefault,
    revealAttachment,
    setMainFile,
    deleteFile,
    confirmDelete,
    retryDownload,
    startRename,
    cancelRename,
    commitRename,
  }
}
