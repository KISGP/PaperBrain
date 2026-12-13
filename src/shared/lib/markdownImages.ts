/** @description Markdown 图片粘贴设置与附件引用路径规则。 */

import { type MdImagePasteMode } from '@shared/types'

/** 支持作为粘贴附件保存的栅格图片 MIME。 */
export const PASTED_IMAGE_MIME_TO_EXTENSION = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
} as const

/** 粘贴图片在附件根目录下的资源目录名。 */
export const PASTED_IMAGE_FOLDER = '.assets'

const PASTED_IMAGE_PREFIX = 'image-'
const PASTED_IMAGE_EXTENSIONS: readonly string[] = Object.values(PASTED_IMAGE_MIME_TO_EXTENSION)
const PASTED_IMAGE_FILE_NAME_RE = new RegExp(
  `^${PASTED_IMAGE_PREFIX}[\\da-f]{8}(?:-[\\da-f]{4}){3}-[\\da-f]{12}\\.(?:${PASTED_IMAGE_EXTENSIONS.join('|')})$`,
)
const INLINE_IMAGE_RE = /!\[[^\]\n]*\]\(\s*(<[^>\n]*>|[^\s)]+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g
const REFERENCE_IMAGE_RE = /!\[([^\]\n]*)\]\[([^\]\n]*)\]/g
const REFERENCE_DEFINITION_RE = /^ {0,3}\[([^\]\n]+)\]:[ \t]*(<[^>\n]*>|\S+)/gm
const INLINE_CODE_RE = /(`+)[^\n]*?\1/g

/**
 * @description Markdown 中的一处图片引用及其在原串中的位置。
 */
export interface MarkdownImageReference {
  /** 图片地址。 */
  href: string
  /** 地址在原串中的起始偏移。 */
  start: number
  /** 地址在原串中的结束偏移。 */
  end: number
}

/** 默认 Markdown 图片粘贴模式。 */
export const DEFAULT_MD_IMAGE_PASTE_MODE: MdImagePasteMode = 'base64'

/** 单张粘贴图片允许的最大字节数。 */
export const MAX_PASTED_IMAGE_BYTES = 32 * 1024 * 1024

/**
 * @description 将配置值归一为受支持的图片粘贴模式。
 * @param value 未信任的设置值。
 * @returns 有效模式；未知值回退到默认模式。
 */
export function normalizeMdImagePasteMode(value: unknown): MdImagePasteMode {
  return value === 'attachment'
    ? 'attachment'
    : DEFAULT_MD_IMAGE_PASTE_MODE
}

/**
 * @description 按剪贴板 MIME 类型取得图片附件扩展名。
 * @param mimeType 剪贴板图片 MIME 类型。
 * @returns 支持的扩展名；未知类型返回 null。
 */
export function pastedImageExtension(mimeType: string): string | null {
  return PASTED_IMAGE_MIME_TO_EXTENSION[mimeType.toLowerCase() as keyof typeof PASTED_IMAGE_MIME_TO_EXTENSION] ?? null
}

/**
 * @description 按附件扩展名取得粘贴图片的 MIME 类型。
 * @param extension 文件扩展名。
 * @returns 支持的 MIME 类型；未知扩展名返回 null。
 */
export function pastedImageMimeType(extension: string): string | null {
  const normalized = extension.toLowerCase()
  return Object.entries(PASTED_IMAGE_MIME_TO_EXTENSION)
    .find(([, value]) => value === normalized)?.[0] ?? null
}

/**
 * @description 校验由粘贴流程生成的图片文件名。
 * @param fileName 图片文件名。
 * @returns 文件名符合 image-UUID 和栅格格式约定时为 true。
 */
export function isPastedImageFileName(fileName: string): boolean {
  return PASTED_IMAGE_FILE_NAME_RE.test(fileName)
}

/**
 * @description 生成符合粘贴图片命名规则的附件相对路径。
 * @param uuid 图片的唯一标识。
 * @param extension 不含点号的图片扩展名。
 * @returns 资源目录下的图片附件相对路径。
 */
export function buildPastedImageAttachmentPath(uuid: string, extension: string): string {
  const fileName = `${PASTED_IMAGE_PREFIX}${uuid}.${extension}`
  if (!isPastedImageFileName(fileName))
    throw new TypeError('粘贴图片文件名无效')
  return `${PASTED_IMAGE_FOLDER}/${fileName}`
}

/**
 * @description 校验附件路径是否指向 `.assets` 内的粘贴图片。
 * @param filePath 附件目录内的相对路径。
 * @returns 路径符合 `.assets/image-UUID` 和栅格格式约定时为 true。
 */
export function isPastedImageAttachmentPath(filePath: string): boolean {
  const parts = filePath.split('/')
  return parts.length === 2
    && parts[0] === PASTED_IMAGE_FOLDER
    && isPastedImageFileName(parts[1])
}

/**
 * @description 生成相对于当前 Markdown 附件的根目录图片路径。
 * @param documentName 当前文档在论文附件目录中的相对路径；空值表示附件根目录。
 * @param imageFileName 附件目录内的图片相对路径。
 * @returns 使用正斜杠的相对 Markdown 路径。
 */
export function relativePastedImagePath(documentName: string, imageFileName: string): string {
  const documentParts = documentName.replaceAll('\\', '/').split('/').filter(Boolean)
  const depth = Math.max(0, documentParts.length - 1)
  return `${'../'.repeat(depth)}${imageFileName}`
}

/**
 * @description 判断图片链接是否为相对路径，目录边界由调用方在解析时校验。
 * @param href Markdown 图片链接。
 * @returns 链接非空且不含绝对路径前缀、反斜线或协议前缀时返回 true。
 */
export function isRelativeImageHref(href: string): boolean {
  return Boolean(href) && !href.startsWith('/') && !href.includes('\\') && !/^[a-z][a-z\d+.-]*:/i.test(href)
}

/**
 * @description 将文档中的粘贴图片相对路径还原为附件目录内的图片路径。
 * @param src Markdown 图片路径。
 * @param documentName 当前文档在论文附件目录中的相对路径；空值表示附件根目录。
 * @returns 路径指向受支持的 `.assets` 粘贴图片时返回附件相对路径，否则返回 null。
 */
export function pastedImageFileNameFromPath(src: string, documentName: string): string | null {
  if (!isRelativeImageHref(src))
    return null

  const documentParts = documentName.replaceAll('\\', '/').split('/').filter(Boolean)
  const resolved = documentParts.slice(0, -1)
  for (const part of src.split('/')) {
    if (!part || part === '.')
      continue
    if (part === '..') {
      if (resolved.length === 0)
        return null
      resolved.pop()
      continue
    }
    resolved.push(part)
  }

  return resolved.length === 2 && isPastedImageAttachmentPath(resolved.join('/'))
    ? resolved.join('/')
    : null
}

/**
 * @description 把参考定义的标签归一为 CommonMark 的比较键。
 * @param label 定义或引用处的标签文本。
 * @returns 去除首尾空白、折叠内部空白并小写的标签。
 */
function normalizeLinkLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase()
}

/**
 * @description 计算匹配文本中目标地址的实际范围并去掉尖括号。
 * @param start 目标在原文中的绝对起始偏移。
 * @param target 正则捕获的地址原文（可能带尖括号）。
 * @returns 去除包装后的地址与偏移；空地址返回 null。
 */
function hrefRange(start: number, target: string): MarkdownImageReference | null {
  if (!target)
    return null
  const bracketed = target.startsWith('<') && target.endsWith('>')
  const href = bracketed
    ? target.slice(1, -1)
    : target
  if (!href)
    return null
  return {
    href,
    start: start + (bracketed
      ? 1
      : 0),
    end: start + target.length - (bracketed
      ? 1
      : 0),
  }
}

/**
 * @description 遮蔽围栏代码块与行内代码，保持字符偏移不变。
 * @param markdown Markdown 源。
 * @returns 等长字符串，代码区字符替换为空格。
 */
function maskMarkdownCode(markdown: string): string {
  const masked = markdown.split('')
  let fence: string | null = null
  let fenceLength = 0
  let lineStart = 0
  let lineEnd = markdown.indexOf('\n')
  while (lineStart <= markdown.length) {
    const end = lineEnd === -1
      ? markdown.length
      : lineEnd
    const line = markdown.slice(lineStart, end)
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    const blank = fence !== null || marker !== null
    if (marker) {
      if (fence === null) {
        fence = marker[1][0]
        fenceLength = marker[1].length
      }
      else if (marker[1][0] === fence && marker[1].length >= fenceLength) {
        fence = null
        fenceLength = 0
      }
    }
    if (blank) {
      for (let index = lineStart; index < end; index += 1)
        masked[index] = ' '
    }
    if (lineEnd === -1)
      break
    lineStart = lineEnd + 1
    lineEnd = markdown.indexOf('\n', lineStart)
  }
  return masked.join('').replace(INLINE_CODE_RE, match => ' '.repeat(match.length))
}

/**
 * @description 列出 Markdown 中的图片引用。
 * @param markdown Markdown 源。
 * @param imagesOnly 仅列出实际使用的图片引用（行内与引用式），不含参考定义中未被图片使用的目标。
 * @returns 按起始偏移排序并去重的引用清单。
 * @remarks 围栏代码块与行内代码内的写法不计入；引用式图片经参考定义解析出真实地址。
 */
export function findMarkdownImageReferences(markdown: string, imagesOnly = false): MarkdownImageReference[] {
  const masked = maskMarkdownCode(markdown)
  const definitions = new Map<string, MarkdownImageReference>()
  const references: MarkdownImageReference[] = []

  for (const match of masked.matchAll(REFERENCE_DEFINITION_RE)) {
    const target = match[2]
    const offset = match[0].indexOf(target, match[0].indexOf(']:') + 2)
    if (match.index === undefined || offset === -1)
      continue
    const range = hrefRange(match.index + offset, target)
    if (range)
      definitions.set(normalizeLinkLabel(match[1]), range)
  }

  for (const match of masked.matchAll(INLINE_IMAGE_RE)) {
    const target = match[1]
    const offset = match[0].indexOf(target, match[0].indexOf('](') + 2)
    if (match.index === undefined || offset === -1)
      continue
    const range = hrefRange(match.index + offset, target)
    if (range)
      references.push(range)
  }

  if (imagesOnly) {
    for (const match of masked.matchAll(REFERENCE_IMAGE_RE)) {
      const definition = definitions.get(normalizeLinkLabel(match[2] || match[1]))
      if (definition)
        references.push(definition)
    }
  }
  else {
    references.push(...definitions.values())
  }

  const seen = new Set<number>()
  return references
    .sort((a, b) => a.start - b.start)
    .filter((reference) => {
      if (seen.has(reference.start))
        return false
      seen.add(reference.start)
      return true
    })
}
