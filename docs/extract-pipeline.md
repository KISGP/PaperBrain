# 后台提取管线（任务表 + pdfium 工作进程）

> 返回 [development-guide.md](./development-guide.md)（技术栈 / 目录树 / 渲染层约定）。

图表提取、摘要检测、翻译版面检测与手动大纲提取共用一条管线：**`extract_tasks` 表即队列**，全应用无轮询定时器（无空闲扫描、无 gate 重查、无 powerMonitor）。

版面检测 PP-DocLayoutV3 与公式识别 FormulaNet 在「设置 → 检测与提取」分别下载。默认模型目录在首次点击下载时探测，下载成功后保存为本机设置，也可选择自己的目录。派发只认领模型就绪的任务，执行中的任务持有派发时的模型路径。未安装版面模型时，PDF 导入跳过可选摘要识别，入库提取与补扫在该模型就绪后执行。

## 数据流

```
入库成功（add_paper / download_pdf / attach_file 返回后）
  └─ figures.onAttachmentsChanged：以（paperId, attachmentId, kind=figures, priority=0）插任务行
  └─ extractor.notify()：引擎立即认领派发（有任务即拉起工作进程，无任务零动作）

Add 页摘要 = insertTask(kind=pageLayout, priority=50) + extractor.waitForAbstract(rowId)（同路径进行中则静默回 {abstract:null}）
翻译触发 = insertTask(kind=translateDetect, priority=50) + extractor.waitForPages(rowId)（所选页码范围随任务参数持久化）
阅读窗提取大纲 = insertTask(kind=outline, priority=50) + extractor.waitForPages(rowId)（全篇收集 paragraph_title 块并保存到 attachment_outlines）
图表与公式导出 = extractor.waitForExtraction(rowId)，同一行可供多个请求等待
提取引擎按任务行登记等待者，抢占和迁移暂停时保留，终态或退出时统一释放。
手动提取 = 活跃行 priority 改 50（运行中则抢占回流重跑）

引擎 dispatch：pending 行按 priority DESC, seq ASC, created_at ASC → 原子认领（state=running）
  → 槽位（UtilityProcess）postMessage 下发 {type:"run",taskId,kind,...载荷}
工作进程：pdfium wasm 光栅（整页 scale1 → 推理；区域 8× 负偏移窗口裁剪）+ FPDFText 行框
  + onnxruntime-node 推理 + grouping 纯函数分组 + node:zlib PNG 落盘（原图 + 160px 缩略图）；翻译检测与大纲提取逐页回传文本块
结算：图表与参考文献记录在主进程暂存，PNG 保存在临时目录
  → 按任务产物提交记录和目录 → 写入任务终态 → 广播 figures-* 事件并兑现等待结果
```

图和表的正式目录一起提交，任一目录替换或落库失败时回滚本次提交。遇到目录无法恢复时保留备份，后续导出会请求重提。只补提参考文献时保留图表目录和记录。Markdown 导出会在发现图表产物缺失时请求重提，并在写入附件前检查所引用的图片。

## 优先级与抢占

- 优先级：自动补扫 0；**手动图表/公式提取、摘要检测、翻译检测与大纲提取同为 50（同等重要，先后覆盖）**。
- 抢占：槽全忙且存在等待任务时，**更晚到达的等待任务**可抢占**优先级 ≤ 自己、启动较早的**运行中任务（同级可互抢；方向守卫 `waiter.seq > victim.startedSeq`，单调到达序号判先后、绝不解析时间戳，防止被抢任务回队后反抢形成乒乓）→ victim 行回 pending（createdAt 保持原值重排）→ 等待行 `claimById` 优先派发；任务不丢。
- 取消（删除附件或论文、重新提取、撤销翻译）：排队行置 cancelled，运行中终止工作进程并释放槽位。翻译按检测任务行 id 撤销。抢占走协作取消路径，超时强制终止进程，再将任务行放回队列。
- 抢占统计：次数 + 被抢任务已运行时长合计（会话级），`extract_stats` 命令查询 + `extract-stats` 事件实时推，设置页展示。

## 进程池与恢复

- 槽位 = UtilityProcess，懒 fork，上限 = 设置项 `extractConcurrency`（1–4，config_save 即时生效）；`onnxInferenceDevice` 选择 ONNX 模型使用 CPU 或本机 GPU，`onnxGpuDeviceId` 选择 DirectML 适配器；GPU 会话关闭内存模式并使用顺序执行，会话初始化失败时记警告并回退 CPU；设备切换后空闲工作进程立即回收，运行任务完成后回收旧设备进程。
- 版面检测独立进程池（`detectPool.ts` → `pipeline/detectWorker.ts`）：只跑 PP-DocLayoutV3 整页推理，并发由 `detectConcurrency`（1–4）控制。文档按需读盘。同页请求共用推理，各自等待结果。排队按活跃等待者中的最高优先级调度，成功后为仍在等待的附件写入页面缓存。最后一个等待者取消时移除排队请求，或终止运行中的推理并释放槽位。仍有等待者时，页级超时销毁槽进程后重试或失败。
- 检测标注 PDF 导出全局串行。独立工作进程逐页请求检测框并以矢量图层写入源页，PDFium 按需读盘并增量写入暂存文件。主进程发布成品后登记附件。
- GPU 池全部槽位空闲后立即关闭工作进程以释放显存；CPU 池全部槽位空闲持续 10 分钟后关闭工作进程。下次任务会冷启动并加载模型。
- 启动时，`extractor.recoverQueue()` 在后端装配期间把中断的 running 行恢复为 pending。主进程发布后端后，`figures.repair` 为缺任务行的 PDF 附件补 done 或 pending，随后提取引擎开始派发。运行中工作进程异常退出时，该行按 failed 结算。
- 去重：任务行插入前按同键（figures、formulas、translateDetect 与 outline 按论文+附件、pageLayout 按 PDF 路径）查活跃行（pending/running），单进程内事务性保证，不依赖数据库唯一约束。

## 文件

- `src/main/domains/extract/repos/extractTasks.ts`：任务表全部读写（insert/findActive/peek/claim/claimById/settle/cancel/requeue/setPriority/修复查询/级联删除）
- `src/main/domains/extract/service.ts`：引擎（dispatch/抢占/进程池/统计/超时/退出清算）
- `src/main/domains/extract/figures.ts`：业务层（入库钩子、载荷目录、重跑清理、事件落库、启动修复、手动优先级、pbimg 路径解析）
- `src/main/domains/extract/formulas.ts`：公式任务业务层（按 PDF 附件提取展示与行内 LaTeX）
- `src/main/domains/extract/outline.ts` 与 `repos/attachmentOutlines.ts`：按附件检测与保存生成大纲
- `src/main/domains/extract/pipeline/worker.ts`：工作进程入口（pdfium + onnxruntime-node + 图表/公式检测与识别）
- `src/main/domains/extract/pipeline/detectWorker.ts` 与 `detectPool.ts`：版面检测专用进程与调度池（整页 PP-DocLayoutV3 推理）
- `src/main/domains/extract/pipeline/grouping.ts`：按栏带和阅读序聚合图表，结合 PDF 文本层补齐题注编号和文字边界，整页对上下两侧的主标题做一对一配对。归属不明时保留图表，题注留空；子图标签计入裁剪几何。
- `src/main/domains/extract/pipeline/png.ts`：零依赖 PNG 编码（node:zlib）
