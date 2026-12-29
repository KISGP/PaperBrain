/**
 * @description LaTeX 域命令：工作区文件、Tectonic 安装与编译预览。
 * 工作区创建/复制/移动/导入后的附件清单刷新与提取补行在 app/workflows。
 */

import { type Cmd } from '@main/app/backend'
import {
  copyLatexWorkspaceEntry,
  createLatexProject,
  importLatexWorkspaceEntries,
  notifyLatexWorkspaceMoved,
} from '@main/app/workflows/latexAttachments'
import { deleteAttachment, deleteAttachmentFolder, moveAttachment, moveAttachmentFolder, renameAttachment, renameAttachmentFolder } from '@main/domains/attachments'
import { connectOverleafAccount, disconnectOverleafAccount, getOverleafAccountStatus } from '@main/domains/latex/overleafAuth'
import { recoverOverleafCopies } from '@main/domains/latex/overleafHistory'
import { type OverleafExecuteDecision, type OverleafSyncProgress } from '@shared/overleaf'
import { type LatexWorkspaceBatchOperation, type LatexWorkspaceBatchResult } from '@shared/types'
import { cancelCompile, compile, readPreview, savePreviewAs, savePreviewToAttachment, synctexEdit, synctexView } from './compiler'
import { cancelEngineInstall, getEngineStatus, installEngine } from './engine'
import { createOverleafProject, importOverleafProject, listOverleafProjects } from './overleafProjects'
import { discardOverleafPlan, executeOverleafSync, planOverleafSync, readOverleafPlanFile } from './overleafSync'
import { getOverleafBinding, listOverleafBindings, listOverleafSyncRuns, removeOverleafBinding, setOverleafBinding } from './overleafSyncStore'
import { createWorkspaceEntry, getWorkspaceEntryInfo, listWorkspaceFiles, readSource, readWorkspaceAsset, revealWorkspaceEntry, saveSource } from './service'

/**
 * @description 判断业务命令返回值是否为错误结果。
 * @param result 命令返回值。
 * @returns 携带 error 键时为 true。
 */
function hasCommandError(result: unknown): boolean {
  return typeof result === 'object' && result !== null && 'error' in result
}

/**
 * @description 执行单个 LaTeX 工作区条目的复制、移动或删除。
 * @param d 主进程依赖。
 * @param paperId 论文条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @param operation 批量操作类型。
 * @param sourcePath 工作区内的源条目路径。
 * @param targetDirectory 复制或移动的目标目录。
 * @returns 操作后的路径与可选警告。
 */
async function executeLatexWorkspaceBatchItem(
  d: Parameters<Cmd>[0],
  paperId: string,
  workspaceRoot: string,
  operation: LatexWorkspaceBatchOperation,
  sourcePath: string,
  targetDirectory: string,
): Promise<{ path?: string, warning?: string }> {
  if (operation === 'copy') {
    return copyLatexWorkspaceEntry(d, paperId, workspaceRoot, sourcePath, targetDirectory)
  }

  const info = getWorkspaceEntryInfo(d.core, paperId, workspaceRoot, sourcePath)
  if (operation === 'delete') {
    if (info.directory) {
      const result = await deleteAttachmentFolder(d.attachmentDeps, paperId, info.fileName, true, workspaceRoot)
      if (hasCommandError(result))
        throw new Error(String(result.error))
      return {}
    }
    const result = await deleteAttachment(d.attachmentDeps, paperId, info.fileName, true)
    if (hasCommandError(result))
      throw new Error(String(result.error))
    return {}
  }

  const targetInfo = targetDirectory
    ? getWorkspaceEntryInfo(d.core, paperId, workspaceRoot, targetDirectory)
    : null
  if (targetInfo && !targetInfo.directory)
    throw new Error('目标不是文件夹')
  const targetFolderName = workspaceRoot
    ? targetDirectory
      ? `${workspaceRoot}/${targetDirectory}`
      : workspaceRoot
    : targetDirectory
  const result = info.directory
    ? moveAttachmentFolder(d.attachmentDeps, paperId, info.fileName, targetFolderName, workspaceRoot)
    : moveAttachment(d.attachmentDeps, paperId, info.fileName, targetFolderName, workspaceRoot)
  if (hasCommandError(result))
    throw new Error(String((result as { error: unknown }).error))
  notifyLatexWorkspaceMoved(d, paperId)
  const fullPath = typeof result === 'object' && result !== null && 'name' in result
    ? String(result.name)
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
}

/**
 * @description 校验批量请求并逐项处理工作区条目。
 * @param d 主进程依赖。
 * @param args IPC 参数。
 * @returns 每个源路径对应的成功结果或错误。
 * @remarks 单项失败会记录在结果中，后续条目仍会继续处理。
 */
async function runLatexWorkspaceBatch(d: Parameters<Cmd>[0], args: Record<string, unknown>): Promise<LatexWorkspaceBatchResult> {
  const paperId = args.paperId
  const workspaceRoot = args.workspaceRoot
  const operation = args.operation
  const paths = args.paths
  const targetDirectory = args.targetDirectory
  if (typeof paperId !== 'string' || !paperId.trim() || typeof workspaceRoot !== 'string')
    throw new TypeError('LaTeX 工作区批量操作参数无效')
  if (operation !== 'copy' && operation !== 'move' && operation !== 'delete')
    throw new TypeError('LaTeX 工作区批量操作类型无效')
  if (!Array.isArray(paths) || paths.length === 0 || paths.some(path => typeof path !== 'string' || !path))
    throw new TypeError('LaTeX 工作区批量路径无效')
  if (operation !== 'delete' && typeof targetDirectory !== 'string')
    throw new TypeError('LaTeX 工作区目标目录无效')

  const results: LatexWorkspaceBatchResult['results'] = []
  for (const sourcePath of new Set(paths as string[])) {
    try {
      const result = await executeLatexWorkspaceBatchItem(
        d,
        paperId,
        workspaceRoot,
        operation,
        sourcePath,
        typeof targetDirectory === 'string'
          ? targetDirectory
          : '',
      )
      results.push({ sourcePath, ok: true, ...result })
    }
    catch (error) {
      results.push({
        sourcePath,
        ok: false,
        error: String((error as Error)?.message ?? error),
      })
    }
  }
  return { results }
}

/**
 * @description 组装 Overleaf 同步进度事件载荷。
 */
function overleafProgressEmitter(d: Parameters<Cmd>[0], paperId: string, workspaceRoot: string) {
  return (phase: OverleafSyncProgress['phase'], extra?: Omit<OverleafSyncProgress, 'paperId' | 'workspaceRoot' | 'phase'>) => {
    d.emit('latex-overleaf-progress', {
      paperId,
      workspaceRoot,
      phase,
      ...extra,
    })
  }
}

/** Overleaf 项目 id 的合法形态；项目 id 会拼进远端请求地址。 */
const OVERLEAF_PROJECT_ID_PATTERN = /^[\w-]{1,128}$/
/** Overleaf 项目名快照的长度上限。 */
const OVERLEAF_PROJECT_NAME_MAX = 512

/**
 * @description 校验并取出 Overleaf 项目引用；导入与绑定共用同一判定。
 * @param projectId 远端项目 id。
 * @param projectName 远端项目名快照。
 * @returns id 形态合法且名称非空、不超长时返回规整后的 id 与名称，否则为 undefined。
 */
function parseOverleafProjectRef(projectId: unknown, projectName: unknown): { projectId: string, projectName: string } | undefined {
  if (typeof projectId !== 'string' || !OVERLEAF_PROJECT_ID_PATTERN.test(projectId))
    return undefined
  if (typeof projectName !== 'string' || !projectName.trim() || projectName.length > OVERLEAF_PROJECT_NAME_MAX)
    return undefined
  return {
    projectId,
    projectName: projectName.trim(),
  }
}

export const commands: Record<string, Cmd> = {
  latex_overleaf_status: d => getOverleafAccountStatus(d.core),
  latex_overleaf_connect: (d, a) => {
    if (typeof a.cookie !== 'string')
      throw new TypeError('Overleaf 连接参数无效')
    return connectOverleafAccount(d.core, a.cookie)
  },
  latex_overleaf_disconnect: (d) => {
    disconnectOverleafAccount(d.core)
    return { ok: true }
  },
  latex_overleaf_binding_get: (d, a) =>
    getOverleafBinding(d.core.localHandle, String(a.paperId ?? ''), String(a.workspaceRoot ?? '')),
  latex_overleaf_bindings_list: d => listOverleafBindings(d.core),
  latex_overleaf_projects: d => listOverleafProjects(d.core),
  latex_overleaf_project_create: (d, a) => {
    const name = String(a.name ?? '').trim()
    if (!name)
      throw new Error('项目名不能为空')
    return createOverleafProject(d.core, name)
  },
  latex_overleaf_project_import: async (d, a) => {
    const { paperId } = a
    const project = parseOverleafProjectRef(a.projectId, a.projectName)
    if (typeof paperId !== 'string' || !paperId.trim() || !project) {
      throw new TypeError('Overleaf 项目导入参数无效')
    }
    const result = await importOverleafProject(d.core, paperId, project.projectId, project.projectName)
    d.emit('attachments-changed', { paperId })
    return result
  },
  latex_overleaf_bind: (d, a) => {
    const { paperId, workspaceRoot } = a
    const project = parseOverleafProjectRef(a.projectId, a.projectName)
    if (typeof paperId !== 'string' || !paperId || typeof workspaceRoot !== 'string' || !project) {
      throw new TypeError('Overleaf 绑定参数无效')
    }
    setOverleafBinding(d.core.localHandle, paperId, workspaceRoot, project.projectId, project.projectName)
    return { ok: true }
  },
  latex_overleaf_unbind: (d, a) => {
    removeOverleafBinding(
      d.core.localHandle,
      String(a.paperId ?? ''),
      String(a.workspaceRoot ?? ''),
    )
    return { ok: true }
  },
  latex_overleaf_sync_plan: (d, a) => {
    const paperId = String(a.paperId ?? '')
    const workspaceRoot = String(a.workspaceRoot ?? '')
    // IPC 边界收敛：渲染层输入不可信，运行时过滤出字符串清单
    const dirtyPaths = (Array.isArray(a.dirtyPaths)
      ? a.dirtyPaths
      : [])
      .filter((path): path is string => typeof path === 'string')
    return planOverleafSync(d.core, paperId, workspaceRoot, dirtyPaths, a.automatic === true, overleafProgressEmitter(d, paperId, workspaceRoot))
  },
  latex_overleaf_plan_discard: (_d, a) => {
    if (typeof a.paperId !== 'string' || typeof a.workspaceRoot !== 'string' || typeof a.planId !== 'string')
      throw new TypeError('取消同步参数无效')
    discardOverleafPlan(a.paperId, a.workspaceRoot, a.planId)
    return { ok: true }
  },
  latex_overleaf_plan_file_read: (d, a) => {
    const { paperId, workspaceRoot, planId, path } = a
    if (typeof paperId !== 'string' || typeof workspaceRoot !== 'string' || typeof planId !== 'string' || typeof path !== 'string')
      throw new TypeError('Overleaf 同步文件读取参数无效')
    return readOverleafPlanFile(d.core, paperId, workspaceRoot, planId, path)
  },
  latex_overleaf_sync_execute: (d, a) => {
    const paperId = String(a.paperId ?? '')
    const workspaceRoot = String(a.workspaceRoot ?? '')
    const resolutions: Array<[string, OverleafExecuteDecision['resolutions'][string]]> = []
    if (typeof a.resolutions === 'object' && a.resolutions !== null) {
      for (const [path, side] of Object.entries(a.resolutions as Record<string, unknown>)) {
        if (side === 'local' || side === 'remote' || side === 'merge')
          resolutions.push([path, side])
      }
    }
    const decision: OverleafExecuteDecision = {
      planId: String(a.planId ?? ''),
      resolutions: Object.fromEntries(resolutions),
      approvedDeletes: (Array.isArray(a.approvedDeletes)
        ? a.approvedDeletes
        : [])
        .filter((path): path is string => typeof path === 'string'),
      dirtyPaths: (Array.isArray(a.dirtyPaths)
        ? a.dirtyPaths
        : [])
        .filter((path): path is string => typeof path === 'string'),
    }
    return executeOverleafSync(d.core, paperId, workspaceRoot, decision, overleafProgressEmitter(d, paperId, workspaceRoot))
      .then((result) => {
        if ('localChanged' in result && result.localChanged)
          d.emit('attachments-changed', { paperId })
        return result
      })
  },
  latex_overleaf_recover_copies: (d, a) => {
    if (typeof a.paperId !== 'string' || !a.paperId || typeof a.workspaceRoot !== 'string'
      || typeof a.runId !== 'number' || !Number.isSafeInteger(a.runId) || a.runId <= 0) {
      throw new TypeError('同步恢复参数无效')
    }
    return recoverOverleafCopies(d.core.localHandle, a.paperId, a.workspaceRoot, a.runId)
  },
  latex_overleaf_log_list: (d, a) =>
    listOverleafSyncRuns(d.core.localHandle, String(a.paperId ?? ''), String(a.workspaceRoot ?? '')),
  latex_pick_directory: async (d) => {
    const result = await d.dialog.showPickDir()
    return { canceled: result.canceled, path: result.filePaths[0] ?? '' }
  },
  latex_engine_status: d => getEngineStatus(d.core),
  latex_engine_install: d => installEngine(d.core, d.emit),
  latex_engine_cancel: () => cancelEngineInstall(),
  latex_project_create: (d, a) => createLatexProject(d, String(a.paperId ?? '')),
  latex_workspace_files: (d, a) =>
    listWorkspaceFiles(d.core, String(a.paperId ?? ''), String(a.workspaceRoot ?? '')),
  latex_workspace_reveal: (d, a) =>
    revealWorkspaceEntry(
      d.core,
      String(a.paperId ?? ''),
      String(a.workspaceRoot ?? ''),
      String(a.entryPath ?? ''),
    ),
  latex_workspace_create: async (d, a) => {
    const paperId = String(a.paperId ?? '')
    if (a.kind !== 'file' && a.kind !== 'directory')
      throw new Error('新建类型无效')
    const result = await createWorkspaceEntry(
      d.core,
      paperId,
      String(a.workspaceRoot ?? ''),
      String(a.targetDirectory ?? ''),
      String(a.name ?? ''),
      a.kind === 'directory',
    )
    if (result.replacedId) {
      d.emit('figures-removed', { paperId })
    }
    d.emit('attachments-changed', { paperId })
    return { path: result.path }
  },
  latex_workspace_rename: (d, a) => {
    const paperId = String(a.paperId ?? '')
    const workspaceRoot = String(a.workspaceRoot ?? '')
    const info = getWorkspaceEntryInfo(d.core, paperId, workspaceRoot, String(a.entryPath ?? ''))
    const newName = String(a.newName ?? '')
    const result = info.directory
      ? renameAttachmentFolder(d.attachmentDeps, paperId, info.fileName, newName, workspaceRoot)
      : renameAttachment(d.core, paperId, info.fileName, newName)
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
  latex_workspace_batch: (d, a) => runLatexWorkspaceBatch(d, a),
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
  latex_source_read: (d, a) =>
    readSource(d.core, String(a.paperId ?? ''), String(a.workspaceRoot ?? ''), String(a.fileName ?? '')),
  latex_workspace_asset_read: (d, a) =>
    readWorkspaceAsset(
      d.core,
      String(a.paperId ?? ''),
      String(a.workspaceRoot ?? ''),
      String(a.fileName ?? ''),
    ),
  latex_source_save: (d, a) => {
    if (typeof a.expectedContent !== 'string')
      throw new TypeError('写入前文本无效')
    return saveSource(
      d.core,
      String(a.paperId ?? ''),
      String(a.workspaceRoot ?? ''),
      String(a.fileName ?? ''),
      String(a.content ?? ''),
      a.expectedContent,
    )
  },
  latex_compile: (d, a) =>
    compile(
      d.core,
      String(a.paperId ?? ''),
      String(a.workspaceRoot ?? ''),
      String(a.entryFile ?? ''),
      a.skipImages === true,
      d.emit,
    ),
  latex_compile_cancel: (_d, a) => cancelCompile(String(a.paperId ?? ''), String(a.workspaceRoot ?? '')),
  latex_preview_read: (d, a) =>
    readPreview(
      d.core,
      String(a.paperId ?? ''),
      String(a.workspaceRoot ?? ''),
      String(a.entryFile ?? ''),
    ),
  latex_preview_synctex_view: (d, a) =>
    synctexView(
      d.core,
      String(a.paperId ?? ''),
      String(a.workspaceRoot ?? ''),
      String(a.entryFile ?? ''),
      String(a.fileName ?? ''),
      Number(a.lineNumber),
    ),
  latex_preview_synctex_edit: (d, a) =>
    synctexEdit(
      d.core,
      String(a.paperId ?? ''),
      String(a.workspaceRoot ?? ''),
      String(a.entryFile ?? ''),
      Number(a.pageNumber ?? 0),
      Number(a.x ?? Number.NaN),
      Number(a.y ?? Number.NaN),
    ),
  latex_preview_save_as: (d, a) =>
    savePreviewAs(
      d.core,
      String(a.paperId ?? ''),
      String(a.workspaceRoot ?? ''),
      String(a.entryFile ?? ''),
    ),
  latex_preview_save: async (d, a) => {
    const paperId = String(a.paperId ?? '')
    const result = await savePreviewToAttachment(
      d.core,
      paperId,
      String(a.workspaceRoot ?? ''),
      String(a.entryFile ?? ''),
    )
    d.emit('attachments-changed', { paperId })
    return result
  },
}
