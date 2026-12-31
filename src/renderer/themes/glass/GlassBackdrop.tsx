import { useId, useLayoutEffect, useState } from 'react'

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
 * @description 按控件尺寸和圆角生成位移贴图与高光贴图。
 */
function createGlassMaps(width: number, height: number, radius: number) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx)
    return null

  const bezel = Math.min(8, radius)
  const profile = refractionProfile(bezel)
  const scale = Math.max(...profile)
  const displacement = ctx.createImageData(width, height)
  const specular = ctx.createImageData(width, height)
  // 位移图的中性值为半量红绿。整块填充后，大面板中央无需逐像素计算法线。
  const pixels = displacement.data
  const neutral = new Uint8Array([128, 128, 0, 255])
  new Uint32Array(pixels.buffer).fill(new Uint32Array(neutral.buffer)[0])
  const corner = Math.ceil(radius)
  // 以圆角矩形内核的最近点为原点，直边沿法线折射，圆角沿径向折射。
  for (let row = 0; row < height; row++) {
    const y = row + 0.5 - Math.max(radius, Math.min(row + 0.5, height - radius))
    for (let col = 0; col < width; col++) {
      if (col === corner && width > 2 * corner && Math.abs(y) <= radius - bezel)
        col = width - corner
      const x = col + 0.5 - Math.max(radius, Math.min(col + 0.5, width - radius))
      const distance = Math.hypot(x, y)
      const depth = radius - distance
      const index = (row * width + col) * 4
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
    scale,
  }
}

// 侧栏菜单反复挂载，只复用几何贴图。滤镜强度和标识仍属于各自的宿主。
const railMaps = new Map<string, NonNullable<ReturnType<typeof createGlassMaps>>>()
const railMapLimit = 6

function readMaterial(host: HTMLElement, width: number, height: number, cacheOnly = false) {
  const style = getComputedStyle(host)
  const radius = Math.min(width / 2, height / 2, Number.parseFloat(style.borderTopLeftRadius))
  if (!(radius > 0))
    return null
  const key = host.classList.contains('rail-menu') && `${width}:${height}:${radius}`
  const cached = key && railMaps.get(key)
  const maps = cached || (!cacheOnly && createGlassMaps(width, height, radius))
  if (!maps)
    return null
  if (key) {
    railMaps.delete(key)
    railMaps.set(key, maps)
    if (railMaps.size > railMapLimit) {
      const [oldest] = railMaps.keys()
      railMaps.delete(oldest)
    }
  }
  return {
    ...maps,
    blur: Number(style.getPropertyValue('--glass-blur')),
    scale: maps.scale * Number(style.getPropertyValue('--glass-displacement')),
    saturation: style.getPropertyValue('--glass-saturation').trim(),
    highlight: Number(style.getPropertyValue('--glass-highlight')),
  }
}

export default function GlassBackdrop({ host }: { host: HTMLElement }) {
  const id = useId()
  const [maps, setMaps] = useState<ReturnType<typeof readMaterial>>(null)

  useLayoutEffect(() => {
    if (host.dataset.glassSurface === 'simulated')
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
      if (width < 2 || height < 2) {
        setMaps(null)
        return
      }
      if (host.classList.contains('rail-menu')) {
        const cached = readMaterial(host, width, height, true)
        if (cached) {
          setMaps(cached)
          return
        }
      }
      // 拖动分栏时复用上一张贴图，尺寸稳定后再编码。
      timer = window.setTimeout(() => {
        if (host.isConnected)
          setMaps(readMaterial(host, width, height))
      }, 60)
    }
    const observer = new ResizeObserver(update)
    reduced.addEventListener('change', update)
    observer.observe(host, { box: 'border-box' })
    return () => {
      reduced.removeEventListener('change', update)
      observer.disconnect()
      window.clearTimeout(timer)
    }
  }, [host])

  useLayoutEffect(() => {
    if (!maps)
      return
    host.style.setProperty('--glass-refraction', `url("#${id}")`)
    return () => {
      host.style.removeProperty('--glass-refraction')
    }
  }, [host, id, maps])

  if (!maps)
    return null
  return (
    <filter id={id} x="0%" y="0%" width="100%" height="100%" colorInterpolationFilters="sRGB">
      <feGaussianBlur in="SourceGraphic" stdDeviation={maps.blur} result="blurred" />
      <feImage href={maps.map} x="0" y="0" width={maps.width} height={maps.height} preserveAspectRatio="none" result="offsets" />
      <feDisplacementMap in="blurred" in2="offsets" scale={maps.scale} xChannelSelector="R" yChannelSelector="G" result="displaced" />
      <feColorMatrix in="displaced" type="saturate" values={maps.saturation} result="saturated" />
      <feImage href={maps.highlights} x="0" y="0" width={maps.width} height={maps.height} preserveAspectRatio="none" result="light" />
      <feComposite in="saturated" in2="light" operator="in" result="edges" />
      <feComponentTransfer in="light" result="faded">
        <feFuncA type="linear" slope={maps.highlight} />
      </feComponentTransfer>
      <feBlend in="edges" in2="displaced" result="tinted" />
      <feBlend in="faded" in2="tinted" />
    </filter>
  )
}
