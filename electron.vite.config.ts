import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import { type Plugin } from 'vite'
import { DEFAULT_THEME_SCHEME, schemeCssVars } from './src/shared/lib/themeSchemes'

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url))

// 默认配色方案的静态 CSS 令牌：Tailwind @theme 与首帧兜底共用同一份生成值。
function themeDefaultPlugin(): Plugin {
  const outFile = r('./src/renderer/themes/shared/theme-default.generated.css')
  const generate = (): void => {
    const light = schemeCssVars(DEFAULT_THEME_SCHEME, null, 'light')
    const dark = schemeCssVars(DEFAULT_THEME_SCHEME, null, 'dark')
    const content = [
      `/* 由 electron.vite.config.ts 生成：默认方案 ${DEFAULT_THEME_SCHEME} 的方案令牌，勿手改。 */`,
      '@theme {',
      ...Object.entries(light).map(([name, value]) => `  ${name}: ${value};`),
      '}',
      '',
      ':root[data-theme="dark"] {',
      ...Object.entries(dark).map(([name, value]) => `  ${name}: ${value};`),
      '}',
      '',
    ].join('\n')
    try {
      if (readFileSync(outFile, 'utf8') === content)
        return
    }
    catch {
      /* 首次生成：文件不存在 */
    }
    writeFileSync(outFile, content)
  }
  return {
    name: 'pb-theme-default',
    buildStart: generate,
    configureServer: generate,
  }
}

const MONACO_EMPTY_ID = '\0pb-monaco-empty'
const MONACO_PRUNE_PATTERNS = [
  /languages\/features\/(?:css|html|json|typescript)\/register\.js$/,
  /languages\/definitions\/(?!markdown\/)[^/]+\/register\.js$/,
  /external\/monaco-lsp-client\/out\/index\.js$/,
]

// @aloth/olcli 顶层通过相对路径读取 package.json 拼 User-Agent，内联进主进程后相对路径失效，构建期替换为版本常量。
function olcliVersionPlugin(): Plugin {
  const pkg = JSON.parse(readFileSync(r('./node_modules/@aloth/olcli/package.json'), 'utf8')) as { version: string }
  const target = /node_modules\/@aloth\/olcli\/dist\/client\.js$/
  const pattern = /const __dirname = dirname\(fileURLToPath\(import\.meta\.url\)\);\r?\nconst pkg = JSON\.parse\(readFileSync\(join\(__dirname, '\.\.', 'package\.json'\), 'utf-8'\)\);\r?\nconst USER_AGENT = `olcli\/\$\{pkg\.version\}`;/
  return {
    name: 'pb-olcli-version',
    transform(code, id) {
      if (!target.test(id.replace(/\\/g, '/')))
        return null
      const next = code.replace(pattern, `const USER_AGENT = ${JSON.stringify(`olcli/${pkg.version}`)};`)
      if (next === code)
        throw new Error('olcliVersionPlugin: 未匹配到 @aloth/olcli 版本读取语句')
      return { code: next, map: null }
    },
  }
}

// 裁剪 Monaco 未使用的重型语言 worker（ts/css/html/json）、其余语言定义与 LSP 客户端，保留全部核心编辑控件与 markdown 定义。
function monacoPrunePlugin(): Plugin {
  return {
    name: 'pb-monaco-prune',
    enforce: 'pre',
    resolveId(source, importer) {
      if (!importer)
        return null
      if (!importer.replace(/\\/g, '/').includes('/monaco-editor/esm/'))
        return null
      const normalizedSource = source.replace(/\\/g, '/')
      if (MONACO_PRUNE_PATTERNS.some(pattern => pattern.test(normalizedSource)))
        return MONACO_EMPTY_ID
      return null
    },
    load(id) {
      if (id === MONACO_EMPTY_ID)
        return 'export {}\n'
      return null
    },
  }
}

export default defineConfig({
  main: {
    // 仅外置 package.json dependencies（原生模块/磁盘 WASM/独立子进程脚本），其余纯 JS 依赖随主进程产物内联并树摇。
    plugins: [
      externalizeDepsPlugin(),
      olcliVersionPlugin(),
    ],
    resolve: {
      alias: {
        '@main': r('./src/main'),
        '@shared': r('./src/shared'),
      },
    },
    build: {
      outDir: 'out/main',
      commonjsOptions: {
        // 兼容在 ESM 入口中混用 require() 的第三方包（如 @larksuiteoapi/node-sdk/es/index.js 的 protobufjs/minimal）。
        transformMixedEsModules: true,
      },
      rollupOptions: {
        input: {
          index: r('./src/main/app/main.ts'),
          markdownWorker: r('./src/main/domains/papers/markdownWorker.ts'),
          textWorker: r('./src/main/domains/extract/textWorker.ts'),
          cropWorker: r('./src/main/domains/extract/cropWorker.ts'),
          canvasWorker: r('./src/main/domains/canvas/canvasWorker.ts'),
          synctexWorker: r('./src/main/domains/latex/synctex.ts'),
          extractWorker: r('./src/main/domains/extract/pipeline/worker.ts'),
          detectWorker: r('./src/main/domains/extract/pipeline/detectWorker.ts'),
          annotatedPdfWorker: r('./src/main/domains/extract/pipeline/annotatedPdfWorker.ts'),
          backfillWorker: r('./src/main/domains/translate/pipeline/backfillWorker.ts'),
          overleafWorker: r('./src/main/domains/latex/overleafWorker.ts'),
          libraryWorker: r('./src/main/domains/search/local/worker.ts'),
          zoteroScanWorker: r('./src/main/domains/zotero/scanWorker.ts'),
          agentMcpServer: r('./src/main/domains/agent/mcpServer.ts'),
        },
      },
    },
  },
  preload: {
    plugins: [
      externalizeDepsPlugin(),
    ],
    resolve: {
      alias: {
        '@main': r('./src/main'),
        '@shared': r('./src/shared'),
      },
    },
    build: {
      outDir: 'out/preload',
      rollupOptions: {
        input: {
          index: r('./src/preload/index.ts'),
        },
      },
    },
  },
  renderer: {
    root: r('./src/renderer'),
    base: './',
    plugins: [
      react(),
      themeDefaultPlugin(),
      monacoPrunePlugin(),
      tailwindcss(),
    ],
    resolve: {
      alias: {
        '@renderer': r('./src/renderer'),
        '@shared': r('./src/shared'),
      },
    },
    build: {
      outDir: 'out/renderer',
      emptyOutDir: true,
      rollupOptions: {
        output: {
          // 只归并显式匹配的包，避免共享依赖将编辑器或图谱反向带进入口。
          onlyExplicitManualChunks: true,
          manualChunks(id) {
            // 从聊天渲染组件划分 Markdown 管线，避免拆开 Streamdown 和它的插件产生循环依赖。
            if (/\/features\/agent\/components\/ai\/(?:response|chain-of-thought|streamdownShared)\.tsx?$/.test(id))
              return 'markdown'
            const pkg = id.split('/node_modules/').at(-1)
            if (!pkg || pkg === id || id.startsWith('\0'))
              return
            if (/^(?:sigma|graphology|d3-force)\//.test(pkg))
              return 'graph'
            if (/^(?:@tiptap|prosemirror-[^/]+)\//.test(pkg))
              return 'tiptap'
            // 保留 Mermaid 按图型动态加载的子模块。
            if (pkg.startsWith('@streamdown/mermaid/') || pkg === 'mermaid/dist/mermaid.core.mjs')
              return 'mermaid-core'
          },
        },
        input: {
          index: r('./src/renderer/index.html'),
          tabs: r('./src/renderer/tabs.html'),
          reader: r('./src/renderer/reader.html'),
          agent: r('./src/renderer/agent.html'),
          ghost: r('./src/renderer/ghost.html'),
          feishuEditor: r('./src/renderer/feishu-editor.html'),
        },
      },
    },
  },
})
