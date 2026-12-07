/**
 * @description 设置页「代理」分区：整个应用的网络请求使用的代理（HTTP/HTTPS/SOCKS5）；留空跟随系统代理。
 * 文本编辑态为本地 state，失焦保存落库；输入非空时右侧图标按钮用当前值临时探测连通性，结果走 toast。
 */

import { useApp } from '@renderer/app/hooks/useApp'
import { Button } from '@renderer/components/ui/Button'
import { Input } from '@renderer/components/ui/Input'
import SectionCard from '@renderer/components/ui/SectionCard'
import { GroupCaption, SettingRow } from '@renderer/features/settings/ui'
import { saveSetting } from '@renderer/lib/settings'
import { useQueryClient } from '@tanstack/react-query'
import { Activity, Loader } from 'lucide-react'
import { useState } from 'react'
import toast from 'react-hot-toast'

/**
 * @description 设置页「代理」分区。
 */
export default function ProxySettings() {
  const { settings } = useApp()
  const qc = useQueryClient()
  const settingsProxy = String(settings.proxy ?? '')
  const [proxyDraft, setProxyDraft] = useState<{
    settingsValue: string
    value: string
  } | null>(null)
  const proxy = proxyDraft?.settingsValue === settingsProxy
    ? proxyDraft.value
    : settingsProxy
  const [testing, setTesting] = useState(false)

  const save = async (value: string) => {
    await saveSetting({ proxy: value })
    void qc.invalidateQueries({
      queryKey: ['config'],
    })
  }

  const test = async () => {
    setTesting(true)
    try {
      const r = await window.api.proxyTest(proxy.trim())
      if (r.ok) {
        toast.success(`代理可用（${r.ms ?? 0}ms）`)
      }
      else {
        toast.error(`代理不可用：${r.error ?? (r.status != null
          ? `状态 ${r.status}`
          : '未知错误')}`)
      }
    }
    catch (e) {
      toast.error(`代理不可用：${String((e as Error)?.message || e)}`)
    }
    finally {
      setTesting(false)
    }
  }

  return (
    <>
      <GroupCaption>网络代理</GroupCaption>
      <SectionCard>
        <SettingRow
          label="代理地址"
          control={(
            <>
              <Input
                className="min-w-0 flex-1"
                value={proxy}
                placeholder="http://127.0.0.1:7890 或 socks5://127.0.0.1:1080"
                onChange={e => setProxyDraft({ settingsValue: settingsProxy, value: e.target.value })}
                onBlur={() => {
                  const v = proxy.trim()
                  if (v !== String(settings.proxy ?? ''))
                    void save(v)
                }}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="测试代理连通性"
                title="测试代理连通性"
                onClick={() => void test()}
                disabled={!proxy.trim() || testing}
              >
                {testing
                  ? <Loader className="animate-spin" />
                  : <Activity />}
              </Button>
            </>
          )}
        />
      </SectionCard>
    </>
  )
}
