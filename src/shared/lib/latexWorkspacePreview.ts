/**
 * @description LaTeX 工作区预览支持的媒体类型。
 */

export const LATEX_WORKSPACE_PREVIEW_TYPES = {
  pdf: { kind: 'pdf', mimeType: 'application/pdf' },
  png: { kind: 'image', mimeType: 'image/png' },
  jpg: { kind: 'image', mimeType: 'image/jpeg' },
  jpeg: { kind: 'image', mimeType: 'image/jpeg' },
  gif: { kind: 'image', mimeType: 'image/gif' },
  webp: { kind: 'image', mimeType: 'image/webp' },
  bmp: { kind: 'image', mimeType: 'image/bmp' },
} as const

/**
 * @description LaTeX 工作区中可预览文件的显示信息。
 */
export type LatexWorkspacePreviewInfo
  = (typeof LATEX_WORKSPACE_PREVIEW_TYPES)[keyof typeof LATEX_WORKSPACE_PREVIEW_TYPES]

/**
 * @description 按扩展名识别 LaTeX 工作区支持预览的文件类型。
 * @param fileName 工作区内的相对文件路径。
 * @returns 图片或 PDF 的预览信息；不支持时返回 null。
 */
export function getLatexWorkspacePreviewInfo(
  fileName: string,
): LatexWorkspacePreviewInfo | null {
  const baseName = fileName.slice(fileName.lastIndexOf('/') + 1)
  const extensionIndex = baseName.lastIndexOf('.')
  if (extensionIndex <= 0)
    return null
  const extension = baseName.slice(extensionIndex + 1).toLowerCase()
  return LATEX_WORKSPACE_PREVIEW_TYPES[
    extension as keyof typeof LATEX_WORKSPACE_PREVIEW_TYPES
  ] ?? null
}
