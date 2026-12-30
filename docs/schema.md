# 应用数据字段设计

数据模型唯一真相。存储按「云端域／设备域」分为三库：server.sqlite（云端域，同步层唯一读写对象）、local.sqlite（设备域）、chats.sqlite（会话历史独立库）；两域判据、三库规则与同步契约见 [storage-model.md](./storage-model.md)。

同步元数据列：updated_at 由 drizzle $onUpdate 写入钩子自动维护；deleted 软删标记当前恒为 0。本页与代码一致。

关系线 `..`（虚线）表示跨库软引用：无 FK、读侧校验存在性、删除级联在应用层执行。

## server.sqlite（云端域）

```mermaid
erDiagram
    items {
        TEXT id PK "nanoid"
        TEXT type "现阶段仅paper"
        TEXT created_at "毫秒时间戳字符串"
    }
    papers {
        TEXT id PK "等于items.id（FK指向items ON DELETE CASCADE）"
        TEXT title
        TEXT authors "JSON数组字符串"
        INTEGER year "年必填语义"
        INTEGER month "可空1-12，有日必有月"
        INTEGER day "可空1-31"
        TEXT venue_id "FK指向venues（RESTRICT，字典引用语义），可空"
        TEXT abstract
        TEXT doi "普通检索字段"
        TEXT volume "出版卷，可空，入库时从元数据拉取"
        TEXT issue "出版期，可空"
        TEXT pages "页码区间，可空"
        TEXT url
        TEXT comment "arXiv注释或用户自记，Markdown"
        REAL progress "0..1"
        TEXT progress_source "auto或manual"
        INTEGER pinned "是否置顶，随论文记录同步"
        TEXT bibtex "论文BibTeX文本，联网获取后落库，可空"
    }
    venues {
        TEXT id PK "nanoid"
        TEXT name "唯一，纯库内聚合写入点upsert"
        TEXT created_at
    }
    attachments {
        TEXT id PK "nanoid"
        TEXT item_id "FK指向items ON DELETE CASCADE"
        TEXT ext "类型即扩展名小写无点"
        TEXT file_name "附件根目录内相对路径（可含 Zotero 子目录；同论文唯一，复合唯一索引）"
        INTEGER is_main "主附件标记（每item至多1，部分唯一索引）"
        TEXT created_at
    }
    annotations {
        TEXT id PK
        TEXT attachment_id "FK指向attachments ON DELETE CASCADE，标注锚定具体文件"
        INTEGER page "取segments首页排序用"
        TEXT color
        TEXT comment
        TEXT segments "唯一几何JSON片段数组"
        TEXT kind "highlight、underline、ink或text"
        TEXT style "straight或squiggly或NULL"
        TEXT created_at
        TEXT updated_at
    }
    annotation_card_layouts {
        TEXT attachment_id PK "复合主键，FK指向attachments ON DELETE CASCADE"
        INTEGER page PK "复合主键，PDF页码从1起算"
        TEXT card_order "JSON对象，left和right为各栏从上到下的批注ID数组"
        TEXT updated_at
    }
    figures {
        TEXT id PK
        TEXT paper_id "FK指向papers ON DELETE CASCADE"
        TEXT attachment_id "FK指向attachments ON DELETE CASCADE"
        INTEGER page
        TEXT kind "figure或table"
        INTEGER num
        TEXT caption
        TEXT file "PNG文件名（路径由附件目录拼接）"
        TEXT created_at
    }
    formulas {
        TEXT id PK
        TEXT paper_id "FK指向papers ON DELETE CASCADE"
        TEXT attachment_id "FK指向attachments ON DELETE CASCADE；仅主PDF"
        INTEGER page "所在页"
        INTEGER num "正数为全文识别序号；0为按需单条展示公式；负数为行内公式序号"
        TEXT latex "FormulaNet识别结果"
        TEXT created_at
    }
    formula_regions {
        TEXT formula_id PK "FK指向formulas ON DELETE CASCADE"
        REAL x1 "页面坐标左边界（pt）"
        REAL y1 "页面坐标上边界（pt）"
        REAL x2 "页面坐标右边界（pt）"
        REAL y2 "页面坐标下边界（pt）"
    }
    paper_refs {
        TEXT id PK "nanoid"
        TEXT attachment_id "FK指向attachments ON DELETE CASCADE"
        TEXT paper_id "FK指向papers ON DELETE CASCADE（可空）"
        TEXT num "引用编号（[n] 中的 n）"
        INTEGER page "源页"
        TEXT raw "条目原文"
        TEXT created_at
    }
    attachment_outlines {
        TEXT attachment_id PK "FK指向attachments ON DELETE CASCADE"
        TEXT nodes "平铺的 PdfOutlineNode JSON 数组"
    }
    tags {
        TEXT id PK "nanoid"
        TEXT parent_id FK "父标签id（NULL=顶级，单父树；自引用RESTRICT：有子不可删）"
        TEXT name "同父下唯一（表达式唯一索引 COALESCE(parent_id,'')+name）"
        TEXT color "显式颜色（HEX，可空）；NULL=未改过，展示色按 id 派生"
        INTEGER sort_order "同父兄弟排序位"
        TEXT created_at
    }
    item_tags {
        TEXT item_id PK "复合主键之一，FK指向items CASCADE"
        TEXT tag_id PK "复合主键之二，FK指向tags CASCADE"
    }
    venue_tags {
        TEXT venue_id PK "复合主键之一，FK 指向 venues，CASCADE"
        TEXT tag_id PK "复合主键之二，FK 指向 tags，CASCADE"
    }
    venue_easyscholar {
        TEXT venue_id PK "FK 指向 venues，CASCADE"
        TEXT publication_name "最近一次成功查询的出处名称"
        TEXT updated_at "最近一次成功查询时间，毫秒时间戳"
    }
    venue_easyscholar_metrics {
        TEXT venue_id PK "复合主键之一，FK 指向 venue_easyscholar，CASCADE"
        TEXT metric PK "复合主键之二，官方指标键"
        TEXT value "指标值"
        TEXT tag_id FK "FK 指向 tags，CASCADE"
        TEXT taken_over_value "用户接管的指标值，该值停止继承"
    }
    venue_easyscholar_failures {
        TEXT id PK "单次未返回有效官方指标的查询标识"
        TEXT venue_id FK "FK 指向 venues，CASCADE"
        TEXT publication_name "查询时的出处名称"
    }
    groups {
        TEXT id PK "nanoid"
        TEXT name "唯一"
        INTEGER sort_order "排序位"
        TEXT created_at
    }
    item_groups {
        TEXT item_id PK "复合主键之一，FK指向items CASCADE"
        TEXT group_id PK "复合主键之二，FK指向groups CASCADE"
    }
    reading_trace {
        TEXT item_id PK "等于papers.id，FK ON DELETE CASCADE"
        TEXT trace "进度证据包括 totalPages、pageChars、activeSeconds 和 dwell"
        TEXT last_read_at "论文最后阅读时间，可空"
    }
    reading_daily {
        TEXT item_id PK "论文标识，FK 指向 papers，删除时级联清理"
        TEXT day PK "采集设备的本地日期 YYYY-MM-DD"
        TEXT device_id PK "本机生成的统计来源标识"
        INTEGER seconds "本机当天的累计阅读秒数"
    }
    wordbook {
        TEXT id PK "nanoid"
        TEXT text "词条（唯一索引）"
        TEXT meaning "释义"
        TEXT created_at
    }
    feeds {
        TEXT id PK "nanoid"
        TEXT title
        TEXT url "唯一索引"
        INTEGER enabled "1=启用"
        TEXT created_at
        TEXT last_fetched_at "上次拉取时间毫秒串"
        TEXT last_error "上次拉取错误"
        TEXT etag "HTTP协商缓存校验器，可空"
        TEXT last_modified "HTTP协商缓存校验器，可空"
    }
    feed_items {
        TEXT id PK "nanoid"
        TEXT feed_id "FK指向feeds ON DELETE CASCADE"
        TEXT guid "源内稳定标识，(feed_id,guid)唯一去重"
        TEXT title
        TEXT authors "JSON数组字符串"
        TEXT summary "纯文本摘要（HTML已剥离）"
        TEXT url
        TEXT published_at "毫秒时间戳字符串，可空"
        TEXT fetched_at "毫秒时间戳字符串"
        INTEGER unread "1=未读"
        TEXT status "inbox 或 imported；未知值读侧容错"
        TEXT paper_id "入库论文id等于items.id，可空，读侧校验存在性"
    }
    settings {
        TEXT key PK "单行 key=account"
        TEXT value "账号偏好整包 JSON（主题、翻译引擎、agent 预置、RSS 过滤、搜索源开关、EasyScholar 指标选择等）"
    }
    sync_conflict_commit {
        INTEGER slot PK "单行 slot=1"
        TEXT resolution_id "随文库行一同提交的本机裁决标记"
    }
    items ||--|| papers : "同一行（共享主键，双向CASCADE）"
    venues ||--o{ papers : "被引用（出处字典，RESTRICT）"
    items ||--o{ item_tags : "用户挂载标签"
    tags ||--o{ item_tags : "被引用"
    venues ||--o{ venue_tags : "用户绑定标签，同出处论文继承"
    tags ||--o{ venue_tags : "被引用"
    venues ||--o| venue_easyscholar : "期刊等级查询结果"
    venue_easyscholar ||--o{ venue_easyscholar_metrics : "官方指标"
    venues ||--o{ venue_easyscholar_failures : "无有效指标查询记录"
    tags ||--o{ venue_easyscholar_metrics : "出处指标关联标签"
    tags ||--o{ tags : "子标签（单父树）"
    items ||--o{ item_groups : "基础类能力：分组"
    groups ||--o{ item_groups : "被引用"
    items ||--o{ attachments : "基础类能力：文件"
    attachments ||--o{ annotations : "附件域内容"
    attachments ||--o{ annotation_card_layouts : "按页保存手动批注排布"
    papers ||--o{ figures : "论文域内容"
    papers ||--o{ formulas : "论文域内容（主PDF公式）"
    attachments ||--o{ formulas : "附件域内容"
    formulas ||--o| formula_regions : "公式版面位置"
    papers ||--o{ paper_refs : "论文域内容（引用条目）"
    attachments ||--o{ paper_refs : "附件域内容"
    attachments ||--o| attachment_outlines : "附件域内容（生成大纲）"
    papers ||--|| reading_trace : "论文域内容"
    papers ||--o{ reading_daily : "按日期和设备累计阅读时长"
    feeds ||--o{ feed_items : "订阅域内容（拉取条目）"
    items |o..o| feed_items : "入库回链（无FK，读侧校验存在性）"
```

`sync_conflict_commit` 供本机恢复裁决使用，排除在同步表集合之外。

读视图 `effective_paper_tag_memberships` 是论文可见标签的唯一读口径，建库时由 `extraSchemaSql` 创建，不落盘、不同步。视图按 `(item_id, tag_id)` 输出三段的并集：`item_tags` 未删除的行（`manual_order` 取 rowid，排在继承标签之前）、经 `venue_tags` 由出处继承的标签、`venue_easyscholar_metrics` 中仍在继承的指标标签（`taken_over_value` 不等于 `value`，且出处快照名称与当前名称一致）。两段继承都排除论文已手动挂载的同一标签，指标段再排除出处已绑定的同一标签。

标签的引用来源为 `item_tags`、`venue_tags`、`venue_easyscholar_metrics` 三张表；零引用标签的判定与清理统一在 `src/main/domains/papers/repos/tagPrune.ts`。

## local.sqlite（设备域）

extract_tasks、layout_page_cache、paper_glossary 对 papers/attachments 的引用为跨库软引用（SQLite 无跨库 FK），删论文时的级联清理在应用层执行；translation_cache、search_cache 无外部引用；latex_overleaf_bindings、latex_overleaf_runs 对 papers 为跨库软引用，论文删除成功后由删除流程清理。

```mermaid
erDiagram
    extract_tasks {
        TEXT id PK "nanoid"
        TEXT kind "figures或formulas或formulaAt或pageLayout或translateDetect或outline"
        TEXT paper_id "可空，软引用server.sqlite papers.id"
        TEXT attachment_id "可空，软引用server.sqlite attachments.id"
        TEXT pdf_path "PDF绝对路径"
        INTEGER priority "auto=0；手动/摘要/翻译检测/大纲=50"
        INTEGER seq "单调到达序号（MAX+1）：派发排序与同级抢占判先后"
        TEXT state "pending或running或done或failed或cancelled"
        INTEGER attempts "执行次数（含抢占重跑）"
        TEXT last_error "失败原因"
        INTEGER result_count "done时的图表数"
        TEXT outputs "作业产物与参数标记JSON数组；formulaAt含目标页与区域"
        TEXT created_at
        TEXT started_at
        TEXT finished_at
    }
    layout_page_cache {
        TEXT id PK "nanoid"
        TEXT attachment_id "软引用server.sqlite attachments.id"
        TEXT model "检测模型id（当前pp_doclayout_v3）"
        INTEGER page "1-based页码"
        TEXT boxes "该页全部检测行JSON：统一类别编号+原始类别+置信度+页面坐标（不过滤业务阈值）"
        TEXT created_at
    }
    translation_cache {
        TEXT id PK "nanoid"
        TEXT engine "翻译引擎标识"
        TEXT params "参数快照JSON（model/prompt版本）"
        TEXT src "原文块"
        TEXT tgt "译文块"
        TEXT created_at
    }
    paper_glossary {
        TEXT id PK "nanoid"
        TEXT paper_id "软引用server.sqlite papers.id"
        TEXT src "英文术语"
        TEXT tgt "中文译法"
        TEXT created_at
    }
    search_cache {
        TEXT source PK "复合主键之一，搜索源id"
        TEXT query PK "复合主键之二，检索词（trim后）"
        TEXT filters PK "复合主键之三，filtersKey归一化快照（含排序）"
        TEXT cursor PK "复合主键之四，首页为空串"
        INTEGER per_page PK "复合主键之五，每页条数"
        TEXT items "SearchItem JSON数组"
        INTEGER has_more "1=有续页"
        TEXT next "下一页游标，可空"
        INTEGER fetched_at "写入毫秒时间戳（TTL判定与清扫依据）"
    }
    settings {
        TEXT key PK "app 为设备偏好，sync-baseline 前缀为各目标基准元数据"
        TEXT value "设备偏好或同步状态 JSON"
    }
    sync_baseline_records {
        TEXT target_id PK "同步目标"
        TEXT record_id PK "表名和主键生成的记录标识"
        TEXT hash "远端格式的记录摘要"
        TEXT payload "单条共同基准记录，含删除标记"
    }
    latex_overleaf_bindings {
        TEXT paper_id PK "复合主键之一，软引用server.sqlite papers.id"
        TEXT workspace_root PK "复合主键之二，工作区相对附件目录的路径，空串为主工作区"
        TEXT project_id "Overleaf项目id；基线只写回仍指向该项目的绑定"
        TEXT project_name "绑定时的项目名快照，展示用"
        TEXT baseline "上次同步写回的逐文件sha1哈希快照JSON；换绑清空"
        TEXT last_synced_at "最近一次全部成功的同步完成毫秒时间戳，可空"
    }
    latex_overleaf_runs {
        INTEGER id PK "自增"
        TEXT paper_id "软引用server.sqlite papers.id"
        TEXT workspace_root "工作区相对附件目录的路径"
        TEXT project_id "Overleaf项目id"
        TEXT started_at "开始毫秒时间戳"
        TEXT finished_at "结束毫秒时间戳，进行中为空"
        TEXT status "running或success或error；崩溃残留的running由同工作区下一轮执行改记error"
        TEXT error "失败摘要，可空"
    }
    latex_overleaf_sync_files {
        INTEGER id PK "自增"
        INTEGER run_id FK "所属同步运行"
        TEXT path "工作区相对路径，正斜杠分隔"
        TEXT action "upload或download或delete_remote或delete_local或skip_dirty或skip_unconfirmed"
        TEXT status "done或failed或skipped"
        TEXT detail "失败或跳过说明，可空"
    }
    papers |o..o| extract_tasks : "跨库软引用（无FK，应用层级联）"
    attachments |o..o| extract_tasks : "跨库软引用（无FK，应用层级联）"
    attachments |o..o| layout_page_cache : "跨库软引用（无FK，应用层级联）"
    papers |o..o| paper_glossary : "跨库软引用（无FK，应用层级联）"
    papers |o..o| latex_overleaf_bindings : "跨库软引用（无FK，删除流程清理）"
    papers |o..o| latex_overleaf_runs : "跨库软引用（无FK，删除流程清理）"
    latex_overleaf_runs ||--o{ latex_overleaf_sync_files : "run_id级联删除"
```

## chats.sqlite（会话历史独立库）

会话历史不进主库：主库结构升级不影响聊天记录，存储迁移按整目录复制一并携带。chats.sqlite 建库与版本迁移走统一迁移引擎（表定义即上方 drizzle 形态，DDL 由 `ddl.ts` 生成），与其他两库共用 `PRAGMA user_version` 机制。删论文时其绑定会话由应用层级联删除（含启动对账兜底孤儿）。

```mermaid
erDiagram
    chat_sessions {
        TEXT id PK "nanoid"
        TEXT title "默认「新会话」，手动改名"
        TEXT agent_id "绑定的agent id"
        TEXT acp_session_id "原生ACP会话id，可空（NULL=从未建立原生上下文）"
        TEXT cwd "建会话时的存储根（原生恢复要求一致）"
        TEXT paper_id "绑定论文id，可空（NULL=全局会话）"
        TEXT file_name "绑定附件文件名，可空（与paper_id同空同有）"
        TEXT created_at
        TEXT updated_at "最近活跃时间，会话列表排序键"
    }
    chat_messages {
        TEXT id "渲染层消息id（会话内唯一）"
        TEXT session_id "FK指向chat_sessions ON DELETE CASCADE"
        INTEGER seq "会话内顺序，从0起（(session_id,seq)复合主键）"
        TEXT role "user/assistant/thought/tool/error/system"
        TEXT text
        TEXT tool_call_id "工具消息的调用id，可空"
        TEXT output "AgentToolOutput JSON串，非工具消息为空"
        INTEGER started_at "毫秒，可空"
        INTEGER dur "毫秒，可空"
        TEXT created_at
    }
    chat_sessions ||--o{ chat_messages : "聊天域内容（按序追加和更新）"
```
