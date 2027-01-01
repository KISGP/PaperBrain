import { insertEmptyMath } from '@renderer/features/markdown/tiptap/math'
import { cn } from '@renderer/lib/cn'
import { MarkdownToolbar as skin } from '@renderer/themes/parts/markdown'
import Surface from '@renderer/themes/Surface'
import { type Editor, useEditorState } from '@tiptap/react'
import { BubbleMenu } from '@tiptap/react/menus'
import { Baseline, Bold, Code, FoldVertical, Heading2, Heading3, Highlighter, Italic, Link2, List, ListOrdered, ListTree, PaintBucket, Pin, PinOff, Plus, Search, Sigma, SquareSigma, Strikethrough, Subscript as SubscriptIcon, Superscript as SuperscriptIcon, Table as TableIcon, TextQuote, Workflow, X } from 'lucide-react'
import { type ElementType, useState } from 'react'

/**
 * @description 文字颜色盘（清除走 unsetColor 回到默认）。
 */
const TEXT_COLORS = [
  '#323130',
  '#b02a2a',
  '#c25e00',
  '#98671a',
  '#2e7d32',
  '#1a7f7f',
  '#16608f',
  '#6a4ea3',
  '#8a8f98',
]
/**
 * @description 背景高亮色盘（清除走 unsetBackgroundColor）。
 */
const BG_COLORS = [
  '#fff3bf',
  '#ffe8cc',
  '#ffd6d6',
  '#d3f9d8',
  '#d0ebff',
  '#e5dbff',
  '#f1f3f5',
]

/**
 * @description 格式栏图标按钮：onMouseDown preventDefault 保住编辑器选区（点击不吞选区、面板内输入不失焦）。
 */
export function BubbleButton({
  icon: Icon,
  title,
  active,
  onRun,
}: {
  icon: ElementType
  title: string
  active?: boolean
  onRun: () => void
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onMouseDown={(e) => {
        e.preventDefault()
        onRun()
      }}
      className={
        cn('flex cursor-pointer items-center justify-center', skin.buttonBorder0, active ? skin.button : skin.secondary)
      }
    >
      <Icon size={14} />
    </button>
  )
}

/**
 * @description 色板圆点：选中态描边；点击应用对应颜色。
 */
function ColorSwatch({
  color,
  title,
  active,
  onPick,
}: {
  color: string
  title: string
  active: boolean
  onPick: () => void
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onMouseDown={(e) => {
        e.preventDefault()
        onPick()
      }}
      className={
        cn('cursor-pointer', skin.button2, active ? skin.button3 : '')
      }
      style={{ backgroundColor: color }}
    />
  )
}

/**
 * @description 工具栏行内联子面板 id：null=主行；link=链接输入；text/bg=对应色板；insert=插入面板。
 */
type ToolbarPanel = null | 'text' | 'bg' | 'insert'

/**
 * @description 工具栏行宿主形态：float=选区浮现的 BubbleMenu 外壳；dock=常驻吸顶条外壳。
 */
type ToolbarVariant = 'float' | 'dock'

/**
 * @description ToolbarRow 的宿主状态与回调（float/dock 两形态共用同一行内容）。
 */
interface ToolbarRowProps {
  editor: Editor
  variant: ToolbarVariant
  /** 常驻态（吸顶固定条） */
  pinned: boolean
  onTogglePinned: () => void
  /** 目录侧边栏展开态与开关（调用方持有） */
  tocOpen: boolean
  onToggleToc: () => void
  /** 查找面板展开态与开关（core 持有，面板本体为编辑区右上浮条） */
  findOpen: boolean
  onToggleFind: () => void
}

/**
 * @description 统一工具栏行：行内样式 + 结构块 + 插入面板 + 分隔 + 图钉（常驻切换）+ 目录 + 查找。
 */
/** 文字/背景色板子面板：两态仅清单与链式命令不同。 */
function ColorPanel({
  editor,
  kind,
  current,
  close,
}: {
  editor: Editor
  kind: 'text' | 'bg'
  current: string
  close: () => void
}) {
  const colors = kind === 'text'
    ? TEXT_COLORS
    : BG_COLORS
  return (
    <div className={cn('flex items-center', skin.container)}>
      {colors.map(c => (
        <ColorSwatch
          key={c}
          color={c}
          title={kind === 'text'
            ? `文字颜色 ${c}`
            : `背景色 ${c}`}
          active={current === c}
          onPick={() => {
            if (kind === 'text')
              editor.chain().focus().setColor(c).run()
            else editor.chain().focus().setBackgroundColor(c).run()
            close()
          }}
        />
      ))}
      <span className={cn('h-4 w-px flex-none', skin.spanBgHairline)} />
      <BubbleButton
        icon={X}
        title="清除颜色"
        onRun={() => {
          if (kind === 'text')
            editor.chain().focus().unsetColor().run()
          else editor.chain().focus().unsetBackgroundColor().run()
          close()
        }}
      />
    </div>
  )
}

/** 插入子面板：表格/折叠块/行内公式/块级公式/Mermaid 图（同构按钮，仅载荷不同）。 */
function InsertPanel({ editor, close }: { editor: Editor, close: () => void }) {
  const insert = (content: Record<string, unknown>) => {
    editor.chain().focus().insertContent(content).run()
    close()
  }
  const insertMath = (type: 'math_inline' | 'math_display') => {
    editor.chain().focus().run()
    insertEmptyMath(editor, type)
    close()
  }
  // 插入空 Mermaid 源码块并将光标置于源码末尾。
  const insertMermaid = () => {
    editor.chain().focus().insertMermaid('').run()
    close()
  }
  return (
    <div className={cn('flex items-center', skin.container2)}>
      <BubbleButton
        icon={TableIcon}
        title="插入表格（3×3 含表头行）"
        onRun={() => {
          editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
          close()
        }}
      />
      <BubbleButton
        icon={FoldVertical}
        title="插入折叠块"
        onRun={() =>
          insert({
            type: 'details',
            content: [
              {
                type: 'detailsSummary',
                content: [
                  { type: 'text', text: '摘要' },
                ],
              },
              {
                type: 'detailsContent',
                content: [
                  { type: 'paragraph' },
                ],
              },
            ],
          })}
      />
      <BubbleButton
        icon={Sigma}
        title="插入行内公式"
        onRun={() => insertMath('math_inline')}
      />
      <BubbleButton
        icon={SquareSigma}
        title="插入块级公式"
        onRun={() => insertMath('math_display')}
      />
      <BubbleButton
        icon={Workflow}
        title="插入 Mermaid 图"
        onRun={insertMermaid}
      />
    </div>
  )
}

export function ToolbarRow({
  editor,
  variant,
  pinned,
  onTogglePinned,
  tocOpen,
  onToggleToc,
  findOpen,
  onToggleFind,
}: ToolbarRowProps) {
  // 浮条内联子面板：null=主行；text/bg=对应色板；insert=插入面板
  const [panel, setPanel] = useState<ToolbarPanel>(null)
  // v3 useEditor 默认不随事务重渲染：激活态/当前颜色经 useEditorState 订阅（深比较去抖）
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive('bold'),
      italic: e.isActive('italic'),
      strike: e.isActive('strike'),
      inlineCode: e.isActive('inlineCode'),
      highlight: e.isActive('highlight'),
      subscript: e.isActive('subscript'),
      superscript: e.isActive('superscript'),
      hyperlink: e.isActive('hyperlink'),
      h2: e.isActive('heading', { level: 2 }),
      h3: e.isActive('heading', { level: 3 }),
      quote: e.isActive('blockquote'),
      ul: e.isActive('bulletList'),
      ol: e.isActive('orderedList'),
      color: String(e.getAttributes('textStyle').color ?? ''),
      bgColor: String(e.getAttributes('textStyle').backgroundColor ?? ''),
    }),
  })
  const closePanel = () => setPanel(null)
  // dock 形态高度由宿主锁定（h-10，与目录头部对齐）；子面板绝对定位下拉，不撑高横条
  const boxCls
    = variant === 'dock'
      ? 'markdown-tools relative h-full'
      : 'canvas-tools'
  const mainRowCls
    = variant === 'dock'
      ? `flex h-full items-center ${skin.mainRowCls}`
      : `flex items-center ${skin.mainRowCls2}`
  const panelRowCls
    = variant === 'dock'
      ? `absolute left-0 right-0 top-full z-10 flex items-center justify-center ${skin.panelRowCls}`
      : `flex items-center ${skin.panelRowCls2}`
  return (
    <div className={cn('flex flex-col', boxCls)}>
      <Surface variant={variant === 'dock'
        ? 'toolbar'
        : 'floating'}
      />
      {/* 主行：始终可见；子面板钮再点收起 */}
      <div className={mainRowCls}>
        <BubbleButton
          icon={Bold}
          title="粗体"
          active={s.bold}
          onRun={() => editor.chain().focus().toggleBold().run()}
        />
        <BubbleButton
          icon={Italic}
          title="斜体"
          active={s.italic}
          onRun={() => editor.chain().focus().toggleItalic().run()}
        />
        <BubbleButton
          icon={Strikethrough}
          title="删除线"
          active={s.strike}
          onRun={() => editor.chain().focus().toggleStrike().run()}
        />
        <BubbleButton
          icon={Code}
          title="行内代码"
          active={s.inlineCode}
          onRun={() => editor.chain().focus().toggleInlineCode().run()}
        />
        <BubbleButton
          icon={Highlighter}
          title="高亮"
          active={s.highlight}
          onRun={() => editor.chain().focus().toggleHighlight().run()}
        />
        <BubbleButton
          icon={SubscriptIcon}
          title="下标"
          active={s.subscript}
          onRun={() => editor.chain().focus().toggleSubscript().run()}
        />
        <BubbleButton
          icon={SuperscriptIcon}
          title="上标"
          active={s.superscript}
          onRun={() => editor.chain().focus().toggleSuperscript().run()}
        />
        <BubbleButton
          icon={Link2}
          title="链接"
          active={s.hyperlink}
          onRun={() => editor.chain().focus().openCreateHyperlinkPopover().run()}
        />
        <span className={cn('h-4 w-px flex-none', skin.spanBgHairline)} />
        <BubbleButton
          icon={Baseline}
          title="文字颜色"
          active={!!s.color}
          onRun={() => setPanel(p => (p === 'text'
            ? null
            : 'text'))}
        />
        <BubbleButton
          icon={PaintBucket}
          title="背景色"
          active={!!s.bgColor}
          onRun={() => setPanel(p => (p === 'bg'
            ? null
            : 'bg'))}
        />
        <span className={cn('h-4 w-px flex-none', skin.spanBgHairline)} />
        <BubbleButton
          icon={Heading2}
          title="二级标题"
          active={s.h2}
          onRun={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
        />
        <BubbleButton
          icon={Heading3}
          title="三级标题"
          active={s.h3}
          onRun={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
        />
        <BubbleButton
          icon={TextQuote}
          title="引用"
          active={s.quote}
          onRun={() => editor.chain().focus().toggleBlockquote().run()}
        />
        <BubbleButton
          icon={List}
          title="无序列表"
          active={s.ul}
          onRun={() => editor.chain().focus().toggleBulletList().run()}
        />
        <BubbleButton
          icon={ListOrdered}
          title="有序列表"
          active={s.ol}
          onRun={() => editor.chain().focus().toggleOrderedList().run()}
        />
        <span className={cn('h-4 w-px flex-none', skin.spanBgHairline)} />
        <BubbleButton
          icon={Plus}
          title="插入"
          active={panel === 'insert'}
          onRun={() => setPanel(p => (p === 'insert'
            ? null
            : 'insert'))}
        />
        <span className={cn('h-4 w-px flex-none', skin.spanBgHairline)} />
        <BubbleButton
          icon={pinned ? PinOff : Pin}
          title={
            pinned ? '取消常驻（回到选区浮现）' : '常驻（固定在编辑区顶部）'
          }
          active={pinned}
          onRun={onTogglePinned}
        />
        <BubbleButton
          icon={ListTree}
          title="目录"
          active={tocOpen}
          onRun={onToggleToc}
        />
        <BubbleButton
          icon={Search}
          title="查找替换"
          active={findOpen}
          onRun={onToggleFind}
        />
      </div>
      {/* 子面板第二行：展开在主行下方（dock 形态为下拉浮层），再点对应主行钮收起 */}
      {panel !== null
        ? (
            <div className={panelRowCls}>
              {variant === 'dock' && <Surface variant="toolbar" />}
              {panel === 'text' || panel === 'bg'
                ? (
                    <ColorPanel
                      editor={editor}
                      kind={panel}
                      current={panel === 'text'
                        ? s.color
                        : s.bgColor}
                      close={closePanel}
                    />
                  )
                : (
                    <InsertPanel editor={editor} close={closePanel} />
                  )}
            </div>
          )
        : null}
    </div>
  )
}

/**
 * @description 选区浮现的工具栏外壳（未常驻形态）：选中文字时弹出统一工具栏行。
 */
export function FloatingToolbar(props: Omit<ToolbarRowProps, 'variant'>) {
  return (
    <BubbleMenu editor={props.editor} options={{ placement: 'top', offset: 8 }}>
      <ToolbarRow {...props} variant="float" />
    </BubbleMenu>
  )
}
