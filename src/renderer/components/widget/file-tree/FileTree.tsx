import { type FileTreeNode, type FileTreeProps } from '@renderer/components/widget/file-tree/types'
import { Fragment, type ReactNode, useCallback, useState } from 'react'

function DeferredChildren({ render }: { render: () => ReactNode }) {
  return render()
}

/**
 * @description 无 UI 文件树：负责递归渲染、目录深度与实例内折叠状态。
 * @param props 节点树与目录、文件行渲染器。
 */
export default function FileTree<TData>({
  nodes,
  initiallyCollapsed = false,
  deferChildren = false,
  revealPath,
  renderDirectory,
  renderFile,
}: FileTreeProps<TData>) {
  const [treeState, setTreeState] = useState<{
    collapsedPaths: Set<string>
    revealPath: string | undefined
  }>(() => {
    const paths = new Set<string>()
    if (initiallyCollapsed) {
      const collect = (items: FileTreeNode<TData>[]): void => {
        for (const node of items) {
          if (node.kind !== 'directory')
            continue
          paths.add(node.path)
          collect(node.children)
        }
      }
      collect(nodes)
    }
    return {
      collapsedPaths: paths,
      revealPath: undefined,
    }
  })

  if (treeState.revealPath !== revealPath) {
    setTreeState((current) => {
      const next = new Set(current.collapsedPaths)
      if (revealPath) {
        for (const path of current.collapsedPaths) {
          if (revealPath === path || revealPath.startsWith(`${path}/`))
            next.delete(path)
        }
      }
      return {
        collapsedPaths: next,
        revealPath,
      }
    })
  }
  const collapsedPaths = treeState.collapsedPaths

  const toggleFolder = useCallback((path: string) => {
    setTreeState((current) => {
      const next = new Set(current.collapsedPaths)
      if (next.has(path))
        next.delete(path)
      else next.add(path)
      return {
        ...current,
        collapsedPaths: next,
      }
    })
  }, [])

  const renderNodes = (items: FileTreeNode<TData>[], depth: number): ReactNode =>
    items.map((node) => {
      if (node.kind === 'file') {
        return <Fragment key={`file:${node.path}`}>{renderFile({ node, depth })}</Fragment>
      }

      const collapsed = collapsedPaths.has(node.path)
      const children = deferChildren
        ? <DeferredChildren render={() => renderNodes(node.children, depth + 1)} />
        : collapsed
          ? null
          : renderNodes(node.children, depth + 1)
      return (
        <Fragment key={`directory:${node.path}`}>
          {renderDirectory({
            node,
            depth,
            collapsed,
            toggle: () => toggleFolder(node.path),
            children,
          })}
        </Fragment>
      )
    })

  return <>{renderNodes(nodes, 0)}</>
}
