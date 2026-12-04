import type { Cmd, Deps, Json } from './backend'
import { dirname, isAbsolute, join, resolve } from 'node:path'
// IPC 命令入口：窗口/系统命令就地处理，业务命令合并各域 commands 直调。
import { app, dialog, shell } from 'electron'
import log from 'electron-log/main'
import { existsSync, mkdirSync } from 'fs-extra'
import { commands as agentCommands } from '../domains/agent/commands'
import { commands as attachmentsCommands } from '../domains/attachments/commands'
import { commands as canvasCommands } from '../domains/canvas/commands'
import { commands as feishuCommands } from '../domains/cloudDocs/feishu/commands'
import { commands as googleDocsCommands } from '../domains/cloudDocs/googleDocs/commands'
import { commands as tencentDocsCommands } from '../domains/cloudDocs/tencentDocs/commands'
import { commands as downloadCommands } from '../domains/download/commands'
import { commands as extractCommands } from '../domains/extract/commands'
import { commands as fontsCommands } from '../domains/fonts/commands'
import { commands as latexCommands } from '../domains/latex/commands'
import * as latexService from '../domains/latex/service'
import { commands as papersCommands } from '../domains/papers/commands'
import * as papersRepo from '../domains/papers/repos/papers'
import { commands as readerCommands } from '../domains/reader/commands'
import { commands as rssCommands } from '../domains/rss/commands'
import { commands as searchLocalCommands } from '../domains/search-local/commands'
import { commands as searchNetCommands } from '../domains/search-net/commands'
import { commands as settingsCommands } from '../domains/settings/commands'
import { commands as storageCommands } from '../domains/storage/commands'
import { migrationLocked } from '../domains/storage/service'
import { commands as syncCommands } from '../domains/sync/commands'
import { commands as translateCommands } from '../domains/translate/commands'
import { commands as updaterCommands } from '../domains/updater/commands'
import { commands as wordbookCommands } from '../domains/wordbook/commands'
import { commands as zoteroCommands } from '../domains/zotero/commands'
import * as readerTabs from '../tabs'
import * as chatWindow from '../windows/chatWindow'
import { closePreview, openPreview, resizePreview } from '../windows/preview'
import {
  inspectWelcomeDirectory,
  inspectWelcomeStorage,
  resolveWelcomeDirectory,
} from './welcome'

/**
 * @description 业务命令总表：cmd → 域 handler。
 */
const domainHandlers: Record<string, Cmd> = {
  ...papersCommands,
  ...downloadCommands,
  ...attachmentsCommands,
  ...canvasCommands,
  ...readerCommands,
  ...extractCommands,
  ...feishuCommands,
  ...googleDocsCommands,
  ...tencentDocsCommands,
  ...translateCommands,
  ...agentCommands,
  ...searchLocalCommands,
  ...searchNetCommands,
  ...fontsCommands,
  ...settingsCommands,
  ...storageCommands,
  ...wordbookCommands,
  ...rssCommands,
  ...zoteroCommands,
  ...syncCommands,
  ...latexCommands,
  ...updaterCommands,
}

/**
 * @description 存储迁移写锁期间仍放行的命令：状态查询与取消（迁移自身已在执行，不允许重入）。
 */
const MIGRATION_ALLOWED = new Set(['storage_get', 'storage_migrate_cancel'])

/**
 * @description 全命令路由：窗口/系统命令主进程就地处理；业务命令查域 handler 表。
 * @param getDeps 后端依赖访问器（应用 ready 前为 null）。
 * @remarks 主进程将错误转换为 `invokeError` 响应，主动取消授权时保留错误码。存储迁移写锁生效期间，除放行清单外的命令一律拒绝。`open_preview` 等待网页导航完成。
 */
export async function invokeRoute(
  getDeps: () => Deps | null,
  cmd: string,
  a: Json,
): Promise<unknown> {
  if (migrationLocked() && !MIGRATION_ALLOWED.has(cmd)) {
    throw new Error('存储位置迁移中，暂时无法执行该操作')
  }
  switch (cmd) {
    case 'welcome_get':
      return inspectWelcomeStorage()
    case 'welcome_inspect_dir':
      return inspectWelcomeDirectory(String(a.path ?? ''))
    case 'welcome_pick_dir': {
      const result = await dialog.showOpenDialog({
        title: '选择 PaperBrain 存储目录',
        properties: ['openDirectory'],
      })
      return { canceled: result.canceled, path: result.filePaths[0] ?? '' }
    }
    case 'welcome_use_dir':
      return resolveWelcomeDirectory(
        String(a.path ?? ''),
        a.createConfirmed === true,
      )
    case 'welcome_reveal': {
      const path = String(a.path ?? '')
      if (!isAbsolute(path))
        throw new Error('位置必须是绝对路径')
      const target = resolve(path)
      if (existsSync(target)) {
        shell.showItemInFolder(target)
      }
      else {
        const error = await shell.openPath(dirname(target))
        if (error)
          throw new Error(error)
      }
      return null
    }
    case 'open_external': {
      const url = String(a.url ?? '')
      if (!/^https?:\/\//i.test(url))
        throw new Error('only http(s) urls are allowed')
      // 调用方已收到成功返回，rejection 只能在此记录（无注册处理程序/系统拒绝时发生）
      void shell.openExternal(url).catch((e) => {
        log.scope('ipc').warn(`openExternal 失败: ${url}: ${e instanceof Error
          ? e.message
          : String(e)}`)
      })
      return null
    }
    case 'open_logs': {
      const dir = join(app.getPath('userData'), 'logs')
      mkdirSync(dir, { recursive: true })
      const err = await shell.openPath(dir)
      if (err)
        throw new Error(err)
      return null
    }
    case 'open_reader': {
      const pid = a.paperId
        ? String(a.paperId)
        : ''
      const fname = a.fileName
        ? String(a.fileName)
        : ''
      const requestedPage = Number(a.page)
      const page = Number.isInteger(requestedPage) && requestedPage > 0
        ? requestedPage
        : undefined
      if (!pid || !fname)
        throw new Error('paperId 与 fileName 必填')
      if (/\.tex$/i.test(fname)) {
        const deps = getDeps()
        if (!deps)
          throw new Error('后端未初始化')
        const workspace = latexService.resolveOpenedWorkspace(deps.core, pid, fname)
        readerTabs.openLatexTab(pid, workspace.workspaceRoot, workspace.entryFile)
        return null
      }
      // 笔记/画布标签标题用文件名去扩展名（同论文多附件互异）；PDF 仍优先论文标题
      if (/\.(?:md|markdown|excalidraw)$/i.test(fname)) {
        readerTabs.openTab(pid, fname, fname.replace(/\.(?:md|markdown|excalidraw)$/i, ''))
        return null
      }
      const deps = getDeps()
      const paper = deps
        ? (papersRepo.getPaper(deps.core.handle, pid))
        : null
      const title
        = (typeof paper?.title === 'string' && paper.title) || fname.replace(/\.pdf$/i, '')
      readerTabs.openTab(pid, fname, title, page)
      return null
    }
    case 'open_preview':
      await openPreview(
        String(a.url ?? ''),
        Number(a.x ?? 0),
        Number(a.y ?? 0),
        Number(a.w ?? 0),
        Number(a.h ?? 0),
      )
      return null
    case 'resize_preview':
      resizePreview(Number(a.x ?? 0), Number(a.y ?? 0), Number(a.w ?? 0), Number(a.h ?? 0))
      return null
    case 'close_preview':
      closePreview()
      return null
    case 'agent_chat_undock': {
      const docKey = String(a.docKey ?? '')
      if (!docKey)
        throw new Error('docKey 必填')
      chatWindow.undock(docKey, String(a.title ?? ''), a.snapshot ?? null)
      return null
    }
    case 'agent_chat_dock': {
      const docKey = String(a.docKey ?? '')
      if (!docKey)
        throw new Error('docKey 必填')
      chatWindow.requestDock(docKey)
      return null
    }
    case 'agent_chat_return': {
      const docKey = String(a.docKey ?? '')
      if (!docKey)
        throw new Error('docKey 必填')
      chatWindow.completeDock(docKey, a.snapshot ?? null)
      return null
    }
    case 'agent_chat_state':
      return {
        undocked: chatWindow.isUndocked(String(a.docKey ?? '')),
      }
    case 'chat_attach_route':
      return {
        routed: chatWindow.deliverAttach(String(a.docKey ?? ''), a.op ?? null),
      }
    case 'agent_chat_snapshot_get': {
      const docKey = String(a.docKey ?? '')
      if (!docKey)
        throw new Error('docKey 必填')
      return chatWindow.peekSnapshot(docKey)
    }
    default: {
      const h = domainHandlers[cmd]
      if (!h)
        throw new Error(`未知命令: ${cmd}`)
      const d = getDeps()
      if (!d)
        throw new Error('后端未初始化')
      return await h(d, a)
    }
  }
}
