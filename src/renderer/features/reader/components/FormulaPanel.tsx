import katex from 'katex'
import { Copy } from 'lucide-react'
import { useMemo } from 'react'
import toast from 'react-hot-toast'
import { Button } from '@/components/ui/Button'
import { logger } from '@/lib/logger'

export default function FormulaPanel({
  latex,
  onLatexChange,
  formulaCount,
  locatedCount,
  isMainPdf,
}: {
  latex: string
  onLatexChange: (value: string) => void
  formulaCount: number
  locatedCount: number
  isMainPdf: boolean
}) {
  const preview = useMemo(() => {
    if (!latex.trim())
      return { html: '', error: '' }
    try {
      return {
        html: katex.renderToString(latex, {
          displayMode: true,
          output: 'htmlAndMathml',
          strict: false,
          throwOnError: false,
          trust: false,
        }),
        error: '',
      }
    }
    catch (error) {
      const message = error instanceof Error
        ? error.message
        : String(error)
      logger().warn('渲染公式预览失败:', message)
      return { html: '', error: message }
    }
  }, [latex])

  const copy = async () => {
    if (!latex)
      return
    try {
      await navigator.clipboard.writeText(latex)
      toast('已复制 LaTeX', { icon: '📋' })
    }
    catch (error) {
      logger().warn('复制公式 LaTeX 失败:', error instanceof Error
        ? error.message
        : String(error))
      toast.error('复制失败')
    }
  }

  const placeholder = !isMainPdf
    ? '可直接输入 LaTeX；PDF 公式点选仅支持主 PDF。'
    : formulaCount === 0
      ? '点击 PDF 中的展示公式即可按需识别，也可直接输入 LaTeX。'
      : locatedCount === 0
        ? '现有公式结果暂无页面位置，可直接输入 LaTeX。'
        : '点击 PDF 中的展示公式自动填入，也可在此编辑。'

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-3">
      <section className="flex min-h-0 flex-1 flex-col gap-1.5">
        <div className="flex flex-none items-center justify-between">
          <span className="text-xs font-medium text-muted">LaTeX</span>
          <Button
            variant="ghost"
            type="button"
            className="flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-xs text-muted hover:bg-hover hover:text-text disabled:cursor-default disabled:opacity-40"
            onClick={() => void copy()}
            title="复制编辑区中的 LaTeX"
            disabled={!latex}
          >
            <Copy size={13} />
            复制
          </Button>
        </div>
        <textarea
          aria-label="LaTeX 编辑区"
          value={latex}
          onChange={event => onLatexChange(event.currentTarget.value)}
          placeholder={placeholder}
          spellCheck={false}
          className="min-h-0 flex-1 resize-none rounded border border-hairline bg-chipbg p-3 font-mono text-sm leading-5 text-text outline-none placeholder:text-faint focus:border-primary"
        />
      </section>
      <section className="flex min-h-0 flex-1 flex-col gap-1.5">
        <span className="flex-none text-xs font-medium text-muted">预览</span>
        <div className="min-h-0 flex-1 overflow-auto rounded border border-hairline bg-chipbg p-3 text-text">
          {preview.error
            ? (
                <div className="whitespace-pre-wrap break-words text-xs text-danger-text">{preview.error}</div>
              )
            : preview.html
              ? (
                  // eslint-disable-next-line react/dom-no-dangerously-set-innerhtml -- KaTeX 在 trust=false 下生成预览标记。
                  <div className="min-w-max" dangerouslySetInnerHTML={{ __html: preview.html }} />
                )
              : (
                  <div className="flex h-full items-center justify-center text-center text-sm text-faint">
                    公式预览会显示在这里
                  </div>
                )}
        </div>
      </section>
    </div>
  )
}
