import { randomUUID } from 'node:crypto'
import { basename, dirname, extname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { captureAttachmentTarget, commitAttachmentDraft, createNamedAttachment, ensureAttachmentParent, listAttachmentRows, numberedAttachmentName, reconcileAttachments } from '@main/domains/attachments'
import { type Core, type Emitter } from '@main/infra/core'
import { type LatexImportEntry, type LatexImportResolution, type LatexImportResult } from '@shared/types'
import log from 'electron-log/main'
import { copy, createReadStream, createWriteStream, lstatSync, mkdirSync, mkdtemp, readdirSync, remove, renameSync } from 'fs-extra'
import { entryExists, pathParts, safeEntryName, workspaceAttachmentName, workspaceDirectory, workspaceDirectoryPath, workspaceEntryPath } from './workspacePaths'

const latexLog = log.scope('latex')

/**
 * @description 工作区文件系统条目类型。
 */
type WorkspaceEntryKind = 'file' | 'directory'

/**
 * @description 检查工作区目标路径及其父级条目类型。
 * @param root 工作区绝对路径。
 * @param entryPath 工作区内的相对路径。
 * @returns 目标类型；父路径为文件时同时返回阻塞路径。
 * @remarks 路径任一段为软链接或特殊文件时抛错。
 */
function inspectWorkspaceEntry(
  root: string,
  entryPath: string,
): { kind: WorkspaceEntryKind | null, blockingPath?: string } {
  const parts = pathParts(entryPath)
  let current = root
  const currentParts: string[] = []
  for (const [index, part] of parts.entries()) {
    current = join(current, part)
    currentParts.push(part)
    let stat
    try {
      stat = lstatSync(current)
    }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT')
        return { kind: null }
      throw e
    }
    if (stat.isSymbolicLink())
      throw new Error('LaTeX 工作区不支持软链接')
    const kind = stat.isDirectory()
      ? 'directory'
      : stat.isFile()
        ? 'file'
        : null
    if (!kind)
      throw new Error('LaTeX 工作区条目类型无效')
    if (index < parts.length - 1 && kind === 'file') {
      return {
        kind,
        blockingPath: currentParts.join('/'),
      }
    }
    if (index === parts.length - 1)
      return { kind }
  }
  return { kind: null }
}

/**
 * @description 校验系统拖入的源文件路径并返回文件大小。
 * @param sourcePath 本机绝对路径。
 * @returns 规范化路径与普通文件大小。
 * @remarks 路径任一片段为软链接或目标不是普通文件时抛错。
 */
function externalFileStat(sourcePath: string): { path: string, size: number } {
  if (!isAbsolute(sourcePath))
    throw new Error('源文件路径必须是绝对路径')
  const absolutePath = resolve(sourcePath)
  const root = parse(absolutePath).root
  let current = root
  const parts = absolutePath.slice(root.length).split(sep).filter(Boolean)
  for (const [index, part] of parts.entries()) {
    current = join(current, part)
    const stat = lstatSync(current)
    if (stat.isSymbolicLink())
      throw new Error('不支持导入软链接')
    if (index < parts.length - 1 && !stat.isDirectory())
      throw new Error('源文件路径中的目录无效')
    if (index === parts.length - 1 && !stat.isFile())
      throw new Error('只支持导入普通文件')
    if (index === parts.length - 1)
      return { path: absolutePath, size: stat.size }
  }
  throw new Error('源文件路径无效')
}

/**
 * @description 校验拖入条目，核对附件登记与磁盘状态，按父目录优先的顺序准备导入。
 * @returns 目标目录、排序后的条目、跳过路径及原因和需要用户确认的同名文件。
 */
function prepareWorkspaceImport(
  core: Core,
  paperId: string,
  workspaceRoot: string,
  targetDirectory: string,
  inputEntries: LatexImportEntry[],
) {
  const root = workspaceDirectory(core, paperId, workspaceRoot)
  const target = workspaceDirectoryPath(root, targetDirectory)
  const skipped: Array<{ path: string, reason: string }> = []
  const entries: Array<LatexImportEntry & { parts: string[] }> = []
  const seenEntries = new Set<string>()

  for (const entry of inputEntries) {
    const label = String(entry?.relativePath ?? '')
    try {
      if (!Number.isInteger(entry.rootIndex) || entry.rootIndex < 0)
        throw new Error('拖入条目标识无效')
      if (entry.kind !== 'file' && entry.kind !== 'directory')
        throw new Error('条目类型无效')
      const parts = pathParts(label)
      if (parts.some(part => part.startsWith('.'))) {
        skipped.push({ path: label, reason: '隐藏路径不导入' })
        continue
      }
      for (const part of parts) safeEntryName(part)
      const key = `${entry.rootIndex}\0${label}`
      if (seenEntries.has(key))
        continue
      seenEntries.add(key)
      if (entry.kind === 'file' && typeof entry.sourcePath !== 'string') {
        throw new Error('无法读取拖入文件的本机路径')
      }
      entries.push({ ...entry, relativePath: label, parts })
    }
    catch (e) {
      skipped.push({
        path: label,
        reason: String((e as Error)?.message ?? e),
      })
    }
  }

  const roots = new Map<number, { name: string, directory: boolean }>()
  const acceptedEntries: typeof entries = []
  for (const entry of entries) {
    const name = entry.parts[0]
    const topLevel = entry.parts.length === 1
    const existing = roots.get(entry.rootIndex)
    if (existing && existing.name !== name) {
      skipped.push({ path: entry.relativePath, reason: '同一拖入项目包含多个顶层名称' })
      continue
    }
    if (existing && !existing.directory && !topLevel) {
      skipped.push({ path: entry.relativePath, reason: '文件不能包含子路径' })
      continue
    }
    if (topLevel) {
      if (existing && existing.directory !== (entry.kind === 'directory')) {
        skipped.push({ path: entry.relativePath, reason: '顶层条目类型冲突' })
        continue
      }
      roots.set(entry.rootIndex, { name, directory: entry.kind === 'directory' })
    }
    else if (!existing) {
      roots.set(entry.rootIndex, { name, directory: true })
    }
    acceptedEntries.push(entry)
  }

  reconcileAttachments(core, paperId, 'write')
  const registeredRows = listAttachmentRows(core.handle, paperId) as Array<{ fileName: string }>
  const pathKey = (value: string) =>
    process.platform === 'win32'
      ? value.toLowerCase()
      : value
  const registered = new Set(registeredRows.map(row => pathKey(row.fileName)))
  const isRegisteredFile = (fileName: string) => registered.has(pathKey(fileName))
  const hasRegisteredChildren = (directoryName: string) => {
    const prefix = `${pathKey(directoryName)}/`
    return [...registered].some(name => name.startsWith(prefix))
  }
  const reservedRootNames = new Set<string>()
  const renamedRoots = new Map<number, string>()
  for (const [rootIndex, item] of roots) {
    let candidate = item.name
    for (let suffix = 0; ; suffix++) {
      candidate = numberedAttachmentName(item.name, suffix, item.directory)
      const reservationKey = pathKey(candidate)
      if (!reservedRootNames.has(reservationKey)) {
        reservedRootNames.add(reservationKey)
        break
      }
    }
    renamedRoots.set(rootIndex, candidate)
  }

  const mappedEntries = acceptedEntries
    .filter(entry => renamedRoots.has(entry.rootIndex))
    .map((entry) => {
      const parts = [...entry.parts]
      parts[0] = renamedRoots.get(entry.rootIndex)!
      const destinationPath = parts.join('/')
      const workspacePath = targetDirectory
        ? `${targetDirectory}/${destinationPath}`
        : destinationPath
      return { ...entry, destinationPath, workspacePath }
    })
  const typeByPath = new Map<string, 'file' | 'directory'>()
  const uniqueEntries = mappedEntries.filter((entry) => {
    const key = pathKey(entry.workspacePath)
    const prior = typeByPath.get(key)
    if (prior) {
      skipped.push({ path: entry.relativePath, reason: '拖入项目包含重复路径' })
      return false
    }
    typeByPath.set(key, entry.kind)
    return true
  })

  const conflicts = new Set<string>()
  const blockedDirectories = new Set<string>()
  const skippedPaths = new Set<string>()
  const preflightEntries = [...uniqueEntries].sort(
    (a, b) =>
      a.parts.length - b.parts.length
      || Number(a.kind !== 'directory') - Number(b.kind !== 'directory'),
  )
  for (const entry of preflightEntries) {
    const blockedBy = [...blockedDirectories].find(
      path => entry.workspacePath === path || entry.workspacePath.startsWith(`${path}/`),
    )
    if (blockedBy) {
      skipped.push({ path: entry.relativePath, reason: '上级路径与目标条目类型不一致' })
      skippedPaths.add(entry.workspacePath)
      continue
    }

    const inspection = inspectWorkspaceEntry(root, entry.workspacePath)
    if (inspection.blockingPath) {
      blockedDirectories.add(inspection.blockingPath)
      skippedPaths.add(entry.workspacePath)
      skipped.push({ path: entry.relativePath, reason: '目标路径中的父级是文件' })
      continue
    }

    const fullName = workspaceAttachmentName(workspaceRoot, entry.workspacePath)
    const registeredFile = isRegisteredFile(fullName)
    const registeredDirectory = hasRegisteredChildren(fullName)
    const diskKind = inspection.kind
    const inconsistentRecords
      = (diskKind === 'directory' && registeredFile)
        || (diskKind === 'file' && registeredDirectory)
        || (diskKind === null && registeredFile && registeredDirectory)
    if (inconsistentRecords) {
      if (entry.kind === 'directory')
        blockedDirectories.add(entry.workspacePath)
      skippedPaths.add(entry.workspacePath)
      skipped.push({ path: entry.relativePath, reason: '目标文件与附件记录类型不一致' })
      continue
    }

    const existingKind
      = diskKind ?? (registeredFile
        ? 'file'
        : registeredDirectory ? 'directory' : null)
    if (existingKind === entry.kind && entry.kind === 'file') {
      conflicts.add(entry.workspacePath)
    }
    else if (existingKind && existingKind !== entry.kind) {
      if (entry.kind === 'directory')
        blockedDirectories.add(entry.workspacePath)
      skippedPaths.add(entry.workspacePath)
      skipped.push({ path: entry.relativePath, reason: '目标位置已存在不同类型的条目' })
    }
  }

  return {
    target,
    preflightEntries,
    skippedPaths,
    skipped,
    conflicts,
  }
}

/**
 * @description 将系统拖入的文件和目录导入 LaTeX 工作区并登记文件附件。
 * @param core 存储上下文。
 * @param paperId 条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @param targetDirectory 目标工作区目录，空串表示工作区根目录。
 * @param inputEntries 拖入的文件和目录清单。
 * @param emit 主进程事件发射器。
 * @param resolution 已确认时应用于本次全部同路径文件冲突的处理方式。
 * @returns 导入结果；首次发现文件冲突时只返回清单，不写入文件。
 * @remarks 导入内容不限制扩展名；隐藏路径、软链接与特殊文件不会导入。
 */
export async function importWorkspaceEntries(
  core: Core,
  paperId: string,
  workspaceRoot: string,
  targetDirectory: string,
  inputEntries: LatexImportEntry[],
  emit: Emitter,
  resolution?: LatexImportResolution,
): Promise<LatexImportResult> {
  const { target, preflightEntries, skippedPaths, skipped, conflicts } = prepareWorkspaceImport(
    core,
    paperId,
    workspaceRoot,
    targetDirectory,
    inputEntries,
  )
  const conflictPaths = [...conflicts]
  if (conflictPaths.length > 0 && !resolution) {
    return {
      imported: [],
      skipped,
      conflicts: conflictPaths,
      requiresResolution: true,
    }
  }

  const imported: string[] = []
  const importableEntries = preflightEntries.filter(
    entry => !skippedPaths.has(entry.workspacePath),
  )
  const directories = importableEntries.filter(entry => entry.kind === 'directory')
  for (const entry of directories) {
    const destination = join(target, ...entry.destinationPath.split('/'))
    try {
      mkdirSync(destination, { recursive: true })
      imported.push(entry.workspacePath)
    }
    catch (e) {
      skipped.push({
        path: entry.relativePath,
        reason: String((e as Error)?.message ?? e),
      })
    }
  }

  const files = importableEntries.filter(entry => entry.kind === 'file')
  for (const entry of files) {
    const taskId = randomUUID()
    const fileName = entry.workspacePath
    const fullName = workspaceAttachmentName(workspaceRoot, fileName)
    const destination = join(target, ...entry.destinationPath.split('/'))
    const isConflict = conflicts.has(fileName)
    if (isConflict && resolution === 'skip') {
      skipped.push({ path: entry.relativePath, reason: '同名文件已跳过' })
      continue
    }

    let temporaryDirectory = ''
    try {
      const sourceInfo = externalFileStat(String(entry.sourcePath ?? ''))
      ensureAttachmentParent(core, paperId, fullName)
      const targetSnapshot = captureAttachmentTarget(core, paperId, fullName)
      if (!isConflict && (targetSnapshot.version !== null || targetSnapshot.attachmentId))
        throw new Error('导入目标已被占用')
      temporaryDirectory = await mkdtemp(join(dirname(destination), '.paperbrain-import-'))
      const outputPath = join(temporaryDirectory, 'file')
      let received = 0
      let lastReported = performance.now()
      emit('attach-copy-progress', {
        itemId: paperId,
        taskId,
        fileName: fullName,
        received,
        total: sourceInfo.size,
      })
      const meter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          received += chunk.length
          const now = performance.now()
          if (now - lastReported >= 200 || received === sourceInfo.size) {
            lastReported = now
            emit('attach-copy-progress', {
              itemId: paperId,
              taskId,
              fileName: fullName,
              received,
              total: sourceInfo.size,
            })
          }
          callback(null, chunk)
        },
      })
      const writeStream = createWriteStream(outputPath, { flags: 'wx' })
      await pipeline(createReadStream(sourceInfo.path), meter, writeStream)
      commitAttachmentDraft(core, targetSnapshot, outputPath, !targetSnapshot.attachmentId
        ? 'create'
        : targetSnapshot.version === null
          ? 'restore'
          : 'update', { isMain: false })
      imported.push(fileName)
      emit('attach-copy-done', {
        itemId: paperId,
        taskId,
        fileName: fullName,
        size: sourceInfo.size,
      })
    }
    catch (e) {
      const reason = String((e as Error)?.message ?? e)
      skipped.push({ path: entry.relativePath, reason })
      emit('attach-copy-failed', {
        itemId: paperId,
        taskId,
        fileName: fullName,
        error: reason,
      })
    }
    finally {
      if (temporaryDirectory) {
        await remove(temporaryDirectory).catch((cleanupError: unknown) => {
          latexLog.error(`LaTeX 导入临时文件清理失败: ${temporaryDirectory}: ${String((cleanupError as Error)?.message ?? cleanupError)}`)
        })
      }
    }
  }

  return {
    imported,
    skipped,
    conflicts: conflictPaths,
    requiresResolution: false,
  }
}

/**
 * @description 收集目录内可复制的普通文件相对路径。
 * @param source 源文件或目录。
 * @param prefix 当前递归前缀。
 * @returns 相对路径清单。
 */
function collectCopyFiles(source: string, prefix = ''): string[] {
  const stat = lstatSync(source)
  if (stat.isSymbolicLink())
    throw new Error('文件夹中包含软链接，无法复制')
  if (stat.isFile())
    return [prefix]
  if (!stat.isDirectory())
    throw new Error('文件夹中包含不支持的文件类型')
  const files: string[] = []
  for (const child of readdirSync(source, { withFileTypes: true })) {
    const childPath = join(source, child.name)
    if (child.isSymbolicLink())
      throw new Error('文件夹中包含软链接，无法复制')
    const childPrefix = prefix
      ? `${prefix}/${child.name}`
      : child.name
    if (child.isDirectory())
      files.push(...collectCopyFiles(childPath, childPrefix))
    else if (child.isFile())
      files.push(childPrefix)
    else throw new Error('文件夹中包含不支持的文件类型')
  }
  return files
}

/**
 * @description 生成不冲突的副本名称。
 * @param name 原条目名。
 * @param directory 是否为目录。
 * @param index 递增序号。
 * @returns 带 copy 后缀的名称。
 */
function copyName(name: string, directory: boolean, index: number): string {
  const suffix = index === 1
    ? ' (copy)'
    : ` (copy ${index})`
  if (directory)
    return `${name}${suffix}`
  const extension = extname(name)
  return `${basename(name, extension)}${suffix}${extension}`
}

/**
 * @description 将工作区中的单个文件或文件夹复制到指定目录，并登记复制出的附件。
 * @param core 存储上下文。
 * @param paperId 条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @param sourcePath 工作区内的源文件或文件夹相对路径。
 * @param targetDirectory 粘贴目标目录，空串表示工作区根目录。
 * @returns 新复制条目的工作区相对路径。
 * @remarks 复制会递归包含普通文件；软链接与特殊文件会导致操作失败。
 */
export async function copyWorkspaceEntry(
  core: Core,
  paperId: string,
  workspaceRoot: string,
  sourcePath: string,
  targetDirectory: string,
): Promise<{ path: string }> {
  const root = workspaceDirectory(core, paperId, workspaceRoot)
  const source = workspaceEntryPath(root, sourcePath)
  const sourceStat = lstatSync(source)
  const directory = sourceStat.isDirectory()
  const target = workspaceDirectoryPath(root, targetDirectory)
  const targetRelative = relative(source, target)
  if (
    directory
    && (targetRelative === '' || (!targetRelative.startsWith(`..${sep}`) && targetRelative !== '..' && !isAbsolute(targetRelative)))
  ) {
    throw new Error('文件夹不能复制到自身或其子文件夹')
  }
  const sourceName = sourcePath.slice(sourcePath.lastIndexOf('/') + 1)
  const sourceFiles = collectCopyFiles(source)
  const rows = listAttachmentRows(core.handle, paperId) as Array<{ fileName: string }>
  const registered = new Set(rows.map(row => row.fileName))
  let copyPath = ''
  let destination = ''
  for (let index = 1; ; index++) {
    const candidate = copyName(sourceName, directory, index)
    copyPath = targetDirectory
      ? `${targetDirectory}/${candidate}`
      : candidate
    const fullName = workspaceAttachmentName(workspaceRoot, copyPath)
    const fullPrefix = `${fullName}/`
    const hasRegisteredDescendant = [...registered].some(name => name.startsWith(fullPrefix))
    destination = join(target, candidate)
    if (!entryExists(destination) && !registered.has(fullName) && !hasRegisteredDescendant)
      break
  }
  const staging = await mkdtemp(join(target, '.paperbrain-copy-'))
  const staged = join(staging, 'entry')
  try {
    await copy(source, staged, { overwrite: false, errorOnExist: true, dereference: false })
    const fullName = workspaceAttachmentName(workspaceRoot, copyPath)
    if (!directory) {
      createNamedAttachment(core, paperId, fullName, { temporary: staged }, { exact: true, isMain: false })
    }
    else {
      const copied = collectCopyFiles(staged)
      if (copied.length !== sourceFiles.length || copied.some((file, index) => file !== sourceFiles[index]))
        throw new Error('复制期间目录内容已变化')
      reconcileAttachments(core, paperId, 'write')
      if (entryExists(destination) || listAttachmentRows(core.handle, paperId).some(row => row.fileName === fullName || String(row.fileName).startsWith(`${fullName}/`)))
        throw new Error('复制目标已被占用')
      renameSync(staged, destination)
      reconcileAttachments(core, paperId, 'write')
    }
  }
  finally {
    await remove(staging)
  }
  return { path: copyPath }
}
