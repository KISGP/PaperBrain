/**
 * @description PaperBrain 领域类型定义（前后端共享的唯一数据契约来源的 TS 侧镜像）
 * ACP 会话可用模式及 Agent 当前选中的模式。
 */

export interface AgentModeState {
  /** 模式稳定标识。 */
  currentModeId: string
  /** Agent 提供的可用模式。 */
  availableModes: Array<{
    /** 模式稳定标识。 */
    id: string
    /** Agent 提供的模式名称。 */
    name: string
    /** Agent 提供的模式说明。 */
    description?: string
  }>
}

/**
 * @description Agent 单次操作权限请求中提供的可选决定。
 */
export interface AgentPermissionOption {
  /** ACP 原始选项标识，提交时原样回传。 */
  optionId: string
  /** Agent 提供的显示名称。 */
  name: string
  /** ACP 权限选项类别。 */
  kind: string
}

/**
 * @description 展示给聊天入口的 ACP 单次操作权限请求。
 */
export interface AgentPermissionRequest {
  /** PaperBrain 内部请求标识。 */
  requestId: string
  /** ACP 会话标识。 */
  sessionId: string
  /** Agent 提供的待授权工具调用详情。 */
  toolCall: {
    /** ACP 工具调用标识。 */
    toolCallId?: string
    /** Agent 提供的操作标题。 */
    title?: string
    /** Agent 提供的工具名称。 */
    name?: string
    /** ACP 工具类别。 */
    kind?: string
    /** ACP 工具调用状态。 */
    status?: string
    /** Agent 提供的原始操作参数。 */
    rawInput?: unknown
  }
  /** Agent 提供的授权选项。 */
  options: AgentPermissionOption[]
}

/**
 * @description 引导页展示的存储首次设置与恢复状态。
 */
export type WelcomeStatus
  = | { kind: 'setup-required' }
    | { kind: 'config-missing', configPath: string }
    | { kind: 'config-unreadable', configPath: string, error: string }
    | { kind: 'config-invalid', configPath: string, reason: string }
    | { kind: 'config-write-error', configPath: string, dataDir: string, error: string }
    | { kind: 'setup-marker-write-error', dataDir: string, error: string }
    | { kind: 'directory-missing', path: string, configured: boolean }
    | { kind: 'directory-invalid-path', path: string, configured: boolean }
    | { kind: 'directory-not-folder', path: string, configured: boolean }
    | { kind: 'directory-ready', path: string }
    | { kind: 'directory-no-database', path: string, empty: boolean, configured: boolean }
    | { kind: 'directory-unavailable', path: string, error: string, configured: boolean }
    | { kind: 'database-corrupt', path: string, databaseFile: string, detail: string, configured: boolean }
    | { kind: 'starting', dataDir: string }

/**
 * @description 附件登记行（attachments 表；fileName 为附件夹内相对路径，类型即扩展名）。
 */
export interface AttachmentMeta {
  id: string
  /** 小写无点扩展名（'pdf' | 'docx' | 'mp4' …） */
  ext: string
  /** 附件夹内相对路径，目录分隔符为正斜杠。 */
  fileName: string
  /** 毫秒时间戳字符串 */
  createdAt: string
  /** 是否该论文的主文件（默认打开/图表与参考文献提取来源） */
  isMain?: boolean
}

/**
 * @description PDF 阅读大纲条目（ratioY 表示页面顶部到标题位置的比例）。
 */
export interface PdfOutlineNode {
  /** 标题文本。 */
  title: string
  /** 页码从 1 开始；0 表示无法定位。 */
  page: number
  /** 页内纵向比例（0 为页顶，1 为页底）。 */
  ratioY: number
  /** 子标题；生成大纲为平铺结构。 */
  children: PdfOutlineNode[]
}

/**
 * @description 标签字典行（单父树子标签体系；零引用行在挂载写路径自动清理）。
 */
export interface Tag {
  id: string
  /** 父标签 id（null=顶级） */
  parentId: string | null
  name: string
  /** 同级兄弟排序位（仅在同一父下比较；缺省按名称排序） */
  sortOrder?: number
  /** 显式颜色（HEX）；null=未改过，展示色按 id 派生（shared/lib/tagColor） */
  color?: string | null
}

/**
 * @description 分组行（名义集合；成员计数随字典载荷下发）。
 */
export interface Group {
  id: string
  name: string
  /** 毫秒时间戳字符串 */
  createdAt?: string
}

/**
 * @description 期刊/出处字典行（count = 引用论文数，下拉频次排序用）。
 */
export interface Venue {
  id: string
  name: string
  createdAt?: string
  count?: number
}

/**
 * @description 论文条目（papers 表的列表侧形态；窗口查询按页下发，不含摘要与附件两个重字段）。
 */
export interface Paper {
  id: string
  title?: string
  /** 由句子翻译生成或用户录入的标题译文。 */
  titleTranslation?: string
  authors?: string | string[]
  year?: number | null
  /** 出版月/日：年必填；月日可空（有日必有月） */
  month?: number | null
  day?: number | null
  /** 展示用解析名（payload 组装时从字典注入）；存储引用在 venueId */
  venue?: string
  venueId?: string | null
  /** 挂接的标签 id（字典引用；名字经 tags 字典解析） */
  tagIds?: string[]
  /** 所属分组 id（名义集合；一个条目可属多个分组） */
  groupIds?: string[]
  progress?: number
  /** 是否在论文列表置顶。 */
  pinned?: boolean
  /** 进度值来源：'auto'=自动估算（阅读证据融合）| 'manual'=手动设置（自动让位） */
  progressSource?: 'auto' | 'manual'
  /** 论文最后阅读时间。 */
  lastReadAt?: string | null
  /** 启用每日统计后的全部设备累计阅读秒数。 */
  readingSeconds?: number
  /** 近三十天的阅读秒数，以采集地的日历日期为键。 */
  readingDays?: Record<string, number>
  /** 注释：arXiv comment 或用户自记（Markdown） */
  comment?: string
  url?: string
  doi?: string
  /** 出版卷 / 期 / 页码（入库时从元数据拉取落盘） */
  volume?: string | null
  issue?: string | null
  pages?: string | null
  createdAt?: string
  [key: string]: unknown
}

/**
 * @description 论文完整行（paper_get 与写命令返回；在列表形态上补摘要与附件两个按需字段）。
 */
export interface PaperDetail extends Paper {
  abstract?: string
  /** 标签编辑器可直接移除的用户挂载标识。 */
  editableTagIds?: string[]
  /** 附件登记行（磁盘文件与表行同步） */
  attachments?: AttachmentMeta[]
}

/**
 * @description update_paper 的 patch 载荷类型：文本字段 null 表示落库置 NULL（清空），authors/tags 为数组整体替换。
 * @remarks tags 仅替换用户挂载，Paper.tagIds 还包含出处继承的标签。
 */
export type PaperPatch = Omit<
  Partial<Paper>,
  'title' | 'abstract' | 'comment' | 'url' | 'doi' | 'venue' | 'volume' | 'issue' | 'pages' | 'authors' | 'lastReadAt' | 'readingSeconds' | 'readingDays'
> & {
  title?: string | null
  abstract?: string | null
  comment?: string | null
  url?: string | null
  doi?: string | null
  venue?: string | null
  volume?: string | null
  issue?: string | null
  pages?: string | null
  authors?: string[]
  tags?: string[]
  /** 增删单条用户挂载。 */
  tagChange?: { tagId: string, action: 'add' | 'remove' }
}

/**
 * @description 主进程排序与渲染层共用的可排序列键。
 */
export const PAPER_SORT_KEYS = [
  'title',
  'titleTranslation',
  'authors',
  'year',
  'venue',
  'tags',
  'addedAt',
  'lastReadAt',
  'readingSeconds',
] as const

/** 论文列表支持的排序列。 */
export type PaperSortKey = typeof PAPER_SORT_KEYS[number]

export const TITLE_BATCH_ACTIONS = [
  'missing',
  'all',
  'retry',
  'cancel',
  'status',
] as const
export type TitleBatchAction = typeof TITLE_BATCH_ACTIONS[number]

export interface TitleBatchStatus {
  /** 启动时的列表范围，null 表示整个文库。 */
  filter: PaperFilter | null
  /** 批次执行阶段。 */
  state: 'idle' | 'running' | 'cancelled' | 'done'
  /** 本批次候选论文数。 */
  total: number
  /** 已处理篇数，含失败和跳过。 */
  processed: number
  /** 翻译失败篇数。 */
  failed: number
  /** 原题或译文变化等导致跳过的篇数。 */
  skipped: number
  /** 最近一次失败原因。 */
  error?: string
}

/**
 * @description 排序方向。
 */
export type PaperSortDir = 'asc' | 'desc'

/**
 * @description 论文窗口查询的筛选条件。
 */
export interface PaperFilter {
  /** 分组 id：取该分组内成员。 */
  groupId?: string | null
  /** 标签 id：取该标签整棵子树内的成员。 */
  tagId?: string | null
  /** 排除该分组内的成员（加成员弹层的候选集）。 */
  excludeGroupId?: string | null
  /** 题名/作者子串（大小写不敏感）。 */
  text?: string | null
}

/**
 * @description 论文窗口查询：主进程按筛选条件排序后返回 [offset, offset+limit) 区段。
 */
export interface PaperQuery {
  /** 阅读窗 @ 候选按最近活动排序，匹配标题时忽略空白。 */
  referenceSearch?: boolean
  offset: number
  limit: number
  /** 排序列；null = 最近活动降序。 */
  sort: PaperSortKey | null
  dir: PaperSortDir
  filter?: PaperFilter | null
}

/**
 * @description 论文窗口结果：区段行 + 全库（筛选后）总数。
 */
export interface PaperPage {
  rows: Paper[]
  /** 筛选后的总行数（列表滚动条与「共 N 篇」以此为准） */
  total: number
}

/**
 * @description 论文定位查询：求论文在窗口查询排序下的全局行号（跳转列表定位用）。
 */
export interface PaperLocateQuery {
  /** 排序列；null = 最近活动降序。 */
  sort: PaperSortKey | null
  dir: PaperSortDir
  filter?: PaperFilter | null
  /** 待定位的论文 id。 */
  paperId: string
}

/** PDF 下载完成、取消或重复发起的返回值，传输和提交失败由 IPC 抛出。 */
export type PdfDownloadOutcome
  = | { ok: true, file: string, size: number }
    | { cancelled: true }
    | { error: string }

/** 批量入库按提交顺序返回每行结果。 */
export type BulkAddResult
  = | { status: 'added', paperId: string }
    | { status: 'duplicate', paperId: string }
    | { status: 'error', error: string }

/**
 * @description 批量操作选中的论文范围：显式 id 列表，或筛选条件 + 排除 id（前端无需持有全库 id）。
 */
export type BulkPaperSpec
  = | {
    /** 逐行勾选，空数组表示未选中任何论文。 */
    scope: 'ids'
    /** 显式选中的论文。 */
    ids: string[]
  }
  | {
    /** 全选当前查询结果。 */
    scope: 'filter'
    /** 无筛选条件时显式传入 null。 */
    filter: PaperFilter | null
    /** 全选后手动取消的论文。 */
    excludeIds: string[]
  }

/**
 * @description 字典载荷（标签树 + 分组 + 来源 + 派生计数；论文行按窗口另取）。
 */
export interface DictPayload {
  tags: Tag[]
  groups: Group[]
  venues: Venue[]
  /** 分组 id → 成员论文数 */
  groupCounts: Record<string, number>
  /** 标签 id → 子树内去重论文数 */
  tagCounts: Record<string, number>
  /** 标签 id → 直接挂载论文数（不含子孙） */
  tagDirectCounts: Record<string, number>
  /** 仍由出处期刊指标自动关联的标签 id（改名、移动或并入会停止继承） */
  inheritedTagIds: string[]
}

/**
 * @description 图谱节点用论文行（全库载荷；标签名经 tags 字典解析）。
 */
export interface GraphPaper {
  id: string
  /** 可空：未命名条目 */
  title?: string | null
  tagIds?: string[]
}

/**
 * @description 图谱载荷（论文节点与挂接标签；标签节点由 tags 字典派生）。
 */
export interface GraphPayload {
  papers: GraphPaper[]
}

/**
 * @description 附件文件信息（相对路径与磁盘文件行；比 AttachmentMeta 少登记态字段）。
 */
export interface AttachmentFile {
  id: string
  ext: string
  fileName: string
  createdAt?: string
  size?: number
  /** 文件最后修改时间，单位为毫秒。 */
  mtimeMs?: number
  /** 是否该论文的主文件 */
  isMain?: boolean
}

/**
 * @description 待复制到论文附件目录的外部文件及其目标相对路径。
 */
export interface AttachmentSource {
  /** 外部文件的磁盘绝对路径。 */
  sourcePath: string
  /** 附件目录内的目标相对路径，目录分隔符为正斜杠。 */
  relativePath: string
}

/**
 * @description 文本附件写入结果。
 */
export type TextWriteResult
  = | { ok: true }
    | { ok: false, stale: true, latestContent: string }

/**
 * @description 跨条目附件复制任务的即时结果。
 */
export interface AttachmentCopyResult {
  /** 已排队的文件数。 */
  queued?: number
  /** 附件复制批次标识。 */
  batchId?: string
  /** 未能排队的来源与原因。 */
  skipped?: Array<{ path: string, reason: string }>
  /** 目标条目的附件目录。 */
  folder?: string
  /** 本次新建的附件目录数。 */
  directoriesCreated?: number
  /** 操作错误。 */
  error?: string
}

/**
 * @description 提取图表种类，同时用作协议主机名。
 */
export type FigureKind = 'figure' | 'table'

/**
 * @description 已解析的 `pbimg://` 资源。
 */
export type PbimgResource
  = | { kind: 'attachment', paperId: string, file: string }
    | { kind: FigureKind, paperId: string, attachmentId: string, file: string, thumb: boolean }

/**
 * @description 附件登记结果（成功给 files+folder，失败给 error）。
 */
export interface AttachmentResult {
  files: AttachmentFile[]
  /** 附件目录内可见子目录的正斜杠相对路径。 */
  directories: string[]
  folder: string
  error?: string
}

/**
 * @description 一次拖放解析出的文件和目录相对路径。
 */
export interface AttachmentDropSources {
  files: AttachmentSource[]
  directories: string[]
}

/**
 * @description 资源管理器中的附件定位目标。
 */
export type AttachmentRevealTarget = 'file' | 'directory'

/**
 * @description LaTeX 工作区中的文件树条目。
 */
export interface LatexWorkspaceEntry {
  /** 文件在本机的绝对路径，目录不提供。 */
  absolutePath?: string
  /** 相对工作区根目录的路径。 */
  path: string
  /** 条目名称。 */
  name: string
  /** 是否为目录。 */
  directory: boolean
  /** 文件是否允许在 Monaco 中编辑。 */
  editable: boolean
}

/**
 * @description LaTeX 工作区批量文件操作的类型。
 */
export type LatexWorkspaceBatchOperation = 'copy' | 'move' | 'delete'

/**
 * @description 一次 LaTeX 工作区批量文件操作的逐项结果。
 */
export interface LatexWorkspaceBatchResult {
  /** 每个输入路径对应的操作结果。 */
  results: Array<
    | { sourcePath: string, ok: true, path?: string, warning?: string }
    | { sourcePath: string, ok: false, error: string }
  >
}

/**
 * @description 从系统文件管理器拖入 LaTeX 工作区的文件或目录条目。
 */
export interface LatexImportEntry {
  /** 一次拖放中的顶层条目标识。 */
  rootIndex: number
  /** 相对顶层条目的路径，首段为顶层条目名称。 */
  relativePath: string
  /** 条目类型。 */
  kind: 'file' | 'directory'
  /** 文件在本机上的绝对路径；目录条目不传此字段。 */
  sourcePath?: string
}

/**
 * @description LaTeX 导入冲突的处理方式。
 */
export type LatexImportResolution = 'overwrite' | 'skip'

/**
 * @description LaTeX 工作区导入的预览与执行结果。
 */
export interface LatexImportResult {
  /** 成功导入或覆盖的工作区相对路径。 */
  imported: string[]
  /** 未导入条目及原因。 */
  skipped: Array<{ path: string, reason: string }>
  /** 需要用户选择处理方式的同路径文件。 */
  conflicts: string[]
  /** 是否等待用户选择覆盖或跳过。 */
  requiresResolution: boolean
}

/**
 * @description Tectonic 引擎安装状态。
 */
export interface LatexEngineStatus {
  /** 是否检测到可运行的引擎。 */
  installed: boolean
  /** 引擎版本；未安装时为空。 */
  version: string | null
  /** 当前配置的引擎目录。 */
  directory: string
  /** 当前配置的宏包缓存目录。 */
  cacheDirectory: string
}

/**
 * @description LaTeX 编译结果。
 */
export interface LatexCompileResult {
  /** 是否生成了未报告编译错误的 PDF。 */
  ok: boolean
  /** 引擎或引擎/宏包目录尚未配置完整，需要用户到设置页完成 LaTeX 环境配置。 */
  needsSetup?: boolean
  /** 本次发布的预览 PDF 文件名，保留已有预览时省略。 */
  pdfName?: string
  /** 编译输出或失败原因。 */
  log?: string
}

/**
 * @description 预览页上的 SyncTeX 坐标。
 */
export interface LatexSynctexPoint {
  /** 一基页码。 */
  pageNumber: number
  /** 相对页面左上角的横坐标（PDF bp）。 */
  x: number
  /** 相对页面左上角的纵坐标（PDF bp）。 */
  y: number
}

/**
 * @description LaTeX 预览反查结果。
 */
export type LatexSynctexEditResult
  = | {
    /** 命中源码位置。 */
    status: 'ok'
    /** 工作区内的源文件相对路径。 */
    fileName: string
    /** 一基行号。 */
    lineNumber: number
    /** 一基列号；synctex 未记录列时为 1。 */
    columnNumber: number
  }
  /** 预览缺少同步信息或已过期。 */
  | { status: 'missing' }
  /** 同步信息存在，但该位置没有源码记录。 */
  | { status: 'unmapped' }

/**
 * @description 画笔笔型参数快照（perfect-freehand 选项子集；渲染按快照确定性重放，改设置不重画旧笔迹）。
 */
export interface PenStrokeOptions {
  /** 压感强度 0~1（0=恒宽） */
  thinning: number
  /** 压力来源：true=速度模拟，false=笔尖压力（points 逐点带压力值） */
  simulatePressure: boolean
  /** 轮廓圆化 0~1 */
  smoothing: number
  /** 输入平滑（跟手度）0~1 */
  streamline: number
  /** 起收渐尖段长（×笔宽倍数，0=不收尖） */
  taper: number
}

/**
 * @description 标注片段（单页几何与锚定文本；一个标注可含多段、可跨页）。
 * @remarks 文本批注段用 quads；ink 段用 points+width，二者按标注 kind 互斥。
 */
export interface AnnotationSegment {
  page: number
  /** 文本几何：选区行矩形或文字框矩形（归一化页坐标）。 */
  quads?: Array<{ x: number, y: number, w: number, h: number }>
  /** 锚定原文；kind=text 时为框内文字。 */
  text?: string
  /** 文字标注字号（PDF pt；仅 kind=text 有意义）。 */
  fontSize?: number
  /** ink 段几何：笔画列表，每笔为归一化 [x, y] 或笔尖压力模式下的 [x, y, pressure] 点列（仅 kind=ink） */
  points?: number[][][]
  /** ink 笔宽（页宽归一化，渲染时 ×当前页宽；仅 kind=ink） */
  width?: number
  /** ink 笔型参数快照（缺省回落恒宽默认；仅 kind=ink） */
  pen?: PenStrokeOptions
}

/**
 * @description 标注类型：荧光高亮 / 下划线 / 画笔（自由手绘）/ 文字框。
 */
export type AnnotationKind = 'highlight' | 'underline' | 'ink' | 'text'

/**
 * @description 单页批注卡片的手动分栏顺序。
 */
export interface AnnotationCardOrder {
  /** 左栏批注 ID，按卡片从上到下排列。 */
  left: string[]
  /** 右栏批注 ID，按卡片从上到下排列。 */
  right: string[]
}
/**
 * @description 下划线样式：直线（NULL 存储）/ 波浪线。
 */
export type UnderlineStyle = 'straight' | 'squiggly'

/**
 * @description 标注行（annotations 表；几何以 attachmentId 寻址到具体 PDF 文件）。
 */
export interface Annotation {
  id: string
  /** 锚定的附件（PDF 文件）id：同一论文多份 PDF 的标注互不共享 */
  attachmentId: string
  /** segments 首段所在页（排序用） */
  page: number
  color?: string
  comment?: string
  /** 唯一几何：文本选择批注的片段（可多段、可跨页） */
  segments?: AnnotationSegment[] | null
  /** 标注类型（缺省=highlight） */
  kind?: AnnotationKind
  /** 下划线样式（仅 kind=underline 有意义；缺省/NULL=直线） */
  style?: UnderlineStyle | null
  createdAt?: string
  updatedAt?: string
}

/**
 * @description 单条元数据补全结果（网页入库返回；搜索附加字段如被引数不在内）。
 */
export interface PaperMeta {
  title?: string
  authors?: string[]
  year?: number | null
  month?: number | null
  day?: number | null
  venue?: string
  abstract?: string
  doi?: string
  comment?: string | null
  url?: string
  /** 出版卷 / 期 / 页码（DOI content negotiation 拉取） */
  volume?: string | null
  issue?: string | null
  pages?: string | null
}

/**
 * @description 网页入库抓到的附件（展示用；不含下载地址）。
 */
export interface CaptureAttachment {
  title: string
  mimeType: string
}

/**
 * @description RSS 订阅源（feeds 表）。
 */
export interface Feed {
  id: string
  title: string
  url: string
  enabled: boolean
  createdAt: string | null
  /** 上次拉取时间（毫秒时间戳字符串） */
  lastFetchedAt: string | null
  /** 上次拉取错误（成功为 null） */
  lastError: string | null
  /** 该源未读条目数（列表徽标用，由后端聚合） */
  unreadCount?: number
}

/**
 * @description RSS 条目（feed_items 表）。
 */
export interface FeedItem {
  id: string
  feedId: string
  title: string
  authors: string[]
  /** 纯文本摘要（HTML 已剥离） */
  summary: string
  url: string
  /** 发布时间（毫秒时间戳字符串；无发布时间为 null） */
  publishedAt: string | null
  /** 拉取时间（毫秒时间戳字符串） */
  fetchedAt: string
  unread: boolean
  /** inbox=待读 | imported=已入库（ignored 为历史保留值，不再产生） */
  status: 'inbox' | 'imported'
  /** 入库后关联的论文条目 id */
  paperId: string | null
}

/**
 * @description 设置表（键值包；具体键语义见各设置域）。
 */
export type Settings = Record<string, unknown>

/**
 * @description Markdown 图片粘贴的存储模式。
 */
export type MdImagePasteMode = 'base64' | 'attachment'

/**
 * @description Markdown 链接的网页摘要，图片使用本地数据地址。
 */
export interface LinkPreview {
  /** 网页标题。 */
  title?: string
  /** 网页摘要。 */
  description?: string
  /** 预览封面。 */
  image?: { url: string }
}

/**
 * @description Markdown 设置中可清理的未引用粘贴图片。
 */
export interface UnreferencedPastedImageCandidate {
  /** 论文 id。 */
  paperId: string
  /** 论文标题。 */
  paperTitle: string
  /** 论文附件相对路径。 */
  fileName: string
}

/**
 * @description 界面主题设置值：浅色 / 深色 / 跟随系统。
 */
export type ThemeSetting = 'light' | 'dark' | 'system'

/**
 * @description 界面动效设置值：跟随系统、始终开启或减少动效。
 */
export type { UiMotionSetting } from '@shared/lib/settingsMeta'
export type { ThemeTransitionSetting } from '@shared/lib/settingsMeta'

/**
 * @description 自动提取的论文图表（Figure/Table 截图）。
 */
export interface FigureItem {
  id: string
  paperId: string
  /** 来源 PDF 当前文件名（仅展示；寻址用 attachmentId） */
  pdfName: string
  attachmentId: string
  page: number
  kind: FigureKind
  num: number
  caption?: string | null
  file: string
}

/**
 * @description 发送给 agent 的用户消息内容块（文本或 base64 图片）。
 */
export type PromptPart
  = | { type: 'text', text: string }
    | { type: 'image', data: string, mimeType: string }

/**
 * @description 右键「添加到聊天」的命中目标（阅读窗 hover 上报与菜单点击回传共用形状）；
 *   区域来自版面检测框，截图按 rect 现场裁剪，不依赖数据库行 id。
 */
export interface ChatAttachTarget {
  /** 命中类型：展示公式区域或图表区域 */
  kind: 'formula' | 'figure' | 'table'
  /** 所在页码（1 起） */
  page: number
  /** 命中时的页面尺寸（pt），区域坐标换算基准 */
  pageWidth: number
  pageHeight: number
  /** 命中区域（版面检测页面坐标 pt，y 向下） */
  rect: FormulaRegionRect
  /** 输入卡 chip 展示标签 */
  label: string
}

/**
 * @description 「添加到聊天」操作：区域截图或选区引文（阅读窗生产端与独立聊天窗路由载体共用的统一形状）。
 */
export type ChatAttachOp
  = | { type: 'region', target: ChatAttachTarget }
    | { type: 'citation', text: string }

/**
 * @description 单页「添加到聊天」候选区域：同族检测框合并后的完整区域（页内按 kind 独立编号）。
 */
export interface AttachRegion {
  kind: 'formula' | 'figure' | 'table'
  /** 合并后的区域（版面检测页面坐标 pt，y 向下） */
  rect: FormulaRegionRect
  /** chip 展示标签（「图 2 · 第 3 页」） */
  label: string
}

/**
 * @description 展示公式在版面检测页面坐标中的矩形区域（pt，y 向下）。
 */
export interface FormulaRegionRect {
  /** 页面坐标左边界。 */
  x1: number
  /** 页面坐标上边界。 */
  y1: number
  /** 页面坐标右边界。 */
  x2: number
  /** 页面坐标下边界。 */
  y2: number
}

/**
 * @description 主 PDF 中已提取的展示公式。
 */
export interface FormulaItem {
  id: string
  paperId: string
  attachmentId: string
  pdfName: string
  page: number
  /** 全文识别序号；按需单条识别的展示公式为 0。 */
  num: number
  latex: string
  /** 已确认的版面检测区域；缓存不完整或编号无法判定时为空。 */
  region: FormulaRegionRect | null
}

/**
 * @description 词句收藏条目（wordbook 表；单词或短语 + 释义，全局一本、不记来源）。
 */
export interface WordbookEntry {
  id: string
  /** 词或短语原文 */
  text: string
  /** 释义（可空串） */
  meaning: string
  /** 毫秒时间戳字符串 */
  createdAt: string | null
}

/**
 * @description agent 工具调用的输出块（agent-update 事件 output 字段；text 来自协议文本块，image 为 base64 图片）。
 */
export type AgentToolOutput
  = | { type: 'text', text: string }
    | { type: 'image', data: string, mimeType: string }

/**
 * @description ACP 上下文用量快照，供 agent-update 事件与输入区展示。
 */
export interface AgentContextUsage {
  /** 当前会话上下文已用令牌数。 */
  used: number
  /** 当前模型上下文窗口容量。 */
  size: number
  /** ACP 累计成本；agent 未提供时省略。 */
  cost?: { amount: number, currency: string }
}

/**
 * @description 全局 Agent 聊天会话（chats.sqlite 的 chat_sessions 表；聊天页左栏条目与面板会话清单同源）。
 */
export interface ChatSession {
  id: string
  /** 会话标题。 */
  title: string
  /** 标题来源，手动名称优先于自动更新。 */
  titleSource: 'default' | 'message' | 'agent' | 'manual'
  /** 绑定的 agent id（会话生命周期内固定） */
  agentId: string
  /** 原生 ACP 会话 id；null=尚未成功建立原生上下文（下次打开直接新建） */
  acpSessionId: string | null
  /** 是否需要在下次真实发送时将本地历史注入新原生会话。 */
  contextSeedPending: boolean
  /** 建会话时的存储根（原生恢复要求 cwd 一致） */
  cwd: string
  /** 绑定论文 id；null=全局会话（全局聊天页只列此类） */
  paperId: string | null
  /** 绑定附件文件名（与 paperId 同为 null 或同有值） */
  fileName: string | null
  /** 毫秒时间戳字符串 */
  createdAt: string
  /** 毫秒时间戳字符串（最近一次消息落库/会话建立时间，会话列表排序键） */
  updatedAt: string
}

/**
 * @description 聊天流中尚未关闭的历史恢复提示。
 */
export interface ChatRecoveryMarker {
  /** 提示所在边界，显示在该顺序号的消息之前。 */
  beforeSeq: number
  /** 是否等待下一次历史注入完成。 */
  pending: boolean
}

/**
 * @description 全局聊天消息（chat_messages 表行；与会话内顺序 seq 一一对应，turn 终态整批落库）。
 */
export interface ChatMessage {
  /** 渲染层消息 id（会话内唯一） */
  id: string
  sessionId: string
  /** 会话内顺序，从 0 起 */
  seq: number
  role: 'user' | 'assistant' | 'thought' | 'tool' | 'error' | 'system'
  text: string
  /** 工具消息的调用 id（同 id 多次更新归并为一行） */
  toolCallId: string | null
  /** 工具消息的输出块；非工具消息为 null */
  output: AgentToolOutput[] | null
  /** 用户消息发送时的原始内容块；图片数据由主进程从聊天附件存储恢复。 */
  inputParts: PromptPart[] | null
  /** 回复或工具仍未完成时为 true，表示持久化内容是中断前的部分结果。 */
  incomplete: boolean
  /** 思考/回合开始时刻（毫秒），可空 */
  startedAt: number | null
  /** 思考耗时或最终正文所属回合的耗时，单位为毫秒，可空。 */
  dur: number | null
  /** 毫秒时间戳字符串 */
  createdAt: string
}

/**
 * @description 可用字体条目（预置 / 自定义）。
 */
export interface FontEntry {
  id: string
  /** 'preset' | 'custom' */
  kind: string
  /** ttf-parser 解析的 family 真名（预置固定） */
  family: string
  /** 自定义字体文件名（预置为空） */
  file: string
  deletable: boolean
}

/**
 * @description 主进程 PDF 正文读取能力（extract 域实现注入；全局聊天 read_paper_text 工具的取数面）。
 */
export interface PaperTextSource {
  /**
   * @description 读取论文主 PDF 附件的正文文本（pdfium 提取，按需提取并缓存区间页文本）。
   * @param paperId 论文（条目）id。
   * @param fromPage 起始页码（1 起）。
   * @param toPage 结束页码（含；越界自动钳到总页数）。
   * @returns totalPages 为文档总页数，pages 为区间内页文本。
   * @remarks 论文无 PDF 附件或文件不可读时抛错。
   */
  readPages: (
    paperId: string,
    fromPage: number,
    toPage: number,
  ) => Promise<{ totalPages: number, pages: Array<{ page: number, text: string }> }>
}

/**
 * @description 公式占位段：块内连续公式字符（含延续集）在送翻文本中以 {vN} 出现，原文记录在 chars。
 */
export interface TranslateSpan { id: number, chars: string }

/**
 * @description 运行段矩形（FPDFText_GetRect 字体切换段，y 向下页面坐标 pt）。
 */
export interface TranslateRunRect { x0: number, x1: number, yTop: number, yBot: number }

/**
 * @description 全页字符数据（GetCharBox/GetUnicode/GetFontSize/GetFontInfo 确定性链路产物）。
 */
export interface TranslateCharData {
  idx: number
  cx: number
  cy: number
  size: number
  u: string
  fontFormula: boolean
  formula: boolean
}

/**
 * @description 视觉行字带（遮盖与缩进检测的最小几何单位，y 向下页面坐标 pt）。
 */
export interface TranslateLineData { x0: number, x1: number, yTop: number, yBot: number }

/**
 * @description PDF 翻译页码范围（from、to 均为从 1 开始且包含端点）。
 */
export interface TranslatePageRange { from: number, to: number }

/**
 * @description 可翻译块：检测框 + 组装文本 + 公式占位 + 主字号 + 实测视觉行。
 *  skip/merged/zh 为编排层运行态字段（跳过原因 / 已并入宿块 / 译文）。
 */
export interface TranslateBlockData {
  cls: number
  clsName: string
  score: number
  x1: number
  y1: number
  x2: number
  y2: number
  text: string
  spans: TranslateSpan[]
  size: number | null
  lines: TranslateLineData[]
  skip?: string
  merged?: boolean
  zh?: string
}

/**
 * @description 单页检测产物：页面尺寸 + 目标类块列表（跳过规则/并段在 translate 域编排层做）。
 */
export interface TranslatePageData {
  pageW: number
  pageH: number
  blocks: TranslateBlockData[]
}

/**
 * @description 翻译和大纲的版面检测终态。
 */
export interface TranslateDetectResult {
  /** 成功时的页面数据。 */
  pages: TranslatePageData[] | null
  /** 检测未完成时的原因。 */
  error?: string
  /** 任务由调用方撤销。 */
  cancelled?: true
}

/**
 * @description 附件翻译的编排阶段。
 */
export type TranslateStage = 'detect' | 'terms' | 'translate' | 'fill'

/**
 * @description 翻译事件的任务身份。
 */
export interface TranslateRun {
  /** 本次翻译的版面检测任务行 id。 */
  runId: string
  /** 原始 PDF 的附件 id。 */
  attachmentId: string
  /** 附件所在论文 id。 */
  paperId: string
  /** 进度为源文件名，终态为译文文件名。 */
  fileName: string
}

/**
 * @description 翻译管线的阶段进度。
 */
export interface TranslateProgress extends TranslateRun {
  /** 编排阶段。 */
  stage: TranslateStage
  /** 已处理数。 */
  current: number
  /** 总数，未确定时为零。 */
  total: number
}
