import { type FolderEntry, type ProjectInfo } from '@aloth/olcli'
import { listAttachmentRows, registerExistingAttachment } from '@main/domains/attachments'
import { createOverleafClient } from '@main/domains/latex/overleafAuth'
import { isWindowsDeviceName } from '@main/domains/latex/overleafFiles'
import { encodeBaseline } from '@main/domains/latex/overleafMerge'
import { getPaper } from '@main/domains/papers'
import { type Core } from '@main/infra/core'
import { nowTs } from '@main/infra/db/client'
import { latexOverleafBindings } from '@main/infra/db/drizzle'
import { isStorageFrozen } from '@main/infra/freeze'
import { attachmentPath, resolveFolder } from '@main/infra/paths'
import { sanitizeFileBase } from '@shared/lib/sanitize'
import { type OverleafProjectImportResult, type OverleafProjectSummary } from '@shared/overleaf'
import { eq } from 'drizzle-orm'
import log from 'electron-log/main'
import { copySync, mkdirSync, readdirSync } from 'fs-extra'
import { removeImportDirectory, snapshotRemoteProject } from './overleafRemote'
import { baselineHash, removeOverleafBinding } from './overleafSyncStore'
import { workspaceDirectory } from './workspacePaths'

const syncLog = log.scope('latex-overleaf')

/**
 * @description 列出账号可见的 Overleaf 项目（不含已归档与回收站）。
 */
export async function listOverleafProjects(core: Core): Promise<OverleafProjectSummary[]> {
  const client = await createOverleafClient(core)
  const projects = await client.listProjects()
  return projects.map(project => ({
    id: project.id,
    name: project.name,
    lastUpdated: project.lastUpdated ?? '',
  }))
}

/**
 * @description 在 Overleaf 新建空白项目。
 */
export async function createOverleafProject(core: Core, name: string): Promise<OverleafProjectSummary> {
  const client = await createOverleafClient(core)
  const created = await client.createProject(name.trim(), { template: 'blank' })
  return { id: created.id, name: created.name, lastUpdated: '' }
}

/**
 * @description 在 Overleaf 文件树中定位根文档相对于项目的路径。
 */
function findRootDocument(info: ProjectInfo): string | undefined {
  function visit(folder: FolderEntry, prefix: string): string | undefined {
    const doc = folder.docs.find(doc => doc._id === info.rootDoc_id)
    if (doc)
      return `${prefix}${doc.name}`
    for (const child of folder.folders) {
      const file = visit(child, `${prefix}${child.name}/`)
      if (file)
        return file
    }
    return undefined
  }

  if (!info.rootDoc_id)
    return undefined
  for (const folder of info.rootFolder) {
    const file = visit(folder, '')
    if (file)
      return file
  }
  return undefined
}

/**
 * @description 下载 Overleaf 项目到论文的新工作区，登记入口附件并保存同步基线。
 * @remarks 下载和入口检查在创建附件目录前完成；附件事务失败时撤销本机绑定。
 */
export async function importOverleafProject(
  core: Core,
  paperId: string,
  projectId: string,
  projectName: string,
): Promise<OverleafProjectImportResult> {
  if (!getPaper(core.handle, paperId))
    throw new Error('论文不存在')
  const client = await createOverleafClient(core)
  const rootDoc = await client.getProjectInfo(projectId)
    .then(findRootDocument)
    .catch((error: unknown) => {
      syncLog.warn(`读取 Overleaf 主文件失败 ${projectId}: ${String(error)}`)
      return undefined
    })
  const snapshot = await snapshotRemoteProject(client, projectId)
  try {
    const sources = Object.keys(snapshot.files).filter(path => /\.tex$/i.test(path)).sort()
    const entryFile = (rootDoc && sources.includes(rootDoc)
      ? rootDoc
      : undefined)
    ?? sources.find(path => path.toLowerCase() === 'main.tex')
    ?? sources.find(path => !path.includes('/'))
    ?? sources[0]
    if (!entryFile)
      throw new Error('Overleaf 项目没有可打开的 .tex 文件')
    if (!getPaper(core.handle, paperId))
      throw new Error('论文不存在')
    if (isStorageFrozen())
      throw new Error('资料库正在迁移，请稍后重试')

    const safeName = sanitizeFileBase(projectName.slice(0, 96)).replace(/^\.+|\.{2,}/g, '_') || 'Overleaf-Project'
    const baseName = isWindowsDeviceName(safeName)
      ? `_${safeName}`
      : safeName
    mkdirSync(resolveFolder(core, paperId), { recursive: true })
    const base = workspaceDirectory(core, paperId, '')
    const occupied = new Set(readdirSync(base).map(name => name.toLowerCase()))
    for (const row of listAttachmentRows(core.handle, paperId)) {
      if (typeof row.fileName === 'string')
        occupied.add(row.fileName.split('/')[0].toLowerCase())
    }
    for (const { workspaceRoot } of core.localHandle.db.select({ workspaceRoot: latexOverleafBindings.workspaceRoot })
      .from(latexOverleafBindings)
      .where(eq(latexOverleafBindings.paperId, paperId))
      .all()) {
      occupied.add(workspaceRoot.split('/')[0].toLowerCase())
    }
    let directory = baseName
    for (let suffix = 2; occupied.has(directory.toLowerCase()); suffix++)
      directory = `${baseName}-${suffix}`

    const projectPath = attachmentPath(core, paperId, directory)
    const fileName = `${directory}/${entryFile}`
    mkdirSync(projectPath)
    let bindingWritten = false
    try {
      copySync(snapshot.dir, projectPath, { overwrite: false, errorOnExist: true })
      core.localHandle.db.insert(latexOverleafBindings).values({
        paperId,
        workspaceRoot: directory,
        projectId,
        projectName,
        baseline: encodeBaseline(Object.fromEntries(Object.entries(snapshot.files).map(([path, hash]) => [
          path,
          baselineHash(hash, snapshot.remoteText.get(path), snapshot.texts),
        ])), snapshot.texts),
        lastSyncedAt: nowTs(),
      }).run()
      bindingWritten = true
      registerExistingAttachment(core, paperId, fileName)
    }
    catch (error) {
      if (bindingWritten) {
        try {
          removeOverleafBinding(core.localHandle, paperId, directory)
        }
        catch (rollbackError) {
          syncLog.error(`撤销 Overleaf 绑定失败 ${directory}: ${String(rollbackError)}`)
        }
      }
      removeImportDirectory(projectPath)
      throw error
    }
    return { directory, fileName }
  }
  finally {
    removeImportDirectory(snapshot.dir)
  }
}
