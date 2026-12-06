// LaTeX 域命令：工作区文件、Tectonic 安装与编译预览。
// 工作区创建/复制/移动/导入后的附件清单刷新与提取补行在 app/workflows。
import type { Cmd } from '../../app/backend'
import {
  copyLatexWorkspaceEntry,
  createLatexProject,
  importLatexWorkspaceEntries,
  notifyLatexWorkspaceMoved,
} from '../../app/workflows/latexAttachments'
import * as attachments from '../attachments'
import * as latex from './service'

/**
 * @description 判断业务命令返回值是否为错误结果。
 * @param result 命令返回值。
 * @returns 携带 error 键时为 true。
 */
function hasCommandError(result: unknown): boolean {
  return typeof result === 'object' && result !== null && 'error' in result
}

export const commands: Record<string, Cmd> = {
  latex_pick_directory: async (d) => {
    const result = await d.dialog.showPickDir()
    return { canceled: result.canceled, path: result.filePaths[0] ?? '' }
  },
  latex_engine_status: d => latex.getEngineStatus(d.core),
  latex_engine_install: d => latex.installEngine(d.core, d.emit),
  latex_engine_cancel: () => latex.cancelEngineInstall(),
  latex_project_create: (d, a) => createLatexProject(d, String(a.paperId ?? '')),
  latex_workspace_files: (d, a) =>
    latex.listWorkspaceFiles(d.core, String(a.paperId ?? ''), String(a.workspaceRoot ?? '')),
  latex_workspace_reveal: (d, a) =>
    latex.revealWorkspaceEntry(
      d.core,
      String(a.paperId ?? ''),
      String(a.workspaceRoot ?? ''),
      String(a.entryPath ?? ''),
    ),
  latex_workspace_create: async (d, a) => {
    const paperId = String(a.paperId ?? '')
    if (a.kind !== 'file' && a.kind !== 'directory')
      throw new Error('新建类型无效')
    const result = await latex.createWorkspaceEntry(
      d.core,
      paperId,
      String(a.workspaceRoot ?? ''),
      String(a.targetDirectory ?? ''),
      String(a.name ?? ''),
      a.kind === 'directory',
    )
    d.emit('attachments-changed', { paperId })
    return result
  },
  latex_workspace_rename: async (d, a) => {
    const paperId = String(a.paperId ?? '')
    const workspaceRoot = String(a.workspaceRoot ?? '')
    const info = latex.getWorkspaceEntryInfo(d.core, paperId, workspaceRoot, String(a.entryPath ?? ''))
    const newName = String(a.newName ?? '')
    const result = info.directory
      ? attachments.renameAttachmentFolder(d.attachmentDeps, paperId, info.fileName, newName, workspaceRoot)
      : attachments.getAttachmentByItem(d.core.handle, paperId, info.fileName)
        ? attachments.renameAttachment(d.core, paperId, info.fileName, newName)
        : await latex.renameUnregisteredWorkspaceFile(
            d.core,
            paperId,
            workspaceRoot,
            info.path,
            newName,
          )
    if (hasCommandError(result))
      return result
    d.emit('attachments-changed', { paperId })
    const parentPath = info.path.includes('/')
      ? info.path.slice(0, info.path.lastIndexOf('/'))
      : ''
    const warning = typeof result === 'object' && result !== null && 'warning' in result
      ? String(result.warning)
      : undefined
    return {
      path: parentPath
        ? `${parentPath}/${newName}`
        : newName,
      ...(warning
        ? { warning }
        : {}),
    }
  },
  latex_workspace_copy: (d, a) =>
    copyLatexWorkspaceEntry(
      d,
      String(a.paperId ?? ''),
      String(a.workspaceRoot ?? ''),
      String(a.sourcePath ?? ''),
      String(a.targetDirectory ?? ''),
    ),
  latex_workspace_move: async (d, a) => {
    const paperId = String(a.paperId ?? '')
    const workspaceRoot = String(a.workspaceRoot ?? '')
    const sourcePath = String(a.sourcePath ?? '')
    const targetDirectory = String(a.targetDirectory ?? '')
    const info = latex.getWorkspaceEntryInfo(d.core, paperId, workspaceRoot, sourcePath)
    const targetFolderName = workspaceRoot
      ? targetDirectory
        ? `${workspaceRoot}/${targetDirectory}`
        : workspaceRoot
      : targetDirectory
    if (targetDirectory) {
      const targetInfo = latex.getWorkspaceEntryInfo(d.core, paperId, workspaceRoot, targetDirectory)
      if (!targetInfo.directory)
        throw new Error('目标不是文件夹')
    }
    let result: unknown
    if (info.directory) {
      result = attachments.moveAttachmentFolder(
        d.attachmentDeps,
        paperId,
        info.fileName,
        targetFolderName,
        workspaceRoot,
      )
    }
    else {
      result = attachments.getAttachmentByItem(d.core.handle, paperId, info.fileName)
        ? attachments.moveAttachment(d.attachmentDeps, paperId, info.fileName, targetFolderName, workspaceRoot)
        : await latex.moveUnregisteredWorkspaceFile(
            d.core,
            paperId,
            workspaceRoot,
            info.path,
            targetDirectory,
          )
    }
    if (hasCommandError(result))
      return result
    notifyLatexWorkspaceMoved(d, paperId)
    const fullPath = typeof result === 'object' && result !== null && 'name' in result
      ? String(result.name)
      : typeof result === 'object' && result !== null && 'path' in result
        ? String(result.path)
        : ''
    const path = workspaceRoot && fullPath.startsWith(`${workspaceRoot}/`)
      ? fullPath.slice(workspaceRoot.length + 1)
      : fullPath
    const warning = typeof result === 'object' && result !== null && 'warning' in result
      ? String(result.warning)
      : undefined
    return {
      path,
      ...(warning
        ? { warning }
        : {}),
    }
  },
  latex_workspace_import: async (d, a) => {
    const paperId = String(a.paperId ?? '')
    if (
      a.resolution !== undefined
      && a.resolution !== 'overwrite'
      && a.resolution !== 'skip'
    ) {
      throw new Error('导入冲突处理方式无效')
    }
    // IPC 边界收敛:entries 来自渲染层不可信输入,运行时过滤掉非对象项
    const entries = (Array.isArray(a.entries)
      ? a.entries
      : [])
      .filter((entry): entry is Parameters<typeof importLatexWorkspaceEntries>[4][number] => !!entry && typeof entry === 'object')
    const result = await importLatexWorkspaceEntries(
      d,
      paperId,
      String(a.workspaceRoot ?? ''),
      String(a.targetDirectory ?? ''),
      entries,
      a.resolution,
    )
    return result
  },
  latex_workspace_delete: async (d, a) => {
    const paperId = String(a.paperId ?? '')
    const workspaceRoot = String(a.workspaceRoot ?? '')
    const info = latex.getWorkspaceEntryInfo(d.core, paperId, workspaceRoot, String(a.entryPath ?? ''))
    if (info.directory)
      return attachments.deleteAttachmentFolder(d.attachmentDeps, paperId, info.fileName, true, workspaceRoot)
    const attachment = attachments.getAttachmentByItem(d.core.handle, paperId, info.fileName)
    if (attachment) {
      const result = await attachments.deleteAttachment(d.attachmentDeps, paperId, info.fileName, true)
      if (attachment.isMain && !hasCommandError(result))
        d.emit('attachments-changed', { paperId })
      return result
    }
    await latex.deleteUnregisteredWorkspaceFile(d.core, paperId, workspaceRoot, info.path)
    d.emit('attachments-changed', { paperId })
    return { ok: true }
  },
  latex_source_read: (d, a) =>
    latex.readSource(d.core, String(a.paperId ?? ''), String(a.workspaceRoot ?? ''), String(a.fileName ?? '')),
  latex_workspace_asset_read: (d, a) =>
    latex.readWorkspaceAsset(
      d.core,
      String(a.paperId ?? ''),
      String(a.workspaceRoot ?? ''),
      String(a.fileName ?? ''),
    ),
  latex_source_save: (d, a) =>
    latex.saveSource(
      d.core,
      String(a.paperId ?? ''),
      String(a.workspaceRoot ?? ''),
      String(a.fileName ?? ''),
      String(a.content ?? ''),
    ),
  latex_compile: (d, a) =>
    latex.compile(
      d.core,
      String(a.paperId ?? ''),
      String(a.workspaceRoot ?? ''),
      String(a.entryFile ?? ''),
      a.skipImages === true,
      d.emit,
    ),
  latex_compile_cancel: (_d, a) => latex.cancelCompile(String(a.paperId ?? ''), String(a.workspaceRoot ?? '')),
  latex_preview_read: (d, a) =>
    latex.readPreview(
      d.core,
      String(a.paperId ?? ''),
      String(a.workspaceRoot ?? ''),
      String(a.entryFile ?? ''),
    ),
  latex_preview_synctex_edit: (d, a) =>
    latex.synctexEdit(
      d.core,
      String(a.paperId ?? ''),
      String(a.workspaceRoot ?? ''),
      String(a.entryFile ?? ''),
      Number(a.pageNumber ?? 0),
      Number(a.x ?? Number.NaN),
      Number(a.y ?? Number.NaN),
    ),
  latex_preview_save: async (d, a) => {
    const paperId = String(a.paperId ?? '')
    const result = await latex.savePreviewToAttachment(
      d.core,
      paperId,
      String(a.workspaceRoot ?? ''),
      String(a.entryFile ?? ''),
    )
    d.emit('attachments-changed', { paperId })
    return result
  },
}
