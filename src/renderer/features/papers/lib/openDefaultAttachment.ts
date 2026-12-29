import { useAttachmentsStore } from '@renderer/features/papers/store/attachments'
import { opensInReader } from '@shared/lib/attachmentKinds'
import { type AttachmentFile } from '@shared/types'
import toast from 'react-hot-toast'
import { defaultAttachmentOf } from './paper'

const opening = new Set<string>()

/**
 * @description 网格与详情共用的附件打开入口，同一篇论文的打开请求在完成前不重复提交。
 * @param id 论文标识。
 * @param attachment 详情面板已选出的默认附件，网格按需查询。
 */
export async function openDefaultAttachment(id: string, attachment?: AttachmentFile): Promise<void> {
  if (opening.has(id))
    return
  opening.add(id)
  try {
    if (!attachment) {
      const entry = useAttachmentsStore.getState().byId[id]
      const cached = entry?.status === 'ok'
        ? defaultAttachmentOf(entry.files)
        : null
      attachment = cached ?? await window.api.defaultAttachment(id) ?? undefined
    }
    if (!attachment) {
      toast('暂无可打开的附件')
      return
    }
    const { fileName } = attachment
    if (opensInReader(fileName))
      await window.api.openReader(id, fileName, undefined, true)
    else
      await window.api.openAttachment(id, fileName)
  }
  catch (error) {
    toast.error(error instanceof Error
      ? error.message
      : String(error))
  }
  finally {
    opening.delete(id)
  }
}
