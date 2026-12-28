import { type LatexDocumentState, type LatexDocumentStateStore } from '@renderer/features/latex/components/LatexDockviewPanels'
import { type useLatexSettings } from '@renderer/features/latex/hooks/useLatexSettings'
import { getWorkspaceSourceKey } from '@renderer/features/latex/lib/latexWorkspacePaths'
import { logger } from '@renderer/lib/logger'
import { useCallback, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { createStore } from 'zustand/vanilla'

export const AUTOSAVE_MS = 800

/**
 * @description 未保存源码离开当前编辑状态时的用户选择。
 */
export type DirtyDecision = 'save' | 'discard' | 'cancel'

interface Options {
  paperId: string
  workspaceRoot: string
  setLoading: (loading: boolean) => void
  setLoadError: (error: string) => void
  filesPanelModeRef: React.RefObject<string>
  timerRef: React.RefObject<Map<string, ReturnType<typeof setTimeout>>>
  settings: ReturnType<typeof useLatexSettings>
}

/**
 * @description 管理文档缓冲区、串行写入和未保存确认。
 */
export function useLatexDocuments({ paperId, workspaceRoot, setLoading, setLoadError, filesPanelModeRef, timerRef, settings }: Options) {
  const { autoSaveRef, autoCompileReadyRef } = settings
  const [documentStores] = useState(() => new Map<string, LatexDocumentStateStore>())
  const [dirtyPromptOpen, setDirtyPromptOpen] = useState(false)
  const [dirtyPromptBusy, setDirtyPromptBusy] = useState(false)
  const [dirtyPromptFile, setDirtyPromptFile] = useState('')
  const [searchRevision, setSearchRevision] = useState(0)
  const diskContentsRef = useRef(new Map<string, string>())
  const missingRef = useRef(new Set<string>())
  const conflictsRef = useRef(new Map<string, string>())
  const refreshRef = useRef<() => void>(() => {})
  const register = useCallback((name: string, state: 'clean' | 'dirty' | 'release') => window.api.documentState(paperId, workspaceRoot
    ? `${workspaceRoot}/${name}`
    : name, state), [paperId, workspaceRoot])
  const activeFileRef = useRef('')
  const documentsRef = useRef<Record<string, LatexDocumentState>>({})
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve())
  const waitForSaves = useCallback(() => saveQueueRef.current.catch(() => undefined), [])
  const enqueueReplacement = useCallback((write: () => Promise<void>) => {
    const task = waitForSaves().then(write)
    saveQueueRef.current = task.catch(() => undefined)
    return task
  }, [waitForSaves])
  const dirtyDecisionResolversRef = useRef(new Map<string, (decision: DirtyDecision) => void>())
  const dirtyDecisionPromisesRef = useRef(new Map<string, Promise<DirtyDecision>>())
  const dirtyPromptQueueRef = useRef<string[]>([])
  const dirtyPromptActiveRef = useRef(false)
  const getDocumentStore = useCallback((fileName: string): LatexDocumentStateStore => {
    let store = documentStores.get(fileName)
    if (!store) {
      store = createStore<LatexDocumentState | null>(() => null)
      documentStores.set(fileName, store)
    }
    return store
  }, [documentStores])
  const updateDocument = useCallback(
    (fileName: string, update: (current: LatexDocumentState) => LatexDocumentState) => {
      const current = documentsRef.current[fileName] ?? {
        content: '',
        dirty: false,
        loading: false,
        error: '',
      }
      const next = update(current)
      if (next.dirty !== current.dirty)
        void register(fileName, next.dirty ? 'dirty' : 'clean').catch(error => logger().error('[latex] 编辑状态更新失败', error))
      documentsRef.current[fileName] = next
      if (filesPanelModeRef.current === 'search' && current.content !== next.content)
        setSearchRevision(value => value + 1)
      getDocumentStore(fileName).setState(next, true)
      if (activeFileRef.current === fileName) {
        const documentState = next
        setLoading(documentState.loading)
        setLoadError(documentState.error)
      }
    },
    [
      register,
      filesPanelModeRef,
      getDocumentStore,
      setLoading,
      setLoadError,
    ],
  )

  const setDirtyValue = useCallback(
    (fileName: string, value: boolean) => {
      updateDocument(fileName, current => ({ ...current, dirty: value }))
    },
    [updateDocument],
  )

  const clearSaveTimer = useCallback((fileName: string): void => {
    const timer = timerRef.current.get(fileName)
    if (timer)
      clearTimeout(timer)
    timerRef.current.delete(fileName)
  }, [timerRef])

  const persist = useCallback(
    async (fileName: string, text: string, force = false): Promise<boolean> => {
      const current = documentsRef.current[fileName]
      if (!current?.dirty || current.content !== text)
        return !current?.dirty
      if (!autoSaveRef.current && !force)
        return false
      let written = false
      const task = saveQueueRef.current
        .catch(() => undefined)
        .then(async () => {
          const latest = documentsRef.current[fileName]
          if (!latest?.dirty || latest.content !== text)
            return
          const key = getWorkspaceSourceKey(paperId, workspaceRoot, fileName)
          if (conflictsRef.current.has(fileName) || missingRef.current.has(fileName))
            return
          const expected = diskContentsRef.current.get(key)
          if (expected === undefined)
            throw new Error('未读取原始文件，请重新打开')
          await window.api.latexSourceSave(paperId, workspaceRoot, fileName, text, expected)
          written = true
          diskContentsRef.current.set(key, text)
        })
        .then(() => undefined)
      saveQueueRef.current = task
      try {
        await task
        const latest = documentsRef.current[fileName]
        if (!written)
          return !latest?.dirty
        if (latest?.content === text)
          setDirtyValue(fileName, false)
        return !documentsRef.current[fileName]?.dirty
      }
      catch (e) {
        const message = String((e as Error)?.message ?? e)
        logger().error(`[latex] 源码保存失败 ${fileName}: ${message}`)
        refreshRef.current()
        toast.error(`保存失败：${message}`)
        return false
      }
    },
    [
      autoSaveRef,
      paperId,
      workspaceRoot,
      setDirtyValue,
    ],
  )

  const persistCurrentExplicitly = useCallback(async (): Promise<boolean> => {
    const fileName = activeFileRef.current
    const current = documentsRef.current[fileName]
    if (!fileName || !current?.dirty)
      return true
    return persist(fileName, current.content, true)
  }, [persist])

  const persistDirtyDocuments = useCallback(async (): Promise<boolean> => {
    const dirtyFiles = Object.entries(documentsRef.current).filter(([, value]) => value.dirty)
    const results = await Promise.all(dirtyFiles.map(([fileName, value]) => persist(fileName, value.content, true)))
    return results.every(Boolean) && !Object.values(documentsRef.current).some(doc => doc.dirty)
  }, [persist])

  const openNextDirtyPrompt = useCallback((): void => {
    if (dirtyPromptActiveRef.current)
      return
    const next = dirtyPromptQueueRef.current.shift()
    if (!next)
      return
    dirtyPromptActiveRef.current = true
    setDirtyPromptFile(next)
    setDirtyPromptOpen(true)
  }, [])

  const requestDirtyDecision = useCallback((fileName: string): Promise<DirtyDecision> => {
    if (!documentsRef.current[fileName]?.dirty)
      return Promise.resolve('discard')
    const existing = dirtyDecisionPromisesRef.current.get(fileName)
    if (existing)
      return existing
    // 每个文件独立 Promise；提示框串行展示，回答只解析对应文件
    const promise = new Promise<DirtyDecision>((resolveDecision) => {
      dirtyDecisionResolversRef.current.set(fileName, resolveDecision)
    })
    dirtyDecisionPromisesRef.current.set(fileName, promise)
    dirtyPromptQueueRef.current.push(fileName)
    openNextDirtyPrompt()
    return promise
  }, [openNextDirtyPrompt])

  const answerDirtyDecision = useCallback(async (decision: DirtyDecision) => {
    if (dirtyPromptBusy)
      return
    const fileName = dirtyPromptFile
    if (!fileName)
      return
    if (decision === 'save') {
      setDirtyPromptBusy(true)
      const documentState = documentsRef.current[fileName]
      const saved = documentState
        ? await persist(fileName, documentState.content, true)
        : true
      setDirtyPromptBusy(false)
      if (!saved)
        return
    }
    else if (decision === 'discard') {
      setDirtyValue(fileName, false)
    }
    if (decision === 'cancel') {
      // 取消整条转换链：所有排队文件一并取消，避免后台提示继续弹出
      for (const resolveDecision of dirtyDecisionResolversRef.current.values()) {
        resolveDecision('cancel')
      }
      dirtyDecisionResolversRef.current.clear()
      dirtyDecisionPromisesRef.current.clear()
      dirtyPromptQueueRef.current = []
    }
    else {
      const resolveDecision = dirtyDecisionResolversRef.current.get(fileName)
      dirtyDecisionResolversRef.current.delete(fileName)
      dirtyDecisionPromisesRef.current.delete(fileName)
      resolveDecision?.(decision)
    }
    dirtyPromptActiveRef.current = false
    setDirtyPromptOpen(false)
    setDirtyPromptFile('')
    openNextDirtyPrompt()
  }, [
    dirtyPromptBusy,
    dirtyPromptFile,
    persist,
    setDirtyValue,
    openNextDirtyPrompt,
  ])

  const prepareFileForTransition = useCallback(async (fileName: string): Promise<boolean> => {
    clearSaveTimer(fileName)
    if (!documentsRef.current[fileName]?.dirty)
      return true
    if (conflictsRef.current.has(fileName) || missingRef.current.has(fileName))
      return (await requestDirtyDecision(fileName)) !== 'cancel'
    if (autoCompileReadyRef.current && autoSaveRef.current)
      return persist(fileName, documentsRef.current[fileName].content, true)
    return (await requestDirtyDecision(fileName)) !== 'cancel'
  }, [
    autoCompileReadyRef,
    autoSaveRef,
    clearSaveTimer,
    persist,
    requestDirtyDecision,
  ])

  const prepareFilesForTransition = useCallback(async (fileNames: string[]): Promise<boolean> => {
    for (const fileName of fileNames) {
      if (!(await prepareFileForTransition(fileName)))
        return false
    }
    return true
  }, [prepareFileForTransition])
  return {
    documentStores,
    dirtyPromptOpen,
    dirtyPromptBusy,
    dirtyPromptFile,
    searchRevision,
    setSearchRevision,
    diskContentsRef,
    missingRef,
    conflictsRef,
    refreshRef,
    register,
    activeFileRef,
    documentsRef,
    waitForSaves,
    enqueueReplacement,
    getDocumentStore,
    updateDocument,
    clearSaveTimer,
    persist,
    persistCurrentExplicitly,
    persistDirtyDocuments,
    requestDirtyDecision,
    answerDirtyDecision,
    prepareFileForTransition,
    prepareFilesForTransition,
  }
}
