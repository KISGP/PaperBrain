import { useId, useLayoutEffect, useRef, useState } from 'react'

/*
 * Adapted from https://github.com/archisvaze/liquid-glass/blob/main/index.html
 * MIT License
 * Copyright (c) 2026 Archis Vaze
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

/**
 * @description 采样玻璃边缘沿法线的折射位移。
 */
function refractionProfile(bezel: number) {
  const eta = 1 / 2
  const thickness = 8
  const surface = (x: number) => (1 - (1 - x) ** 4) ** 0.25
  const samples = new Float64Array(128)
  for (let i = 0; i < samples.length; i++) {
    const x = i / samples.length
    const height = surface(x)
    const slope = (surface(x + 0.0001) - height) / 0.0001
    const ny = -1 / Math.hypot(slope, 1)
    const nx = slope * ny
    const factor = eta * ny + Math.sqrt(1 - eta ** 2 * (1 - ny ** 2))
    samples[i] = -factor * nx * (height * bezel + thickness) / (eta - factor * ny)
  }
  return samples
}

/**
 * @description 按胶囊实际尺寸生成位移贴图与高光贴图。
 */
function createGlassMaps(width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx)
    return null

  const radius = Math.min(width, height) / 2
  const bezel = Math.min(8, radius)
  const profile = refractionProfile(bezel)
  const scale = Math.max(...profile)
  const displacement = ctx.createImageData(width, height)
  const specular = ctx.createImageData(width, height)
  // 胶囊两端共用半圆法线，直边只沿垂直方向折射。
  for (let row = 0; row < height; row++) {
    const y = row + 0.5 - height / 2
    for (let col = 0; col < width; col++) {
      const x = col + 0.5 - Math.max(radius, Math.min(col + 0.5, width - radius))
      const distance = Math.hypot(x, y)
      const depth = radius - distance
      const index = (row * width + col) * 4
      const pixels = displacement.data
      pixels[index] = pixels[index + 1] = 128
      pixels[index + 3] = 255
      if (depth < 0 || depth >= bezel || !distance)
        continue
      const offset = profile[Math.floor(depth / bezel * profile.length)] * 127 / (scale * distance)
      pixels[index] -= x * offset
      pixels[index + 1] -= y * offset
      if (depth < 2) {
        const light = Math.abs(x * 0.5 - y * Math.sin(Math.PI / 3)) / distance
        const strength = light * Math.sqrt(1 - (1 - depth) ** 2)
        specular.data.fill(255 * strength, index, index + 3)
        specular.data[index + 3] = 255 * strength ** 2
      }
    }
  }
  ctx.putImageData(displacement, 0, 0)
  const map = canvas.toDataURL()
  ctx.putImageData(specular, 0, 0)
  return {
    map,
    highlights: canvas.toDataURL(),
    width,
    height,
    scale: scale * 1.6,
  }
}

export default function GlassBackdrop() {
  const hostRef = useRef<HTMLSpanElement>(null)
  const id = useId()
  const [maps, setMaps] = useState<ReturnType<typeof createGlassMaps>>(null)

  useLayoutEffect(() => {
    const host = hostRef.current
    if (!host)
      return
    let timer: number | undefined
    const reduced = window.matchMedia('(prefers-reduced-transparency: reduce), (forced-colors: active)')
    const update = () => {
      window.clearTimeout(timer)
      if (reduced.matches || !CSS.supports('backdrop-filter', 'url("#filter")')) {
        setMaps(null)
        return
      }
      const { offsetWidth: width, offsetHeight: height } = host
      if (width < 2 || height < 2)
        return
      // 拖动分栏时复用上一张贴图，尺寸稳定后再编码。
      timer = window.setTimeout(() => setMaps(createGlassMaps(width, height)), 60)
    }
    const observer = new ResizeObserver(update)
    reduced.addEventListener('change', update)
    observer.observe(host, { box: 'border-box' })
    return () => {
      reduced.removeEventListener('change', update)
      observer.disconnect()
      window.clearTimeout(timer)
    }
  }, [])

  return (
    <span
      ref={hostRef}
      aria-hidden="true"
      className="glass-backdrop"
      style={{
        backdropFilter: maps
          ? `url("#${id}")`
          : undefined,
      }}
    >
      {maps && (
        <svg aria-hidden="true" className="pointer-events-none absolute size-0">
          <defs>
            <filter id={id} x="0%" y="0%" width="100%" height="100%" colorInterpolationFilters="sRGB">
              <feGaussianBlur in="SourceGraphic" stdDeviation="4" result="blurred" />
              <feImage href={maps.map} x="0" y="0" width={maps.width} height={maps.height} preserveAspectRatio="none" result="offsets" />
              <feDisplacementMap in="blurred" in2="offsets" scale={maps.scale} xChannelSelector="R" yChannelSelector="G" result="displaced" />
              <feColorMatrix in="displaced" type="saturate" values="1.4" result="saturated" />
              <feImage href={maps.highlights} x="0" y="0" width={maps.width} height={maps.height} preserveAspectRatio="none" result="light" />
              <feComposite in="saturated" in2="light" operator="in" result="edges" />
              <feComponentTransfer in="light" result="faded">
                <feFuncA type="linear" slope="0.42" />
              </feComponentTransfer>
              <feBlend in="edges" in2="displaced" result="tinted" />
              <feBlend in="faded" in2="tinted" />
            </filter>
          </defs>
        </svg>
      )}
    </span>
  )
}
