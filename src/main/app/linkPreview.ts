import { lookup } from 'node:dns'
import { get as httpGet } from 'node:http'
import { get as httpsGet } from 'node:https'
import { BlockList, isIP } from 'node:net'
import { appFetch, hasProxyFor } from '@main/infra/proxy'
import { scopedUa } from '@shared/lib/userAgent'
import { type LinkPreview } from '@shared/types'
import log from 'electron-log/main'
import { Parser } from 'htmlparser2'

const UA = scopedUa('link preview')
const blocked = new BlockList()
for (const subnet of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/3',
]) {
  const [address, bits] = subnet.split('/')
  blocked.addSubnet(address, Number(bits))
}
const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')
blocked.addSubnet('2001::', 23, 'ipv6')
blocked.addSubnet('2001:db8::', 32, 'ipv6')
blocked.addSubnet('2002::', 16, 'ipv6')
blocked.addSubnet('3fff::', 20, 'ipv6')

/**
 * @description 限制直连地址及实际建连时的解析结果。
 */
function isPublic(address: string): boolean {
  if (isIP(address) === 4)
    return !blocked.check(address)
  return isIP(address) === 6 && globalV6.check(address, 'ipv6') && !blocked.check(address, 'ipv6')
}

/**
 * @description 过滤外部链接和页面提供的相对资源地址。
 */
function webUrl(raw: unknown, base?: URL): URL | null {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 8192)
    return null
  const url = URL.parse(raw, base?.href)
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    return null
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (isIP(host) && !isPublic(host))
    return null
  url.hash = ''
  return url
}

const downloadHeaders = { 'User-Agent': UA, 'Accept-Encoding': 'identity' }
const imageLimit = 1024 * 1024

interface DownloadResponse {
  status: number
  type: string
  location: string | null
  body: AsyncIterable<Uint8Array> | null
  close: () => void
}

/**
 * @description 直连仅使用通过公网校验的解析地址。
 */
async function openDirect(url: URL, signal: AbortSignal): Promise<DownloadResponse> {
  const get = url.protocol === 'https:'
    ? httpsGet
    : httpGet
  const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
    const options: import('node:http').RequestOptions & { autoSelectFamily: false } = {
      signal,
      agent: false,
      autoSelectFamily: false,
      headers: downloadHeaders,
      lookup(host, _options, done) {
        lookup(host, { all: true }, (error, addresses) => {
          const target = addresses?.find(item => isPublic(item.address))
          if (error || !target)
            return done(error ?? new Error('无法访问该地址'), '', 0)
          done(null, target.address, target.family)
        })
      },
    }
    get(url, options, resolve).on('error', reject)
  })
  return {
    status: response.statusCode ?? 0,
    type: response.headers['content-type'] ?? '',
    location: response.headers.location ?? null,
    body: response,
    close: () => response.destroy(),
  }
}

/**
 * @description 将应用网络出口的响应适配为字节流，未消费的响应也要释放。
 */
async function openFetch(url: URL, init: RequestInit): Promise<DownloadResponse> {
  const response = await appFetch(url.href, init)
  const body = response.body
  return {
    status: response.status,
    type: response.headers.get('content-type') ?? '',
    location: response.headers.get('location'),
    body: body as AsyncIterable<Uint8Array> | null,
    close: () => {
      if (body && !body.locked)
        void body.cancel().catch(error => log.scope('link-preview').debug('释放响应失败', error))
    },
  }
}

/**
 * @description 限制实际读取的字节数，网页只需读取头部，图片必须完整。
 */
async function readBody(response: DownloadResponse, limit: number, signal: AbortSignal, html: boolean): Promise<Buffer> {
  if (!response.body)
    return Buffer.alloc(0)
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body) {
    if (signal.aborted)
      throw new Error('网页请求超时')
    const remaining = limit - size
    if (chunk.byteLength > remaining) {
      if (!html)
        throw new Error('图片过大')
      chunks.push(chunk.subarray(0, remaining))
      break
    }
    chunks.push(chunk)
    size += chunk.byteLength
    if (html && Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).includes('</head>'))
      break
  }
  return Buffer.concat(chunks)
}

/**
 * @description 每次重定向都重新校验目标和选择出口，所有跳转共用同一超时信号。
 */
async function download(source: URL, limit: number, signal: AbortSignal) {
  let url = source
  for (let redirects = 0; ; redirects++) {
    signal.throwIfAborted()
    const response = await hasProxyFor(url.href)
      ? await openFetch(url, { redirect: 'manual', signal, headers: downloadHeaders })
      : await openDirect(url, signal)
    try {
      const { status, type, location } = response
      if (status === 200) {
        const body = await readBody(response, limit, signal, type.startsWith('text/html'))
        return { url, type, body }
      }
      const next = status >= 300 && status < 400 && redirects < 3
        ? webUrl(location, url)
        : null
      if (!next)
        throw new Error('网页请求失败')
      url = next
    }
    finally {
      response.close()
    }
  }
}

/**
 * @description 合并并发读取，短暂缓存失败结果以免反复请求失效链接。
 */
function cached<T>(capacity: number, load: (url: URL) => Promise<T | null>) {
  const entries = new Map<string, { expires: number, result: Promise<T | null> }>()
  return (url: URL) => {
    const key = url.href
    const hit = entries.get(key)
    if (hit && hit.expires > Date.now())
      return hit.result
    entries.delete(key)
    if (entries.size >= capacity)
      entries.delete(entries.keys().next().value!)
    const result = load(url).catch((error: unknown) => {
      log.scope('link-preview').debug('无法加载链接资源', error instanceof Error
        ? error.name
        : '请求失败')
      return null
    })
    const entry = { expires: Date.now() + 600000, result }
    entries.set(key, entry)
    void result.then((value) => {
      if (!value)
        entry.expires = Date.now() + 30000
    })
    return result
  }
}

const page = cached(128, async (source) => {
  const { url, body, type } = await download(source, 384 * 1024, AbortSignal.timeout(3300))
  if (!/^(?:text\/html|application\/xhtml\+xml)\b/i.test(type))
    return null
  const charset = /charset=["']?([\w-]+)/i.exec(type)?.[1] ?? 'utf-8'
  const meta = new Map<string, string>()
  let title = ''
  let inTitle = false
  let icon: URL | null = null
  let base = url
  const parser = new Parser({
    onopentag(name, attrs) {
      if (name === 'title')
        inTitle = true
      if (name === 'base')
        base = webUrl(attrs.href, url) ?? base
      if (name === 'link' && /(?:^|\s)icon(?:\s|$)/i.test(attrs.rel))
        icon ??= webUrl(attrs.href, base)
      const key = (attrs.property || attrs.name)?.toLowerCase()
      if (name === 'meta' && key && attrs.content && !meta.has(key))
        meta.set(key, attrs.content.trim())
    },
    ontext(text) {
      if (inTitle)
        title += text
    },
    onclosetag(name) {
      if (name === 'title')
        inTitle = false
    },
  })
  parser.end(new TextDecoder(charset).decode(body))
  return {
    title: (meta.get('og:title') || title).replace(/\s+/g, ' ').trim().slice(0, 512),
    description: (meta.get('og:description') || meta.get('description'))?.slice(0, 1024),
    cover: webUrl(meta.get('og:image'), base),
    icon,
  }
})

/**
 * @description 只允许支持的位图与图标类型作为内嵌图片。
 */
function imageDataUrl(type: string, body: Buffer): string | null {
  const mime = type.split(';')[0].trim().toLowerCase()
  if (!/^image\/(?:png|jpeg|webp|gif|avif|x-icon|vnd\.microsoft\.icon)$/.test(mime))
    return null
  return `data:${mime};base64,${body.toString('base64')}`
}

const image = cached(32, async (url) => {
  const { body, type } = await download(url, imageLimit, AbortSignal.timeout(2500))
  return imageDataUrl(type, body)
})

/**
 * @description 确认网站主机名当前解析到公开地址。
 * @param host 网站主机名。
 * @returns 是否至少有一个公开地址。
 */
function hasPublicHost(host: string): Promise<boolean> {
  return new Promise(resolve => lookup(host, { all: true }, (error, addresses) => {
    resolve(!error && addresses.some(item => isPublic(item.address)))
  }))
}

/**
 * @description 备用图标服务禁止跳转，按图片上限流式读取。
 */
async function fallbackSiteIcon(origin: URL): Promise<string | null> {
  const url = new URL(`/ip3/${origin.hostname}.ico`, 'https://icons.duckduckgo.com')
  const signal = AbortSignal.timeout(2500)
  const response = await openFetch(url, {
    redirect: 'error',
    signal,
    headers: { 'Accept': 'image/*', 'User-Agent': UA },
  })
  try {
    if (response.status < 200 || response.status >= 300)
      return null
    return imageDataUrl(response.type, await readBody(response, imageLimit, signal, false))
  }
  finally {
    response.close()
  }
}

const siteIcon = cached(64, async (origin) => {
  const home = await page(origin)
  const icon = home?.icon
    ? await image(home.icon)
    : null
  const direct = icon ?? await image(new URL('/favicon.ico', origin))
  if (direct)
    return direct
  if (isIP(origin.hostname) || !await hasPublicHost(origin.hostname))
    return null
  return fallbackSiteIcon(origin)
})

/**
 * @description 按网站根地址获取徽标。
 */
export async function getLinkIcon(raw: unknown): Promise<string | null> {
  const url = webUrl(raw)
  return url
    ? siteIcon(new URL(url.origin))
    : null
}

/**
 * @description 读取网页摘要，粘贴标题时跳过封面下载。
 */
export async function getLinkPreview(raw: unknown, cover: boolean): Promise<LinkPreview | null> {
  const url = webUrl(raw)
  const data = url
    ? await page(url)
    : null
  if (!data?.title)
    return null
  const src = cover && data.cover
    ? await image(data.cover)
    : null
  return {
    title: data.title,
    description: data.description,
    image: src
      ? { url: src }
      : undefined,
  }
}
