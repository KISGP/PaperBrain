/**
 * @description Schema 唯一事实源：全部表的 drizzle 定义（列映射 camelCase ↔ snake_case、外键、索引）。
 * 建库 DDL 由 ddl.ts 从本文件运行时生成，按 server/local 两个表集合分别建库；新增列/索引只改这里。
 * 集合内数组顺序 = 建库顺序（父表在前）。
 */

import { nowTs } from '@main/infra/db/client'
import { type AnySQLiteColumn, index, integer, primaryKey, real, type SQLiteTable, sqliteTable, sqliteView, text, uniqueIndex } from 'drizzle-orm/sqlite-core'

export const items = sqliteTable('items', {
  id: text('id').primaryKey(),
  type: text('type').notNull(),
  createdAt: text('created_at'),
  updatedAt: text('updated_at').$onUpdate(nowTs),
  deleted: integer('deleted').notNull().default(0),
})

// 期刊/出处字典：纯库内聚合（写入点按名字 upsert），papers 引用其行
export const venues = sqliteTable(
  'venues',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    createdAt: text('created_at'),
    updatedAt: text('updated_at').$onUpdate(nowTs),
    deleted: integer('deleted').notNull().default(0),
  },
  t => [
    uniqueIndex('venues_name_unique').on(t.name),
  ],
)

export const papers = sqliteTable(
  'papers',
  {
    // 双表同体：items 行删除连带 papers 行（反向同）
    id: text('id').primaryKey().references(() => items.id, { onDelete: 'cascade' }),
    title: text('title'),
    titleTranslation: text('title_translation'),
    authors: text('authors'),
    year: integer('year'),
    /** 出版月/日：年必填语义不变，月日可空（有日必有月） */
    month: integer('month'),
    day: integer('day'),
    venueId: text('venue_id').references(() => venues.id),
    abstract: text('abstract'),
    doi: text('doi'),
    /** 出版卷 / 期 / 页码（入库时从元数据拉取落盘） */
    volume: text('volume'),
    issue: text('issue'),
    pages: text('pages'),
    url: text('url'),
    comment: text('comment'),
    /** 论文 BibTeX 文本：入库或首次查看时经本地转换器联网获取后落库，空表示尚未获取 */
    bibtex: text('bibtex'),
    progress: real('progress').default(0),
    progressSource: text('progress_source').notNull().default('auto'),
    // 论文列表置顶状态，随论文记录同步。
    pinned: integer('pinned').notNull().default(0),
    updatedAt: text('updated_at').$onUpdate(nowTs),
    deleted: integer('deleted').notNull().default(0),
  },
  t => [
    index('idx_papers_venue').on(t.venueId),
    index('idx_papers_pinned').on(t.pinned, t.id),
  ],
)

export const attachments = sqliteTable(
  'attachments',
  {
    id: text('id').primaryKey(),
    itemId: text('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'cascade' }),
    ext: text('ext').notNull(),
    fileName: text('file_name').notNull(),
    createdAt: text('created_at'),
    isMain: integer('is_main').notNull().default(0),
    updatedAt: text('updated_at').$onUpdate(nowTs),
    deleted: integer('deleted').notNull().default(0),
  },
  t => [
    index('idx_attachments_file_name').on(t.fileName),
    index('idx_attachments_item').on(t.itemId),
  ],
)

/**
 * @description 每个 PDF 附件一份生成大纲，附件删除时级联清除。
 */
export const attachmentOutlines = sqliteTable('attachment_outlines', {
  attachmentId: text('attachment_id')
    .primaryKey()
    .references(() => attachments.id, { onDelete: 'cascade' }),
  // 平铺大纲节点 JSON
  nodes: text('nodes').notNull(),
  updatedAt: text('updated_at').$onUpdate(nowTs),
  deleted: integer('deleted').notNull().default(0),
})

export const annotations = sqliteTable(
  'annotations',
  {
    id: text('id').primaryKey(),
    attachmentId: text('attachment_id')
      .notNull()
      .references(() => attachments.id, { onDelete: 'cascade' }),
    page: integer('page').notNull(),
    color: text('color'),
    comment: text('comment'),
    segments: text('segments'),
    kind: text('kind').notNull().default('highlight'),
    style: text('style'),
    createdAt: text('created_at'),
    updatedAt: text('updated_at').$onUpdate(nowTs),
    deleted: integer('deleted').notNull().default(0),
  },
  t => [
    index('idx_annotations_attachment').on(t.attachmentId),
  ],
)

/**
 * @description PDF 每页独立同步的批注卡片排布，两栏顺序存为一个字段。
 */
export const annotationCardLayouts = sqliteTable(
  'annotation_card_layouts',
  {
    attachmentId: text('attachment_id')
      .notNull()
      .references(() => attachments.id, { onDelete: 'cascade' }),
    page: integer('page').notNull(),
    cardOrder: text('card_order').notNull(),
    updatedAt: text('updated_at').$onUpdate(nowTs),
  },
  t => [
    primaryKey({
      columns: [t.attachmentId, t.page],
    }),
  ],
)

export const figures = sqliteTable(
  'figures',
  {
    id: text('id').primaryKey(),
    paperId: text('paper_id')
      .notNull()
      .references(() => papers.id, { onDelete: 'cascade' }),
    attachmentId: text('attachment_id')
      .notNull()
      .references(() => attachments.id, { onDelete: 'cascade' }),
    page: integer('page').notNull(),
    kind: text('kind').notNull(),
    num: integer('num').notNull(),
    caption: text('caption'),
    file: text('file').notNull(),
    createdAt: text('created_at'),
    updatedAt: text('updated_at').$onUpdate(nowTs),
    deleted: integer('deleted').notNull().default(0),
  },
  t => [
    index('idx_figures_paper').on(t.paperId),
  ],
)

/**
 * @description 主 PDF 中已识别的展示与行内公式 LaTeX。
 */
export const formulas = sqliteTable(
  'formulas',
  {
    id: text('id').primaryKey(),
    paperId: text('paper_id')
      .notNull()
      .references(() => papers.id, { onDelete: 'cascade' }),
    attachmentId: text('attachment_id')
      .notNull()
      .references(() => attachments.id, { onDelete: 'cascade' }),
    page: integer('page').notNull(),
    // 正数为全文识别序号，零为按需单条识别，负数为行内公式序号。
    num: integer('num').notNull(),
    latex: text('latex').notNull(),
    createdAt: text('created_at'),
    updatedAt: text('updated_at').$onUpdate(nowTs),
    deleted: integer('deleted').notNull().default(0),
  },
  t => [
    index('idx_formulas_paper').on(t.paperId),
    index('idx_formulas_attachment_page').on(t.attachmentId, t.page),
  ],
)

/**
 * @description 阅读窗按需识别公式关联的精确页面坐标。
 */
export const formulaRegions = sqliteTable('formula_regions', {
  formulaId: text('formula_id')
    .primaryKey()
    .references(() => formulas.id, { onDelete: 'cascade' }),
  x1: real('x1').notNull(),
  y1: real('y1').notNull(),
  x2: real('x2').notNull(),
  y2: real('y2').notNull(),
  updatedAt: text('updated_at').$onUpdate(nowTs),
  deleted: integer('deleted').notNull().default(0),
})

// 引用条目：全文档作业提取的参考文献原文（编号 + 源页 + 原文），正文引用点气泡按附件+编号回查
export const paperRefs = sqliteTable(
  'paper_refs',
  {
    id: text('id').primaryKey(),
    attachmentId: text('attachment_id')
      .notNull()
      .references(() => attachments.id, { onDelete: 'cascade' }),
    paperId: text('paper_id').references(() => papers.id, { onDelete: 'cascade' }),
    num: text('num').notNull(),
    page: integer('page').notNull(),
    raw: text('raw').notNull(),
    createdAt: text('created_at'),
    updatedAt: text('updated_at').$onUpdate(nowTs),
    deleted: integer('deleted').notNull().default(0),
  },
  t => [
    index('idx_paper_refs_attachment').on(t.attachmentId, t.num),
    index('idx_paper_refs_paper').on(t.paperId),
  ],
)

export const extractTasks = sqliteTable(
  'extract_tasks',
  {
    id: text('id').primaryKey(),
    // 任务种类：figures（全文档图表扫描落盘）| formulas（独立公式块识别）| pageLayout（单页摘要检测）| translateDetect（翻译版面检测）| outline（大纲标题检测）
    kind: text('kind').notNull(),
    // 软引用 server.sqlite papers.id（跨库无 FK；级联清理在应用层）
    paperId: text('paper_id'),
    // 软引用 server.sqlite attachments.id（跨库无 FK；级联清理在应用层）
    attachmentId: text('attachment_id'),
    pdfPath: text('pdf_path').notNull(),
    priority: integer('priority').notNull().default(0),
    /** 单调到达序号（insert 时取 MAX+1）：派发/抢占判先后，取代时间戳比较 */
    seq: integer('seq').notNull().default(0),
    // pending | running | done | failed | cancelled
    state: text('state').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    resultCount: integer('result_count'),
    // 任务产物与参数标记（JSON 字符串数组）；公式点选任务保存目标区域，翻译检测任务可保存页码范围。
    outputs: text('outputs'),
    createdAt: text('created_at').notNull(),
    startedAt: text('started_at'),
    finishedAt: text('finished_at'),
  },
  t => [
    index('idx_extract_tasks_state').on(t.state, t.priority, t.createdAt),
    index('idx_extract_tasks_seq').on(t.seq),
    index('idx_extract_tasks_paper').on(t.paperId, t.kind),
    index('idx_extract_tasks_attachment').on(t.attachmentId, t.kind, t.seq),
  ],
)

export type ExtractTaskRow = typeof extractTasks.$inferSelect

/**
 * @description 版面检测页面缓存：每附件 × 模型 × 页一行，boxes JSON 存该页全部检测行
 *  （统一类别编号、模型原始类别、置信度、页面坐标，不过滤业务阈值），供四类提取业务复用。
 */
export const layoutPageCache = sqliteTable(
  'layout_page_cache',
  {
    id: text('id').primaryKey(),
    // 软引用 server.sqlite attachments.id（跨库无 FK；级联清理在应用层）
    attachmentId: text('attachment_id').notNull(),
    model: text('model').notNull(),
    page: integer('page').notNull(),
    boxes: text('boxes').notNull(),
    createdAt: text('created_at'),
  },
  t => [
    uniqueIndex('idx_layout_cache_page').on(t.attachmentId, t.model, t.page),
  ],
)

export type LayoutPageCacheRow = typeof layoutPageCache.$inferSelect

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value'),
  updatedAt: text('updated_at').$onUpdate(nowTs),
  deleted: integer('deleted').notNull().default(0),
})

/**
 * @description 文库裁决事务提交的设备侧标记。
 */
export const syncConflictCommit = sqliteTable('sync_conflict_commit', {
  slot: integer('slot').primaryKey(),
  resolutionId: text('resolution_id').notNull(),
})

export const tags = sqliteTable('tags', {
  id: text('id').primaryKey(),
  // 父标签 id（子标签体系，单父树）；NULL=顶级。自引用外键守门：父必存在、不可先于子删除
  parentId: text('parent_id').references((): AnySQLiteColumn => tags.id),
  name: text('name').notNull(),
  // 显式颜色（HEX）；NULL=未改过，展示色按 id 派生（shared/lib/tagColor）
  color: text('color'),
  createdAt: text('created_at'),
  // 同级兄弟排序位（仅在同一父下比较；rail 拖拽只重排同父兄弟）
  sortOrder: integer('sort_order').notNull().default(0),
  updatedAt: text('updated_at').$onUpdate(nowTs),
  deleted: integer('deleted').notNull().default(0),
})

/**
 * @description ddl.ts 透传的补充 schema 语句：drizzle 配置面之外的表达式索引与读视图（事实源仍在本文件）。
 */
export const extraSchemaSql = [
  // 同父下名字唯一：NULL 父经 COALESCE 归一后参与唯一约束（SQLite 中 NULL 互不相等，普通复合唯一索引会漏放行顶级同名）
  'CREATE UNIQUE INDEX IF NOT EXISTS tags_parent_name_unique ON tags(COALESCE(parent_id, \'\'), name)',
  // 每篇论文至多一个主附件（部分唯一索引，仅约束 is_main=1 的行）
  'CREATE UNIQUE INDEX IF NOT EXISTS attachments_one_main_per_item ON attachments(item_id) WHERE is_main = 1',
  // 同一论文下附件文件名唯一（重复行会让按文件名寻址的命令命中任意一行，其余成死行）
  'CREATE UNIQUE INDEX IF NOT EXISTS attachments_item_file_unique ON attachments(item_id, file_name)',
  `CREATE VIEW IF NOT EXISTS effective_paper_tag_memberships AS
    SELECT item_id, tag_id, rowid AS manual_order FROM item_tags WHERE deleted = 0
    UNION ALL
    SELECT p.id, vt.tag_id, NULL
    FROM papers p
    JOIN venues v ON v.id = p.venue_id
    JOIN venue_tags vt ON vt.venue_id = v.id
    WHERE p.deleted = 0 AND v.deleted = 0
      AND NOT EXISTS (
        SELECT 1 FROM item_tags it WHERE it.item_id = p.id AND it.tag_id = vt.tag_id AND it.deleted = 0
      )
    UNION ALL
    SELECT DISTINCT p.id, m.tag_id, NULL
    FROM papers p
    JOIN venues v ON v.id = p.venue_id
    JOIN venue_easyscholar r ON r.venue_id = v.id AND r.publication_name = v.name
    JOIN venue_easyscholar_metrics m ON m.venue_id = r.venue_id
    WHERE p.deleted = 0 AND v.deleted = 0 AND m.taken_over_value IS NOT m.value
      AND NOT EXISTS (
        SELECT 1 FROM item_tags it WHERE it.item_id = p.id AND it.tag_id = m.tag_id AND it.deleted = 0
      )
      AND NOT EXISTS (
        SELECT 1 FROM venue_tags vt WHERE vt.venue_id = v.id AND vt.tag_id = m.tag_id
      )`,
]

export const itemTags = sqliteTable(
  'item_tags',
  {
    itemId: text('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'cascade' }),
    tagId: text('tag_id')
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' }),
    updatedAt: text('updated_at').$onUpdate(nowTs),
    deleted: integer('deleted').notNull().default(0),
  },
  t => [
    primaryKey({
      columns: [t.itemId, t.tagId],
    }),
    index('idx_item_tags_tag').on(t.tagId),
  ],
)

/**
 * @description 用户为出处绑定的叶标签，供同一出处的论文继承。
 */
export const venueTags = sqliteTable('venue_tags', {
  venueId: text('venue_id').notNull().references(() => venues.id, { onDelete: 'cascade' }),
  tagId: text('tag_id').notNull().references(() => tags.id, { onDelete: 'cascade' }),
}, t => [
  primaryKey({
    columns: [t.venueId, t.tagId],
  }),
  index('idx_venue_tags_tag').on(t.tagId),
])

/**
 * @description 每个出处最近一次成功查询的名称和时间，空指标仍保留成功记录。
 */
export const venueEasyScholar = sqliteTable('venue_easyscholar', {
  venueId: text('venue_id').primaryKey().references(() => venues.id, { onDelete: 'cascade' }),
  publicationName: text('publication_name').notNull(),
  updatedAt: text('updated_at').notNull().$onUpdate(nowTs),
})

/**
 * @description 每个出处每个指标的值与标签引用，当前值等于接管值时停止继承。
 */
export const venueEasyScholarMetrics = sqliteTable('venue_easyscholar_metrics', {
  venueId: text('venue_id').notNull().references(() => venueEasyScholar.venueId, { onDelete: 'cascade' }),
  metric: text('metric').notNull(),
  value: text('value').notNull(),
  tagId: text('tag_id').notNull().references(() => tags.id, { onDelete: 'cascade' }),
  takenOverValue: text('taken_over_value'),
}, t => [
  primaryKey({
    columns: [t.venueId, t.metric],
  }),
  index('idx_venue_easyscholar_metrics_tag').on(t.tagId),
])

/**
 * @description EasyScholar 未返回有效官方指标的出处查询记录，达到三条后停止自动查询。
 */
export const venueEasyScholarFailures = sqliteTable('venue_easyscholar_failures', {
  id: text('id').primaryKey(),
  venueId: text('venue_id').notNull().references(() => venues.id, { onDelete: 'cascade' }),
  publicationName: text('publication_name').notNull(),
}, t => [
  index('idx_venue_easyscholar_failures_venue_name').on(t.venueId, t.publicationName),
])

/**
 * @description 用户挂载与出处继承的去重读口径，写入分别归各来源。
 */
export const paperTagMemberships = sqliteView('effective_paper_tag_memberships', {
  itemId: text('item_id').notNull(),
  tagId: text('tag_id').notNull(),
  manualOrder: integer('manual_order'),
}).existing()

// 分组：名义集合（不落盘、不改附件目录），一个条目可属多个分组
export const groups = sqliteTable(
  'groups',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    createdAt: text('created_at'),
    sortOrder: integer('sort_order').notNull().default(0),
    updatedAt: text('updated_at').$onUpdate(nowTs),
    deleted: integer('deleted').notNull().default(0),
  },
  t => [
    uniqueIndex('groups_name_unique').on(t.name),
  ],
)

export const itemGroups = sqliteTable(
  'item_groups',
  {
    itemId: text('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'cascade' }),
    groupId: text('group_id')
      .notNull()
      .references(() => groups.id, { onDelete: 'cascade' }),
    updatedAt: text('updated_at').$onUpdate(nowTs),
    deleted: integer('deleted').notNull().default(0),
  },
  t => [
    primaryKey({
      columns: [t.itemId, t.groupId],
    }),
    index('idx_item_groups_group').on(t.groupId),
  ],
)

export const readingTrace = sqliteTable('reading_trace', {
  itemId: text('item_id')
    .primaryKey()
    .references(() => papers.id, { onDelete: 'cascade' }),
  trace: text('trace').notNull().default('{}'),
  lastReadAt: text('last_read_at'),
  updatedAt: text('updated_at').$onUpdate(nowTs),
  deleted: integer('deleted').notNull().default(0),
})

// 每台设备只写自己的每日累计值，不同设备离线阅读同一篇时同步记录互不覆盖。
export const readingDaily = sqliteTable('reading_daily', {
  itemId: text('item_id').notNull().references(() => papers.id, { onDelete: 'cascade' }),
  day: text('day').notNull(),
  deviceId: text('device_id').notNull(),
  seconds: integer('seconds').notNull(),
  updatedAt: text('updated_at').$onUpdate(nowTs),
  deleted: integer('deleted').notNull().default(0),
}, t => [
  primaryKey({
    columns: [t.itemId, t.day, t.deviceId],
  }),
])

// 翻译块缓存（断点续翻/重生成零 token）：键 = 引擎 + 参数快照 + 原文块，译文命中直接复用
export const translationCache = sqliteTable(
  'translation_cache',
  {
    id: text('id').primaryKey(),
    engine: text('engine').notNull(),
    params: text('params').notNull(),
    src: text('src').notNull(),
    tgt: text('tgt').notNull(),
    createdAt: text('created_at'),
  },
  t => [
    index('idx_translation_cache_created_at').on(t.createdAt),
    uniqueIndex('translation_cache_key').on(t.engine, t.params, t.src),
  ],
)

// 每论文术语表（翻译一致性）：本地候选挖掘 + LLM 词表 + 投票合并的持久化产物，
// 翻译正文时按命中注入 prompt；同论文重翻直接复用
export const paperGlossary = sqliteTable(
  'paper_glossary',
  {
    id: text('id').primaryKey(),
    // 软引用 server.sqlite papers.id（跨库无 FK；级联清理在应用层）
    paperId: text('paper_id').notNull(),
    src: text('src').notNull(),
    tgt: text('tgt').notNull(),
    createdAt: text('created_at'),
  },
  t => [
    uniqueIndex('paper_glossary_key').on(t.paperId, t.src),
    index('idx_paper_glossary_paper').on(t.paperId),
  ],
)

// 搜索结果缓存（主进程共享层，IPC/agent 聊天搜索/MCP 工具共用）：键 = 源 + 词 + 筛选快照 + 游标 + 每页条数，
// 一行 = 一个 SearchPage；TTL 内命中零请求，失败不缓存、空页缓存
export const searchCache = sqliteTable(
  'search_cache',
  {
    source: text('source').notNull(),
    query: text('query').notNull(),
    /** filtersKey 归一化快照串（同键恒等） */
    filters: text('filters').notNull(),
    /** 首页为空串 */
    cursor: text('cursor').notNull(),
    perPage: integer('per_page').notNull(),
    items: text('items').notNull(),
    hasMore: integer('has_more').notNull(),
    next: text('next'),
    fetchedAt: integer('fetched_at').notNull(),
  },
  t => [
    index('idx_search_cache_fetched_at').on(t.fetchedAt),
    primaryKey({
      columns: [
        t.source,
        t.query,
        t.filters,
        t.cursor,
        t.perPage,
      ],
    }),
  ],
)

// LaTeX 工作区 ↔ Overleaf 项目绑定：每工作区一行；baseline 为上次成功同步的逐文件内容哈希快照（JSON）
export const latexOverleafBindings = sqliteTable(
  'latex_overleaf_bindings',
  {
    paperId: text('paper_id').notNull(),
    workspaceRoot: text('workspace_root').notNull(),
    projectId: text('project_id').notNull(),
    projectName: text('project_name').notNull(),
    baseline: text('baseline').notNull().default('{}'),
    lastSyncedAt: text('last_synced_at'),
  },
  t => [
    primaryKey({
      columns: [
        t.paperId,
        t.workspaceRoot,
      ],
    }),
  ],
)

// Overleaf 同步日志：一次同步运行一行；执行开始即落库（status=running），结束时更新，崩溃残留由同工作区下一轮执行清理
export const latexOverleafRuns = sqliteTable(
  'latex_overleaf_runs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    // 软引用 server.sqlite papers.id（跨库无 FK）
    paperId: text('paper_id').notNull(),
    workspaceRoot: text('workspace_root').notNull(),
    projectId: text('project_id').notNull(),
    startedAt: text('started_at').notNull(),
    finishedAt: text('finished_at'),
    status: text('status').notNull(),
    error: text('error'),
  },
  t => [
    index('idx_latex_overleaf_runs_scope').on(t.paperId, t.workspaceRoot),
  ],
)

// Overleaf 同步日志文件明细：路径/动作/结果一行一条
export const latexOverleafSyncFiles = sqliteTable(
  'latex_overleaf_sync_files',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    runId: integer('run_id').notNull().references(() => latexOverleafRuns.id, { onDelete: 'cascade' }),
    path: text('path').notNull(),
    action: text('action').notNull(),
    status: text('status').notNull(),
    detail: text('detail'),
  },
  t => [
    index('idx_latex_overleaf_sync_files_run').on(t.runId),
  ],
)

// 词句收藏：个人收藏的单词/短语（跨论文全局一本，只存内容与释义，不记来源）
export const wordbook = sqliteTable(
  'wordbook',
  {
    id: text('id').primaryKey(),
    text: text('text').notNull(),
    meaning: text('meaning').notNull().default(''),
    createdAt: text('created_at'),
    updatedAt: text('updated_at').$onUpdate(nowTs),
    deleted: integer('deleted').notNull().default(0),
  },
  t => [
    uniqueIndex('wordbook_text').on(t.text),
  ],
)

// RSS 订阅源：用户自定义的直接 feed URL
export const feeds = sqliteTable(
  'feeds',
  {
    id: text('id').primaryKey(),
    title: text('title').notNull(),
    url: text('url').notNull(),
    enabled: integer('enabled').notNull().default(1),
    createdAt: text('created_at'),
    lastFetchedAt: text('last_fetched_at'),
    lastError: text('last_error'),
    /** HTTP 协商缓存校验器（If-None-Match） */
    etag: text('etag'),
    /** HTTP 协商缓存校验器（If-Modified-Since） */
    lastModified: text('last_modified'),
    updatedAt: text('updated_at').$onUpdate(nowTs),
    deleted: integer('deleted').notNull().default(0),
  },
  t => [
    uniqueIndex('feeds_url_unique').on(t.url),
  ],
)

// RSS 条目：拉取到的原始条目，未读/忽略/已入库状态在此维护
export const feedItems = sqliteTable(
  'feed_items',
  {
    id: text('id').primaryKey(),
    feedId: text('feed_id')
      .notNull()
      .references(() => feeds.id, { onDelete: 'cascade' }),
    /** 源内稳定标识（item.id ?? url ?? 标题+发布时间哈希），与 feedId 组合唯一去重 */
    guid: text('guid').notNull(),
    title: text('title'),
    /** 作者名数组（JSON 字符串） */
    authors: text('authors'),
    summary: text('summary'),
    url: text('url'),
    publishedAt: text('published_at'),
    fetchedAt: text('fetched_at').notNull(),
    unread: integer('unread').notNull().default(1),
    /** inbox=待读 | imported=已入库；ignored 为历史保留值，不再产生，读侧容错 */
    status: text('status').notNull().default('inbox'),
    /** 入库后关联的论文条目 id（items.id） */
    paperId: text('paper_id'),
    updatedAt: text('updated_at').$onUpdate(nowTs),
    deleted: integer('deleted').notNull().default(0),
  },
  t => [
    uniqueIndex('feed_items_feed_guid_unique').on(t.feedId, t.guid),
    index('idx_feed_items_feed').on(t.feedId),
    index('idx_feed_items_unread').on(t.unread),
    index('idx_feed_items_published').on(t.publishedAt, t.fetchedAt),
    index('idx_feed_items_feed_published').on(t.feedId, t.publishedAt, t.fetchedAt),
    index('idx_feed_items_unread_published').on(t.unread, t.publishedAt, t.fetchedAt),
  ],
)

/**
 * @description 云端域表集合（server.sqlite，随账号同步；父表在前）。
 *  updated_at 列由 $onUpdate 写入钩子自动落值（插入与更新均覆盖，显式赋值优先），写路径不手工赋值；
 *  deleted 为同步软删标记，本版本恒 0（删除仍硬删），语义翻转入同步层实施。
 */
export const serverTables: SQLiteTable[] = [
  items,
  venues,
  papers,
  attachments,
  attachmentOutlines,
  annotations,
  annotationCardLayouts,
  figures,
  formulas,
  formulaRegions,
  paperRefs,
  settings,
  tags,
  itemTags,
  venueTags,
  venueEasyScholar,
  venueEasyScholarMetrics,
  venueEasyScholarFailures,
  groups,
  itemGroups,
  readingTrace,
  readingDaily,
  wordbook,
  feeds,
  feedItems,
]

// 队列只供本机消费，不能加入同步表集合。删除后仍需凭原编号清理索引。
const librarySearchPending = sqliteTable('library_search_pending', {
  paperId: text('paper_id').notNull(),
  attachmentId: text('attachment_id').notNull(),
  revision: text('revision').notNull(),
}, t => [
  primaryKey({
    columns: [t.paperId, t.attachmentId],
  }),
])

/**
 * @description 文库数据库建表集合，包含设备侧内部标记。
 */
export const serverSchemaTables: SQLiteTable[] = [...serverTables, syncConflictCommit, librarySearchPending]

/**
 * @description 设备域表集合（local.sqlite，永不离开本机；settings 表对象与 server 集合共用，
 *  两库各建同名表——server 存账号偏好行 key=account，local 存设备偏好行 key=app）。
 */
export const localTables: SQLiteTable[] = [
  sqliteTable('sync_baseline_records', {
    targetId: text('target_id').notNull(),
    recordId: text('record_id').notNull(),
    hash: text('hash').notNull(),
    payload: text('payload').notNull(),
  }, t => [
    primaryKey({
      columns: [t.targetId, t.recordId],
    }),
  ]),
  extractTasks,
  layoutPageCache,
  translationCache,
  paperGlossary,
  searchCache,
  latexOverleafBindings,
  latexOverleafRuns,
  latexOverleafSyncFiles,
  settings,
]
