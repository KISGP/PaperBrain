import type { Plugin } from 'vite'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
// electron-vite 配置：官方三段式默认路径（src/main / src/preload / src/renderer）。
// 渲染层 alias：@ → src/renderer（渲染层直接调 window.api / @/lib/ipc）。
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import { DEFAULT_THEME_SCHEME, schemeCssVars } from './src/shared/lib/themeSchemes'

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url))

function disableStreamdownMermaidPlugin(): Plugin {
  return {
    name: 'disable-streamdown-mermaid',
    enforce: 'pre',
    resolveId(source, importer) {
      if (
        importer?.replaceAll('\\', '/').includes('/node_modules/streamdown/dist/')
        && source.startsWith('./mermaid-')
        && source.endsWith('.js')
      ) {
        return r('./src/renderer/lib/streamdownMermaidDisabled.ts')
      }
      return null
    },
  }
}

// 预置字体清单（目录即真相）：扫描 public/fonts 生成 manifest.json。
// 命名 <Family>[-_]<Weight>.<ext>，同前缀聚合家族；显示名 = 前缀 -/_ 转空格。
const WEIGHT_MAP: Record<string, string> = {
  thin: '100',
  extralight: '200',
  light: '300',
  regular: '400',
  normal: '400',
  medium: '500',
  semibold: '600',
  demibold: '600',
  bold: '700',
  extrabold: '800',
  black: '900',
  heavy: '900',
}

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

function fontManifestPlugin(): Plugin {
  const fontsDir = r('./src/renderer/public/fonts')
  const generate = () => {
    try {
      mkdirSync(fontsDir, { recursive: true })
      const families = new Map<string, { file: string, weight: string }[]>()
      for (const f of readdirSync(fontsDir)) {
        const m = /^(.+)\.(?:ttf|otf|ttc|woff2)$/i.exec(f)
        if (!m)
          continue
        const stem = m[1]
        const wm
          = /^(.+?)[-_](thin|extralight|light|regular|normal|medium|semibold|demibold|bold|extrabold|black|heavy)$/i.exec(
            stem,
          )
        const family = wm ? wm[1] : stem
        const weight = wm
          ? (WEIGHT_MAP[wm[2].toLowerCase()] ?? '400')
          : '400'
        const arr = families.get(family) ?? []
        arr.push({ file: f, weight })
        families.set(family, arr)
      }
      const fonts = [
        ...families.entries(),
      ]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([id, files]) => ({
          id,
          name: id.replace(/[_-]+/g, ' '),
          css: `pb-preset-${id}`,
          files,
        }))
      writeFileSync(`${fontsDir}/manifest.json`, JSON.stringify({ fonts }, null, 2))
      console.log(`[font-manifest] ${fonts.length} 个预置字体家族`)
    }
    catch (e) {
      console.warn('[font-manifest] 生成失败（预置字体将不可用）:', e)
    }
  }
  return {
    name: 'pb-font-manifest',
    buildStart() {
      generate()
    },
    configureServer() {
      generate()
    },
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
          libraryWorker: r('./src/main/domains/search-local/worker.ts'),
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
      fontManifestPlugin(),
      disableStreamdownMermaidPlugin(),
    ],
    resolve: {
      alias: {
        '@': r('./src/renderer'),
        '@shared': r('./src/shared'),
        '@excalidraw/mermaid-to-excalidraw': r('./src/renderer/lib/mermaidDisabled.ts'),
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
