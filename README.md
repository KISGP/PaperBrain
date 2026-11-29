<p align="center">
  <img src="src/renderer/public/assets/logo.png" width="96" height="96" alt="PaperBrain">
</p>

<h1 align="center">PaperBrain</h1>

<p align="center">
  本地优先的论文阅读与科研知识工作台<br>
  检索、阅读、批注、翻译、提取与 AI 协作围绕同一份本地文库展开
</p>

## 功能总览

- **检索与入库** —— arXiv、OpenAlex、PubMed、Scopus（需 Elsevier Key）、Crossref 五源检索与跨源聚合；DOI/网页题录补全、本地 PDF 导入、Zotero 文库迁移。
- **阅读** —— 浏览器式多标签与左右分屏；单栏、双栏、横向三种视图；页面虚拟化、缩放与适应宽度。
- **批注** —— 高亮、下划线与画笔批注，支持评论与侧栏按页汇总。
- **翻译** —— 划词翻译与 PDF 翻译；支持页码范围、术语复用与译文缓存，译文另存为新 PDF。
- **提取与导出** —— 本地版面检测提取图表、公式、大纲与参考文献；公式按需识别为 LaTeX；PDF 转 Markdown 并自动补齐缺项。
- **全文检索** —— 覆盖题录、批注、图表/公式/参考文献、PDF 文本层与文本附件，命中可定位到页码。
- **Agent** —— 阅读窗论文 Agent 与独立聊天窗，经 ACP 接入兼容引擎；可读取页面、批注与提取结果，并新增批注或补写笔记。
- **订阅与收藏** —— RSS 订阅、未读管理与摘要翻译；词句收藏。
- **知识网络** —— 论文与标签的力导向/环形图谱，支持悬停高亮、拖拽、缩放与聚焦；图谱重算功能延后。
- **本地数据** —— SQLite 本地文库，存储位置可迁移；支持 WebDAV、S3 与 Cloudflare R2 自备存储同步。

## 运行

```bash
npm install
npm run dev       # 开发
npm run build     # 产物 out/{main,preload,renderer}
npm run typecheck # 双 tsconfig 类型检查
```

架构遵循 electron-vite 三段式（`src/main` / `src/preload` / `src/renderer`，跨进程契约在 `src/shared`），开发约定见 [AGENTS.md](./AGENTS.md)。首次启动创建或打开文库；数据默认位于 `%APPDATA%/PaperBrain/storage`（SQLite、附件、字体与缓存），可在设置页迁移存储位置。
