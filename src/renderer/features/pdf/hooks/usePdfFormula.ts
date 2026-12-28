import type React from 'react'
import { type ActiveDoc } from '@renderer/features/pdf/lib/activeDoc'
import { listen } from '@renderer/lib/ipc'
import { logger } from '@renderer/lib/logger'
import { type FormulaItem } from '@shared/types'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'

/**
 * @description 加载当前文档的公式并忽略已切换文档的识别结果。
 */
export function usePdfFormula(active: ActiveDoc, setRightPanelTab: React.Dispatch<React.SetStateAction<'agent' | 'formula'>>, setAgentPanelOpen: (open: boolean) => void) {
  const { paperId: pid, fileName: fname, key: docKey } = active
  const [formulaItems, setFormulaItems] = useState<FormulaItem[]>([])
  const [formulaEditorLatex, setFormulaEditorLatex] = useState('')
  const [isMainPdf, setIsMainPdf] = useState(false)
  const [formulaPickBusy, setFormulaPickBusy] = useState(false)
  const formulaPickSequenceRef = useRef(0)
  const activeFormulaPickRef = useRef<number | null>(null)
  const formulaSourceKey = JSON.stringify([pid ?? null, fname ?? null])
  const [previousFormulaSourceKey, setPreviousFormulaSourceKey] = useState(formulaSourceKey)
  if (previousFormulaSourceKey !== formulaSourceKey) {
    setPreviousFormulaSourceKey(formulaSourceKey)
    setFormulaPickBusy(false)
    setFormulaItems([])
    setFormulaEditorLatex('')
    setIsMainPdf(false)
  }
  const docKeyRef = useRef(docKey)
  docKeyRef.current = docKey
  useEffect(() => {
    activeFormulaPickRef.current = null
    if (!pid || !fname)
      return
    let alive = true
    let mainPdf = false
    const refresh = async () => {
      if (!mainPdf)
        return
      try {
        const result = await window.api.listFormulas(pid)
        if (!alive)
          return
        const currentPdf = result.formulas.filter(
          formula => formula.pdfName === fname,
        )
        setFormulaItems(currentPdf)
      }
      catch (error) {
        logger().warn(
          '读取公式结果失败:',
          error instanceof Error
            ? error.message
            : String(error),
        )
        if (alive)
          setFormulaItems([])
      }
    }
    const loadMainPdf = async () => {
      try {
        const attachments = await window.api.listAttachments(pid)
        if (!alive)
          return
        mainPdf = attachments.files.some(
          file => file.fileName === fname && file.isMain === true,
        )
        setIsMainPdf(mainPdf)
        if (mainPdf)
          void refresh()
      }
      catch (error) {
        logger().warn(
          '读取 PDF 附件信息失败:',
          error instanceof Error
            ? error.message
            : String(error),
        )
      }
    }
    const unlisten = listen(
      'formulas-extracted',
      ({ payload }) => {
        if (payload.paperId === pid && payload.pdfName === fname)
          void refresh()
      },
    )
    void loadMainPdf()
    return () => {
      alive = false
      unlisten()
    }
  }, [pid, fname])
  const formulasByPage = useMemo(() => {
    const byPage = new Map<number, FormulaItem[]>()
    for (const formula of formulaItems) {
      if (
        formula.paperId !== pid
        || formula.pdfName !== fname
        || !formula.region
      ) {
        continue
      }
      const pageFormulas = byPage.get(formula.page) ?? []
      pageFormulas.push(formula)
      byPage.set(formula.page, pageFormulas)
    }
    return byPage
  }, [formulaItems, pid, fname])
  const onFormulaClick = useCallback(
    (formula: FormulaItem) => {
      setFormulaEditorLatex(formula.latex)
      setRightPanelTab('formula')
      setAgentPanelOpen(true)
    },
    [setAgentPanelOpen, setRightPanelTab],
  )
  const pickFormulaAt = useCallback(
    async (target: {
      page: number
      x: number
      y: number
      pageWidth: number
      pageHeight: number
    }) => {
      if (!pid || !fname || !isMainPdf || activeFormulaPickRef.current !== null)
        return
      const requestId = ++formulaPickSequenceRef.current
      activeFormulaPickRef.current = requestId
      setFormulaPickBusy(true)
      try {
        const formula = await window.api.extractFormulaAt(
          pid,
          fname,
          target.page,
          target.x,
          target.y,
          target.pageWidth,
          target.pageHeight,
        )
        if (
          !formula
          || activeFormulaPickRef.current !== requestId
          || docKeyRef.current !== docKey
        ) {
          return
        }
        setFormulaItems(current =>
          current.some(item => item.id === formula.id)
            ? current
            : [...current, formula],
        )
        onFormulaClick(formula)
      }
      catch (error) {
        if (
          activeFormulaPickRef.current === requestId
          && docKeyRef.current === docKey
        ) {
          const message = error instanceof Error
            ? error.message
            : String(error)
          logger().warn('按需识别公式失败:', message)
          toast.error(message)
        }
      }
      finally {
        if (activeFormulaPickRef.current === requestId) {
          activeFormulaPickRef.current = null
          setFormulaPickBusy(false)
        }
      }
    },
    [
      docKey,
      fname,
      isMainPdf,
      onFormulaClick,
      pid,
    ],
  )
  const onFormulaAtClick = useCallback(
    (target: Parameters<typeof pickFormulaAt>[0]) => void pickFormulaAt(target),
    [pickFormulaAt],
  )

  return {
    formulaItems,
    formulaEditorLatex,
    setFormulaEditorLatex,
    isMainPdf,
    formulaPickBusy,
    formulasByPage,
    onFormulaClick,
    onFormulaAtClick,
  }
}
