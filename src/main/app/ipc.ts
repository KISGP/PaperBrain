/**
 * @description IPC 命令入口：窗口/系统命令就地处理，业务命令合并各域 commands 直调。
 */

import { dirname, isAbsolute, join, resolve } from 'node:path'
import { type Cmd, type Deps, type Json } from '@main/app/backend'
import { getLinkIcon, getLinkPreview } from '@main/app/linkPreview'
import {
  inspectWelcomeDirectory,
  inspectWelcomeStorage,
  resolveWelcomeDirectory,
} from '@main/app/welcome'
import { commands as agentCommands } from '@main/domains/agent'
import { attachmentPathForDrag, commands as attachmentsCommands, getAttachmentByItem, mutationActive, reconcileAttachments } from '@main/domains/attachments'
import { commands as canvasCommands } from '@main/domains/canvas'
import { commands as feishuCommands } from '@main/domains/cloudDocs/feishu'
import { commands as googleDocsCommands } from '@main/domains/cloudDocs/googleDocs'
import { commands as tencentDocsCommands } from '@main/domains/cloudDocs/tencentDocs'
import { commands as downloadCommands } from '@main/domains/download'
import { commands as extractCommands } from '@main/domains/extract'
import { commands as fontsCommands } from '@main/domains/fonts'
import { commands as latexCommands, resolveOpenedWorkspace } from '@main/domains/latex'
import { getPaper, commands as papersCommands } from '@main/domains/papers'
import { commands as readerCommands } from '@main/domains/reader'
import { commands as rssCommands } from '@main/domains/rss'
import { commands as searchLocalCommands } from '@main/domains/search/local'
import { commands as searchNetCommands } from '@main/domains/search/net'
import { commands as settingsCommands } from '@main/domains/settings'
import { migrationLocked, commands as storageCommands } from '@main/domains/storage'
import { commands as syncCommands } from '@main/domains/sync'
import { commands as translateCommands } from '@main/domains/translate'
import { commands as updaterCommands } from '@main/domains/updater'
import { commands as wordbookCommands } from '@main/domains/wordbook'
import { commands as zoteroCommands } from '@main/domains/zotero'
import { documentOwner, registerDocument, releaseDocuments } from '@main/infra/documentFiles'
import { attachmentPath } from '@main/infra/paths'
import { focusDocumentOwner, openLatexTab, openTab, tabs } from '@main/tabs'
import { acceptDockPart, completeDock, deliverAttach, failDock, isUndocked, peekSnapshot, requestDock, undock } from '@main/windows/chatWindow'
import { showMainWindow } from '@main/windows/mainWindow'
import { closePreview, openPreview, resizePreview } from '@main/windows/preview'
import { type ChatPart, ChatParts } from '@shared/chatSnapshot'
import { isTextAttachment } from '@shared/lib/attachmentKinds'
import { isLatexSourceFile } from '@shared/lib/latexSources'
import { isPaperReferenceId } from '@shared/lib/paperReference'
import { app, dialog, nativeImage, shell, type WebContents } from 'electron'
import log from 'electron-log/main'
import { existsSync, mkdirSync } from 'fs-extra'

const chatUploads = new WeakMap<WebContents, ChatParts>()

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

const trackedEditors = new WeakSet<WebContents>()

/**
 * @description 全命令路由：窗口/系统命令主进程就地处理；业务命令查域 handler 表。
 * @param getDeps 后端依赖访问器（应用 ready 前为 null）。
 * @param cmd 命令名。
 * @param a IPC 参数包。
 * @param sender 发起 invoke 的渲染窗口。
 * @remarks 主进程将错误转换为 `invokeError` 响应，主动取消授权时保留错误码。存储迁移写锁生效期间，除放行清单外的命令一律拒绝。`open_preview` 等待网页导航完成。
 */
export async function invokeRoute(
  getDeps: () => Deps | null,
  cmd: string,
  a: Json,
  sender: WebContents,
): Promise<unknown> {
  if (migrationLocked() && !MIGRATION_ALLOWED.has(cmd)) {
    throw new Error('存储位置迁移中，暂时无法执行该操作')
  }
  if (cmd === 'document_state' || cmd === 'recover_document' || cmd === 'latex_source_save' || cmd === 'write_text') {
    const deps = getDeps()
    if (!deps)
      throw new Error('后端未初始化')
    const id = String((cmd === 'write_text'
      ? a.id
      : a.paperId) ?? '')
    const name = String((cmd === 'write_text'
      ? a.name
      : a.fileName) ?? '')
    const relativeName = cmd === 'latex_source_save' && a.workspaceRoot
      ? `${String(a.workspaceRoot)}/${name}`
      : name
    const path = attachmentPath(deps.core, id, relativeName)
    const releasing = cmd === 'document_state' && a.state === 'release'
    if (!releasing && mutationActive(deps.core, id))
      throw new Error('附件正在处理中，请稍后重试')
    if (cmd !== 'document_state' && !(cmd === 'recover_document' && a.copy)) {
      const moves = reconcileAttachments(deps.core, id, 'write')
      if (moves.some(move => move.from === relativeName || move.to === relativeName))
        throw new Error('文档已移动，请在新位置重试')
    }
    const owner = documentOwner(path)
    const attachmentId = getAttachmentByItem(deps.core.handle, id, relativeName)?.id
    if (!releasing && !(cmd === 'recover_document' && a.copy)) {
      for (const tab of tabs.values()) {
        if (tab.kind === 'paper' && tab.latexWorkspace === undefined && tab.view.webContents === sender
          && tab.attachmentId && tab.attachmentId !== attachmentId) {
          throw new Error('标签对应的附件已变化，请重新打开')
        }
      }
    }
    if (cmd === 'document_state') {
      const state = a.state
      if (state !== 'release' && state !== 'clean' && state !== 'dirty')
        throw new Error('无效的文档状态')
      if (!trackedEditors.has(sender)) {
        trackedEditors.add(sender)
        const senderId = sender.id
        const clear = () => releaseDocuments(senderId)
        sender.once('destroyed', clear)
        sender.on('render-process-gone', clear)
        sender.on('did-start-loading', clear)
      }
      if (owner && owner.id !== sender.id && state !== 'release')
        focusDocumentOwner(owner.id, name)
      return registerDocument(path, sender.id, state, attachmentId)
    }
    if (owner?.attachmentId && owner.attachmentId !== attachmentId && !(cmd === 'recover_document' && a.copy))
      throw new Error('附件身份已变化，请重新打开文件')
    if (cmd === 'recover_document' && owner?.id !== sender.id)
      throw new Error('未持有该文档的编辑权限')
    if (owner && owner.id !== sender.id)
      throw new Error('文件已在其他编辑器中打开')
  }
  switch (cmd) {
    case 'start_attachment_drag': {
      const deps = getDeps()
      if (!deps)
        throw new Error('后端未初始化')
      if (sender.isDestroyed())
        throw new Error('附件来源窗口已关闭')
      if (typeof a.paperId !== 'string' || !a.paperId || typeof a.fileName !== 'string' || !a.fileName)
        throw new TypeError('附件拖动来源无效')
      if (
        typeof a.previewDataUrl !== 'string'
        || a.previewDataUrl.length > 160_000
        || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(a.previewDataUrl)
      ) {
        throw new TypeError('附件拖动预览无效')
      }
      const icon = nativeImage.createFromDataURL(a.previewDataUrl)
      const size = icon.getSize()
      if (icon.isEmpty() || size.width > 512 || size.height > 512)
        throw new TypeError('附件拖动预览无效')
      sender.startDrag({
        file: attachmentPathForDrag(deps.core, a.paperId, a.fileName),
        icon,
      })
      return null
    }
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
    case 'link_preview':
      return getLinkPreview(a.url, a.cover === true)
    case 'link_icon':
      return getLinkIcon(a.url)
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
    case 'show_paper_in_library': {
      if (!isPaperReferenceId(a.paperId))
        throw new Error('论文标识无效')
      const deps = getDeps()
      if (!deps || !getPaper(deps.core.handle, a.paperId))
        throw new Error('论文不存在')
      const win = showMainWindow()
      win.webContents.send('event', {
        event: 'paper-library-reveal',
        payload: { paperId: a.paperId },
      })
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
      const current = getDeps()
      if (current)
        reconcileAttachments(current.core, pid)
      const attachmentId = current
        ? getAttachmentByItem(current.core.handle, pid, fname)?.id
        : undefined
      const owner = current && documentOwner(attachmentPath(current.core, pid, fname))
      const restoreSelection = a.restoreLatexSelection === true && isLatexSourceFile(fname)
      if (owner) {
        focusDocumentOwner(owner.id, fname, restoreSelection)
        return null
      }
      if (isLatexSourceFile(fname)) {
        const deps = getDeps()
        if (!deps)
          throw new Error('后端未初始化')
        const workspace = resolveOpenedWorkspace(deps.core, pid, fname)
        openLatexTab(pid, workspace.workspaceRoot, workspace.entryFile, restoreSelection)
        return null
      }
      if (isTextAttachment(fname)) {
        openTab(pid, fname, fname.slice(0, fname.lastIndexOf('.')), undefined, attachmentId)
        return null
      }
      const deps = getDeps()
      const paper = deps
        ? (getPaper(deps.core.handle, pid))
        : null
      const title
        = (typeof paper?.title === 'string' && paper.title) || fname.replace(/\.pdf$/i, '')
      openTab(pid, fname, title, page, attachmentId)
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
    case 'agent_chat_undock':
    case 'agent_chat_return': {
      const docKey = String(a.docKey ?? '')
      if (!docKey)
        throw new Error('docKey 必填')
      const id = String(a.id ?? '')
      if (cmd === 'agent_chat_return' && !acceptDockPart(docKey, id, sender))
        throw new Error('收回请求已失效')
      const uploads = chatUploads.get(sender) ?? new ChatParts()
      chatUploads.set(sender, uploads)
      const parts = uploads.accept(a.part as ChatPart)
      if (parts) {
        if (cmd === 'agent_chat_return')
          completeDock(docKey, parts, id)
        else undock(docKey, String(a.title ?? ''), parts)
      }
      return null
    }
    case 'agent_chat_dock': {
      const docKey = String(a.docKey ?? '')
      if (!docKey)
        throw new Error('docKey 必填')
      return requestDock(docKey)
    }
    case 'agent_chat_return_failed': {
      const docKey = String(a.docKey ?? '')
      const id = String(a.id ?? '')
      if (acceptDockPart(docKey, id, sender))
        failDock(docKey, id)
      return null
    }
    case 'agent_chat_state':
      return {
        undocked: isUndocked(String(a.docKey ?? '')),
      }
    case 'chat_attach_route':
      return {
        routed: deliverAttach(String(a.docKey ?? ''), a.op ?? null),
      }
    case 'agent_chat_snapshot_get': {
      const docKey = String(a.docKey ?? '')
      if (!docKey)
        throw new Error('docKey 必填')
      return peekSnapshot(docKey, Number(a.index))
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
