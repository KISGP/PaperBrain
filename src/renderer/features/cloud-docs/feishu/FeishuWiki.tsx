import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@radix-ui/react-collapsible'
import { Button } from '@renderer/components/ui/Button'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import { CLOUD_DOCS_BODY_CLS, CLOUD_DOCS_FOCUS_CLS, CLOUD_DOCS_LIST_CLS, CLOUD_DOCS_ROW_BUTTON_CLS, CLOUD_DOCS_ROW_CLS } from '@renderer/features/cloud-docs/components/layout'
import InfiniteListStates from '@renderer/features/cloud-docs/InfiniteListStates'
import { cloudDocsQueryKeys } from '@renderer/features/cloud-docs/queryKeys'
import { useQueryErrorToast } from '@renderer/features/cloud-docs/useQueryErrorToast'
import { cn } from '@renderer/lib/cn'
import { FeishuWiki as skin } from '@renderer/themes/parts/cloudDocs'
import { type FeishuFile, type FeishuWikiNode } from '@shared/cloudDocs/feishu'
import { useInfiniteQuery } from '@tanstack/react-query'
import { ChevronRight, FileText, Folder, Library } from 'lucide-react'

const ARROW_SLOT_CLASS = `grid shrink-0 place-items-center ${skin.ARROWSLOTCLASS}`

function WikiChildren({ spaceId, parentNodeToken, title, onOpenDocument }: {
  spaceId: string
  parentNodeToken?: string
  title: string
  onOpenDocument: (file: FeishuFile) => void
}) {
  const nodes = useInfiniteQuery({
    queryKey: cloudDocsQueryKeys.feishu.wikiNodes(spaceId, parentNodeToken),
    queryFn: ({ pageParam }) => window.api.feishuWikiNodes(spaceId, parentNodeToken, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextPage,
    retry: false,
  })
  const items = nodes.data?.pages.flatMap(page => page.nodes) ?? []
  useQueryErrorToast(nodes)

  return (
    <ul aria-label={`${title}的子节点`} className={skin.ul}>
      <InfiniteListStates query={nodes} hasItems={items.length > 0} loadingText="正在读取内容…" emptyText="暂无内容" as="li">
        {items.map(node => (
          <WikiNode key={node.nodeToken} node={node} spaceId={spaceId} onOpenDocument={onOpenDocument} />
        ))}
      </InfiniteListStates>
    </ul>
  )
}

function WikiBranch({ spaceId, parentNodeToken, title, onOpen, onOpenDocument }: {
  spaceId: string
  parentNodeToken?: string
  title: string
  onOpen?: () => void
  onOpenDocument: (file: FeishuFile) => void
}) {
  const Icon = parentNodeToken ? Folder : Library
  const arrow = <ChevronRight className={skin.ChevronRight} />

  return (
    <li>
      <Collapsible>
        <div className={CLOUD_DOCS_ROW_CLS}>
          {onOpen
            ? (
                <>
                  <CollapsibleTrigger asChild>
                    <Button size="icon-sm" variant="ghost" className={cn(skin.action, CLOUD_DOCS_FOCUS_CLS)} aria-label={`${title}的子节点`}>
                      {arrow}
                    </Button>
                  </CollapsibleTrigger>
                  <Button size="sm" variant="ghost" className={cn(CLOUD_DOCS_ROW_BUTTON_CLS, skin.action2)} onClick={onOpen}>
                    <FileText className={skin.FileText} />
                    <span className={cn('min-w-0', skin.label)} title={title}>{title}</span>
                  </Button>
                </>
              )
            : (
                <CollapsibleTrigger asChild>
                  <Button size="sm" variant="ghost" className={CLOUD_DOCS_ROW_BUTTON_CLS}>
                    <span className={ARROW_SLOT_CLASS} aria-hidden="true">{arrow}</span>
                    <Icon className={skin.Icon} />
                    <span className={cn('min-w-0', skin.label)} title={title}>{title}</span>
                  </Button>
                </CollapsibleTrigger>
              )}
        </div>
        <CollapsibleContent>
          <WikiChildren spaceId={spaceId} parentNodeToken={parentNodeToken} title={title} onOpenDocument={onOpenDocument} />
        </CollapsibleContent>
      </Collapsible>
    </li>
  )
}

function WikiNode({ node, spaceId, onOpenDocument }: {
  node: FeishuWikiNode
  spaceId: string
  onOpenDocument: (file: FeishuFile) => void
}) {
  const canOpen = node.objectType === 'doc' || node.objectType === 'docx'
  const open = canOpen
    ? () => onOpenDocument({ token: node.objectToken, name: node.title, type: node.objectType })
    : undefined

  if (node.hasChild)
    return <WikiBranch spaceId={spaceId} parentNodeToken={node.nodeToken} title={node.title} onOpen={open} onOpenDocument={onOpenDocument} />

  return (
    <li className={CLOUD_DOCS_ROW_CLS}>
      <Button size="sm" variant="ghost" className={CLOUD_DOCS_ROW_BUTTON_CLS} disabled={!canOpen} onClick={open}>
        <span className={ARROW_SLOT_CLASS} aria-hidden="true" />
        <FileText className={skin.FileText} />
        <span className={cn('min-w-0 flex-1 text-left', skin.label)} title={node.title}>{node.title}</span>
        {!canOpen
          ? <span className={cn('shrink-0', skin.secondary)}>暂不支持打开</span>
          : null}
      </Button>
    </li>
  )
}

/**
 * @description 在一棵树中浏览知识空间和文档。
 */
export default function FeishuWiki({ onOpenDocument }: { onOpenDocument: (file: FeishuFile) => void }) {
  const spaces = useInfiniteQuery({
    queryKey: cloudDocsQueryKeys.feishu.wikiSpaces,
    queryFn: ({ pageParam }) => window.api.feishuWikiSpaces(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextPage,
    retry: false,
  })
  const items = spaces.data?.pages.flatMap(page => page.spaces) ?? []
  useQueryErrorToast(spaces)

  return (
    <section aria-label="飞书知识库" className={CLOUD_DOCS_BODY_CLS}>
      <ScrollPane className={CLOUD_DOCS_LIST_CLS}>
        <div className={cn('min-w-0 flex-1', skin.container)}>
          <ul aria-label="知识空间" className={skin.ul2}>
            <InfiniteListStates query={spaces} hasItems={items.length > 0} loadingText="正在读取知识空间…" emptyText="当前账号没有可浏览的知识空间。" as="li">
              {items.map(space => (
                <WikiBranch key={space.spaceId} spaceId={space.spaceId} title={space.name} onOpenDocument={onOpenDocument} />
              ))}
            </InfiniteListStates>
          </ul>
        </div>
      </ScrollPane>
    </section>
  )
}
