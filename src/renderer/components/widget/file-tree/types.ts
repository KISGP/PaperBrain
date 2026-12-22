import { type ReactNode } from 'react'

/**
 * @description 文件树目录节点。
 */
export interface FileTreeDirectoryNode<TData> {
  // 节点类型标记。
  kind: 'directory'
  // 目录相对路径，也是折叠状态的键。
  path: string
  // 目录名称。
  name: string
  // 当前目录的子节点。
  children: FileTreeNode<TData>[]
}

/**
 * @description 文件树文件节点及其调用方数据。
 */
export interface FileTreeFileNode<TData> {
  // 节点类型标记。
  kind: 'file'
  // 文件相对路径，也是 React 节点的键。
  path: string
  // 文件名称。
  name: string
  // 调用方持有的业务数据。
  data: TData
}

/**
 * @description 文件树中的目录或文件节点。
 */
export type FileTreeNode<TData> = FileTreeDirectoryNode<TData> | FileTreeFileNode<TData>

/**
 * @description 文件树目录行渲染参数。
 */
export interface FileTreeDirectoryRenderArgs<TData> {
  // 当前目录节点。
  node: FileTreeDirectoryNode<TData>
  // 从根节点开始计算的目录深度。
  depth: number
  // 当前目录是否收起。
  collapsed: boolean
  // 切换当前目录的展开状态。
  toggle: () => void
  // 默认收起时为空，延迟挂载模式下由调用方控制子树生命周期。
  children: ReactNode
}

/**
 * @description 文件树文件行渲染参数。
 */
export interface FileTreeFileRenderArgs<TData> {
  // 当前文件节点。
  node: FileTreeFileNode<TData>
  // 从根节点开始计算的文件深度。
  depth: number
}

/**
 * @description 无 UI 文件树组件参数。
 */
export interface FileTreeProps<TData> {
  // 文件树根节点。
  nodes: FileTreeNode<TData>[]
  // 是否默认收起全部目录。
  initiallyCollapsed?: boolean
  // 由目录渲染器决定何时挂载子树，供收起动画使用。
  deferChildren?: boolean
  // 需要展开并显示的目录路径及其祖先目录。
  revealPath?: string
  // 调用方提供的目录行渲染器，可将子节点包在目录专属交互区域中。
  renderDirectory: (args: FileTreeDirectoryRenderArgs<TData>) => ReactNode
  // 调用方提供的文件行渲染器。
  renderFile: (args: FileTreeFileRenderArgs<TData>) => ReactNode
}
