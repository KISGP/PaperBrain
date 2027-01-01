/**
 * @description 顶部操作行「引用」按钮：点击弹层查看论文 BibTeX，弹层内一键复制；无 DOI 或 arXiv 论文链接时置灰。
 */

import { Button } from '@renderer/components/ui/Button'
import { IconBtn } from '@renderer/features/papers/inspector/components/primitives'
import { cn } from '@renderer/lib/cn'
import { BibtexButton as skin } from '@renderer/themes/parts/papers'
import Surface from '@renderer/themes/Surface'
import { arxivIdFromUrl } from '@shared/arxiv/domain'
import { type Paper } from '@shared/types'
import { Copy, Quote, RefreshCw } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'

/**
 * @description 弹层内容状态：获取中 / 已取到文本 / 获取失败（无标识符由按钮禁用态前置拦截）。
 */
type BibtexState
  = | { kind: 'loading' }
    | { kind: 'ready', bibtex: string }
    | { kind: 'error', error?: string }

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    return
  }
  catch {
    /* 非安全上下文等场景退回传统方案 */
  }
  const ta = document.createElement('textarea')
  ta.value = text
  ta.style.position = 'fixed'
  ta.style.opacity = '0'
  document.body.appendChild(ta)
  ta.select()
  document.execCommand('copy')
  document.body.removeChild(ta)
}

/**
 * @description 详情栏顶部操作行的「引用」按钮与 BibTeX 弹层：打开弹层时按需取 BibTeX（库内缓存优先，缺失联网补抓），弹层内提供复制与失败重试。
 * @param paper 当前论文行，DOI 或 arXiv 页面链接用于判定禁用态。
 * @remarks 无 DOI/arXiv 时按钮禁用、弹层不打开；弹层锚定操作行下缘全宽展开，随面板滚动；点按钮与弹层之外关闭，复制成功后 toast 并收起弹层；挂载方须以 paper.id 作 key，切论文即重置。
 */
export default function BibtexButton({ paper }: { paper: Paper }) {
  const [open, setOpen] = useState(false)
  const [result, setResult] = useState<{
    paperId: string
    nonce: number
    value: BibtexState
  } | null>(null)
  const [nonce, setNonce] = useState(0)
  const state: BibtexState = result?.paperId === paper.id && result.nonce === nonce
    ? result.value
    : { kind: 'loading' }
  const btnRef = useRef<HTMLSpanElement | null>(null)
  const popRef = useRef<HTMLDivElement | null>(null)

  /* 弹层打开才取数；nonce 供失败重试重取 */
  useEffect(() => {
    if (!open)
      return
    let alive = true
    window.api
      .fetchPaperBibtex(paper.id)
      .then((r) => {
        if (!alive)
          return
        if (r?.bibtex) {
          setResult({
            paperId: paper.id,
            nonce,
            value: {
              kind: 'ready',
              bibtex: r.bibtex,
            },
          })
        }
        else if (r?.reason === 'no-id') {
          setResult({
            paperId: paper.id,
            nonce,
            value: {
              kind: 'error',
              error: '无 DOI 或 arXiv 论文链接，暂无法获取 BibTeX',
            },
          })
        }
        else {
          setResult({
            paperId: paper.id,
            nonce,
            value: {
              kind: 'error',
              error: r?.error,
            },
          })
        }
      })
      .catch((e) => {
        if (alive) {
          setResult({
            paperId: paper.id,
            nonce,
            value: {
              kind: 'error',
              error: String((e as Error)?.message ?? e),
            },
          })
        }
      })
    return () => {
      alive = false
    }
  }, [open, paper.id, nonce])

  /* 点按钮与弹层之外关闭 */
  useEffect(() => {
    if (!open)
      return
    const onDown = (e: PointerEvent): void => {
      const t = e.target as Node
      if (!btnRef.current?.contains(t) && !popRef.current?.contains(t))
        setOpen(false)
    }
    document.addEventListener('pointerdown', onDown)
    return () => document.removeEventListener('pointerdown', onDown)
  }, [open])

  const copy = async (): Promise<void> => {
    if (state.kind !== 'ready')
      return
    try {
      await copyText(state.bibtex)
      toast.success('已复制 BibTeX')
      setOpen(false)
    }
    catch (e) {
      toast.error(String((e as Error)?.message ?? e))
    }
  }

  const hasId = !!(paper.doi || arxivIdFromUrl(paper.url ?? ''))
  return (
    <>
      <span ref={btnRef}>
        <IconBtn
          title={hasId ? '引用 BibTeX' : '无 DOI 或 arXiv 论文链接，暂无法获取 BibTeX'}
          disabled={!hasId}
          onClick={() => {
            if (!open)
              setNonce(value => value + 1)
            setOpen(value => !value)
          }}
        >
          <Quote />
        </IconBtn>
      </span>
      {open
        ? (
            <div
              ref={popRef}
              className={cn('absolute inset-x-0 top-full z-10', skin.container)}
            >
              <Surface variant="popover" />
              {state.kind === 'loading'
                ? (
                    <div className={cn('flex items-center', skin.hint)}>
                      <RefreshCw size={13} className={skin.RefreshCw} />
                      获取中…
                    </div>
                  )
                : state.kind === 'error'
                  ? (
                      <div className={cn('flex items-start justify-between', skin.container2)}>
                        <span className={cn('min-w-0 break-all', skin.spanTextDangerText)}>
                          获取失败
                          {state.error
                            ? `：${state.error}`
                            : ''}
                        </span>
                        <Button
                          variant="ghost"
                          type="button"
                          size="xs"
                          title="重新获取"
                          className={cn('shrink-0', skin.action)}
                          onClick={() => setNonce(n => n + 1)}
                        >
                          <RefreshCw />
                          重试
                        </Button>
                      </div>
                    )
                  : (
                      <>
                        <pre className={cn('max-h-64 overflow-auto wrap-break-word whitespace-pre-wrap select-text', skin.pre)}>
                          {state.bibtex}
                        </pre>
                        <div className={cn('flex justify-end', skin.container3)}>
                          <Button
                            variant="ghost"
                            type="button"
                            size="xs"
                            className={skin.action}
                            onClick={() => void copy()}
                          >
                            <Copy />
                            复制
                          </Button>
                        </div>
                      </>
                    )}
            </div>
          )
        : null}
    </>
  )
}
