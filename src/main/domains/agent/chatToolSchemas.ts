// 全局聊天 MCP 工具的 schema 清单（纯数据，零 import）：mcpServer 子进程的 tools/list 与
// 主进程桥共用；实现面在 chatTools.ts。description 面向模型只写使用面与行为指令。

/**
 * @description get_settings 可读键白名单（凭据类一律不可读）。
 */
export const CHAT_SETTINGS_WHITELIST = [
  'searchSources',
  'autoDownloadPdf',
  'autoExtractFigures',
  'autoExtractReferences',
  'extractConcurrency',
  'detectConcurrency',
  'translateConcurrency',
  'pdfTranslateEngine',
  'wordTranslateEngine',
  'sentenceTranslateEngine',
  'proxy',
] as const

/**
 * @description 全局聊天会话可用的只读工具清单（tools/list 回包）。
 */
export const CHAT_TOOLS = [
  {
    name: 'list_papers',
    description:
      '列出论文库中的论文清单（分页）。每条含 id、标题、作者、年份、标签与分组。先用它概览论文库或定位论文 id，再看单篇详情用 get_paper。',
    inputSchema: {
      type: 'object',
      properties: {
        cursor: { type: 'integer', minimum: 0, description: '可选，上一页响应返回的 next 值；缺省从第一页开始' },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          description: '可选，每页条数（默认 20，最大 50）',
        },
      },
      required: [],
    },
  },
  {
    name: 'get_paper',
    description:
      '读取单篇论文的完整资料：标题、作者、年份、出处、摘要、DOI/arXiv id、卷期页、链接、用户注释、阅读进度、标签、分组与附件清单。paperId 来自 list_papers 或搜索结果。',
    inputSchema: {
      type: 'object',
      properties: {
        paperId: { type: 'string', description: '论文 id' },
      },
      required: ['paperId'],
    },
  },
  {
    name: 'list_paper_annotations',
    description:
      '列出某篇论文的批注清单。每条含 id、类型（highlight/underline）、页码、笔记 comment、摘录文本 segments[].text。onlyEmpty=true 只返回未写笔记的批注。',
    inputSchema: {
      type: 'object',
      properties: {
        paperId: { type: 'string', description: '论文 id' },
        fileName: { type: 'string', description: '可选，附件文件名；缺省读主 PDF 的批注' },
        onlyEmpty: { type: 'boolean', description: 'true=只返回未写笔记（comment 为空）的批注' },
      },
      required: ['paperId'],
    },
  },
  {
    name: 'read_paper_text',
    description:
      '读取某篇论文主 PDF 的正文文本（分页）。返回 totalPages（总页数）与请求区间的页文本。单次最多 10 页：长文按区间连续调用，如先读 1-10 再读 11-20。回答论文内容相关问题前先读相关区间。',
    inputSchema: {
      type: 'object',
      properties: {
        paperId: { type: 'string', description: '论文 id' },
        fromPage: { type: 'integer', minimum: 1, description: '起始页码（1 起），缺省 1' },
        toPage: { type: 'integer', minimum: 1, description: '结束页码（含）；超出单次 10 页上限时自动截断' },
      },
      required: ['paperId'],
    },
  },
  {
    name: 'list_rss_feeds',
    description: '列出 RSS 订阅源清单。每条含 id、标题、地址、启用状态与未读数。',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'list_rss_items',
    description:
      '列出 RSS 条目（全部启用源的合并视图，或指定源）。每条含 id、标题、作者、摘要、链接、发布时间、已读与入库状态。按发布时间降序分页。',
    inputSchema: {
      type: 'object',
      properties: {
        feedId: { type: 'string', description: '可选，源 id（来自 list_rss_feeds）；缺省为全部启用源' },
        cursor: { type: 'integer', minimum: 0, description: '可选，上一页响应返回的 next 值' },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          description: '可选，每页条数（默认 30，最大 50）',
        },
      },
      required: [],
    },
  },
  {
    name: 'list_wordbook',
    description: '列出词句收藏（单词/短语与释义，全局一本）。分页返回。',
    inputSchema: {
      type: 'object',
      properties: {
        cursor: { type: 'integer', minimum: 0, description: '可选，上一页响应返回的 next 值' },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          description: '可选，每页条数（默认 50，最大 100）',
        },
      },
      required: [],
    },
  },
  {
    name: 'get_settings',
    description:
      '读取应用设置。仅开放非敏感键白名单（数据源开关、下载/提取开关、引擎与并发等），API Key 等凭据不可读。keys 缺省返回全部白名单键。',
    inputSchema: {
      type: 'object',
      properties: {
        keys: {
          type: 'array',
          items: { type: 'string' },
          description: '可选，要读取的键名清单',
        },
      },
      required: [],
    },
  },
  {
    name: 'search_papers',
    description:
      '按关键词检索学术论文（单源调用，一次一个源）。source 必填，可选值：arxiv、openalex、crossref、scopus、pubmed、google_scholar。跨源比较时对同一问题分别调用多个源，自行按标题/DOI 判断重复。用户想找论文、补充文献、查某主题最新工作时使用；结果卡片会展示给用户，无需在回复中罗列全部字段。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索关键词（主题词、标题片段或作者名）' },
        source: {
          type: 'string',
          enum: [
            'arxiv',
            'openalex',
            'crossref',
            'scopus',
            'pubmed',
            'google_scholar',
          ],
          description: '检索源',
        },
        cursor: { type: 'string', description: '可选，上一页响应返回的 next 游标' },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 20,
          description: '可选，每页条数（默认 10，最大 20）',
        },
      },
      required: ['query', 'source'],
    },
  },
]
