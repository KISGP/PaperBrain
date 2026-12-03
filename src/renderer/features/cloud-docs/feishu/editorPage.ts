import type { FeishuComponentAuth } from '@shared/cloudDocs/feishu'

interface EditorOptions {
  mount: HTMLElement
  src: string
  auth: FeishuComponentAuth & { jsApiList: string[] }
  onMountSuccess: () => void
  onMountTimeout: () => void
  onAuthError: (error: unknown) => void
  onError: (error: unknown) => void
}

const editor = window as Window & {
  DocComponentSdk?: new (options: EditorOptions) => { start: () => Promise<void> }
  mountFeishuEditor?: (setup: { auth: FeishuComponentAuth, src: string }) => Promise<string | null>
}

function errorCode(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = error.code
    if ((typeof code === 'number' || typeof code === 'string') && /^[\w-]{1,24}$/.test(String(code)))
      return `（${code}）`
  }
  return ''
}

editor.mountFeishuEditor = ({ auth, src }) => new Promise((resolve) => {
  const timeout = window.setTimeout(finish, 30_000, '飞书编辑器加载超时，请检查网络后重试。')
  function finish(error: string | null): void {
    window.clearTimeout(timeout)
    resolve(error)
  }
  const script = document.createElement('script')
  script.src = 'https://sf1-scmcdn-cn.feishucdn.com/obj/feishu-static/docComponentSdk/lib/1.0.13.js'
  script.onerror = () => finish('无法加载飞书编辑器脚本，请检查网络后重试。')
  script.onload = () => {
    const mount = document.getElementById('mount')
    if (!mount || !editor.DocComponentSdk) {
      finish('飞书编辑器脚本初始化失败。')
      return
    }
    const fail = (error: unknown) => finish(`飞书编辑器加载失败${errorCode(error)}。请检查文档权限后重试。`)
    try {
      const component = new editor.DocComponentSdk({
        mount,
        src,
        auth: {
          ...auth,
          jsApiList: ['DocsComponent'],
        },
        onMountSuccess: () => finish(null),
        onMountTimeout: () => finish('飞书文档加载超时，请检查文档权限或网络。'),
        onAuthError: error => finish(`飞书编辑器鉴权失败${errorCode(error)}。请检查组件权限和当前页面来源。`),
        onError: fail,
      })
      void component.start().catch(fail)
    }
    catch (error) {
      fail(error)
    }
  }
  document.head.appendChild(script)
})
