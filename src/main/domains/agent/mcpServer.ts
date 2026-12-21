/**
 * @description MCP stdio server 独立入口：由 agent 侧按 session/new 的 mcpServers spawn（ACP 标准机制，
 * 对具体 agent 无假设；工具面是 PaperBrain 库接口，接入新 agent 时本文件零改动）。
 * （ELECTRON_RUN_AS_NODE=1 的纯 Node 进程，禁止依赖 electron）。
 * 协议面：newline-delimited JSON-RPC（MCP stdio 传输），stdout 严格归协议消息，日志只走 stderr。
 * 工具执行经命名管道桥转发主进程（BRIDGE_PIPE），本进程不触碰数据库与文件。
 */

import { connect } from 'node:net'
import { basename } from 'node:path'
import { createInterface } from 'node:readline'
import { CHAT_TOOLS } from '@main/domains/agent/chatToolSchemas'
import { AGENT_TOOL_GROUPS, toolGroupOf } from '@shared/agent/toolGroups'
import { isChatDocKey } from '@shared/docKey'

/**
 * @description stderr 日志（stdout 严格归协议消息）。
 */
const mcpLog = (...a: unknown[]) => process.stderr.write(`[pb-mcp] ${a.map(String).join(' ')}\n`)

const PIPE = process.env.BRIDGE_PIPE ?? ''
if (!PIPE) {
  mcpLog('缺少 BRIDGE_PIPE，退出')
  process.exit(1)
}
// 色板随会话注入（主进程 session/new 的 mcpServers env）；缺失即装配错误，启动即退出
const ANN_COLORS_JSON = process.env.PB_ANN_COLORS ?? ''
if (!ANN_COLORS_JSON) {
  mcpLog('缺少 PB_ANN_COLORS，退出')
  process.exit(1)
}
// 工具面按键空间分流：chat::<chatId> = 全局聊天只读工具；其余 = 绑定论文的批注/图表/画布工具
const CHAT_MODE = isChatDocKey(process.env.DOC_KEY ?? '')

// 工具分组启停（settings.agentToolGroups 经 session/new env 注入启用组 id 清单；缺省 = 全启用）
const ENABLED_GROUPS: Set<string> = (() => {
  const raw = process.env.PB_TOOL_GROUPS ?? ''
  try {
    const arr = raw
      ? (JSON.parse(raw) as string[])
      : AGENT_TOOL_GROUPS.map(g => g.id)
    return new Set(arr)
  }
  catch {
    return new Set(AGENT_TOOL_GROUPS.map(g => g.id))
  }
})()
function toolEnabled(name: string): boolean {
  const g = toolGroupOf(name)
  return g == null || ENABLED_GROUPS.has(g)
}

/**
 * @description 管道桥在途调用（callId → 结算回调）。
 */
const bridgePending = new Map<string, { resolve: (r: BridgeResult) => void, timer: NodeJS.Timeout }>()
/**
 * @description 桥调结果（主进程业务结算回包）。
 */
interface BridgeResult {
  ok: boolean
  text?: string
  annotations?: unknown[]
  /** list_annotations 的文档批注总数（过滤前），供输出头核对清单完整性 */
  total?: number
  annotationId?: string
  /** list_images 的图表清单与状态说明 */
  images?: unknown[]
  /** list_formulas 的公式清单 */
  formulas?: unknown[]
  note?: string
  /** read_image 的图片载荷（figures 裁剪 PNG 原图 base64） */
  image?: { data: string, mimeType: string }
  reason?: string
}

// 命名管道桥连接：建连即发 hello 握手，桥关闭（主进程退出/迁移收尾）即退出进程
const sock = connect(PIPE, () => {
  sock.write(
    `${JSON.stringify({
      t: 'hello',
      docKey: process.env.DOC_KEY ?? '',
      agentId: process.env.AGENT_ID ?? '',
      chatId: process.env.CHAT_ID ?? '',
    })}\n`,
  )
  mcpLog('桥已连接')
})
sock.on('data', d => bridgeBuffer(d))
sock.on('error', err => mcpLog('桥连接异常:', err.message))
sock.on('close', () => {
  // 桥断连（主进程退出/迁移收尾）：本进程失去全部工具能力，随宿主语义退出
  mcpLog('桥已关闭，退出')
  process.exit(0)
})

let bridgeBuf = ''
/**
 * @description 管道消息按行分帧（与桥侧同约定：剥 \r、单行 JSON）。
 */
function bridgeBuffer(d: Buffer): void {
  bridgeBuf += d.toString('utf8')
  for (;;) {
    const i = bridgeBuf.indexOf('\n')
    if (i < 0)
      break
    const line = bridgeBuf.slice(0, i).replace(/\r$/, '')
    bridgeBuf = bridgeBuf.slice(i + 1)
    if (!line.trim())
      continue
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(line) as Record<string, unknown>
    }
    catch {
      mcpLog('桥消息非JSON行:', line.slice(0, 120))
      continue
    }
    if (msg.t !== 'result')
      continue
    const callId = String(msg.callId ?? '')
    const p = bridgePending.get(callId)
    if (!p)
      continue
    bridgePending.delete(callId)
    clearTimeout(p.timer)
    p.resolve(msg as unknown as BridgeResult)
  }
}

/**
 * @description 经桥调主进程（含超时；MCP 侧响应统一 content 文本形状）。
 */
function bridgeCall(tool: string, args: Record<string, unknown>): Promise<BridgeResult> {
  return new Promise((resolve) => {
    const callId = `c${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const timer = setTimeout(() => {
      bridgePending.delete(callId)
      resolve({ ok: false, reason: '桥调用超时' })
    }, 60_000)
    bridgePending.set(callId, { resolve, timer })
    sock.write(`${JSON.stringify({ t: 'call', callId, tool, args })}\n`)
  })
}

/**
 * @description MCP 内容块：文本统一 shape；read_image 成功时追加 image 块（base64 原图，模型可见）。
 */
type McpContent = Array<{ type: string, text?: string, data?: string, mimeType?: string }>

/**
 * @description 桥结果 → MCP content 回包（失败 isError；带 text 的结果直接作文本块，read_image/canvas_* 成功时追加 image 块）。
 */
function toContent(tool: string, r: BridgeResult): { content: McpContent, isError: boolean } {
  const blocks: McpContent = []
  if (!r.ok) {
    blocks.push({ type: 'text', text: `失败：${r.reason ?? '未知原因'}` })
    return { content: blocks, isError: true }
  }
  if (typeof r.text === 'string') {
    blocks.push({ type: 'text', text: r.text })
    if (r.image)
      blocks.push({ type: 'image', data: r.image.data, mimeType: r.image.mimeType })
    return { content: blocks, isError: false }
  }
  if (tool === 'list_annotations') {
    blocks.push({
      type: 'text',
      text: JSON.stringify({ total: r.total ?? 0, annotations: r.annotations ?? [] }),
    })
  }
  else if (tool === 'list_images') {
    blocks.push({
      type: 'text',
      text: JSON.stringify({ images: r.images ?? [], note: r.note }),
    })
  }
  else if (tool === 'list_formulas') {
    blocks.push({
      type: 'text',
      text: JSON.stringify({ formulas: r.formulas ?? [] }),
    })
  }
  else if (tool === 'read_image' || tool.startsWith('canvas_')) {
    blocks.push({
      type: 'text',
      text: String(r.text ?? ''),
    })
    if (r.image)
      blocks.push({ type: 'image', data: r.image.data, mimeType: r.image.mimeType })
  }
  else if (tool === 'update_annotation') {
    blocks.push({ type: 'text', text: `笔记已写入（id=${r.annotationId ?? '?'}）` })
  }
  else {
    blocks.push({ type: 'text', text: `批注已落库（id=${r.annotationId ?? '?'}）` })
  }
  return { content: blocks, isError: false }
}

/**
 * @description 写 JSON-RPC 成功回包（newline-delimited，stdout）。
 */
const reply = (id: unknown, result: unknown) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`)
/**
 * @description 写 JSON-RPC 错误回包。
 */
function replyError(id: unknown, code: number, message: string) {
  return process.stdout.write(`${JSON.stringify({
    jsonrpc: '2.0',
    id,
    error: { code, message },
  })}\n`)
}

/**
 * @description 色板说明文本：hex（语义描述）清单，写进 add_annotation 的 color 参数说明供模型按内容语义选色。注入的 JSON 损坏时降级为空表（不阻断启动，color 参数退回「不传则用默认色」）。
 */
let ANN_COLOR_TEXT = ''
try {
  ANN_COLOR_TEXT = (JSON.parse(ANN_COLORS_JSON) as Array<{ c: string, desc?: string }>)
    .map(x => (x.desc
      ? `${x.c}（${x.desc}）`
      : x.c))
    .join('；')
}
catch (e) {
  mcpLog('PB_ANN_COLORS 解析失败，色板说明降级为空:', e instanceof Error
    ? e.message
    : e)
}

/**
 * @description add_annotation 的 color 参数说明（内嵌色板清单）。
 */
const COLOR_DESC = `可选，高亮色。按标注内容的语义从应用色板中选择：${ANN_COLOR_TEXT}。不传则用默认色。`

/**
 * @description 论文会话的 MCP 工具清单（tools/list 回包；description 面向模型只写使用面与行为指令）。
 */
function PAPER_TOOLS() {
  return [
    {
      name: 'add_annotation',
      description:
      '在论文某句内标注一个关键词/短语（只高亮该关键词，不盖整句）。anchorId 必须是 get_page_text 返回文本中出现的句子锚点 id（形如 p3s2；也可传同页连续句区间如 p3s2-p3s4）。keyword 必须是该句文本中出现的关键词或短语原文（建议 1–4 个词），用于定位高亮。不要批注标题、作者、页眉页脚、图/表标题与图注。一篇通常批注 8～12 处（不超过 12 处），按行文顺序。',
      inputSchema: {
        type: 'object',
        properties: {
          anchorId: { type: 'string', description: '句子锚点 id（如 p3s2 或同页区间 p3s2-p3s4）' },
          keyword: { type: 'string', description: '该句中要高亮的关键词/短语原文（必须出现在该句文本里）' },
          comment: { type: 'string', description: '批注内容（中文）' },
          color: { type: 'string', description: COLOR_DESC },
          kind: {
            type: 'string',
            enum: ['highlight', 'underline'],
            description: '可选，批注类型，默认 highlight',
          },
        },
        required: ['anchorId', 'keyword', 'comment'],
      },
    },
    {
      name: 'update_annotation',
      description:
      '给已有批注写入或改写笔记（只改 comment，高亮范围与颜色不变）。id 来自 list_annotations。默认只为 comment 为空的划线补笔记：结合划线原文（segments[].text）与 get_page_text 的所在页上下文写一条中文笔记；仅当用户明确点名要改某条时才覆盖其已有笔记。',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '批注 id（来自 list_annotations）' },
          comment: { type: 'string', description: '笔记内容（中文）' },
        },
        required: ['id', 'comment'],
      },
    },
    {
      name: 'get_page_text',
      description:
      '读取论文指定页文本（页码从 1 开始；超过总页数返回空字符串）。返回文本每句前带形如 〔p3s2〕 的句子锚点 id，可直接用作 add_annotation 的 anchorId。',
      inputSchema: {
        type: 'object',
        properties: {
          page: { type: 'integer', minimum: 1, description: '页码，从 1 开始' },
        },
        required: ['page'],
      },
    },
    {
      name: 'list_annotations',
      description:
      '列出当前论文的批注清单。每条含 id、类型 kind（highlight=高亮/underline=下划线/ink=画笔/text=文字框）、页码 page、笔记 comment、摘录文本 segments[].text（文字框类型为框内文字）。onlyEmpty=true 只返回未写笔记的批注。total 是该文档批注总数，可与返回条数核对清单完整性。',
      inputSchema: {
        type: 'object',
        properties: {
          onlyEmpty: { type: 'boolean', description: 'true=只返回未写笔记（comment 为空）的批注' },
        },
        required: [],
      },
    },
    {
      name: 'list_images',
      description:
      '列出当前论文的全部图表（figure=插图，table=表格，两者是不同类型，按需区分）。每条含类型 kind、编号 num、所在页 page、题注 caption 与来源 PDF 文件名 pdf；kind+num 即 read_image 的寻址参数。',
      inputSchema: { type: 'object', properties: {}, required: [] },
    },
    {
      name: 'read_image',
      description:
      '查看论文某张图表的原图（figure=插图，table=表格，两者是不同类型）。返回图片与题注，可直接用于分析图内容、曲线趋势、表格数据。若提示图表尚未就绪，请先继续读文本等其他步骤，稍后重试同一调用。',
      inputSchema: {
        type: 'object',
        properties: {
          kind: {
            type: 'string',
            enum: ['figure', 'table'],
            description: '图表类型：figure=插图，table=表格',
          },
          num: { type: 'integer', minimum: 1, description: '编号（正文中的 Figure N / Table N 的 N）' },
          pdfName: { type: 'string', description: '可选，来源 PDF 文件名；仅当该论文有多个 PDF 附件且存在同号图表时需要' },
        },
        required: ['kind', 'num'],
      },
    },
    {
      name: 'list_formulas',
      description:
      '读取当前论文主 PDF 中已经保存的独立公式 LaTeX。每条包含页码 page、论文内顺序 num、来源 PDF 文件名 pdfName 与公式 latex。此工具只读已提取结果，不会触发公式扫描；结果为空时说明尚无已保存公式。',
      inputSchema: { type: 'object', properties: {}, required: [] },
    },
    {
      name: 'canvas_describe',
      description:
      '读取当前论文某张画布的结构摘要：元素清单（id/类型/位置/尺寸/文字）与连接关系，编辑前先用它了解画布现状。name 缺省为「画布.excalidraw」。',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '可选，画布文件名（.excalidraw）' },
        },
        required: [],
      },
    },
    {
      name: 'canvas_apply',
      description:
      '在画布上批量创建/修改/删除元素，适合画流程图、架构图、示意图。create 元素：type（rectangle/ellipse/diamond/arrow/text）+ x/y 坐标，可选 width/height/text（形状上的标签文字）/backgroundColor/startElementId+endElementId（箭头两端绑定到元素 id）。update 为 {id, set} 补丁（可改 x/y/width/height/text/颜色等）；delete 为 id 数组（删形状会连带其绑定箭头与标签文字）。编辑后用 canvas_screenshot 检查视觉效果。',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '可选，画布文件名（.excalidraw）' },
          ops: {
            type: 'object',
            properties: {
              create: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    type: {
                      type: 'string',
                      enum: [
                        'rectangle',
                        'ellipse',
                        'diamond',
                        'arrow',
                        'text',
                        'line',
                      ],
                    },
                    x: { type: 'number' },
                    y: { type: 'number' },
                    width: { type: 'number' },
                    height: { type: 'number' },
                    text: { type: 'string', description: '形状/箭头上的标签文字' },
                    backgroundColor: { type: 'string', description: '填充色，如 #a5d8ff' },
                    startElementId: { type: 'string', description: '箭头起点元素 id' },
                    endElementId: { type: 'string', description: '箭头终点元素 id' },
                  },
                  required: ['type', 'x', 'y'],
                },
              },
              update: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    set: { type: 'object', description: '要修改的字段' },
                  },
                  required: ['id', 'set'],
                },
              },
              delete: {
                type: 'array',
                items: { type: 'string' },
              },
            },
          },
        },
        required: ['ops'],
      },
    },
    {
      name: 'canvas_get',
      description: '按 id 读取画布上某个元素的完整属性（含绑定标签文字）。',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '可选，画布文件名（.excalidraw）' },
          id: { type: 'string', description: '元素 id' },
        },
        required: ['id'],
      },
    },
    {
      name: 'canvas_query',
      description: '按类型或区域筛选画布元素（二选一或并用），返回元素摘要清单。找某类元素或某片区域的元素时用。',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '可选，画布文件名（.excalidraw）' },
          type: { type: 'string', description: '元素类型，如 rectangle/arrow/text' },
          bbox: {
            type: 'array',
            items: { type: 'number' },
            description: '区域 [x0, y0, x1, y1]，与元素相交即命中',
          },
        },
        required: [],
      },
    },
    {
      name: 'canvas_duplicate',
      description: '复制画布上的元素（含标签文字，右下偏移 16px；副本的箭头绑定断开）。返回副本 id。',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '可选，画布文件名（.excalidraw）' },
          ids: {
            type: 'array',
            items: { type: 'string' },
            description: '要复制的元素 id',
          },
        },
        required: ['ids'],
      },
    },
    {
      name: 'canvas_screenshot',
      description:
      '把画布渲染成图片返回，用来看当前画布的视觉效果（文字是否溢出、布局是否合理、箭头是否清晰）。建议每次批量编辑后调用检查，发现问题用 canvas_apply 修正。',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '可选，画布文件名（.excalidraw）' },
        },
        required: [],
      },
    },
  ]
}

const rl = createInterface({ input: process.stdin })
rl.on('line', (raw) => {
  const line = raw.endsWith('\r')
    ? raw.slice(0, -1)
    : raw
  if (!line.trim())
    return
  let msg: Record<string, unknown>
  try {
    msg = JSON.parse(line) as Record<string, unknown>
  }
  catch {
    mcpLog('非JSON行:', line.slice(0, 120))
    return
  }
  const { id, method, params } = msg as { id?: unknown, method?: string, params?: Record<string, unknown> }
  switch (method) {
    case 'initialize':
      reply(id, {
        protocolVersion: (params?.protocolVersion as string) ?? '2025-06-18',
        capabilities: {
          tools: { listChanged: false },
        },
        serverInfo: { name: 'paperbrain', title: 'PaperBrain 论文库', version: '0.1.0' },
      })
      break
    case 'notifications/initialized':
      break
    case 'tools/list':
      reply(id, {
        tools: (CHAT_MODE
          ? CHAT_TOOLS
          : PAPER_TOOLS()).filter(t => toolEnabled(t.name)),
      })
      break
    case 'tools/call': {
      const name = String(params?.name ?? '')
      const args = (params?.arguments ?? {}) as Record<string, unknown>
      void bridgeCall(name, args).then(r => reply(id, toContent(name, r)))
      break
    }
    case 'ping':
      reply(id, {})
      break
    default:
      if (id !== undefined)
        replyError(id, -32601, `method not found: ${method ?? '(none)'}`)
  }
})

// stdin EOF（宿主 agent 进程死亡/关闭管道）即退出：stdio spawn 无 IPC channel，
// disconnect 事件不适用；桥连接会维持事件循环，不主动退出会残留孤儿进程
rl.on('close', () => {
  mcpLog('stdin 关闭，退出')
  process.exit(0)
})
mcpLog(`started (${basename(process.execPath)}) pipe=${PIPE}`)
