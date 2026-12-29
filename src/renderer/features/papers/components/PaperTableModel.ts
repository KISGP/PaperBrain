import { type PaperWindow } from '@renderer/features/papers/hooks/usePaperWindow'
import { type AttachEntry } from '@renderer/features/papers/store/attachments'
import { type DownloadTask } from '@renderer/store/downloads'
import { type Paper } from '@shared/types'

export const ROW_HEIGHT = 40

/**
 * @description 论文表格行的内容类型。
 */
export type RowItem
  = | { type: 'paper', p: Paper, open: boolean }
    | { type: 'skeleton' }
    | {
      type: 'state' | 'empty'
      ownerId: string
      text: string
      title?: string
    }
    | {
      type: 'file'
      ownerId: string
      depth: number
      file: {
        id: string
        ext: string
        fileName: string
        size?: number
        isMain?: boolean
      }
    }
    | {
      type: 'folder'
      ownerId: string
      name: string
      path: string
      depth: number
      collapsed: boolean
    }
    | {
      type: 'download'
      p: Paper
      ownerId: string
      task: DownloadTask
    }

/**
 * @description 按位置存储高度差并查询前缀高度。
 */
class HeightIndex {
  private readonly span: number
  private readonly sums = new Map<number, number>()

  constructor(readonly count: number, private readonly base = 0, heights?: readonly number[]) {
    this.span = 2 ** Math.ceil(Math.log2(Math.max(1, count)))
    if (!heights)
      return
    for (let i = 0; i < heights.length; i++) this.sums.set(this.span + i, heights[i] - base)
    for (let i = this.span - 1; i > 0; i--) {
      this.sums.set(i, (this.sums.get(2 * i) ?? 0) + (this.sums.get(2 * i + 1) ?? 0))
    }
  }

  set(index: number, height: number): void {
    let node = this.span + index
    let delta = height - this.base
    for (;;) {
      if (delta === 0)
        this.sums.delete(node)
      else this.sums.set(node, delta)
      if (node === 1)
        return
      node = Math.floor(node / 2)
      delta = (this.sums.get(2 * node) ?? 0) + (this.sums.get(2 * node + 1) ?? 0)
    }
  }

  before(index: number): number {
    if (index === this.span)
      return index * this.base + (this.sums.get(1) ?? 0)
    let sum = index * this.base
    for (let node = this.span + index; node > 1; node = Math.floor(node / 2)) {
      if (node % 2)
        sum += this.sums.get(node - 1) ?? 0
    }
    return sum
  }

  get total(): number {
    return this.before(this.count)
  }

  locate(offset: number): number {
    let node = 1
    for (let width = this.span / 2; width >= 1; width /= 2) {
      node *= 2
      const leftHeight = width * this.base + (this.sums.get(node) ?? 0)
      if (offset >= leftHeight) {
        offset -= leftHeight
        node++
      }
    }
    return Math.min(this.count - 1, node - this.span)
  }
}

/**
 * @description 可独立改变附件高度的论文或目录。
 */
interface Fold {
  expanded: boolean
  scale: number
}

/**
 * @description 一组相邻附件行及其未乘祖先比例的高度。
 */
interface Siblings {
  items: AttachmentNode[]
  heights: HeightIndex
  parent?: AttachmentNode
}

/**
 * @description 文件或目录在所属论文目录树中的位置。
 */
interface AttachmentNode extends Fold {
  key: string
  row: Extract<RowItem, { type: 'folder' | 'file' }>
  siblings: Siblings
  index: number
  children?: Siblings
}

/**
 * @description 一篇已展开或正在收起的论文附件块。
 */
interface PaperBlock extends Fold {
  index: number
  paper: Paper
  tree: Siblings
  nodes: Map<string, AttachmentNode>
  files: AttachEntry['files']
  directories: AttachEntry['directories']
  tail: RowItem[]
  entry?: AttachEntry
  displayedEntry?: AttachEntry
  tasks: DownloadTask[]
  folderMotions: number
}

/**
 * @description 单段从当前比例到目标比例的动画。
 */
interface Motion {
  block: PaperBlock
  from: number
  to: number
  start: number
}

/**
 * @description 用于滚动锚定和定位的行标识。
 */
interface RowLocation {
  index: number
  paperId?: string
  attachment?: string
}

/**
 * @description 虚拟窗口内的一行及其绝对位置。
 */
export interface TableRow extends RowLocation {
  key: string
  row: RowItem
  top: number
  height: number
  exiting: boolean
}

/**
 * @description 窗口中的行或高度低于绘制下限的附件区间。
 */
type Cell = TableRow | { index: number, row: null, top: number, height: number }

const EMPTY_FILES: AttachEntry['files'] = []
const EMPTY_DIRECTORIES: AttachEntry['directories'] = []
const EMPTY_TASKS: DownloadTask[] = []
const SKELETON: RowItem = { type: 'skeleton' }
const TAIL_KEY = 'tail'
const DURATION = 200
const MIN_HEIGHT = 1
const EDGE = 1e-6
const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })

function folderKey(path: string): string {
  return `folder:${path}`
}

function nodeHeight(node: AttachmentNode): number {
  return ROW_HEIGHT + node.scale * (node.children?.heights.total ?? 0)
}

function blockHeight(block: PaperBlock): number {
  return block.tree.heights.total + block.tail.length * ROW_HEIGHT
}

function updateNode(node: AttachmentNode): void {
  node.siblings.heights.set(node.index, nodeHeight(node))
  if (node.siblings.parent)
    updateNode(node.siblings.parent)
}

/**
 * @description 按路径构建树的中间节点。
 */
interface SourceNode {
  name: string
  path: string
  file?: AttachEntry['files'][number]
  children: SourceNode[]
}

function buildTree(block: PaperBlock, expanded: ReadonlySet<string> | undefined): void {
  const root: SourceNode = { name: '', path: '', children: [] }
  const folders = new Map<string, SourceNode>()
  const ensureFolder = (folderPath: string): SourceNode => {
    const parts = folderPath.split(/[\\/]/).filter(Boolean)
    let parent = root
    let path = ''
    for (const part of parts) {
      path = path
        ? `${path}/${part}`
        : part
      let folder = folders.get(path)
      if (!folder) {
        folder = { name: part, path, children: [] }
        folders.set(path, folder)
        parent.children.push(folder)
      }
      parent = folder
    }
    return parent
  }
  for (const directory of block.directories)
    ensureFolder(directory)
  for (const file of block.files) {
    const parts = file.fileName.split(/[\\/]/).filter(Boolean)
    const parent = ensureFolder(parts.slice(0, -1).join('/'))
    parent.children.push({
      name: parts.at(-1) ?? file.fileName,
      path: file.fileName,
      file,
      children: [],
    })
  }

  const ownerId = block.paper.id
  block.nodes.clear()
  function build(children: SourceNode[], depth: number, parent?: AttachmentNode): Siblings {
    children.sort((a, b) => Number(!!a.file) - Number(!!b.file) || collator.compare(a.name, b.name))
    const siblings: Siblings = {
      items: [],
      heights: new HeightIndex(0),
      parent,
    }
    siblings.items = children.map(({ file, name, path, children }, index) => {
      const isOpen = !file && expanded?.has(path) === true
      const node: AttachmentNode = {
        key: file
          ? `file:${file.id}`
          : folderKey(path),
        row: file
          ? { type: 'file', ownerId, depth, file }
          : {
              type: 'folder',
              ownerId,
              depth,
              name,
              path,
              collapsed: !isOpen,
            },
        siblings,
        index,
        expanded: isOpen,
        scale: isOpen ? 1 : 0,
      }
      if (!file)
        node.children = build(children, depth + 1, node)
      block.nodes.set(node.key, node)
      return node
    })
    siblings.heights = new HeightIndex(children.length, 0, siblings.items.map(nodeHeight))
    return siblings
  }
  block.tree = build(root.children, 0)
}

function tailRows(paper: Paper, entry: AttachEntry | undefined, tasks: DownloadTask[]): RowItem[] {
  const ownerId = paper.id
  if (tasks.length) {
    return tasks.map(task => ({
      type: 'download',
      ownerId,
      p: paper,
      task,
    }))
  }
  if (!entry || entry.status === 'loading') {
    return [
      { type: 'state', ownerId, text: '正在读取附件…' },
    ]
  }
  if (entry.status === 'err') {
    return [
      { type: 'state', ownerId, text: `读取失败：${entry.error}` },
    ]
  }
  if (entry.files.length === 0) {
    return [
      {
        type: 'empty',
        ownerId,
        text: '暂无附件（拖入文件即可添加）',
        title: entry.folder,
      },
    ]
  }
  return []
}

function tailKey(row: RowItem): string {
  return row.type === 'download'
    ? `${TAIL_KEY}:${row.task.id}`
    : `${TAIL_KEY}:${row.type}`
}

/**
 * @description 维护论文与附件的高度索引，按像素读取窗口附近的行。
 */
export class PaperTableModel {
  private heights = new HeightIndex(0, ROW_HEIGHT)
  private readonly blocks = new Map<string, PaperBlock>()
  private readonly byIndex = new Map<number, PaperBlock>()
  private readonly motions = new Map<PaperBlock | AttachmentNode, Motion>()
  private readonly headers = new WeakMap<Paper, { open?: RowItem, closed?: RowItem }>()
  private win?: PaperWindow
  private reduceMotion = false

  constructor(private readonly openFolders: Map<string, Set<string>>) {}

  get totalHeight(): number {
    return this.heights.total
  }

  get animating(): boolean {
    return this.motions.size > 0
  }

  paperIndexAt(offset: number): number {
    return this.heights.locate(Math.max(0, Math.min(offset, this.totalHeight - EDGE)))
  }

  paperTop(index: number): number {
    return this.heights.before(index)
  }

  sync(
    win: PaperWindow,
    expanded: ReadonlySet<string>,
    entries: Readonly<Partial<Record<string, AttachEntry>>>,
    tasks: Readonly<Partial<Record<string, DownloadTask[]>>>,
    reduceMotion: boolean,
    now: number,
  ): void {
    const previous = this.win
    const reindex = previous?.paperIndexes !== win.paperIndexes || previous.total !== win.total
    this.win = win
    this.reduceMotion = reduceMotion
    if (reindex) {
      this.heights = new HeightIndex(win.total, ROW_HEIGHT)
      this.byIndex.clear()
    }

    for (const [id, block] of this.blocks) {
      const index = win.paperIndexes.get(id)
      if (index === undefined || index >= win.total) {
        this.remove(block)
        continue
      }
      block.index = index
      if (reindex)
        this.byIndex.set(index, block)
      const open = expanded.has(id)
      if (open !== block.expanded)
        this.animate(block, block, open, now)
      if (open)
        this.refresh(block, win.paperAt(index) ?? block.paper, entries[id], tasks[id] ?? EMPTY_TASKS, now)
      if (reindex)
        this.writeHeight(block)
    }

    for (const id of expanded) {
      if (this.blocks.has(id))
        continue
      const index = win.paperIndexes.get(id)
      const paper = index !== undefined && index < win.total
        ? win.paperAt(index)
        : null
      if (index === undefined || !paper)
        continue
      const entry = entries[id]
      const paperTasks = tasks[id] ?? EMPTY_TASKS
      const files = entry?.status === 'ok'
        ? entry.files
        : EMPTY_FILES
      const directories = entry?.status === 'ok'
        ? entry.directories
        : EMPTY_DIRECTORIES
      const block: PaperBlock = {
        index,
        paper,
        entry,
        displayedEntry: entry,
        tasks: paperTasks,
        files,
        directories,
        nodes: new Map(),
        tree: {
          items: [],
          heights: new HeightIndex(0),
        },
        tail: tailRows(paper, entry, paperTasks),
        expanded: true,
        scale: 1,
        folderMotions: 0,
      }
      if (files.length || directories.length)
        buildTree(block, this.openFolders.get(id))
      this.blocks.set(id, block)
      this.byIndex.set(index, block)
      // 分页补回已打开的论文时直接恢复高度。
      if (previous?.paperIndexes.has(id)) {
        block.scale = 0
        this.animate(block, block, true, now)
      }
      this.writeHeight(block)
    }
  }

  private refresh(
    block: PaperBlock,
    paper: Paper,
    entry: AttachEntry | undefined,
    tasks: DownloadTask[],
    now: number,
  ): void {
    const files = entry?.status === 'ok'
      ? entry.files
      : EMPTY_FILES
    const directories = entry?.status === 'ok'
      ? entry.directories
      : EMPTY_DIRECTORIES
    const filesChanged = files !== block.files || directories !== block.directories
    const deferFiles = filesChanged && block.folderMotions > 0
    const displayedEntry = deferFiles ? block.displayedEntry : entry
    const rebuild = filesChanged && !deferFiles
    const updateTail = displayedEntry !== block.displayedEntry || tasks !== block.tasks || (tasks.length > 0 && paper !== block.paper)
    block.entry = entry
    if (!rebuild && !updateTail)
      return
    const oldHeight = blockHeight(block)
    block.paper = paper
    block.displayedEntry = displayedEntry
    block.tasks = tasks
    if (rebuild) {
      block.files = files
      block.directories = directories
      buildTree(block, this.openFolders.get(paper.id))
    }
    if (updateTail)
      block.tail = tailRows(paper, displayedEntry, tasks)
    const newHeight = blockHeight(block)
    if (newHeight > 0 && oldHeight !== newHeight) {
      block.scale *= oldHeight / newHeight
      this.animate(block, block, true, now)
    }
    this.writeHeight(block)
  }

  toggleFolder(id: string, path: string, reduceMotion: boolean, now: number): void {
    const block = this.blocks.get(id)
    const node = block?.nodes.get(folderKey(path))
    if (!block?.expanded || node?.row.type !== 'folder')
      return
    this.reduceMotion = reduceMotion
    let paths = this.openFolders.get(id)
    if (!paths)
      this.openFolders.set(id, (paths = new Set()))
    const open = !node.expanded
    if (open)
      paths.add(path)
    else paths.delete(path)
    if (!paths.size)
      this.openFolders.delete(id)
    node.row = { ...node.row, collapsed: !open }
    this.animate(node, block, open, now)
    updateNode(node)
    this.writeHeight(block)
    if (block.folderMotions === 0)
      this.refresh(block, block.paper, block.entry, block.tasks, now)
  }

  private animate(fold: PaperBlock | AttachmentNode, block: PaperBlock, open: boolean, now: number): void {
    fold.expanded = open
    const target = Number(open)
    if (this.reduceMotion || fold.scale === target) {
      this.end(fold, block, target)
      return
    }
    if (fold !== block && !this.motions.has(fold))
      block.folderMotions++
    this.motions.set(fold, {
      block,
      from: fold.scale,
      to: target,
      start: now,
    })
  }

  private end(fold: PaperBlock | AttachmentNode, block: PaperBlock, target: number): void {
    if (this.motions.delete(fold) && fold !== block)
      block.folderMotions--
    fold.scale = target
    if (fold === block && target === 0)
      this.remove(block)
  }

  private remove(block: PaperBlock): void {
    this.blocks.delete(block.paper.id)
    this.motions.delete(block)
    // 目录节点随块释放，帧循环只保留仍能影响布局的动画。
    if (block.folderMotions) {
      for (const [fold, motion] of this.motions) {
        if (motion.block === block)
          this.motions.delete(fold)
      }
    }
    if (this.byIndex.get(block.index) !== block)
      return
    this.byIndex.delete(block.index)
    this.heights.set(block.index, ROW_HEIGHT)
  }

  private writeHeight(block: PaperBlock): void {
    if (this.byIndex.get(block.index) === block) {
      this.heights.set(block.index, ROW_HEIGHT + block.scale * blockHeight(block))
    }
  }

  step(now: number, reduceMotion: boolean): void {
    this.reduceMotion = reduceMotion
    const changed = new Set<PaperBlock>()
    for (const [fold, motion] of this.motions) {
      const t = reduceMotion
        ? 1
        : Math.min(1, Math.max(0, (now - motion.start) / DURATION))
      fold.scale = motion.from + (motion.to - motion.from) * (1 - (1 - t) ** 3)
      if (t === 1)
        this.end(fold, motion.block, motion.to)
      if ('siblings' in fold)
        updateNode(fold)
      changed.add(motion.block)
    }
    for (const block of changed) {
      this.writeHeight(block)
      if (block.expanded && block.folderMotions === 0) {
        this.refresh(block, block.paper, block.entry, block.tasks, now)
      }
    }
  }

  private header(paper: Paper, open: boolean): RowItem {
    let rows = this.headers.get(paper)
    if (!rows)
      this.headers.set(paper, (rows = {}))
    const key = open ? 'open' : 'closed'
    return (rows[key] ??= { type: 'paper', p: paper, open })
  }

  private at(offset: number): Cell {
    const index = this.paperIndexAt(offset)
    const start = this.paperTop(index)
    const paper = this.win?.paperAt(index)
    const block = this.byIndex.get(index)
    const paperId = paper?.id
    let top = start + ROW_HEIGHT
    if (offset < top || !block || !paper) {
      return {
        index,
        paperId,
        key: paper
          ? `paper:${paper.id}`
          : `skeleton:${index}`,
        row: paper
          ? this.header(paper, block?.expanded === true)
          : SKELETON,
        top: start,
        height: ROW_HEIGHT,
        exiting: false,
      }
    }
    let scale = block.scale
    let exiting = !block.expanded
    let siblings = block.tree
    const treeHeight = siblings.heights.total * scale
    if (offset >= top + treeHeight && block.tail.length && scale * ROW_HEIGHT >= MIN_HEIGHT) {
      const tailIndex = Math.floor((offset - top - treeHeight) / (scale * ROW_HEIGHT))
      const row = block.tail[tailIndex]
      if (!row) {
        return {
          index,
          row: null,
          top: top + treeHeight,
          height: block.tail.length * ROW_HEIGHT * scale,
        }
      }
      return {
        index,
        paperId,
        key: `${paperId}:${tailKey(row)}`,
        attachment: tailKey(row),
        row,
        top: top + treeHeight + tailIndex * ROW_HEIGHT * scale,
        height: ROW_HEIGHT * scale,
        exiting,
      }
    }
    if (scale * ROW_HEIGHT < MIN_HEIGHT) {
      return {
        index,
        row: null,
        top,
        height: blockHeight(block) * scale,
      }
    }

    for (;;) {
      const position = siblings.heights.locate((offset - top) / scale)
      const node = siblings.items[position]
      if (!node) {
        return {
          index,
          row: null,
          top,
          height: scale * siblings.heights.total,
        }
      }
      top += siblings.heights.before(position) * scale
      const height = ROW_HEIGHT * scale
      if (offset < top + height || !node.children || node.scale === 0) {
        return {
          index,
          paperId,
          key: `${paperId}:${node.key}`,
          attachment: node.key,
          row: node.row,
          top,
          height,
          exiting,
        }
      }
      top += height
      scale *= node.scale
      exiting ||= !node.expanded
      siblings = node.children
      if (scale * ROW_HEIGHT < MIN_HEIGHT) {
        return {
          index,
          row: null,
          top,
          height: siblings.heights.total * scale,
        }
      }
    }
  }

  anchor(scrollTop: number): { location: TableRow, inset: number } | undefined {
    if (scrollTop >= this.totalHeight)
      return
    const cell = this.at(Math.max(0, scrollTop))
    if (cell.row)
      return { location: cell, inset: scrollTop - cell.top }
  }

  resolveAnchor(location: RowLocation, inset: number): number {
    const mapped = location.paperId
      ? this.win?.paperIndexes.get(location.paperId)
      : undefined
    const index = Math.min(mapped ?? location.index, Math.max(0, this.heights.count - 1))
    const top = this.paperTop(index)
    if (!location.attachment)
      return top + inset
    const block = mapped !== undefined
      ? this.byIndex.get(index)
      : undefined
    if (!block || block.scale === 0)
      return top
    if (location.attachment.startsWith(`${TAIL_KEY}:`)) {
      const tailIndex = block.tail.findIndex(row => tailKey(row) === location.attachment)
      return tailIndex >= 0
        ? top + ROW_HEIGHT + block.tree.heights.total * block.scale + tailIndex * ROW_HEIGHT * block.scale + Math.min(inset, ROW_HEIGHT * block.scale)
        : top
    }
    const node = block.nodes.get(location.attachment)
    if (!node)
      return top
    let relative = node.siblings.heights.before(node.index)
    let scale = block.scale
    for (let parent = node.siblings.parent; parent; parent = parent.siblings.parent) {
      const before = parent.siblings.heights.before(parent.index)
      if (parent.scale === 0) {
        relative = before
        scale = block.scale
      }
      else {
        relative = before + ROW_HEIGHT + relative * parent.scale
        scale *= parent.scale
      }
    }
    return top + ROW_HEIGHT + relative * block.scale + Math.min(inset, Math.max(0, ROW_HEIGHT * scale - EDGE))
  }

  rows(start: number, end: number): TableRow[] {
    if (!this.totalHeight)
      return []
    const rows: TableRow[] = []
    const total = this.totalHeight
    const overscan = 8
    const first = Math.min(start, total - EDGE)
    let offset = this.at(first).top - EDGE
    // 缓冲区按行数计算，压缩中的附件不会放大缓冲范围。
    for (let count = 0; offset >= 0 && count < overscan;) {
      const cell = this.at(offset)
      if (cell.row) {
        rows.push(cell)
        count++
      }
      offset = Math.min(offset, cell.top) - EDGE
    }
    rows.reverse()
    offset = first
    for (let count = 0; offset < total - EDGE && count < overscan;) {
      const cell = this.at(offset)
      if (cell.row) {
        rows.push(cell)
        if (cell.top >= end)
          count++
      }
      offset = Math.max(offset + EDGE, cell.top + cell.height + EDGE)
    }
    return rows
  }
}
