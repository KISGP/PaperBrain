import { FileWarning } from 'lucide-react'
// 阅读窗 excalidraw 画布标签：懒加载编辑器 chunk + 自动保存（防抖 800ms，与笔记同一套）。
// 不挂 PDF worker、批注与阅读进度采集；写失败 toast + 日志。
// agent 协作：canvas-changed（agent 写盘后以文件为准重载）与 canvas-render-request（渲染 PNG 回传）。
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { listen } from '@/lib/ipc'
import { logger } from '@/lib/logger'
import { useResolvedTheme } from '@/lib/theme'
import ReaderLoading from './ReaderLoading'

/**
 * @description 编辑器重依赖 chunk（dynamic import 代码分割：只有打开画布标签才下载）。
 */
const ExcalidrawEditor = lazy(() => import('./ExcalidrawEditor'))

/**
 * @description 编辑停止到落盘的防抖间隔。
 */
const AUTOSAVE_MS = 800

interface Props {
  /** 论文条目 id（附件夹定位） */
  paperId: string
  /** 附件夹内画布文件名（.excalidraw） */
  fileName: string
}

interface CanvasChangedPayload { paperId: string, fileName: string }
interface RenderRequestPayload { callId: string, paperId: string, fileName: string }

/**
 * @description Blob 转纯 base64（分块拼接避免 String.fromCharCode 爆栈）。
 */
async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let bin = ''
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  return btoa(bin)
}

/**
 * @description 场景文本合法性校验（elements 数组即最低结构要求）；损坏返回错误说明，合法返回 null。
 *  损坏文件拒绝进编辑器：空画布一旦编辑即被自动保存覆盖，损坏内容将永久丢失。
 */
function sceneParseError(text: string): string | null {
  try {
    const parsed = JSON.parse(text) as { elements?: unknown } | null
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.elements)) {
      return '场景结构缺失'
    }
    return null
  }
  catch {
    return 'JSON 解析失败'
  }
}

export default function ReaderExcalidraw({ paperId, fileName }: Props) {
  const [status, setStatus] = useState<'loading' | 'ok' | 'error'>('loading')
  const [error, setError] = useState('')
  /** 加载时的文件内容 → 编辑器初始 scene；rev 变化强制重挂（agent 写盘后的重载） */
  const [sceneText, setSceneText] = useState('')
  const [rev, setRev] = useState(0)
  // 最新 scene（flush 用，不经 state）；dirty 标记是否有未落盘修改
  const sceneRef = useRef('')
  const dirtyRef = useRef(false)
  const savingRef = useRef(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** flush 在途时到达的 agent 重载请求（写完立即执行，避免旧内容回写覆盖 agent 的新写） */
  const pendingReloadRef = useRef(false)
  // flush 与 scheduleFlush/reloadFromDisk 互相引用（回调身份须稳定），经 ref 解环
  const scheduleFlushRef = useRef<() => void>(() => {})
  const reloadFromDiskRef = useRef<() => void>(() => {})

  /** 立即落盘（幂等）：无未保存内容或在写中则跳过；写完仍有新变更则续延一次 */
  const flush = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    if (!dirtyRef.current || savingRef.current)
      return
    savingRef.current = true
    window.api
      .writeText(paperId, fileName, sceneRef.current)
      .then(() => {
        dirtyRef.current = false
      })
      .catch((e) => {
        const msg = String((e as Error)?.message || e)
        logger().error(`[canvas] 画布保存失败 ${fileName}: ${msg}`)
        toast.error(`画布保存失败：${msg}`)
      })
      .finally(() => {
        savingRef.current = false
        if (dirtyRef.current)
          scheduleFlushRef.current()
        if (pendingReloadRef.current) {
          pendingReloadRef.current = false
          reloadFromDiskRef.current()
        }
      })
  }, [paperId, fileName])

  /** 防抖调度：每次变更重置计时 */
  const scheduleFlush = useCallback(() => {
    if (timerRef.current)
      clearTimeout(timerRef.current)
    timerRef.current = setTimeout(flush, AUTOSAVE_MS)
  }, [flush])
  scheduleFlushRef.current = scheduleFlush

  /** 从磁盘重载场景（agent 写盘后）：丢弃未落盘本地变更与防抖计时，重挂编辑器以文件为准 */
  const reloadFromDisk = useCallback(() => {
    if (savingRef.current) {
      pendingReloadRef.current = true
      return
    }
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    dirtyRef.current = false
    window.api
      .readText(paperId, fileName)
      .then((text) => {
        const bad = sceneParseError(text)
        if (bad) {
          logger().error(`[canvas] 画布文件损坏，拒绝进入编辑 ${fileName}: ${bad}`)
          setError(`画布文件损坏（${bad}）。已阻止编辑以防覆盖原内容，请用外部编辑器检查该文件。`)
          setStatus('error')
          return
        }
        sceneRef.current = text
        setSceneText(text)
        setRev(v => v + 1)
        setStatus('ok')
      })
      .catch((e) => {
        logger().error(`[canvas] 画布重载失败 ${fileName}: ${String((e as Error)?.message || e)}`)
      })
  }, [paperId, fileName])
  reloadFromDiskRef.current = reloadFromDisk

  /** 截图渲染：读文件场景（文件即真相）→ exportToBlob → base64 回填主进程等待 */
  const handleRenderRequest = useCallback(
    async (p: RenderRequestPayload) => {
      const fail = (reason: string) => {
        void window.api.canvasRenderResolve({ callId: p.callId, ok: false, reason })
      }
      try {
        let scene: { elements?: unknown, appState?: Record<string, unknown>, files?: Record<string, unknown> }
        try {
          scene = JSON.parse(await window.api.readText(paperId, p.fileName)) as typeof scene
        }
        catch {
          return fail('画布场景解析失败')
        }
        if (!scene || !Array.isArray(scene.elements))
          return fail('画布场景解析失败')
        // excalidraw 0.18 的 d.ts 入口 import .scss 无模块声明，包类型整体解析失败（error type）；
        // 在此边界收窄到本链路使用的 exportToBlob 形态
        const { exportToBlob } = (await import('@excalidraw/excalidraw')) as {
          exportToBlob: (options: {
            elements: unknown[]
            appState?: Record<string, unknown>
            files?: Record<string, unknown>
            mimeType?: string
          }) => Promise<Blob>
        }
        const blob = await exportToBlob({
          elements: scene.elements,
          appState: {
            ...(scene.appState ?? {}),
            exportBackground: true,
            viewBackgroundColor: (scene.appState?.viewBackgroundColor) || '#ffffff',
          },
          files: scene.files ?? {},
          mimeType: 'image/png',
        })
        const data = await blobToBase64(blob)
        void window.api.canvasRenderResolve({
          callId: p.callId,
          ok: true,
          image: { data, mimeType: 'image/png' },
        })
      }
      catch (e) {
        fail(String((e as Error)?.message || e))
      }
    },
    [paperId],
  )

  useEffect(() => {
    let alive = true
    let unChanged: (() => void) | undefined
    let unRender: (() => void) | undefined
    window.api
      .readText(paperId, fileName)
      .then((text) => {
        if (!alive)
          return
        const bad = sceneParseError(text)
        if (bad) {
          logger().error(`[canvas] 画布文件损坏，拒绝进入编辑 ${fileName}: ${bad}`)
          setError(`画布文件损坏（${bad}）。已阻止编辑以防覆盖原内容，请用外部编辑器检查该文件。`)
          setStatus('error')
          return
        }
        setSceneText(text)
        sceneRef.current = text
        setStatus('ok')
      })
      .catch((e) => {
        if (!alive)
          return
        setError(String((e as Error)?.message || e))
        setStatus('error')
      })
    void (() => {
      const u1 = listen<CanvasChangedPayload>('canvas-changed', (ev) => {
        const p = ev.payload
        if (!p || p.paperId !== paperId || p.fileName !== fileName)
          return
        reloadFromDisk()
      })
      if (!alive) {
        u1()
        return
      }
      unChanged = u1
      const u2 = listen<RenderRequestPayload>('canvas-render-request', (ev) => {
        const p = ev.payload
        if (!p || p.paperId !== paperId || p.fileName !== fileName)
          return
        void handleRenderRequest(p)
      })
      if (!alive) {
        u2()
        return
      }
      unRender = u2
    })()
    // 页面隐藏（关窗/关签前兆）即提前 flush，缩小防抖窗口内丢改动的边界
    const onPageHide = () => flush()
    window.addEventListener('pagehide', onPageHide)
    return () => {
      alive = false
      window.removeEventListener('pagehide', onPageHide)
      try {
        unChanged?.()
        unRender?.()
      }
      catch {
        /* ignore */
      }
      // 卸载（关标签）时尽力 flush 在途变更（异步 IPC 不保证送达，与笔记同边界）
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
      if (dirtyRef.current && !savingRef.current) {
        void window.api
          .writeText(paperId, fileName, sceneRef.current)
          .catch((e) => {
            logger().error(`[canvas] 关签 flush 失败 ${fileName}: ${String((e as Error)?.message || e)}`)
            toast.error(`画布关闭前保存失败：${String((e as Error)?.message || e)}`)
          })
      }
    }
    // eslint-disable-next-line react/exhaustive-deps
  }, [paperId, fileName])

  const theme = useResolvedTheme()

  if (status === 'error') {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 bg-win">
        <FileWarning size={24} className="text-danger-text" />
        <div className="text-base text-text">无法打开此画布</div>
        <div className="max-w-xl break-words px-10 text-center text-sm text-faint">{error}</div>
      </div>
    )
  }
  if (status === 'loading') {
    return <ReaderLoading label="正在加载画布…" />
  }
  return (
    <div className="h-full bg-win">
      <Suspense fallback={<ReaderLoading label="正在加载画布…" />}>
        <ExcalidrawEditor
          key={rev}
          sceneText={sceneText}
          theme={theme}
          onChange={(text) => {
            sceneRef.current = text
            dirtyRef.current = true
            scheduleFlush()
          }}
        />
      </Suspense>
    </div>
  )
}
