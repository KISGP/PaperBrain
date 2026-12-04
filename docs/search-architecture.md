# 检索架构

> 返回 [development-guide.md](./development-guide.md)（技术栈 / 目录树 / 渲染层约定）。

检索页以「本地文库」和「网络检索」两个标签页挂载独立面板，默认打开「网络检索」。两个面板各自在会话内保留输入和结果。网络来源下拉、高级筛选和搜索历史属于网络检索。

网络搜索源各自实现统一接口。聚合层按身份键合并结果并用来源名次融合排序。

## 源模块与能力

- 域收拢：arXiv 域知识（ID 规范 / abs·PDF URL / 文件名约定 / 字段·排序语义表 / 查询契约类型 / 分类 taxonomy）单点在 `src/shared/arxiv/`（domain.ts + taxonomy.ts）；renderer 只留 UI 接线，下载发起统一走 `@/store/arxivDownload.ts`（startArxivPdfDownload）。
- 一个源一个文件（`src/main/domains/search/net/sources/`），实现统一 `SearchSource` 接口；布尔串型源（arXiv / PubMed / Scopus）的条件组装共用 `net/queryTerms.ts`，出站 HTTP（统一 UA / 联系邮箱 / JSON 兜底）共用 `net/http.ts`，PubMed 的 efetch XML 解析独立在 `net/sources/pubmedXml.ts`。源注册表 `findSource` 在 `net/registry.ts`；域门面 `net/index.ts` 是唯一公共入口（类型 + `findSource` + `runSearch` 转出）。加源 = 加文件 + 注册表登记。
- 能力表：高级搜索能力在 `src/shared/search/net/capabilities.ts` 单点声明（每源：字段 / 行间算符 / 分类 / 日期区间与精度 / 排序，分 native / approximate / unsupported 三档），main 查询组装与 renderer 降级提示、纯筛选路由共用。查询组装跳过 unsupported 字段、对 unsupported 排序退回默认排序，不把不支持的维度伪装成精确执行；纯筛选检索由 `sourceConsumesFilters` 判定至少一项筛选被真正消费。
- 能力维度：基础搜索（必有）、高级搜索（能力表声明）、PDF 下载直链（可选）。下载入口为「入库 + autoDownloadPdf 自动下载」，不设独立下载按钮。
- 源启用：设置页「检索 → 搜索源」清单每源开关（`settings.searchSources[id].enabled`，缺省视为启用），注册表在 `src/renderer/features/search/net/lib/sources.ts`（id/显示名/图标/徽标/凭据声明单一事实源）；API Key（Elsevier / NCBI / OpenAlex）内嵌各源行 chevron 详情，禁用源在 main `search_papers` 入口拒绝。

| 源 | 基础搜索 | 高级搜索 | PDF 下载直链 |
| --- | --- | --- | --- |
| arXiv | ✓ | ✓ | ✓（arxivId 构造） |
| OpenAlex | ✓（需免费 API Key，无 Key 仅首页可翻） | ✓ | —（best_oa_location.pdf_url 未用于下载） |
| Crossref | ✓（免 Key，mailto 礼貌池） | ✓ | — |
| PubMed | ✓（Key 可选提速率） | ✓ | — |
| Elsevier Scopus | ✓（需 Elsevier Key） | ✓ | — |
| Google 学术 | 占位（SerpApi 未实现） | — | — |

高级筛选维度的执行差异（能力表摘要，完整定义以 `src/shared/search/net/capabilities.ts` 为准）：

| 源 | 字段近似 | 分类 | 行间 OR / ANDNOT | 日期精度 | updatedDesc |
| --- | --- | --- | --- | --- | --- |
| arXiv | — | 原生 | 原生 | 日 | 原生 |
| OpenAlex | co → 标题+摘要 | 不支持 | 按 AND 合并 | 日 | 不支持（免费层） |
| Crossref | ti / abs / co → 题录检索 | 不支持 | 按 AND 合并 | 日 | 不支持 |
| PubMed | abs → 标题+摘要，co → 全字段 | 不支持 | 原生 | 日 | 不支持 |
| Scopus | co → 标题-摘要-关键词 | 不支持 | 原生 | 年（近似） | 不支持 |

## 查询契约

- 跨进程：`searchPapers(query, source, cursor, limit, filters?)`。分页为游标契约：首传 `cursor=null`，响应 `next` 为下一页游标（`has_more` 时给出），消费方原样回传；各源把游标换算成自家分页参数（数字偏移型源内部 String→Number，令牌型源透传），消费方不感知机制。单页请求带 20s 整页超时（命令层 `AbortSignal.timeout` 注入并透传到各源 HTTP 调用，超时按人话错误返回，不悬挂 IPC）。`filters` 为可选结构化筛选（`SearchFilters`，契约在 `src/shared/search/filters.ts`），各源按能力表消费。
- `SearchFilters` 用中性字段命名，各源映射到自家语法；五个实现源均消费，降级规则逐源不同（见下）：
  - `conditions`：多字段条件行数组 `{field, text, op?}`（联合搜索）；`field` = `all / ti / au / abs / co / jr`，`op` = 行间连接词 `AND / OR / ANDNOT`（缺省 AND，首个生效条件忽略 op），空词行不参与检索
  - `categories`：分类代码数组，多选之间 OR
  - `dateFrom` / `dateTo`：`YYYY-MM-DD`，可只填一头
  - `sort`：`relevance / submittedDesc / updatedDesc`
- 条件组与词项/分类/日期之间 AND；关键词与筛选至少其一即可检索（纯筛选允许，但目标源必须真正消费至少一项已填筛选，否则入口明确拒绝）。
- 分页推进：偏移型源（arXiv / PubMed / Scopus）游标 = 起始位置 + 原始响应条数，解析阶段跳过的条目不改变推进量；令牌型源（OpenAlex / Crossref）原样使用 `next_cursor` / `next-cursor`。空页或 API 无续页令牌时不生成游标，避免不前进的分页。
- 结果缓存：runSearch 层 TTL 缓存（`settings.searchCacheTtl`，默认 5 分钟，0=禁用），IPC、agent 聊天搜索与 MCP 工具共用一层；键 = 源 + 词 + 筛选快照（filtersKey）+ 游标 + 每页条数，一行一个 SearchPage（local.sqlite `search_cache` 表，复合主键同键覆盖），命中秒回、翻页续拉同享；失败/超时不缓存、空页缓存；应用启动后首次启用缓存的检索时清扫过期条目。

## arXiv 源映射

- query 组装：`ti:a AND au:b OR abs:c ANDNOT all:d`（条件行间按 op 平铺原生算符，多词项条件组加括号）`AND (cat:a OR cat:b) AND submittedDate:[起 TO 止]`；主框词映射 `all:词`；日期空端用极值补全（`000101010000` / `299912312359`）。
- sort 映射：`relevance → sortBy=relevance`、`submittedDesc → submittedDate`、`updatedDesc → lastUpdatedDate`（均 descending）。
- Atom 解析：`published` → year/month/day，`updated` → `updated_at`（YYYY-MM-DD），`arxiv:journal_ref` → venue（缺省 arXiv），`arxiv:comment` / `arxiv:doi` 原样保留。
- 分类清单：arXiv 官方 taxonomy 全量 155 项，双向别名代码并存（cs.NA/math.NA 等价，检得同一批论文），常量在 `src/shared/arxiv/taxonomy.ts`。
- 分页：cursor = 数字偏移串（start=Number(cursor)），按原始 entry 数推进（解析跳过条目不改变推进量）。

## 其余源映射（降级规则逐源不同）

- OpenAlex：词与 all 条件行合并进 `search` 参数（空格连接，近似 AND）；其余条件行按字段映射过滤器（`title.search` / `raw_author_name.search` / `abstract.search` / `primary_location.source.display_name.search`，all/co → `title_and_abstract.search`），值内逗号替换空格；日期 → `from_publication_date` / `to_publication_date`；行间 OR/ANDNOT 与分类无对应语法，按 AND 合并或忽略；sort → `relevance_score:desc`（需有 search 参数激活，无词退 `publication_date:desc`）/ `publication_date:desc`，updatedDesc 不支持并退回相关度；`select` 拉取映射字段、`ids` 与 `locations`（`ids.pmid` 输出 PMID，location 链接中的 arXiv ID 输出 arxiv_id）；分页 cursor=* / `meta.next_cursor`（续页需免费 API Key，`api_key` 参数）。
- Crossref：条件行按字段映射 `query.author`（au）/ `query.container-title`（jr）/ `query.bibliographic`（其余与主框词），同字段多行空格合并（各 query.* 参数间恒 AND，行间算符降级）；ti / abs / co 退化为题录检索；日期 → `from-pub-date` / `until-pub-date` 过滤器；sort → 默认 score / `published`（updatedDesc 不支持，不发送 sort，按相关度返回）；`select` 字段瘦身；分页 cursor=* / `next-cursor`；mailto 礼貌池。
- Scopus：字段化查询（all/co → `TITLE-ABS-KEY()`、ti → `TITLE()`、au → `AUTH-NAME()`、abs → `ABS()`、jr → `SRCE()`），行间算符 AND/OR/ANDNOT 原生支持（ANDNOT → `AND NOT`）；日期 → `PUBYEAR` 区间（Scopus 粒度为年：起端 `> 上一年`、止端 `< 下一年+1` 闭区间）；分类忽略；sort → `relevancy` / `-pubdate`（updatedDesc 不支持，退回 relevancy）；分页 start=Number(cursor)（Scopus 无令牌游标）。
- PubMed：字段标签（ti → `[ti]`、au → `[au]`、abs → `[tiab]`（标题+摘要，近似）、jr → `[ta]`、all/co 无标签（co 为全字段近似）），行间算符 AND/OR/ANDNOT 原生支持（ANDNOT → `NOT`）；日期 → `[dp]` 区间词（`YYYY/MM/DD:YYYY/MM/DD[dp]`，空缺端补极值；esearch 不允许空 term，纯日期检索 term 即日期区间）；分类忽略；sort → `relevance` / `pub_date`（updatedDesc 不支持，退回 relevance）；分页 retstart=Number(cursor)。efetch 附带解析卷/期/页码（Volume / Issue / MedlinePgn）与 PMID。
- 各源共同：`SearchItem` 映射保持 title / authors / year·month·day / venue / abstract / doi / arxiv_id / cited_by / comment / url / volume / issue / pages / pmid / updated_at；出处缺失字段置 null。

## 高级搜索 UI（全源）

- 入口：搜索框旁「高级」按钮（全源恒显示），有筛选生效时带激活标记。
- 面板：搜索框下方内联折叠面板；展开 = 主框隐藏（词条由面板条件行接管，已输入词自动迁入首行），收起 = 主框恢复、条件留存；条件在提交时生效，不自动重搜。
- 条件行 = 字段下拉 + 关键词输入 + 删除（可增删，无条件行后可再添加），次行起带 AND/OR/ANDNOT 连接词下拉；分类 = 按学科大类分组 + 搜索过滤的多选弹层（仅 arXiv 单源模式显示，其余源无对应语法隐藏该控件）；日期 = 起/止单框遮罩（`YYYY/MM/DD`）+ react-day-picker 日历弹层；排序 = 下拉（相关度默认）。
- 面板底部按当前来源列出已生效维度中会被忽略或近似执行的条件（字段、连接词、分类、日期精度、排序），文案由能力表生成；「全部」模式同时列出所有启用源的差异。
- 历史条目 = `{word, filters}` 快照，点击完整还原筛选重搜（面板展开时词迁入条件首行）；纯筛选无词的条目显示筛选摘要（条件行段以原生算符连接）；LRU 上限 20。
- 筛选状态会话内存常驻（切视图/切源往返不丢，重启清空），不落 localStorage；结果缓存统一在主进程（见查询契约「结果缓存」），renderer 每次搜索动作都发 search_papers；排序改动随提交生效。

## 聚合规则

- 「全部」模式 = 并发各启用源检索，聚合层按身份键建簇：强键（归一化 DOI / arXiv ID / PMID）直接合并，一个条目命中多个簇时统一归并并保留全部字段；标题为弱键，仅在强标识无冲突且第一作者或年份可确认一致时合并，同名但作者/年份冲突的记录保持独立。
- 字段补全：主记录（注册表顺序中最早出现的来源）非空值优先，空值由其他来源补齐；出处 / 卷 / 期 / 页码取书目完整度最高的记录；arXiv ID 与 arXiv comment 保留 arXiv 来源值。条目保留主来源标记、来源集合与各来源引用数（引用口径不合并），徽标展示主来源并用 +N 标注其他来源。
- 排序：relevance 用 RRF（k=60，来源等权）融合各来源名次，平局按最佳来源名次 → 注册表来源顺序 → 来源内名次；submittedDesc 按条目实际出版日期跨源归并（缺日期置后）；updatedDesc 仅保留提供真实更新日期的来源（当前仅 arXiv），其他来源不参与本次检索并在结果区与能力提示中标明。
- 分页追加后基于已加载条目的来源名次重算融合排序；加载更多只保留已加载结果，单个来源失败不影响其余来源展示。
- 高级筛选在聚合模式下同样生效：条件行/日期/排序由各启用源按能力表消费；纯筛选检索只派发给至少消费一项筛选的来源，无来源可消费时明确提示而非发送空查询。

## 本地文库全文检索

- 「本地文库」标签页由 `src/renderer/features/search/local/` 提供；索引与查询运行在独立检索 worker（UtilityProcess，`search/local/worker.ts`，懒创建常驻），持有 `local.sqlite` 读写连接并只读直连 `server.sqlite`（全库 WAL，多连接并发读安全）。主进程域（`search/local/client.ts`）是 RPC 门面：命令契约不变，进度经 `library-search-index-progress` 转播，论文完整行由主进程回填。
- 查询按空白拆分词项，各词项可命中同一论文的不同题录、附件或提取数据。结果按论文分组，先按总纠错代价排序，代价相同再按题名、期刊、标签、作者等来源权重排序。
- FTS5 trigram 索引与附件版本状态保存在 `local.sqlite`。索引刷新按脏标记分流：全库变更或首次建索引走全量扫描（含已删条目清理与拼写词表重建），单篇变更只重建该论文的元数据与附件；PDF 提取逐页记录断点（`library_search_files.indexed_pages`），文件未变且上次中断时从断页续传，不再整册重来。置脏统一走主进程 `markLibraryDirty(paperIds?)` 端口并立即后台重扫（worker 未启动时仅登记，由下次检索/刷新的首扫覆盖）：题录/注释/分组成员等写路径逐篇登记，`server-changed` 事件置全库、`attachments-changed` 按载荷论文登记；提取产物落库（图表/公式/参考文献/大纲）与同步下载落库后同样置脏。
- 连续两次扫描失败后停止自动触发（检索与刷新只读既有索引并展示失败态），「重试索引」与 Rail 失败行的手动刷新强制重扫；worker 崩溃重启后自动全量首扫兜底。存储迁移复制前停止 worker，此后按需重启。
- 可检索论文题录、期刊、标签、分组、附件文件名、批注、大纲、图表题注、公式、参考文献，以及 PDF 文本层和 TXT、Markdown、LaTeX、CSV、Excalidraw 文字。索引过程广播 `library-search-index-progress`，搜索期间可读取已完成内容，索引推进中检索页按进度收敛重查（每 ≥50 条或 ≥2 秒一次）。
- FTS5 trigram 处理三字符及以上子串；一至二字符采用精确字面匹配（worker 进程内执行，不阻塞主进程窗口）。拼写候选为纯 TypeScript 词频词表实现：全量扫描完成后从全部索引文字按词频提取（上限 12 万词，持久化于 `local.sqlite` 并加载进 worker 内存）；检索词按长度分档给编辑预算（不足 5 字母不候选，5-8 字母至多 1 次编辑，9 字母以上至多 2 次），候选按编辑距离与词频排序取至多三个。原词与候选词同时检索，实际依赖候选的论文标记为模糊匹配。词表未就绪时继续精确检索。PDF 命中携带附件与页码，阅读器支持打开并定位到页。检索页输入停顿 300 毫秒即自动查询。
- 索引为可重建的设备数据，不进入同步。图像扫描件无 OCR；Office 与 EPUB 文件不解析容器正文。
- IPC：`searchLibrary(query, cursor, limit)` 与 `refreshLibrarySearch()`；命令分别为 `search_library`、`search_library_refresh`。
