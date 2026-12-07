<p align="center">
  <img src="docs/assets/readme/logo.png" width="96" height="96" alt="PaperBrain">
</p>

<h1 align="center">PaperBrain</h1>

<p align="center">
  A local-first, AI-native workspace for paper reading and research<br>
  Search, read, annotate, translate, extract, and collaborate with AI — all around one local library<br>
  <a href="./README.zh-CN.md">简体中文</a> · <a href="https://github.com/KISGP/PaperBrain/releases">Releases</a>
</p>

<p align="center">
  <a href="https://github.com/KISGP/PaperBrain/releases"><img src="https://img.shields.io/github/v/release/KISGP/PaperBrain?style=flat-square" alt="Latest release"></a>
  <a href="https://github.com/KISGP/PaperBrain/releases"><img src="https://img.shields.io/badge/Windows-x64-0078D4?style=flat-square&logo=windows&logoColor=white" alt="Windows x64"></a>
</p>

## Screenshots

<p align="center"><strong>Library</strong><br><img src="docs/assets/readme/screenshot-library.png" width="960" alt="PaperBrain library view"></p>

<p align="center"><strong>PDF reader</strong><br><img src="docs/assets/readme/screenshot-reader.png" width="960" alt="PaperBrain PDF reader"></p>

## Features

- **Search & ingest** — Aggregate search across arXiv, OpenAlex, PubMed, Scopus (requires an Elsevier key), and Crossref; DOI/web metadata lookup, local PDF import, and Zotero library migration.
- **Reading** — Browser-style multi-tab reading with side-by-side split view; single-column, double-column, and horizontal layouts; page virtualization, zoom, and fit-to-width.
- **Annotation** — Highlights, underlines, and pen strokes with comments and a page-wise sidebar summary.
- **Translation** — Selection translation and full PDF translation with page ranges, terminology reuse, and translation caching; translated output is saved as a new PDF.
- **Extraction & export** — On-device layout detection extracts figures, formulas, outlines, and references; formulas are recognized as LaTeX on demand; PDF to Markdown with missing pieces filled in.
- **Full-text search** — Spans metadata, annotations, figures/formulas/references, PDF text layers, and text attachments, with hits located down to the page.
- **Agent** — A paper agent in the reading window plus a standalone chat window, connecting to ACP-compatible engines; it reads pages, annotations, and extraction results, and can add annotations or write notes.
- **Feeds & collections** — RSS subscriptions with unread management and abstract translation; a word & phrase collection.
- **Knowledge network** — Force-directed and circular graphs over papers and tags with hover highlighting, dragging, zooming, and focus; graph recomputation is deferred.
- **Local data** — SQLite-backed local library with relocatable storage; sync via your own WebDAV, S3, or Cloudflare R2 storage.

## Download & Install

Grab the latest Windows x64 installer from [**Releases**](https://github.com/KISGP/PaperBrain/releases).

The first launch creates or opens your library; data lives by default in `%APPDATA%/PaperBrain/storage` (SQLite, attachments, fonts, and caches) and can be relocated from the settings page.

## Getting Started

1. **Ingest** — Search the five sources, paste a DOI to fetch metadata, import local PDFs, or migrate from a Zotero library.
2. **Read** — Double-click a paper to open the reading window; multi-tab and split views, switch layouts freely.
3. **Annotate** — Highlight, underline, and draw; select text to translate on the spot.
4. **Collaborate** — Summon the paper agent in the reading window: read figures, summarize, search the full text, write annotations and notes.

## Development

```bash
npm install
npm run dev       # dev server
npm run build     # outputs to out/{main,preload,renderer}
npm run typecheck # dual tsconfig type check
```

The architecture follows the electron-vite three-tier layout (`src/main` / `src/preload` / `src/renderer`, cross-process contracts in `src/shared`). Development conventions live in [AGENTS.md](./AGENTS.md); design and contract docs in [docs/](./docs/).
