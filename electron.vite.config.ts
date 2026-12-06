import type { Plugin } from 'vite'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
// electron-vite 配置：官方三段式默认路径（src/main / src/preload / src/renderer）。
// 渲染层 alias：@ → src/renderer（渲染层直接调 window.api / @/lib/ipc）。
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import { DEFAULT_THEME_SCHEME, schemeCssVars } from './src/shared/lib/themeSchemes'

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url))

// 默认配色方案的静态 CSS 令牌：Tailwind @theme 与首帧兜底共用同一份生成值。
function themeDefaultPlugin(): Plugin {
  const outFile = r('./src/renderer/styles/theme-default.generated.css')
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

export default defineConfig({
  main: {
    // ESM-only 依赖随主进程 CJS 产物内联，避免运行时 require(esm)。
    plugins: [
      externalizeDepsPlugin({
        exclude: [
          'lowdb',
          'steno',
          'chokidar',
          'readdirp',
          'files-sdk',
        ],
      }),
    ],
    resolve: {
      alias: {
        '@shared': r('./src/shared'),
      },
    },
    build: {
      outDir: 'out/main',
      rollupOptions: {
        // WebDAV peer 不可用时保留延迟加载，主进程仍可正常启动。
        external: ['files-sdk/webdav'],
        input: {
          index: r('./src/main/app/main.ts'),
          extractWorker: r('./src/main/domains/extract/pipeline/worker.ts'),
          detectWorker: r('./src/main/domains/extract/pipeline/detectWorker.ts'),
          annotatedPdfWorker: r('./src/main/domains/extract/pipeline/annotatedPdfWorker.ts'),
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
      tailwindcss(),
    ],
    resolve: {
      alias: {
        '@': r('./src/renderer'),
        '@shared': r('./src/shared'),
      },
    },
    build: {
      outDir: 'out/renderer',
      emptyOutDir: true,
      rollupOptions: {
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
