'use client'

import { useCallback, useEffect, useRef } from 'react'

import { getGlassRuntime } from './runtime'
import { failGlass, glassDevice, useGlassDevice } from '../../device'
import type { GlassViewHandle, GlassViewSpec, GlassViewStats } from './runtime'

/**
 * Registers a canvas with the shared glass renderer. The spec is read fresh every
 * frame, so callers keep animation state in refs and simply return a new spec.
 */
export function useGlassCanvas(spec: GlassViewSpec) {
  const device = useGlassDevice()
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const specRef = useRef(spec)
  specRef.current = spec
  const handle = useRef<GlassViewHandle | null>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    let disposed = false
    if (!device) return
    getGlassRuntime()
      .then(runtime => disposed ? null : runtime.createView(canvas, () => specRef.current))
      .then((view) => {
        if (!view) return
        if (disposed) view.dispose()
        else handle.current = view
      })
      .catch((error) => { if (!disposed && device === glassDevice()) failGlass(error) })
    return () => {
      disposed = true
      handle.current?.dispose()
      handle.current = null
    }
  }, [device])

  // Any React render (new props, theme, size) repaints once.
  useEffect(() => {
    handle.current?.invalidate()
  })

  const invalidate = useCallback(() => handle.current?.invalidate(), [])
  /** Running totals of GPU passes for this canvas (zero until the renderer is up). */
  const stats = useCallback((): GlassViewStats => handle.current?.stats() ?? { renders: 0, ms: 0 }, [])
  return { canvasRef, invalidate, stats, available: !!device }
}
