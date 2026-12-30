# 存储模型

> 返回 [development-guide.md](./development-guide.md)（技术栈 / 目录树 / 渲染层约定）。表结构详见 [schema.md](./schema.md)。

本文记录 PaperBrain 当前的数据归属、数据库布局和自备存储同步行为。自备存储同步目标为 WebDAV、S3 和 Cloudflare R2；每台设备当前配置一个目标。同步使用文件对象和清单传输文库数据，不上传整个 SQLite 数据库文件。

## 数据归属

### 跨设备文库数据（server.sqlite）

同步域读取 `serverTables` 中的全部表记录：

| 分组 | 表 |
| --- | --- |
| 文库核心 | items、papers、venues、annotations、annotation_card_layouts、tags、item_tags、groups、item_groups、reading_trace（含最后阅读时间）、reading_daily、attachments |
| 出处标签与等级 | venue_tags、venue_easyscholar、venue_easyscholar_metrics、venue_easyscholar_failures |
| 提取结果 | figures、formulas、formula_regions、paper_refs、attachment_outlines |
| RSS | feeds、feed_items |
| 词书 | wordbook |
| 偏好 | settings 中 key=account 的设置行 |

`settings` 的 `account` 行表示随文库数据保存的偏好集合，包括 EasyScholar 指标选择；`local.sqlite` 中 key=app 的设置行属于设备设置。同步只包含 `server.sqlite` 中的行，不会同步设备设置。

阅读窗口在前台获得焦点时，主进程每秒统计已加载的可见条目。PDF、Markdown 笔记、LaTeX 工作区、白板和画布都计入所属条目。分屏展示两个不同条目时各计一秒，同一条目的多个附件只计一秒。静置时继续计时，窗口失焦或最小化时暂停。文库详情栏和外部应用不计时。

每台设备按本地日期累加自己的 `reading_daily` 行，双向同步后按条目汇总不同设备的秒数。重复同步同一行不会重复计时。每日记录随条目保留，列表显示全部累计时长和包含今天在内的最近 30 天曲线。PDF 的 `reading_trace` 只为阅读进度提供证据，其他附件的计时不会改变 PDF 进度。

文件资产由文库登记记录定位：

| 路径 | 内容 |
| --- | --- |
| attachments/\<itemId\>/ | 文库登记的附件，如 PDF、笔记、画布、译文 PDF、Markdown 导出、版面 PDF、图片和视频 |
| attachments/\<itemId\>/.figure/\<attachmentId\>/ | 图表提取图片和缩略图 |
| attachments/\<itemId\>/.table/\<attachmentId\>/ | 表格提取图片和缩略图 |

附件记录及图表、表格提取记录参与行同步；它们引用的文件内容按独立文件资产同步。

### 设备数据（local.sqlite）

| 表或设置项 | 内容 |
| --- | --- |
| translation_cache | 块级翻译缓存 |
| paper_glossary | 论文术语表 |
| search_cache | 检索结果页缓存 |
| extract_tasks | 本机提取任务队列，包含本机路径 |
| layout_page_cache | 版面检测页缓存 |
| latex_overleaf_bindings | LaTeX 工作区与 Overleaf 项目的绑定、逐文件同步基线和最近同步时间 |
| latex_overleaf_runs、latex_overleaf_sync_files | Overleaf 同步日志：各工作区最近的同步运行与逐文件明细 |
| settings，key=app | 设备偏好，如界面字体、字号与动效模式、ONNX 推理设备与 GPU 适配器选择，以及 API Key、代理、引擎路径和并发项 |
| settings，reading.deviceId | 首次记录阅读时长时生成的随机标识。设备设置留在本机，统计行携带该标识以区分来源。 |
| settings，googleDocs.clientId、googleDocs.clientSecret、googleDocs.connection | Google Docs 的 OAuth 客户端标识、加密的客户端密钥和加密的账号连接 |
| settings，tencentDocs.token | 通过 Electron safeStorage 加密保存的腾讯文档个人 Token |
| settings，easyScholar.secretKey | 通过 Electron safeStorage 加密保存的 EasyScholar 密钥 |
| settings，feishu.connection | 通过 Electron safeStorage 加密保存的飞书账号连接与令牌 |
| settings，feishu.registered-application | 通过 Electron safeStorage 加密保存的飞书扫码绑定应用凭证 |
| settings，latex_overleaf_account | 通过 Electron safeStorage 加密保存的 Overleaf 会话 Cookie 与账号邮箱 |
| settings，sync-target | 当前自备存储目标及加密后的连接凭据 |
| settings，sync-enabled | 本机自备存储同步启用状态 |
| settings，sync-mode | 本机自备存储同步方向：双向、只推送或只拉取 |
| settings，sync-schedule | 自动同步间隔、下次同步时间和最近结果 |
| settings，sync-baseline:* | 各同步目标的本地共同基准 |
| settings，sync-conflicts:* | 各同步目标待处理的冲突 |
| settings，sync-conflict-resolution | 正在提交的本机裁决计划及完成状态 |
| settings，sync-intentionally-missing-attachments | 内容裁决为缺失、仍保留登记行的附件标识 |
| settings，sync-history | 跨目标共用的最近 50 次同步摘要及逐项变更名称 |

目标凭据使用 Electron `safeStorage` 加密后存于设备设置。同步启用状态、同步方向、共同基准、待处理冲突和最近 50 次同步历史也保存在本机，不上传到远端。关闭同步只暂停该设备的自动和手动同步，保留当前目标配置及凭据；重新开启后从当前时间重计自动同步间隔。历史记录包含目标类型与脱敏显示名、同步方向、结果、项目名称、传输数量和字节数；不保存连接凭据或记录内容。

### 其他本机数据

`chats.sqlite` 保存会话历史；用户字体、缓存、日志、存储位置配置及 `localStorage` 偏好也留在本机，不参与文库同步。瞬时下载文件和处理临时目录不属于同步数据。

应用内云文档会话的 Cookie 和站点数据属于设备数据，文库同步的范围见上文。

| 会话 | 存储 | 清理时机 |
| --- | --- | --- |
| 飞书编辑器 | 本机持久分区 `persist:feishu-editor`，供飞书编辑标签共用 | 退出飞书账号或清除应用绑定时，关闭飞书编辑标签并清除分区数据 |
| 腾讯文档网页编辑器 | 本机持久分区 `persist:tencent-docs-editor`，供腾讯文档编辑标签共用 | 断开腾讯文档 MCP 时，关闭腾讯文档编辑标签并清除分区数据 |

开发版曾在 Electron 默认分区打开飞书编辑页，可能在默认分区留下 Cookie 和站点数据；退出飞书账号时清理飞书编辑器的独立分区，不会清除默认分区中的历史残留。

版面检测和公式识别模型存放在本机选择的模型目录，目录路径保存在设备设置中。默认位置为 Electron `userData` 下的 `models`。

## 数据库布局

| 数据库 | 内容 | 同步关系 |
| --- | --- | --- |
| server.sqlite | 上文列出的文库表和偏好行、本机裁决提交标记和检索队列 | 同步域读取和应用 `serverTables` 中的记录 |
| local.sqlite | 设备数据表、设备偏好、同步目标、启用状态、同步方向、计划、共同基准和冲突 | 不参与跨设备同步 |
| chats.sqlite | 会话历史 | 不参与跨设备同步 |

跨库规则：

- SQLite 不支持跨库外键。`extract_tasks`、`layout_page_cache`、`paper_glossary` 对 `server.sqlite` 的引用为软引用，由应用层校验和清理；`latex_overleaf_bindings`、`latex_overleaf_runs` 同为对论文的软引用，论文删除成功后由删除流程清理。
- `server.sqlite` 内部外键及 `ON DELETE` 级联保持有效。
- 存储目录迁移按目录复制三库；WAL 旁路文件仍按现有存储迁移规则处理。

## 自备存储同步

### 记录与文件

- 同步以 `serverTables` 的记录为单位。每轮读取本地记录、远端清单和该目标的本地共同基准，比较本机与远端的变化；不传输 SQLite 数据库文件。
- 记录内容以 SHA-256 摘要寻址，远端对象位于 `records/<hash>.json`。附件及提取文件按独立文件计算摘要，对象位于 `objects/<hash>`；清单记录各记录或文件资产对应的对象摘要。
- 远端 `manifest.json` 指向一份不可变历史清单；同步生成新清单后更新该指针。远端记录被删除时，清单保留 `deleted: true` 标记；当前实现没有清理远端删除标记的流程。
- 文件按附件及提取资产分别比较和传输，不把整个附件库压缩成单个备份。文件大小和修改时间与共同基准相同且路径未变时，可复用基准摘要；仅当远端清单中该资产未引用所选摘要时才上传文件内容。
- 每个目标有独立 `targetId` 和本地共同基准。更换目标后按新目标的首次接入状态比较本地文库与该目标，不复用其他目标的基准。
- 分页清单须携带文库结构版本 `schemaVersion`，由 `SERVER_SCHEMA_VERSION` 决定。远端高于本机时提示升级客户端，低于本机时暂停同步，可在设置页用本机文库覆盖升级远端。覆盖升级在发布前保存恢复计划，发布后在同一设备库事务中重置共同基准并清空冲突。若中途退出，应用在下一次同步时按远端指针和升级标识核实提交并补完本机状态。远端独有内容被本机状态替换，未被引用的内容对象仍保留。覆盖升级、冲突裁决和常规同步共用同步锁。
- 同步方向是设备本地设置，不写入远端清单；同一目标可由不同设备按各自选择的方向同步。

### 合并与冲突

- 双向模式使用本地、远端和共同基准进行三方合并。只改动不同字段时自动合并；双方对同一字段作出不同修改，或一侧删除而另一侧修改时，产生待裁决冲突。
- 手动批注排布以 PDF 附件和页码为键。每页两栏顺序作为一个字段裁决，批注正文和高亮几何由批注记录单独合并。
- 只推送模式只传播相对共同基准发生在本机的变化；同一记录或文件两侧都发生变化时，以本机变化覆盖远端对应内容。远端独有内容保留，不因本机缺少该项而删除。
- 只拉取模式只传播相对共同基准发生在远端的变化；同一记录或文件两侧都发生变化时，以远端变化覆盖本机对应内容。本机独有内容保留，不上传至远端。
- 文件内容以摘要按同一方向规则判断。双向模式的冲突包含共同基准、本地值和远端值，保存在本机设备设置中，由用户选择保留本地或远端值。
- 用户明确裁决的冲突优先于同步方向；裁决仅对选中的记录字段、记录或文件执行，可按选择进行反方向传输。
- 数据库记录在本地仍按数据库删除操作处理；远端清单中的删除标记用于传播删除。`updated_at` 不作为变更游标或冲突胜负依据。

### 执行与提交

一轮同步按以下步骤处理：读取两侧快照和共同基准、按本机方向计算记录及文件变化、应用本地记录变化、传输允许方向上的记录与文件对象、发布清单及指针，最后保存本地共同基准和待处理冲突。常规只拉取模式不发布远端变更；用户明确选择反方向裁决时，只发布所选冲突。只推送模式仅更新本机实际推送或删除的清单项。远端清单指针使用普通写入更新，不执行条件写入。

冲突裁决先保存恢复计划并暂存远端附件，再在同一文库事务中提交行变更和本机裁决标记。文件替换或删除时保留备份，基线和冲突清单在设备库中一起提交后再清理。启动时先恢复裁决，再扫描附件。提交前中断只清理暂存，提交后中断按裁决标记补完文件和设备状态。

### 自动与手动触发

- 自动同步间隔由用户设置，默认 360 分钟，范围为 1 至 10080 分钟。
- 应用启动时检查是否已有到期任务；运行期间每 30 秒检查一次到期时间。同步成功或失败后都从本轮执行时间重新计算下次时间。
- 设置页和标题栏按钮可手动触发同步；定时和手动同步均遵循本机同步方向。双向模式会比较并传递两侧变化；单向模式只传递选定来源侧相对共同基准的变化。两侧均无允许方向上的变化时，不传输记录或文件，也不发布新清单。
- 关闭同步后，不执行定时、启动补跑、手动同步或冲突裁决同步；重新开启后从开启时刻重新计时。
- 同一主进程中的定时、手动和冲突裁决同步串行执行。
