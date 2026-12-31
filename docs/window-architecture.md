# 双窗口与浏览器式阅读窗

> 返回 [development-guide.md](./development-guide.md)（技术栈 / 目录树 / 渲染层约定）。

- main（1400×900）为主窗；存储未就绪或后端启动失败时主窗带 `?boot=welcome` 参数加载引导页（渲染层根部进 Welcome 三步向导（选择 → 存储目录 → 外观），完成后就地切回主界面）；阅读窗 = 窗壳（BrowserWindow 加载 tabs.html，负责标签条、窗控、分屏分隔条和外部编辑器的加载指示）
  + 每篇 PDF/LaTeX 或飞书文档一个 WebContentsView（独立进程/主线程；论文加载 reader.html，飞书文档加载 feishu-editor.html）
  + 打包版首次打开飞书编辑器时，主进程在 `127.0.0.1` 的动态端口提供编辑器静态资源；文档组件签名绑定页面实际地址，应用退出时关闭监听
  + 腾讯文档标签使用独立的持久浏览器会话加载官网编辑页，无应用 preload
  + 玻璃主题为每个阅读窗增加一个透明的顶部 WebContentsView，复用 `tabs.html?overlay=1`。收到 `shell-ready` 后，内置文档延伸至窗口顶部，窗壳继续处理分屏缝与加载提示。经典主题与外部编辑器的文档视图保留顶部占位。
  + 新挂载的文档视图放在顶部视图下方。单页、分屏、跨窗拖拽和退出分屏共用 `src/shared/readerTabs.ts` 的 `TABBAR_H`。内置工作区通过 `--reader-tab-height` 避让固定控件，滚动内容可经过标签下方。顶部空白区保留窗口拖动，玻璃材质只覆盖控件。
- 通用设置「关闭后最小化到托盘」默认关闭；开启时主窗关闭后隐藏到托盘，托盘图标可恢复主窗或发起完整退出；关闭开关时关闭主窗会发起应用退出，退出仍会执行阅读标签确认与后台资源清理
- 标签注册表在 `src/main/tabs/`（registry/shell/drag 三模块，index 为门面）：tabId → {view, 窗壳, doc}；切换=换挂 view（不重载）；
  关闭=销毁 view；窗壳无标签时直接销毁，不留后台
- 拖出/拖入：窗内拖动=重排（松手提交顺序）；光标离开原窗边界才 detach——单标签窗=移动原窗，
  多标签窗=新建承载壳；松手落在其他壳标签条内则挂靠合并（webContents 跨窗迁移，页面不重载）
- 壳 → 主进程手势命令复用 emit 通道：`shell-ready`、`tab-focus/close/reorder/drag-start/drag-move/drag-end`（main 路由拦截）
- 页签动效用 gsap（重排走 Flip 插件）；换页/关活动页时 `capturePage` 截旧页，新页渲染层按 `switch-fade` 淡出快照层
- 预览抽屉 = WebContentsView 子视图（open_preview/resize_preview/close_preview）
