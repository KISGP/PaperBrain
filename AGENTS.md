# AGENTS.md

调用 request_user_input 时禁止传入 autoResolutionMs；所有选择题/确认题必须无限期等待用户明确答复，禁止超时自动选择推荐项、跳过或代答。


## 项目定位

PaperBrain：论文知识图谱桌面应用。论文为节点，UMAP+Leiden 排布成 2D/3D 科研网络（图谱重算功能延后，内核计划重写）。

- 形态：Electron 桌面应用（纯 Node/TS，无自研原生模块），双窗口（main 主窗 + reader 常驻隐藏阅读窗），无边框自绘窗控。
- 布局遵循 electron-vite 官方三段式：`src/main` / `src/preload` / `src/renderer`，跨进程契约在 `src/shared`。

## 技术栈（精简）

| 层 | 选型 |
| --- | --- |
| 桌面 / 构建 | Electron + electron-vite（三段式） |
| 前端 | React 19 + TypeScript（strict）；Tailwind CSS v4（`@theme` 令牌）；Zustand + TanStack Query |
| 后端 / 存储 | Node/TS；better-sqlite3@13（同步 API） |
| PDF | pdf.js，每标签一个文档 Worker（Comlink RPC） |
| 后台处理 | 隐藏渲染窗 + PP-DocLayout-M（onnxruntime-web）图表提取 |

完整选型（图标 / 图片预览 / 日志 / 数据目录等）见 `docs/development-guide.md`。

## 目录结构（顶层骨架）

```
src/
├── main/      # 主进程：app 装配与 IPC 入口 / windows 窗口体系 / tabs 阅读窗壳 / infra(db+core) / domains 业务域
├── preload/   # contextBridge 暴露 window.api
├── shared/    # 跨进程契约（api.d.ts + 领域类型 types.ts + arxiv/ 域知识）
└── renderer/  # 渲染层（完整 Vite 项目；根级 lib/store/styles 跨域共享，域内四层，公共层 ui=单控件 widget=组合件）
resources/models/  # 运行时资产 + ML 权重
.tmp/              # 临时脚本（用完即删）
out/               # electron-vite 产物（可随时删）
```

完整目录树见 `docs/development-guide.md`。

## 关键约束

**IPC 四处同步**：新增/改名一条命令，需同步四处——`src/main/app/ipc.ts` 命令总表（handler 实现在所属域的 `commands.ts`）、`src/preload/index.ts` 方法表、`src/shared/api.d.ts` 类型、renderer 调用方。完整 IPC 契约与事件表见 `docs/ipc-contract.md`。

## 构建与验证

```bash
npm run dev         # 开发
npm run build       # 产物 out/{main,preload,renderer}
npm run typecheck   # 双 tsconfig（提交前必过）
npm run lint        # ESLint，antfu 预设 + 类型感知档（提交前必过）
npm run db:check    # schema 迁移链路自检（发包前确认 v1 基线或登记新迁移后必跑）
```

格式化由 ESLint stylistic 接管（无分号、单引号），跑 `npm run lint:fix` 自动修复；项目不使用 prettier。

## 文档索引

| 文档 | 内容 |
| --- | --- |
| `docs/development-guide.md` | 技术栈全表、完整目录树、渲染层约定与分册索引 |
| `docs/ipc-contract.md` | IPC 契约（四处同步）、通道与错误契约、事件表 |
| `docs/search-architecture.md` | 搜索源架构（能力表 / 查询契约 / 各源映射 / 聚合规则） |
| `docs/extract-pipeline.md` | 后台提取管线（任务表 / 抢占 / 进程池与恢复） |
| `docs/window-architecture.md` | 双窗口与浏览器式阅读窗 |
| `docs/known-boundaries.md` | 已知边界（数据层 / 图谱 / 图表·公式·导出 / schema / 存储迁移） |
| `docs/style-guide.md` | 样式设计风格指南：配色、动效、字号、`@theme` 令牌 |
| `docs/schema.md` | 应用数据字段设计（ER 图，数据模型唯一真相） |
| `docs/storage-model.md` | 存储模型：云端域/设备域判据与清单、三库形态、同步契约（首版行为）与升级预留 |
| `docs/comment-rules.md` | 注释内容判定标准：九条核心规则（依据 SO 博客《Best practices for writing code comments》）+ 简洁密度 + 清理速查表 |
| `docs/repo-audit.md` | 全仓审查内容清单（审什么）：架构错位三类 / 鲁棒性七类 / 门禁类 / 重点排序 / 豁免形态 / 产出格式 |

## 开发规则（硬约束）

1. **临时脚本一律放 `.tmp/`**，用完即删。禁止把脚本散落在项目其他位置。
2. **不要升级 package.json 里的依赖版本号**。数据库结构版本按发包批次、分库递增。平时改表用独立的开发库验证。首次启用版本管理的包以最终结构确定三库 `v1.ts`。后续发包前将每个有结构变化的库的改动合并为一个迁移文件，并在 `index.ts` 登记。纯应用更新沿用各库的当前版本。已随包发布的版本文件保持冻结，禁止删库重建。详见 [数据库版本与发包](docs/development-guide.md#数据库版本与发包)。
3. **不要做哈希验证、基线验证、冒烟测试之类的自证动作**。验证以 `npm run typecheck` 和实际运行为准。确认 v1 基线或登记新迁移后，发包前必须运行 `npm run db:check` 作为迁移链路门禁。
4. 注释只写技术事实，不写工具/演进史叙述（"xx 直译""对齐 xxx""迁移自 xx"一律不写）。
5. **不要自动启动/重启 dev**——应用的启停由用户控制；修完代码交付说明即可，用户自己跑 `npm run dev` 验收。
6. **用户机器是用户领地，环境操作必须先征得同意**。写代码、typecheck、build 等仓库内动作可自主执行；但凡触及用户环境的动作——npm 全局安装、在依赖里捆绑/下载二进制（装机前必须先查依赖树的 optionalDependencies 平台大件）、spawn 系统子进程（PowerShell / where / taskkill / reg 等系统命令）、写入用户目录——必须先列出意图（做什么、为什么、有什么副作用）等用户点头，项目内 `npm install` 也不例外。设计文档或讨论里出现过某个系统级执行细节，不等于用户批准了它；实现阶段引入计划之外的环境接触同样要先问。「社区都这么做」「官方推荐」不构成执行授权。


## 工程规约

### 代码风格

- 导入一律走别名：`@main/` = `src/main/`、`@shared/` = `src/shared/`、`@renderer/` = `src/renderer/`，禁 `..` 相对路径；跨域消费只经主进程域 index 门面（`@main/domains/<域>`，域外深引内部模块由 ESLint `paperbrain/imports-boundary` 警告提示，手动修）；`import *` 仅限第三方命名空间惯用法，项目内一律具名导入。细节见 `docs/development-guide.md`「主进程域依赖」。
- 新增代码默认 TypeScript，类型清晰可追踪；命名、模块拆分、目录组织优先对齐现有代码。
- 文件级注释只有文件头一个位置与一种格式：首行 `/** @description … */` 块，且仅在承载不直观的跨域契约、约束或坑时才写（纯职责复述不写）；import 块内禁止任何注释（eslint-disable 指令豁免）。ESLint `paperbrain/file-comment` 强制；import 之间不留空行（`paperbrain/no-import-blank-lines` warn 提示，手动修）。
- 注释只解释不直观的约束、边界或原因，不重复代码表面含义；只描述现行行为与不变量，不用「既有」「原」「旧的」等历史参照措辞。
- 函数 JSDoc 一律为标签式多行块，无附加标签时保持三行块；标签顺序固定：`@description` → `@param` → `@returns` → `@remarks`。覆盖分层：`src/main` / `src/preload` / `src/shared` 所有函数必写；`src/renderer` 仅 `export` 声明的函数（含 hooks、域门面）必写，模块内私有按需。React 组件豁免；接口或工厂函数层已有文档的对象字面量方法与函数体内局部闭包不重复写。
- `@description` 必填且准确；参数语义、约束、副作用不直观时补 `@param`，返回语义不直观时补 `@returns`，有边界条件、异常行为、跨进程约束或使用前提时补 `@remarks`，标签内容与签名一致。修改导出函数签名或行为时同步更新 JSDoc，禁止注释与实现漂移。
- 注释正文简洁克制：一句话能说清的收成一句；标签只补签名之外的真实信息，不复述签名与类型；铺垫、套话与次要细节删。
- 注释正文只用中文与全角标点，每个标签段以「。」结尾；标签名、代码标识符、协议名与产品名保留原文。
- 纯数据字段：`src/shared/**` 用单行无标签 JSDoc `/** 描述。 */`（悬浮提示可见）；`src/main`、`src/renderer` 内部用单行 `//`。其余一切声明（类型别名、接口、枚举、导出常量）用标签式多行 JSDoc；构造函数参数写在构造函数的 JSDoc 上。
- 注释内容的完整判定标准（复述代码、简洁密度、制造困惑、历史叙述、非惯用代码、外部来源等）见 `docs/comment-rules.md`。

### 质量与变更

- 先理解现有实现再决定改动点，禁止未读上下文直接改文件；扫描工具或子代理产出的审查发现，写入结论或实施前必须亲自读相关代码复核。
- 改动形成最小闭环，只解决当前任务，禁止顺手做无关重构；不重命名、不搬迁、不批量整理无关代码。
- 优先复用现有分层、模块与 `src/main/infra` 原语；无明确收益不引入新抽象，禁止为将来预留扩展点、禁止无附加逻辑的纯转发包装。
- 同一份数据在相邻链路上只校验一次：跨进程入口与磁盘路径构造各保留一道边界校验，中间层信任上游；类型能表达的约束用类型表达。
- 值域清单与配套界面选项保持单一事实源：值域在 L0 时选项清单同处，禁止消费域或 renderer 平行自建。
- 禁止无理由 `any`、`@ts-ignore`、大范围 `eslint-disable`；无法避免时缩小作用范围并说明原因。
- 禁止吞错：`catch` 至少执行记录日志、转换错误、向上抛出之一。
- 跨进程或跨包契约改动必须同步共享类型、桥接接口与调用方；现有 IPC 契约视为稳定接口，除非调用链两端同时更新。
- chat runtime、memory、world 检索的改动必须同时检查失败路径、日志记录与资源释放。
- 仓库外持久化的用户数据在读取侧按不可信输入处理：入口校验、损坏降级、降级记日志。
- 状态管理、异步流程、IPC 返回值必须考虑空状态、加载中、失败回退与重复触发。
- 不手工修改 `out`、构建产物或无任务需求的锁文件。
- 允许例外，但例外范围必须最小化，并在结果说明中写明原因、影响与后续风险。

### 工作流与验证

按序执行：读相关代码与边界，确认包与层级，改层契约前先读 `docs/` 对应文档 → 定最小方案 → 实施并保持跨文件契约一致 → 验证主路径与失败路径 → 汇报变更、影响范围、验证结果与剩余风险。

- 全仓/域级审查按 `docs/repo-audit.md` 的内容清单执行（架构错位三类 + 鲁棒性七类 + 门禁类），发现按 Must/Should/Optional 分级并附证据与归属判据；豁免形态清单里的形态不报。
- 批量文本替换必须把脚本落盘执行（临时 Node 脚本，用后删除），禁止 shell 内联多行正则；执行后检索残留特征并运行 typecheck。

### 提交规范

- 标题格式为 `<type>: <summary>`。类型用小写，摘要用简短英文，以动词原形开头，直接说明主要改动，末尾省略句号。
- 默认只写标题。需要交代原因、兼容影响或回滚注意事项时，空一行补充英文正文。
- 按提交的主要目的选一个类型。随功能或修复一起更新的文档和测试，沿用主改动的类型。

| 类型 | 用途 |
| --- | --- |
| `feat` | 新增或扩展用户可用的能力 |
| `fix` | 修复错误行为或回归 |
| `docs` | 仅修改文档或仓库规范 |
| `refactor` | 调整代码结构，保持对外行为 |
| `perf` | 改善运行性能 |
| `test` | 仅新增或调整测试 |
| `build` | 调整构建、打包或依赖配置 |
| `ci` | 调整 CI 工作流 |
| `chore` | 其他仓库维护，例如更新发布版本号 |

示例：

- `feat: add plain text fallback in the LaTeX editor`
- `fix: show port binding errors and limit retries`
- `docs: define commit message guidelines`

### 会话纪律

生成最终产物及其包装（标题、文件名、正文、注释、标签、commit、PR、交付说明）时，只描述最终采用的状态，假设读者没看过本次会话。

- 会话里的否决、中间尝试与措辞纠正只当控制信息，不成为最终产物的命名或叙述中心。
- 「不要提 X」不是写「无 X」；标题、文件名、开篇和标签从正向目标重新生成，不逐词修改被否文案。
- 保留真实的基线变化、已执行的外部操作，以及必要的技术名称、诊断、测试和快照。
- 与任务无关的改动不写进本次 commit、PR 或交付说明。
- 写完后通读全部用户可见内容及其包装；内容变化后重新检查，不另加「已清理」或「无残留」类声明。

