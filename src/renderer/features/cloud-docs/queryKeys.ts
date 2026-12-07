import { CLOUD_DOCS_PROVIDER } from '@shared/cloudDocs/provider'

const feishu = [CLOUD_DOCS_PROVIDER.feishu] as const
const feishuData = [...feishu, 'data'] as const
const feishuDocuments = [...feishuData, 'documents'] as const
const feishuFolders = [...feishuDocuments, 'folder'] as const
const google = [CLOUD_DOCS_PROVIDER.google] as const
const tencent = [CLOUD_DOCS_PROVIDER.tencent] as const
const tencentDocuments = [...tencent, 'documents'] as const
const tencentSmart = [...tencent, 'smart'] as const

/**
 * @description 云文档查询键与用于批量失效的父级前缀。
 */
export const cloudDocsQueryKeys = {
  feishu: {
    status: [...feishu, 'status'] as const,
    registration: [...feishu, 'registration'] as const,
    connect: [...feishu, 'connect'] as const,
    data: feishuData,
    documents: feishuDocuments,
    folders: feishuFolders,
    folder: (id?: string) => [...feishuFolders, id] as const,
    search: (text: string) => [...feishuDocuments, 'search', text] as const,
    wikiSpaces: [...feishuData, 'wiki-spaces'] as const,
    wikiNodes: (spaceId: string, nodeId?: string) => [
      ...feishuData,
      'wiki-nodes',
      spaceId,
      nodeId,
    ] as const,
  },
  google: {
    status: [...google, 'status'] as const,
    documents: [...google, 'documents'] as const,
  },
  tencent: {
    status: [...tencent, 'status'] as const,
    documents: tencentDocuments,
    folder: (id?: string) => [...tencentDocuments, 'folder', id] as const,
    smartDocuments: tencentSmart,
    smartDocument: (id: string) => [...tencentSmart, id] as const,
  },
}

/**
 * @description 附件上传会变更的文档查询范围。
 */
export const uploadedDocumentQueryKeys = {
  [CLOUD_DOCS_PROVIDER.feishu]: cloudDocsQueryKeys.feishu.documents,
  [CLOUD_DOCS_PROVIDER.google]: cloudDocsQueryKeys.google.documents,
  [CLOUD_DOCS_PROVIDER.tencent]: cloudDocsQueryKeys.tencent.documents,
}
