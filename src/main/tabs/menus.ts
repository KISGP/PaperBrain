/**
 * @description 阅读窗壳原生菜单构建：附件目录树到菜单条目的纯映射，由壳手势 IPC 处理器取数后调用。
 * 附件菜单树节点：目录节点递归含子目录与直属文件。
 */

export interface AttachmentMenuNode {
  // 目录名（根节点为空串）。
  name: string
  // 直属文件；path 为附件根相对完整路径，name 为本层显示用的叶名。
  files: Array<{ id: string, name: string, path: string }>
  // 子目录节点。
  dirs: AttachmentMenuNode[]
}

// Windows 原生菜单把 label 里的 & 当助记符前缀，名称含 & 时须转义才按字面显示。
function menuLabel(name: string): string {
  return name.replaceAll('&', '&&')
}

/**
 * @description 按附件根相对路径建目录树：目录递归补链（文件父目录不在清单时防御性建链），组内按名称排序。
 */
export function buildAttachmentMenuTree(
  files: Array<{ id: string, fileName: string }>,
  directories: string[],
): AttachmentMenuNode {
  const root: AttachmentMenuNode = { name: '', files: [], dirs: [] }
  const nodeByPath = new Map<string, AttachmentMenuNode>([
    ['', root],
  ])
  const ensureDir = (path: string): AttachmentMenuNode => {
    const existing = nodeByPath.get(path)
    if (existing)
      return existing
    const parts = path.split('/')
    const name = parts.pop() ?? path
    const parent = ensureDir(parts.join('/'))
    const node: AttachmentMenuNode = { name, files: [], dirs: [] }
    parent.dirs.push(node)
    nodeByPath.set(path, node)
    return node
  }
  for (const directory of directories) ensureDir(directory)
  for (const file of files) {
    const parts = file.fileName.split('/')
    const name = parts.pop() ?? file.fileName
    ensureDir(parts.join('/')).files.push({ id: file.id, name, path: file.fileName })
  }
  const sortNode = (node: AttachmentMenuNode): void => {
    node.files.sort((a, b) => a.name.localeCompare(b.name))
    node.dirs.sort((a, b) => a.name.localeCompare(b.name))
    for (const dir of node.dirs) sortNode(dir)
  }
  sortNode(root)
  return root
}

/**
 * @description 附件菜单树转原生菜单条目：文件点击回发打开载荷；目录为纯导航子菜单，
 *  空目录显示禁用的「（空）」占位；文件组与目录组之间加分隔线。
 */
export function attachmentMenuItems(
  node: AttachmentMenuNode,
  open: (fileName: string) => void,
): Electron.MenuItemConstructorOptions[] {
  const items: Electron.MenuItemConstructorOptions[] = node.files.map(file => ({
    label: menuLabel(file.name),
    click: () => open(file.path),
  }))
  for (const dir of node.dirs) {
    const children = attachmentMenuItems(dir, open)
    items.push({
      label: menuLabel(dir.name),
      submenu: children.length > 0
        ? children
        : [
            { label: '（空）', enabled: false },
          ],
    })
  }
  if (node.files.length > 0 && node.dirs.length > 0)
    items.splice(node.files.length, 0, { type: 'separator' })
  return items
}
