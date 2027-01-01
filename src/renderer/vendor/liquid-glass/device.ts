import { useSyncExternalStore } from 'react'
import { useUiStyle } from '@renderer/themes/runtime'

const subscribers = new Set<() => void>()
let current: Device | null = null
let canvas: HTMLCanvasElement | null = null
let failed = false
const reduced = window.matchMedia('(prefers-reduced-transparency: reduce), (forced-colors: active)')

class Device {
  private queue = new Set<FrameRequestCallback>()
  private raf = 0
  private lifetime = new AbortController()
  constructor(readonly gl: WebGL2RenderingContext) {}

  schedule = (fn: FrameRequestCallback) => {
    if (this.lifetime.signal.aborted) return 0
    this.queue.add(fn)
    return this.raf ||= requestAnimationFrame(time => {
      this.raf = 0
      const work = [...this.queue]
      this.queue.clear()
      for (const draw of work) {
        if (this.lifetime.signal.aborted) break
        try { draw(time) } catch (error) { failGlass(error) }
      }
    })
  }

  listen = <K extends keyof WindowEventMap>(target: EventTarget, type: K, callback: (event: WindowEventMap[K]) => void, options?: AddEventListenerOptions | boolean) => {
    target.addEventListener(type, callback as EventListener, {
      ...(typeof options === 'boolean' ? { capture: options } : options),
      signal: this.lifetime.signal,
    })
  }

  observe = (callback: MutationCallback) => {
    const observer = new MutationObserver(callback)
    this.lifetime.signal.addEventListener('abort', () => observer.disconnect())
    return observer
  }

  dispose() {
    this.lifetime.abort()
    cancelAnimationFrame(this.raf)
    this.queue.clear()
  }
}

function publish(next: Device | null) {
  current?.dispose()
  current = next
  subscribers.forEach(fn => fn())
}

function start() {
  if (!subscribers.size || canvas || failed || reduced.matches) return
  const source = document.createElement('canvas')
  let gl: WebGL2RenderingContext | null
  try {
    gl = source.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false })
  } catch (error) {
    console.warn('Glass context unavailable', error)
    return
  }
  if (!gl) {
    console.warn('WebGL2 unavailable, using CSS controls')
    return
  }
  canvas = source
  source.addEventListener('webglcontextlost', event => {
    if (canvas !== source) return
    event.preventDefault()
    publish(null)
  })
  source.addEventListener('webglcontextrestored', () => {
    if (canvas === source && !failed) publish(new Device(gl))
  })
  publish(new Device(gl))
}

function release() {
  const previous = current
  canvas = null
  failed = false
  publish(null)
  previous?.gl.getExtension('WEBGL_lose_context')?.loseContext()
}

function refresh() {
  if (reduced.matches || failed) release()
  start()
}

function subscribe(fn: () => void) {
  subscribers.add(fn)
  if (subscribers.size === 1) {
    reduced.addEventListener('change', refresh)
    window.addEventListener('focus', refresh)
    start()
  }
  return () => {
    subscribers.delete(fn)
    queueMicrotask(() => {
      if (subscribers.size) return
      reduced.removeEventListener('change', refresh)
      window.removeEventListener('focus', refresh)
      release()
    })
  }
}

const ignore = () => () => {}
/**
 * @description 玻璃组件共享文档设备，恢复时重新挂载绘制层。
 */
export function useGlassDevice() {
  const glass = useUiStyle() === 'glass'
  return useSyncExternalStore(glass ? subscribe : ignore, () => glass ? current : null)
}

/**
 * @description 获取已挂载的渲染设备。
 */
export function glassDevice() { return current }

/**
 * @description 着色器或绘制失败时恢复普通控件。
 */
export function failGlass(error: unknown) {
  console.warn('Glass rendering failed', error)
  const previous = current
  failed = true
  canvas = null
  publish(null)
  previous?.gl.getExtension('WEBGL_lose_context')?.loseContext()
}
