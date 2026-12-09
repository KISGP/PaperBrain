import { errorMessage, hashBytes, hashText, stableStringify } from '@main/domains/sync/engine/codec'
import { MANIFEST_HEAD_KEY, MANIFEST_PAGE_BYTES, MANIFEST_PREFIX, MANIFEST_VERSION } from '@main/domains/sync/engine/constants'
import { isRemoteFileReference } from '@main/domains/sync/engine/files'
import { recordId, remoteRecordHash, validateRow } from '@main/domains/sync/engine/records'
import { type RemoteFileRef, type RemoteManifest, type RemoteManifestPointer, type RemoteRecordRef, type SyncBaseline, type SyncProgressUpdate, type SyncRecord, type TableShape } from '@main/domains/sync/engine/types'
import { type SyncFileBackend } from '@main/domains/sync/types'
import { SERVER_SCHEMA_VERSION } from '@main/infra/db/migrations'
import { isRecord } from '@main/infra/records'
import { type SyncMode } from '@shared/sync'
import log from 'electron-log/main'

const syncLog = log.scope('sync')

/**
 * @description 已保存的平铺清单格式。
 */
interface RemoteManifestV1 {
  // 平铺清单格式版本。
  format: 1
  // 远端提交序号。
  generation: number
  // 远端提交标识。
  commitId: string
  // 记录引用表。
  records: Record<string, RemoteRecordRef>
  // 附件引用表。
  files: Record<string, RemoteFileRef>
}

/**
 * @description 读取远端清单变化的记录内容，并以本地共同基准复用未变化记录。
 * @param backend 当前目标的文件访问面。
 * @param manifest 已校验的远端清单。
 * @param baseline 本机共同基准。
 * @param shapes 当前数据库表结构。
 * @param mode 本轮同步采用的方向。
 * @param report 逐条记录读取进度回调。
 * @returns 远端当前记录集合。
 */
export async function readRemoteRecords(
  backend: SyncFileBackend,
  manifest: RemoteManifest,
  baseline: SyncBaseline | null,
  shapes: TableShape[],
  mode: SyncMode,
  report?: (progress: SyncProgressUpdate) => void,
): Promise<SyncRecord[]> {
  const shapeByName = new Map(shapes.map(shape => [shape.name, shape]))
  const baseById = new Map((baseline?.records ?? []).map(record => [record.id, record]))
  const forcedLocalFieldIds = new Set((baseline?.forceLocalFields ?? []).map(entry => entry.recordId))
  const output = new Map<string, SyncRecord>()

  const entries = Object.entries(manifest.records)
  let completed = 0
  for (const [id, entry] of entries) {
    const shape = shapeByName.get(entry.table)
    if (!shape || entry.primaryKey.length !== shape.primaryKey.length) {
      throw new Error(`远端同步清单包含未知记录: ${id}`)
    }
    if (recordId(entry.table, entry.primaryKey) !== id) {
      throw new Error(`远端同步清单主键校验失败: ${id}`)
    }
    if (entry.deleted) {
      output.set(id, {
        id,
        table: entry.table,
        primaryKey: entry.primaryKey,
        row: null,
      })
      completed += 1
      report?.({
        phase: 'reading',
        currentItem: id,
        completed,
        total: entries.length,
        bytesUp: 0,
        bytesDown: 0,
      })
      continue
    }
    if (typeof entry.hash !== 'string')
      throw new TypeError(`远端同步清单缺少记录摘要: ${id}`)
    const base = baseById.get(id)
    if (base?.row && remoteRecordHash(base) === entry.hash) {
      output.set(id, base)
      completed += 1
      report?.({
        phase: 'reading',
        currentItem: id,
        completed,
        total: entries.length,
        bytesUp: 0,
        bytesDown: 0,
      })
      continue
    }
    if (mode === 'push-only' && !forcedLocalFieldIds.has(id)) {
      output.set(id, {
        id,
        table: entry.table,
        primaryKey: entry.primaryKey,
        row: null,
      })
      completed += 1
      report?.({
        phase: 'reading',
        currentItem: id,
        completed,
        total: entries.length,
        bytesUp: 0,
        bytesDown: 0,
      })
      continue
    }
    const bytes = await backend.download(`records/${entry.hash}.json`)
    const payload: unknown = JSON.parse(new TextDecoder().decode(bytes))
    if (!isRecord(payload) || payload.id !== id || payload.table !== entry.table) {
      throw new Error(`远端记录内容与清单不匹配: ${id}`)
    }
    const primaryKey = payload.primaryKey
    const row = payload.row
    if (
      !Array.isArray(primaryKey)
      || stableStringify(primaryKey) !== stableStringify(entry.primaryKey)
      || !isRecord(row)
    ) {
      throw new Error(`远端记录格式无效: ${id}`)
    }
    const validated = validateRow(row, shape)
    const record = {
      id,
      table: entry.table,
      primaryKey,
      row: validated,
    }
    if (remoteRecordHash(record) !== entry.hash)
      throw new Error(`远端记录摘要校验失败: ${id}`)
    output.set(id, record)
    completed += 1
    report?.({
      phase: 'reading',
      currentItem: id,
      completed,
      total: entries.length,
      bytesUp: 0,
      bytesDown: 0,
    })
  }

  for (const [id, record] of baseById) {
    if (!output.has(id))
      output.set(id, record)
  }
  return [
    ...output.values(),
  ].sort((left, right) => left.id.localeCompare(right.id))
}

/**
 * @description 仅读取远端当前提交指针(不下载清单内容);目标从未发布时返回 null。
 * @param backend 当前目标的文件访问面。
 * @returns 当前提交指针。
 * @remarks 供发布前并发检测使用:指针 generation/commitId 与本轮基清单不一致即为他人已发布。
 */
export async function readRemoteHeadPointer(
  backend: SyncFileBackend,
): Promise<RemoteManifestPointer | null> {
  if (!(await backend.exists(MANIFEST_HEAD_KEY)))
    return null
  const pointerBytes = await backend.download(MANIFEST_HEAD_KEY)
  const pointer: unknown = JSON.parse(new TextDecoder().decode(pointerBytes))
  if (!isRemoteManifestPointer(pointer))
    throw new Error('远端同步指针格式无效')
  return pointer
}

/**
 * @description 下载并校验当前远端清单；目标为空时返回空清单。
 * @param backend 当前目标的文件访问面。
 * @param report 分页清单读取进度回调。
 * @returns 清单内容与原始字节摘要。
 */
export async function readRemoteManifest(
  backend: SyncFileBackend,
  report?: (progress: SyncProgressUpdate) => void,
): Promise<{ manifest: RemoteManifest, hash: string }> {
  if (await backend.exists(MANIFEST_HEAD_KEY)) {
    try {
      const pointerBytes = await backend.download(MANIFEST_HEAD_KEY)
      const pointer: unknown = JSON.parse(new TextDecoder().decode(pointerBytes))
      if (isRemoteManifestPointer(pointer)) {
        const bytes = await backend.download(pointer.manifestKey)
        const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes))
        const manifest = await loadManifest(backend, parsed, report)
        if (manifest && manifest.generation === pointer.generation && manifest.commitId === pointer.commitId) {
          return {
            manifest,
            hash: hashBytes(bytes),
          }
        }
      }
      syncLog.error('远端同步指针无效，正在读取最近有效版本')
    }
    catch (error) {
      syncLog.error(`远端同步指针读取失败，正在回退: ${errorMessage(error)}`)
    }
  }
  return readLatestManifest(backend, report)
}

/**
 * @description 从历史清单中读取最近一个可解析的版本。
 * @param backend 当前目标的文件访问面。
 * @param report 分页清单读取进度回调。
 * @returns 远端清单和内容摘要。
 */
async function readLatestManifest(
  backend: SyncFileBackend,
  report?: (progress: SyncProgressUpdate) => void,
): Promise<{ manifest: RemoteManifest, hash: string }> {
  const entries = (await backend.list(MANIFEST_PREFIX))
    .filter(entry => /^manifests\/\d{12}-\d+-[0-9a-f-]+\.json$/u.test(entry.key))
    .sort((left, right) => right.key.localeCompare(left.key))
  if (entries.length === 0) {
    return {
      manifest: emptyManifest(),
      hash: hashText('empty'),
    }
  }
  for (const entry of entries) {
    try {
      const bytes = await backend.download(entry.key)
      const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes))
      const manifest = await loadManifest(backend, parsed, report)
      if (manifest) {
        return {
          manifest,
          hash: hashBytes(bytes),
        }
      }
      syncLog.error(`远端同步清单格式无效，已跳过: ${entry.key}`)
    }
    catch (error) {
      syncLog.error(`远端同步清单读取失败，已尝试回退: ${entry.key}: ${errorMessage(error)}`)
    }
  }
  throw new Error('远端没有可读取的同步清单')
}

/**
 * @description 校验远端同步指针并限制它引用的清单路径。
 * @param value 未信任的指针数据。
 * @returns 指针字段完整且路径位于清单目录时为 true。
 */
function isRemoteManifestPointer(value: unknown): value is RemoteManifestPointer {
  return (
    isRecord(value)
    && (value.format === 1 || value.format === MANIFEST_VERSION)
    && typeof value.generation === 'number'
    && Number.isSafeInteger(value.generation)
    && value.generation >= 0
    && typeof value.commitId === 'string'
    && typeof value.manifestKey === 'string'
    && /^manifests\/\d{12}-\d+-[0-9a-f-]+\.json$/u.test(value.manifestKey)
  )
}

/**
 * @description 检查平铺清单字段、对象摘要和附件内容引用。
 * @param value 待检查的远端数据。
 * @returns 结构符合当前清单格式时为 true。
 */
function isRemoteManifestV1(value: unknown): value is RemoteManifestV1 {
  if (
    !isRecord(value)
    || value.format !== 1
    || typeof value.generation !== 'number'
    || !Number.isSafeInteger(value.generation)
    || value.generation < 0
    || typeof value.commitId !== 'string'
    || !isRecord(value.records)
    || !isRecord(value.files)
  ) {
    return false
  }
  for (const [id, entry] of Object.entries(value.records)) {
    if (
      !/^[a-f0-9]{64}$/u.test(id)
      || !isRecord(entry)
      || typeof entry.table !== 'string'
      || !Array.isArray(entry.primaryKey)
    ) {
      return false
    }
    if (entry.deleted !== true && (typeof entry.hash !== 'string' || !/^[a-f0-9]{64}$/u.test(entry.hash))) {
      return false
    }
  }
  return Object.values(value.files).every(isRemoteFileReference)
}

/**
 * @description 按稳定键复制清单，避免合并时修改解析所得对象。
 * @param manifest 源清单。
 * @returns 保留版本与覆盖升级标识的可修改清单副本。
 */
export function cloneManifest(manifest: RemoteManifest): RemoteManifest {
  return {
    format: MANIFEST_VERSION,
    generation: manifest.generation,
    commitId: manifest.commitId,
    schemaVersion: manifest.schemaVersion,
    schemaUpgradeId: manifest.schemaUpgradeId,
    records: Object.assign(Object.create(null), manifest.records) as Record<string, RemoteRecordRef>,
    files: Object.assign(Object.create(null), manifest.files) as Record<string, RemoteFileRef>,
  }
}

/**
 * @description 创建没有任何已提交文库数据的清单。
 * @returns 空版本清单（文库结构版本为本机当前值，不视为过旧）。
 */
function emptyManifest(): RemoteManifest {
  return {
    format: MANIFEST_VERSION,
    generation: 0,
    commitId: 'empty',
    schemaVersion: SERVER_SCHEMA_VERSION,
    records: Object.create(null) as Record<string, RemoteRecordRef>,
    files: Object.create(null) as Record<string, RemoteFileRef>,
  }
}

/**
 * @description 比较远端清单的记录与附件引用。
 * @param left 第一份清单。
 * @param right 第二份清单。
 * @returns 可提交内容相同时为 true。
 */
export function manifestsEqual(left: RemoteManifest, right: RemoteManifest): boolean {
  return left.schemaVersion === right.schemaVersion
    && left.schemaUpgradeId === right.schemaUpgradeId
    && stableStringify({ records: left.records, files: left.files })
    === stableStringify({ records: right.records, files: right.files })
}

/**
 * @description 写入内容寻址清单页并返回分页清单根对象。
 * @param backend 当前目标的文件访问面。
 * @param manifest 已合并的远端记录与附件引用。
 * @param report 清单页传输进度回调。
 * @returns 可作为不可变清单对象上传的根 JSON 字节。
 */
export async function encodePagedManifest(
  backend: SyncFileBackend,
  manifest: RemoteManifest,
  report?: (progress: SyncProgressUpdate) => void,
): Promise<Uint8Array> {
  const recordPages = await uploadPages(backend, manifest.records, 'records', report)
  const filePages = await uploadPages(backend, manifest.files, 'files', report)
  return new TextEncoder().encode(JSON.stringify({
    format: MANIFEST_VERSION,
    generation: manifest.generation,
    commitId: manifest.commitId,
    schemaVersion: manifest.schemaVersion,
    schemaUpgradeId: manifest.schemaUpgradeId,
    recordPages,
    filePages,
  }))
}

/**
 * @description 解析平铺旧清单或下载并展开分页清单。
 * @param backend 当前目标的文件访问面。
 * @param value 未信任的远端 JSON。
 * @param report 分页清单读取进度回调。
 * @returns 校验并规范化的清单；格式不支持时返回 null。
 * @remarks 平铺格式按文库结构版本 0 处理；分页格式必须声明结构版本。
 */
async function loadManifest(
  backend: SyncFileBackend,
  value: unknown,
  report?: (progress: SyncProgressUpdate) => void,
): Promise<RemoteManifest | null> {
  if (isRemoteManifestV1(value)) {
    return {
      format: MANIFEST_VERSION,
      generation: value.generation,
      commitId: value.commitId,
      schemaVersion: 0,
      records: value.records,
      files: value.files,
    }
  }
  if (
    !isRecord(value) || value.format !== MANIFEST_VERSION
    || typeof value.generation !== 'number' || !Number.isSafeInteger(value.generation) || value.generation < 0
    || typeof value.commitId !== 'string'
    || typeof value.schemaVersion !== 'number' || !Number.isSafeInteger(value.schemaVersion) || value.schemaVersion < 1
    || (value.schemaUpgradeId !== undefined && (typeof value.schemaUpgradeId !== 'string' || !/^[0-9a-f-]{36}$/u.test(value.schemaUpgradeId)))
    || !isPageKeyList(value.recordPages) || !isPageKeyList(value.filePages)
  ) {
    return null
  }

  const records: Record<string, RemoteRecordRef> = Object.create(null) as Record<string, RemoteRecordRef>
  const files: Record<string, RemoteFileRef> = Object.create(null) as Record<string, RemoteFileRef>
  const pageTotal = value.recordPages.length + value.filePages.length
  let pageCompleted = 0
  for (const key of value.recordPages) {
    const page = await readPage(backend, key, 'records')
    if (!page)
      return null
    if (Object.keys(page).some(id => Object.hasOwn(records, id)))
      return null
    Object.assign(records, page)
    pageCompleted += 1
    report?.({
      phase: 'reading',
      completed: pageCompleted,
      total: pageTotal,
      currentItem: key,
      bytesUp: 0,
      bytesDown: 0,
    })
  }
  for (const key of value.filePages) {
    const page = await readPage(backend, key, 'files')
    if (!page)
      return null
    if (Object.keys(page).some(id => Object.hasOwn(files, id)))
      return null
    Object.assign(files, page)
    pageCompleted += 1
    report?.({
      phase: 'reading',
      completed: pageCompleted,
      total: pageTotal,
      currentItem: key,
      bytesUp: 0,
      bytesDown: 0,
    })
  }
  if (!Object.entries(records).every(([id, entry]) => isValidRemoteRecord(id, entry))
    || !Object.values(files).every(isRemoteFileReference)) {
    return null
  }
  return {
    format: MANIFEST_VERSION,
    generation: value.generation,
    commitId: value.commitId,
    schemaVersion: value.schemaVersion,
    schemaUpgradeId: value.schemaUpgradeId,
    records,
    files,
  }
}

/**
 * @description 上传一类清单数据的有序分页。
 * @param backend 当前目标的文件访问面。
 * @param entries 清单项目。
 * @param kind 页内字段名。
 * @param report 清单页传输进度回调。
 * @returns 页面对象键列表。
 */
async function uploadPages<T extends RemoteRecordRef | RemoteFileRef>(
  backend: SyncFileBackend,
  entries: Record<string, T>,
  kind: 'records' | 'files',
  report?: (progress: SyncProgressUpdate) => void,
): Promise<string[]> {
  const keys = Object.keys(entries).sort()
  const pages: string[] = []
  const pageLabel = kind === 'records'
    ? '记录清单页'
    : '附件清单页'
  let page: Record<string, T> = Object.create(null) as Record<string, T>
  let pageBytes = new TextEncoder().encode(`{"${kind}":{}}`).byteLength
  let pageCount = 0
  let completed = 0
  for (const key of keys) {
    const encoded = `${JSON.stringify(key)}:${JSON.stringify(entries[key])}`
    const size = new TextEncoder().encode(encoded).byteLength + (pageCount ? 1 : 0)
    if (pageCount && pageBytes + size > MANIFEST_PAGE_BYTES) {
      pages.push(await uploadPage(backend, page, kind))
      completed += pageCount
      report?.({
        phase: 'publishing',
        completed,
        total: keys.length,
        currentItem: pageLabel,
        bytesUp: 0,
        bytesDown: 0,
      })
      page = Object.create(null) as Record<string, T>
      pageBytes = new TextEncoder().encode(`{"${kind}":{}}`).byteLength
      pageCount = 0
    }
    page[key] = entries[key]
    pageBytes += size
    pageCount += 1
  }
  if (pageCount) {
    pages.push(await uploadPage(backend, page, kind))
    completed += pageCount
    report?.({
      phase: 'publishing',
      completed,
      total: keys.length,
      currentItem: pageLabel,
      bytesUp: 0,
      bytesDown: 0,
    })
  }
  return pages
}

/**
 * @description 将单页清单写入内容寻址对象。
 * @param backend 当前目标的文件访问面。
 * @param entries 当前清单页。
 * @param kind 页内字段名。
 * @returns 清单页对象键。
 */
async function uploadPage<T extends RemoteRecordRef | RemoteFileRef>(
  backend: SyncFileBackend,
  entries: Record<string, T>,
  kind: 'records' | 'files',
): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify({ [kind]: entries }))
  const hash = hashBytes(bytes)
  const key = `manifests/pages/${hash}.json`
  if (await backend.exists(key)) {
    const existing = await backend.download(key)
    if (hashBytes(existing) === hash)
      return key
  }
  await backend.upload(key, bytes, 'application/json')
  return key
}

/**
 * @description 下载并校验一个远端清单页。
 * @param backend 当前目标的文件访问面。
 * @param key 清单页对象键。
 * @param kind 页内字段名。
 * @returns 页内条目；损坏或缺失时返回 null。
 */
async function readPage<T extends RemoteRecordRef | RemoteFileRef>(
  backend: SyncFileBackend,
  key: string,
  kind: 'records' | 'files',
): Promise<Record<string, T> | null> {
  const bytes = await backend.download(key)
  const expectedHash = key.match(/([a-f0-9]{64})\.json$/u)?.[1]
  if (!expectedHash || hashBytes(bytes) !== expectedHash)
    throw new Error('远端清单页摘要校验失败')
  const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes))
  if (!isRecord(parsed) || !isRecord(parsed[kind]))
    return null
  return parsed[kind] as Record<string, T>
}

/**
 * @description 校验分页对象键列表的路径与摘要格式。
 * @param value 未信任的清单字段。
 * @returns 所有对象键均位于分页目录时为 true。
 */
function isPageKeyList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(key => typeof key === 'string' && /^manifests\/pages\/[a-f0-9]{64}\.json$/u.test(key))
}

/**
 * @description 校验分页清单中的记录引用。
 * @param id 稳定记录标识。
 * @param entry 未信任的记录引用。
 * @returns 记录标识与内容地址有效时为 true。
 */
function isValidRemoteRecord(id: string, entry: unknown): entry is RemoteRecordRef {
  return /^[a-f0-9]{64}$/u.test(id) && isRecord(entry) && typeof entry.table === 'string'
    && Array.isArray(entry.primaryKey) && (entry.deleted === true || (typeof entry.hash === 'string' && /^[a-f0-9]{64}$/u.test(entry.hash)))
}
