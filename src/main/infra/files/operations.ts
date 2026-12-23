import { type BigIntStats, closeSync, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readSync, renameSync, unlinkSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { fileVersion, physicalIdentity, statVersion } from './version'

const linkFallbackCodes = new Set([
  'EXDEV',
  'ENOSYS',
  'ENOTSUP',
  'EOPNOTSUPP',
  'EPERM',
  'EMLINK',
])

/**
 * @description 在可信根目录内逐段检查父目录，拒绝符号链接。
 * @param root 可信根目录。
 * @param parts 路径片段。
 * @param createParents 仅在明确需要创建目录时启用。
 * @param allowMissingParents 只读检查可接受尚未创建的父目录。
 * @returns 已校验父目录的目标路径，末级名称仍需由调用方检查类型。
 */
export function checkedFilePath(root: string, parts: string[], createParents = false, allowMissingParents = false): string {
  if (!parts.length || parts.some(part => !part || part === '.' || part === '..' || /[\\/]/.test(part)))
    throw new Error('文件路径无效')
  if (!lstatSync(root).isDirectory())
    throw new Error('文件根目录不可用')
  let parent = root
  for (const [index, part] of parts.slice(0, -1).entries()) {
    parent = join(parent, part)
    let stat = lstatSync(parent, { throwIfNoEntry: false })
    if (!stat && createParents) {
      try {
        mkdirSync(parent)
      }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST')
          throw error
      }
      stat = lstatSync(parent, { throwIfNoEntry: false })
    }
    if (!stat && allowMissingParents)
      return join(parent, ...parts.slice(index + 1))
    if (!stat?.isDirectory())
      throw new Error('文件目录不可用')
  }
  const path = join(parent, parts.at(-1)!)
  const target = lstatSync(path, { throwIfNoEntry: false })
  if (target && !target.isFile() && !target.isDirectory())
    throw new Error('文件目标类型不可用')
  return path
}

/**
 * @description 排他发布完整暂存文件，无法硬链接时使用排他复制。
 * @returns 本次发布文件的版本。
 * @remarks 复制期间目标可能可见。暂存文件由调用方清理。
 */
export function publishExclusive(temporary: string, path: string, onCopyCreated?: (identity: string) => void): string {
  const source = lstatSync(temporary, { bigint: true })
  if (!source.isFile())
    throw new Error('暂存文件不可用')
  try {
    linkSync(temporary, path)
  }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (!code || !linkFallbackCodes.has(code))
      throw error
    return copyExclusive(temporary, path, onCopyCreated)
  }
  const current = lstatSync(path, { bigint: true })
  if (!current.isFile() || current.dev !== source.dev || current.ino !== source.ino
    || current.size !== source.size || current.mtimeNs !== source.mtimeNs) {
    throw new Error('发布期间文件已变化')
  }
  return statVersion(current)
}

/**
 * @description 使用排他句柄流式复制独立文件，失败时仅清理仍与本次写入版本一致的文件。
 * @returns 新文件的版本。
 */
export function copyExclusive(temporary: string, path: string, onCreated?: (identity: string) => void): string {
  const source = openSync(temporary, 'r')
  let target: number | undefined
  let written: BigIntStats | undefined
  try {
    const original = fstatSync(source, { bigint: true })
    if (!original.isFile())
      throw new Error('暂存文件不可用')
    target = openSync(path, 'wx', Number(original.mode))
    written = fstatSync(target, { bigint: true })
    if (written.ino)
      onCreated?.(physicalIdentity(written))
    const buffer = Buffer.allocUnsafe(1024 * 1024)
    while (true) {
      const size = readSync(source, buffer, 0, buffer.length, null)
      if (!size)
        break
      let offset = 0
      while (offset < size) {
        const count = writeSync(target, buffer, offset, size - offset)
        if (!count)
          throw new Error('文件复制未完成')
        offset += count
        written = fstatSync(target, { bigint: true })
      }
    }
    fsyncSync(target)
    if (statVersion(fstatSync(source, { bigint: true })) !== statVersion(original)
      || statVersion(lstatSync(path, { bigint: true })) !== statVersion(written)) {
      throw new Error('复制期间文件已变化')
    }
    return statVersion(written)
  }
  catch (error) {
    const current = lstatSync(path, { bigint: true, throwIfNoEntry: false })
    if (written?.ino && current?.isFile() && current.dev === written.dev && statVersion(current) === statVersion(written))
      unlinkSync(path)
    throw error
  }
  finally {
    if (target !== undefined)
      closeSync(target)
    closeSync(source)
  }
}

/**
 * @description 恢复时分块确认未完成的副本仍是原文件的前缀。
 * @returns 两个文件在检查期间未变化且内容匹配时为 true。
 */
export function matchesFilePrefix(source: string, target: string): boolean {
  const sourceVersion = fileVersion(source)
  const targetVersion = fileVersion(target)
  const input = openSync(source, 'r')
  let output: number | undefined
  try {
    output = openSync(target, 'r')
    const length = fstatSync(output).size
    if (length > fstatSync(input).size)
      return false
    const left = Buffer.allocUnsafe(64 * 1024)
    const right = Buffer.allocUnsafe(left.length)
    let remaining = length
    while (remaining) {
      const size = Math.min(remaining, left.length)
      if (readSync(input, left, 0, size, null) !== size || readSync(output, right, 0, size, null) !== size
        || !left.subarray(0, size).equals(right.subarray(0, size))) {
        return false
      }
      remaining -= size
    }
    return fileVersion(source) === sourceVersion && fileVersion(target) === targetVersion
  }
  finally {
    if (output !== undefined)
      closeSync(output)
    closeSync(input)
  }
}

/**
 * @description 复核目标版本后安装暂存文件，缺失目标使用排他发布。
 * @remarks 检查与系统调用之间仍可能发生外部修改，调用方负责清理暂存。
 */
export function installFile(temporary: string, path: string, expectedVersion: string | null): void {
  const current = lstatSync(path, { throwIfNoEntry: false })
  if (current
    ? !current.isFile() || fileVersion(path) !== expectedVersion
    : expectedVersion !== null) {
    throw new Error('目标文件已变化，请重试')
  }
  if (!lstatSync(temporary).isFile())
    throw new Error('暂存文件不可用')
  if (current)
    renameSync(temporary, path)
  else
    publishExclusive(temporary, path)
}
