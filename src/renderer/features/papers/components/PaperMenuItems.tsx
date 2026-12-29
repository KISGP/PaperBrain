import type * as ContextMenu from '@radix-ui/react-context-menu'
import { cn } from '@renderer/lib/cn'
import { MENU_PANEL_CLS, MENU_SEPARATOR_CLS, menuItemCls } from '@renderer/styles/menu'
import { TEXT_ATTACHMENT_KINDS, type TextAttachmentKind } from '@shared/lib/attachmentKinds'
import { type Paper } from '@shared/types'
import Overleaf from '@thesvg/react/overleaf'
import {
  Check,
  ChevronRight,
  FilePlus,
  FilePlus2,
  FolderMinus,
  FolderOpen,
  FolderPlus,
  PencilRuler,
  Pin,
  RefreshCw,
  Trash2,
  Workflow,
} from 'lucide-react'

/**
 * @description ContextMenu 与 DropdownMenu 共有的菜单原语集合（两者同名同签名，可互换渲染同一份条目）。
 */
type MenuPrimitives = Pick<
  typeof ContextMenu,
  | 'Item'
  | 'Separator'
  | 'Sub'
  | 'SubTrigger'
  | 'Portal'
  | 'SubContent'
  | 'CheckboxItem'
  | 'ItemIndicator'
>

const MENU_ITEM_CLS = menuItemCls(false)

const TEXT_ATTACHMENT_MENU = {
  note: { Icon: FilePlus, label: '新建笔记' },
  canvas: { Icon: PencilRuler, label: '新建画布' },
  whiteboard: { Icon: Workflow, label: '新建白板' },
}

/**
 * @description 行操作菜单条目：右键菜单与 hover「⋯」下拉共用，避免两处条目漂移。
 */
export function PaperMenuItems({
  M,
  p,
  groups,
  onCreateTextAttachment,
  onCreateLatex,
  onCreateOverleaf,
  onToggleGroup,
  onRemoveFromGroup,
  onDeletePaper,
  onRefreshAttachments,
  onRevealPaperFolder,
  onTogglePin,
}: {
  M: MenuPrimitives
  // 目标论文。
  p: Paper
  groups?: Array<{ id: string, name: string }>
  onCreateTextAttachment?: (id: string, kind: TextAttachmentKind) => void
  onCreateLatex?: (id: string) => void
  onCreateOverleaf?: (id: string) => void
  onToggleGroup?: (p: Paper, groupId: string, joined: boolean) => void
  onRemoveFromGroup?: (p: Paper) => void
  onDeletePaper?: (p: Paper) => void
  onRefreshAttachments?: (id: string) => void | Promise<void>
  onRevealPaperFolder?: (id: string) => void
  onTogglePin?: (p: Paper) => void
}) {
  const {
    Item,
    Separator,
    Sub,
    SubTrigger,
    Portal,
    SubContent,
    CheckboxItem,
    ItemIndicator,
  } = M
  return (
    <>
      {onRefreshAttachments
        ? (
            <Item className={MENU_ITEM_CLS} onSelect={() => void onRefreshAttachments(p.id)}>
              <RefreshCw size={13} className="text-muted" />
              刷新附件
            </Item>
          )
        : null}
      {onRevealPaperFolder
        ? (
            <Item className={MENU_ITEM_CLS} onSelect={() => onRevealPaperFolder(p.id)}>
              <FolderOpen size={13} className="text-muted" />
              资源管理器打开
            </Item>
          )
        : null}
      {onTogglePin
        ? (
            <Item className={MENU_ITEM_CLS} onSelect={() => onTogglePin(p)}>
              <Pin size={13} className={p.pinned ? 'text-accent' : 'text-muted'} />
              {p.pinned ? '取消置顶' : '置顶'}
            </Item>
          )
        : null}
      {onCreateTextAttachment && TEXT_ATTACHMENT_KINDS.map((kind) => {
        const { Icon, label } = TEXT_ATTACHMENT_MENU[kind]
        return (
          <Item key={kind} className={MENU_ITEM_CLS} onSelect={() => onCreateTextAttachment(p.id, kind)}>
            <Icon size={13} className="text-muted" />
            {label}
          </Item>
        )
      })}
      {onCreateLatex
        ? (
            <Item className={MENU_ITEM_CLS} onSelect={() => onCreateLatex(p.id)}>
              <FilePlus2 size={13} className="text-muted" />
              新建 LaTeX 项目
            </Item>
          )
        : null}
      {onCreateOverleaf
        ? (
            <Item className={MENU_ITEM_CLS} onSelect={() => onCreateOverleaf(p.id)}>
              <Overleaf aria-hidden="true" className="size-3.5 shrink-0" />
              新建 Overleaf 项目
            </Item>
          )
        : null}
      {onToggleGroup
        ? (
            <Sub>
              <SubTrigger
                className={cn(MENU_ITEM_CLS, 'data-[state=open]:bg-hover')}
              >
                <FolderPlus size={13} className="text-muted" />
                加入分组…
                <ChevronRight size={12} className="ml-auto text-faint" />
              </SubTrigger>
              <Portal>
                <SubContent className={MENU_PANEL_CLS} sideOffset={4}>
                  {(groups ?? []).length === 0
                    ? (
                        <Item
                          disabled
                          className="flex items-center gap-2 rounded px-2 py-1.5 outline-none select-none"
                        >
                          暂无分组
                        </Item>
                      )
                    : (
                        (groups ?? []).map((g) => {
                          const joined = (p.groupIds ?? []).includes(g.id)
                          return (
                            <CheckboxItem
                              key={g.id}
                              checked={joined}
                              onCheckedChange={() => onToggleGroup(p, g.id, joined)}
                              className={MENU_ITEM_CLS}
                            >
                              <span className="flex w-3 flex-none items-center justify-center">
                                <ItemIndicator>
                                  <Check size={12} className="text-accent" />
                                </ItemIndicator>
                              </span>
                              <span className="min-w-0 truncate">{g.name}</span>
                            </CheckboxItem>
                          )
                        })
                      )}
                </SubContent>
              </Portal>
            </Sub>
          )
        : null}
      {onRemoveFromGroup
        ? (
            <Item className={MENU_ITEM_CLS} onSelect={() => onRemoveFromGroup(p)}>
              <FolderMinus size={13} className="text-muted" />
              移出分组
            </Item>
          )
        : null}
      {onDeletePaper
        ? (
            <>
              <Separator className={MENU_SEPARATOR_CLS} />
              <Item
                className={cn(
                  MENU_ITEM_CLS,
                  ' text-danger-text data-highlighted:bg-danger-soft',
                )}
                onSelect={() => onDeletePaper(p)}
              >
                <Trash2 size={13} />
                删除论文
              </Item>
            </>
          )
        : null}
    </>
  )
}
