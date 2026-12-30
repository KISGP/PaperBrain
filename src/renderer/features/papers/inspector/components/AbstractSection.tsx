/**
 * @description 摘要：只读；整区可折叠（默认展开），无 abstract 整区不显示。
 * 译文为会话内存态（随挂载实例存续），覆盖切换显示；翻译走通用单段翻译命令（按语言单位路由 + 缓存优先）。
 */

import { Button } from '@renderer/components/ui/Button'
import { Section } from '@renderer/features/papers/inspector/components/primitives'
import { cn } from '@renderer/lib/cn'
import { AbstractSection as skin } from '@renderer/themes/parts/papers'
import { Languages, RefreshCw } from 'lucide-react'
import { useRef, useState } from 'react'
import toast from 'react-hot-toast'

export default function AbstractSection({
  text,
  collapsed,
  onToggle,
}: {
  text?: string
  collapsed?: boolean
  onToggle?: () => void
}) {
  const t = (text || '').trim()
  const [translated, setTranslated] = useState<string | null>(null)
  const [showTranslated, setShowTranslated] = useState(false)
  const [translating, setTranslating] = useState(false)
  const inFlightRef = useRef(false)
  if (!t)
    return null

  /* 有译文则切原文/译文；否则请求翻译。in-flight ref 同步去重，state 异步挡不住同帧连点。 */
  const onTranslate = () => {
    if (translated) {
      setShowTranslated(v => !v)
      return
    }
    if (inFlightRef.current)
      return
    inFlightRef.current = true
    setTranslating(true)
    void window.api
      .translateSelection(t)
      .then((r) => {
        if (r.ok && r.text && r.text.trim()) {
          setTranslated(r.text)
          setShowTranslated(true)
        }
        else {
          toast.error(r.ok
            ? '翻译结果为空'
            : (r.error ?? '翻译失败'))
        }
      })
      .catch((e) => {
        toast.error(`翻译失败：${String((e as Error)?.message ?? e)}`)
      })
      .finally(() => {
        inFlightRef.current = false
        setTranslating(false)
      })
  }

  /* 折叠态不显示按钮；译文态 accent 高亮并切 title。 */
  const action = !collapsed && (
    <Button
      variant="ghost"
      type="button"
      title={showTranslated ? '显示原文' : '翻译摘要'}
      aria-label={showTranslated ? '显示原文' : '翻译摘要'}
      disabled={translating}
      onClick={onTranslate}
      size="icon-sm"
      className={cn('absolute top-2 right-2', showTranslated && skin.accent)}
    >
      {translating
        ? <RefreshCw className={skin.RefreshCw} />
        : <Languages />}
    </Button>
  )

  return (
    <Section
      label="摘要"
      action={action}
      collapsible
      collapsed={collapsed}
      onToggle={onToggle}
    >
      <div className={cn('whitespace-pre-wrap select-text', skin.container)}>
        {showTranslated && translated
          ? translated
          : t}
      </div>
    </Section>
  )
}
