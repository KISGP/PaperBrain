/**
 * @description 设置页 Markdown 图片粘贴方式：保留 Base64 内嵌或保存到论文附件 `.assets` 目录。
 */

import { useApp } from '@renderer/app/hooks/useApp'
import { Button } from '@renderer/components/ui/Button'
import SectionCard from '@renderer/components/ui/SectionCard'
import Switch from '@renderer/components/ui/Switch'
import PastedImageCleanupDialog from '@renderer/features/settings/components/editor/PastedImageCleanupDialog'
import { GroupCaption, SettingRow } from '@renderer/features/settings/ui'
import { saveSetting } from '@renderer/lib/settings'
import { normalizeMdImagePasteMode } from '@shared/lib/markdownImages'
import { type MdImagePasteMode } from '@shared/types'
import { useState } from 'react'

/**
 * @description Markdown 图片粘贴设置卡片。
 */
export default function MdImagePasteCard() {
  const { settings } = useApp()
  const [saving, setSaving] = useState(false)
  const [cleanupOpen, setCleanupOpen] = useState(false)
  const mode = normalizeMdImagePasteMode(settings.mdImagePasteMode)
  const nextMode = mode === 'attachment'
    ? 'base64'
    : 'attachment'

  const saveMode = async (next: MdImagePasteMode) => {
    if (saving || next === mode) {
      return
    }
    setSaving(true)
    try {
      await saveSetting({ mdImagePasteMode: next })
    }
    finally {
      setSaving(false)
    }
  }

  return (
    <>
      <GroupCaption>图片粘贴</GroupCaption>
      <SectionCard>
        <SettingRow
          label="粘贴图片保存到附件"
          description="开启后，笔记和白板中的粘贴图片保存到论文 .assets 目录并使用相对路径；关闭后以内嵌 Base64 插入。"
          control={(
            <Switch
              label="粘贴图片保存到附件"
              checked={mode === 'attachment'}
              disabled={saving}
              onChange={() => void saveMode(nextMode)}
            />
          )}
        />
        <SettingRow
          label="清理未引用图片"
          description="扫描已保存的笔记和白板，手动选择不再引用的粘贴图片并移入回收站。"
          control={(
            <Button type="button" variant="ghost" onClick={() => setCleanupOpen(true)}>
              扫描图片
            </Button>
          )}
        />
      </SectionCard>
      <PastedImageCleanupDialog open={cleanupOpen} onClose={() => setCleanupOpen(false)} />
    </>
  )
}
