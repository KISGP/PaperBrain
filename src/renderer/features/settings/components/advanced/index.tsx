/**
 * @description 设置页高级分类：存储位置与运行日志入口。
 */

import { Button } from '@renderer/components/ui/Button'
import SectionCard from '@renderer/components/ui/SectionCard'
import StorageLocationCard from '@renderer/features/settings/components/advanced/StorageLocation'
import { SettingRow } from '@renderer/features/settings/ui'
import { logger } from '@renderer/lib/logger'
import { FolderOpen } from 'lucide-react'

/**
 * @description 高级分类：存储位置与运行日志入口。
 */
export default function AdvancedPanel() {
  return (
    <>
      <StorageLocationCard />
      <div className="h-4" />
      <SectionCard>
        <SettingRow
          label="日志"
          control={(
            <Button
              variant="ghost"
              type="button"
              className="flex-none"
              onClick={() => {
                void window.api
                  .openLogs()
                  .catch(e =>
                    logger().error(
                      '[settings] open logs failed',
                      e instanceof Error
                        ? e.stack
                        : String(e),
                    ),
                  )
              }}
            >
              <FolderOpen strokeWidth={1.75} />
              打开日志文件夹
            </Button>
          )}
        />
      </SectionCard>
    </>
  )
}
