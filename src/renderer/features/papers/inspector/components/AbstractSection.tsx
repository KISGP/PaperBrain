import { Languages, RefreshCw } from 'lucide-react'
// 摘要：只读；整区可折叠（默认展开），无 abstract 整区不显示。
// 译文为会话内存态（随挂载实例存续），覆盖切换显示；翻译走通用单段翻译命令（按语言单位路由 + 缓存优先）。
import { useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { Button } from '@/components/ui/Button'
import { cn } from '@/lib/cn'
import { Section } from './primitives'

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
      className={cn(
        'disabled:opacity-60 absolute right-2 top-2',
        showTranslated
          ? 'text-accent hover:bg-hover'
          : 'text-muted hover:bg-hover hover:text-text',
      )}
    >
      {translating
        ? (
            <RefreshCw size={13} className="animate-spin" />
          )
        : (
            <Languages size={13} />
          )}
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
      <div className="select-text whitespace-pre-wrap text-sm leading-[1.6] text-text opacity-90">
        {showTranslated && translated
          ? translated
          : t}
      </div>
    </Section>
  )
}
