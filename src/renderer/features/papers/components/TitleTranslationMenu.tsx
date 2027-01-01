import * as Menu from '@radix-ui/react-dropdown-menu'
import { useApp } from '@renderer/app/hooks/useApp'
import { Button } from '@renderer/components/ui/Button'
import ConfirmDialog from '@renderer/components/widget/ConfirmDialog'
import { useListColumnsStore } from '@renderer/features/papers/store/listColumns'
import { cn } from '@renderer/lib/cn'
import { useProjectProgress } from '@renderer/store/projectProgress'
import { TitleTranslationMenu as skin } from '@renderer/themes/parts/papers'
import { MENU_PANEL_CLS, MENU_SEPARATOR_CLS, menuItemCls } from '@renderer/themes/shared/menu'
import Surface from '@renderer/themes/Surface'
import { type PaperFilter, type TitleBatchAction } from '@shared/types'
import { Eye, EyeOff, Languages, RefreshCw, RotateCcw } from 'lucide-react'
import { useState } from 'react'
import toast from 'react-hot-toast'

export function TitleTranslationMenu({ filter }: { filter: PaperFilter | null }) {
  const { groups, tags } = useApp()
  const scopeName = (scope: PaperFilter | null) => {
    if (scope?.groupId)
      return `分组「${groups.find(g => g.id === scope.groupId)?.name ?? '已删除'}」`
    if (scope?.tagId)
      return `标签「${tags.find(t => t.id === scope.tagId)?.name ?? '已删除'}」（含子标签）`
    return '整个文库'
  }
  const hidden = useListColumnsStore(s => s.hidden.includes('titleTranslation'))
  const status = useProjectProgress(s => s.titleBatch)
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)

  const run = async (action: TitleBatchAction) => {
    setBusy(true)
    try {
      const result = await window.api.titleBatch(action, filter)
      if (result.total === 0)
        toast('没有需要翻译的标题')
      setConfirm(false)
    }
    catch (error) {
      toast.error(String(error))
    }
    finally {
      setBusy(false)
    }
  }
  const running = status?.state === 'running'
  const disabled = running || busy
  const sameScope = status?.filter?.groupId === filter?.groupId && status?.filter?.tagId === filter?.tagId
  const scope = scopeName(filter)
  return (
    <>
      <Menu.Root>
        <Menu.Trigger asChild>
          <Button variant="ghost" size="icon-sm" title="标题翻译" aria-label="标题翻译" className={cn('[-webkit-app-region:no-drag]', skin.action)}>
            <Languages />
          </Button>
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Content align="start" sideOffset={6} className={MENU_PANEL_CLS}>
            <Surface variant="menu" />
            <Menu.Label className={cn('flex items-center justify-between', skin.MenuLabel)}>
              标题翻译
              <span className={cn('max-w-56', skin.spanFontNormal)} title={scope}>{scope}</span>
            </Menu.Label>
            <Menu.Item className={menuItemCls(false)} disabled={disabled} onSelect={() => void run('missing')}>
              <Languages size={14} />
              仅翻译缺失项
            </Menu.Item>
            <Menu.Item className={menuItemCls(false)} disabled={disabled} onSelect={() => setConfirm(true)}>
              <RefreshCw size={14} />
              重新翻译全部标题
            </Menu.Item>
            {sameScope && status && !running && status.failed > 0 && (
              <Menu.Item className={menuItemCls(false)} disabled={busy} onSelect={() => void run('retry')}>
                <RotateCcw size={14} />
                重试失败项
              </Menu.Item>
            )}
            <Menu.Separator className={MENU_SEPARATOR_CLS} />
            <Menu.Item className={menuItemCls(false)} onSelect={() => useListColumnsStore.getState().toggleColumn('titleTranslation')}>
              {hidden
                ? <Eye size={14} />
                : <EyeOff size={14} />}
              {hidden ? '显示标题翻译列' : '隐藏标题翻译列'}
            </Menu.Item>
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>
      {confirm && (
        <ConfirmDialog title="重新翻译全部标题？" confirmText="重新翻译" busy={disabled} onConfirm={() => void run('all')} onCancel={() => setConfirm(false)}>
          <p className={skin.secondary}>
            将使用当前句子翻译引擎处理
            {scopeName(filter)}
            中的全部论文。翻译成功后，手动编辑的译文也会被覆盖。取消任务不会撤销已完成的翻译。
          </p>
        </ConfirmDialog>
      )}
    </>
  )
}
