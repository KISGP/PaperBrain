import { logger } from '@renderer/lib/logger'
import { isUiMotionReduced } from '@renderer/lib/motion'
import gsap from 'gsap'
import { type RefObject, useEffect, useRef, useState } from 'react'

// 竖纹玻璃着色器与能量衰减取自 React Bits Prompt Bar（https://reactbits.dev/micro/prompt-bar）。
const VERTEX = `#version 300 es
out vec2 uv;
void main(){
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  uv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`

const FRAGMENT = `#version 300 es
precision highp float;
in vec2 uv;
uniform float time;
uniform float power;
uniform vec3 accent;
out vec4 fragColor;

float grain(vec2 p) {
  return fract(52.982 * fract(dot(p, vec2(0.06711,0.00584))));
}

void main(){
  float t = time * 0.75;
  float x = uv.x;
  float y = uv.y;
  float edge = pow(abs(x * 2.0 - 1.0), 3.0);
  float z = y / (0.27 + edge * 0.5 + power * 0.10);
  float flute = fract(uv.x * 64.0 + y * (2.9 * x - 1.45)) - 0.5;
  float lens = flute / sqrt(0.35 - flute * flute);
  float a = x * 7.0 + 1.25 * sin(x * 3.2 + t) + 0.15 * lens;
  float v = z * 2.3 - a - 0.95 * sin(1.7 * a - t - z) + sin(t) * 2.2;
  float f = 0.5 + 0.5 * cos(v * 2.0);
  float shine = pow(f, 7.0) * (0.4 + 0.3 * cos(a + 1.6 * t));
  float light = 0.23 + f * 0.72 + shine + 0.085 * lens;
  light *= exp(-z * 1.72) * (1.4 + power * 0.84);
  float bloom = smoothstep(0.64, 2.1, light);
  vec3 c = accent * mix(0.62, 1.0, smoothstep(0.0,0.6,light));
  c = mix(c, vec3(1.0), bloom * 0.75);
  float alpha = (1.0 - exp(-light * 1.35)) * (1.0 - smoothstep(0.18, 0.79, y));
  alpha *= 1.0 - 0.56 * smoothstep(0.055, 0.25, y);
  alpha += (grain(gl_FragCoord.xy)-0.5) * 0.12 * smoothstep(0.0,0.18,alpha);
  fragColor = vec4(c, clamp(alpha,0.0,1.0));
}`

interface LightProps {
  active: boolean
  charge: RefObject<number>
}

export function ChatInputLight({ active, charge }: LightProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [lit, setLit] = useState(active)
  const mounted = active || lit

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas)
      return
    const fade = gsap.to(canvas, {
      opacity: active ? 1 : 0,
      duration: isUiMotionReduced()
        ? 0
        : 0.34,
      ease: 'power3.out',
      onComplete: () => setLit(active),
      onStart: () => {
        if (active)
          setLit(true)
      },
    })
    return () => {
      fade.kill()
    }
  }, [active])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !mounted)
      return
    const gl = canvas.getContext('webgl2', { premultipliedAlpha: false, antialias: false, depth: false })
    if (!gl) {
      logger().warn('WebGL2 不可用，聊天输入框降级为静态渐变。')
      return
    }

    let program: WebGLProgram | null = null
    let time: WebGLUniformLocation | null = null
    let power: WebGLUniformLocation | null = null
    let frame = 0
    let last = 0
    let elapsed = 0
    let energy = 0
    let visible = false
    let reduced = isUiMotionReduced()
    charge.current = reduced ? 0 : 1

    const draw = (now: number) => {
      const dt = last
        ? Math.min((now - last) / 1000, 0.05)
        : 0
      last = now
      charge.current *= Math.exp(-3.2 * dt)
      energy += (charge.current - energy) * (1 - Math.exp(-12 * dt))
      elapsed += dt * (0.52 + energy * 0.82)
      gl.uniform1f(time, elapsed)
      gl.uniform1f(power, energy)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      if (!reduced)
        frame = requestAnimationFrame(draw)
    }

    const sync = () => {
      cancelAnimationFrame(frame)
      last = 0
      if (visible && program)
        draw(performance.now())
    }

    let accent = ''
    const updateAccent = () => {
      if (!program)
        return false
      const hex = getComputedStyle(document.documentElement).getPropertyValue('--color-accent').trim()
      if (hex === accent)
        return false
      accent = hex
      const channels = hex.slice(1).match(/../g)?.map(pair => Number.parseInt(pair, 16) / 255)
      if (channels?.length !== 3)
        return false
      gl.uniform3fv(gl.getUniformLocation(program, 'accent'), channels)
      return true
    }

    const init = () => {
      const next = gl.createProgram()
      if (!next)
        return
      const attach = (type: number, source: string) => {
        const shader = gl.createShader(type)
        if (!shader)
          return
        gl.shaderSource(shader, source)
        gl.compileShader(shader)
        gl.attachShader(next, shader)
        gl.deleteShader(shader)
      }
      attach(gl.VERTEX_SHADER, VERTEX)
      attach(gl.FRAGMENT_SHADER, FRAGMENT)
      gl.linkProgram(next)
      if (!gl.getProgramParameter(next, gl.LINK_STATUS)) {
        logger().warn(`聊天输入框光效初始化失败：${gl.getProgramInfoLog(next)}`)
        gl.deleteProgram(next)
        return
      }
      program = next
      gl.useProgram(program)
      time = gl.getUniformLocation(program, 'time')
      power = gl.getUniformLocation(program, 'power')
      accent = ''
      updateAccent()
      sync()
    }

    const lost = (event: Event) => {
      event.preventDefault()
      program = null
      sync()
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting
      sync()
    })
    const appearance = new MutationObserver(() => {
      const changed = updateAccent()
      const next = isUiMotionReduced()
      if (reduced !== next) {
        reduced = next
        energy = 0
        charge.current = 0
        sync()
      }
      else if (changed && reduced) {
        sync()
      }
    })
    appearance.observe(document.documentElement, {
      attributeFilter: ['data-motion', 'data-theme', 'style'],
    })
    observer.observe(canvas)
    canvas.addEventListener('webglcontextlost', lost)
    canvas.addEventListener('webglcontextrestored', init)
    init()
    return () => {
      observer.disconnect()
      appearance.disconnect()
      canvas.removeEventListener('webglcontextlost', lost)
      canvas.removeEventListener('webglcontextrestored', init)
      visible = false
      sync()
      gl.useProgram(null)
      if (program)
        gl.deleteProgram(program)
    }
  }, [mounted, charge])

  return mounted
    ? (
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          width={896}
          height={200}
          className="pointer-events-none absolute bottom-0 left-0 -z-1 h-25 max-h-full w-full rounded-[inherit] opacity-0"
          style={{ background: 'linear-gradient(transparent 60%, color-mix(in srgb, var(--color-accent) 18%, transparent))' }}
        />
      )
    : null
}
