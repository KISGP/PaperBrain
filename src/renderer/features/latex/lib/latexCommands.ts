/**
 * @description LaTeX 命令与环境数据表，为编辑器补全与悬停提供单一数据源。条目数据基于 monaco-latex（MIT，https://github.com/domatex/monaco-latex）的命令数据翻译改写；LatexCommandEntry 为单条命令条目（name/description/signature/category/package/snippet），LatexEnvironmentEntry 为单条环境条目（无 signature）。
 */

/* eslint-disable no-template-curly-in-string -- 片段模板里的 ${n:…} 是 Monaco 占位符语法，非 JS 模板串 */

export interface LatexCommandEntry {
  /** 反斜杠后的命令名（含带星变体的星号）。 */
  name: string
  /** 中文一句话用途说明。 */
  description: string
  /** 参数签名（不含反斜杠），如 [short]{title}。 */
  signature?: string
  /** 原始数据表分类名；Mathematics 分类在数学模式下优先排序。 */
  category: string
  /** 依赖的宏包名，存在时悬停提示需要该宏包。 */
  package?: string
  /** Monaco 片段模板（反斜杠按 Monaco 片段规则双写）。 */
  snippet?: string
}

/**
 * @description 单条环境的补全与悬停数据。
 */
export interface LatexEnvironmentEntry {
  /** 环境名（含带星变体的星号）。 */
  name: string
  /** 中文一句话用途说明。 */
  description: string
  /** 原始数据表分类名；Mathematics 分类在数学模式下优先排序。 */
  category: string
  /** 依赖的宏包名，存在时悬停提示需要该宏包。 */
  package?: string
  /** Monaco 片段模板（反斜杠按 Monaco 片段规则双写）。 */
  snippet?: string
}

/**
 * @description 全量命令数据表。
 */
export const LATEX_COMMANDS: LatexCommandEntry[] = [
  {
    name: 'begin',
    description: '开始一个环境',
    signature: '{environment}',
    category: 'Environments',
    snippet: 'begin{${1:environment}}\n\t$0\n\\\\end{${1:environment}}',
  },
  {
    name: 'end',
    description: '结束一个环境',
    signature: '{environment}',
    category: 'Environments',
    snippet: 'end{${1:environment}}',
  },
  {
    name: 'documentclass',
    description: '指定文档类型（article、book、report 等）',
    signature: '[options]{class}',
    category: 'Document Structure',
    snippet: 'documentclass[${1:a4paper}]{${2:article}}',
  },
  {
    name: 'usepackage',
    description: '加载宏包',
    signature: '[options]{package}',
    category: 'Document Structure',
    snippet: 'usepackage{${1:package}}',
  },
  {
    name: 'input',
    description: '原地插入另一文件的内容',
    signature: '{filename}',
    category: 'Document Structure',
    snippet: 'input{${1:filename}}',
  },
  {
    name: 'include',
    description: '插入另一文件的内容（带换页）',
    signature: '{filename}',
    category: 'Document Structure',
    snippet: 'include{${1:filename}}',
  },
  {
    name: 'part',
    description: 'part 级大标题（book 类最高层）',
    signature: '{title}',
    category: 'Document Structure',
    snippet: 'part{${1:title}}',
  },
  {
    name: 'chapter',
    description: '章标题（book/report 类）',
    signature: '{title}',
    category: 'Document Structure',
    snippet: 'chapter{${1:title}}',
  },
  {
    name: 'section',
    description: '带编号的节标题',
    signature: '[short]{title}',
    category: 'Document Structure',
    snippet: 'section{${1:title}}',
  },
  {
    name: 'subsection',
    description: '带编号的小节标题',
    signature: '[short]{title}',
    category: 'Document Structure',
    snippet: 'subsection{${1:title}}',
  },
  {
    name: 'subsubsection',
    description: '带编号的子小节标题',
    signature: '[short]{title}',
    category: 'Document Structure',
    snippet: 'subsubsection{${1:title}}',
  },
  {
    name: 'paragraph',
    description: '段落级标题',
    signature: '{title}',
    category: 'Document Structure',
    snippet: 'paragraph{${1:title}}',
  },
  {
    name: 'subparagraph',
    description: '子段落级标题',
    signature: '{title}',
    category: 'Document Structure',
    snippet: 'subparagraph{${1:title}}',
  },
  {
    name: 'title',
    description: '设置文档标题',
    signature: '{text}',
    category: 'Document Structure',
    snippet: 'title{${1:Title}}',
  },
  {
    name: 'author',
    description: '设置文档作者',
    signature: '{name}',
    category: 'Document Structure',
    snippet: 'author{${1:Author Name}}',
  },
  {
    name: 'date',
    description: '设置文档日期',
    signature: '{date}',
    category: 'Document Structure',
    snippet: 'date{${1:\\\\today}}',
  },
  {
    name: 'maketitle',
    description: '用 title、author、date 生成标题区',
    category: 'Document Structure',
  },
  {
    name: 'tableofcontents',
    description: '生成目录',
    category: 'Document Structure',
  },
  {
    name: 'listoffigures',
    description: '生成插图目录',
    category: 'Document Structure',
  },
  {
    name: 'listoftables',
    description: '生成表格目录',
    category: 'Document Structure',
  },
  {
    name: 'appendix',
    description: '开始附录部分',
    category: 'Document Structure',
  },
  {
    name: 'newpage',
    description: '开始新的一页',
    category: 'Document Structure',
  },
  {
    name: 'clearpage',
    description: '结束当前页并输出全部浮动体',
    category: 'Document Structure',
  },
  {
    name: 'cleardoublepage',
    description: '从奇数页（右页）开始新页',
    category: 'Document Structure',
  },
  {
    name: 'textbf',
    description: '文字加粗',
    signature: '{text}',
    category: 'Text Formatting',
    snippet: 'textbf{${1:text}}',
  },
  {
    name: 'textit',
    description: '文字斜体',
    signature: '{text}',
    category: 'Text Formatting',
    snippet: 'textit{${1:text}}',
  },
  {
    name: 'emph',
    description: '强调文字（通常排为斜体）',
    signature: '{text}',
    category: 'Text Formatting',
    snippet: 'emph{${1:text}}',
  },
  {
    name: 'underline',
    description: '文字下划线',
    signature: '{text}',
    category: 'Text Formatting',
    snippet: 'underline{${1:text}}',
  },
  {
    name: 'texttt',
    description: '等宽字体',
    signature: '{text}',
    category: 'Text Formatting',
    snippet: 'texttt{${1:text}}',
  },
  {
    name: 'textsc',
    description: '小型大写字母',
    signature: '{text}',
    category: 'Text Formatting',
    snippet: 'textsc{${1:text}}',
  },
  {
    name: 'textsf',
    description: '无衬线字体',
    signature: '{text}',
    category: 'Text Formatting',
    snippet: 'textsf{${1:text}}',
  },
  {
    name: 'textrm',
    description: '衬线（罗马）字体',
    signature: '{text}',
    category: 'Text Formatting',
    snippet: 'textrm{${1:text}}',
  },
  {
    name: 'textmd',
    description: '中等字重',
    signature: '{text}',
    category: 'Text Formatting',
    snippet: 'textmd{${1:text}}',
  },
  {
    name: 'textup',
    description: '直立字体',
    signature: '{text}',
    category: 'Text Formatting',
    snippet: 'textup{${1:text}}',
  },
  {
    name: 'textsl',
    description: '倾斜字体',
    signature: '{text}',
    category: 'Text Formatting',
    snippet: 'textsl{${1:text}}',
  },
  {
    name: 'textnormal',
    description: '恢复正常字体',
    signature: '{text}',
    category: 'Text Formatting',
    snippet: 'textnormal{${1:text}}',
  },
  {
    name: 'textcolor',
    description: '文字着色',
    signature: '{color}{text}',
    category: 'Text Formatting',
    package: 'xcolor',
    snippet: 'textcolor{${1:red}}{${2:text}}',
  },
  {
    name: 'color',
    description: '设置后续文字颜色',
    signature: '{color}',
    category: 'Text Formatting',
    package: 'xcolor',
    snippet: 'color{${1:blue}}',
  },
  {
    name: 'uline',
    description: '可断行的下划线',
    signature: '{text}',
    category: 'Text Formatting',
    package: 'ulem',
    snippet: 'uline{${1:text}}',
  },
  {
    name: 'sout',
    description: '删除线',
    signature: '{text}',
    category: 'Text Formatting',
    package: 'ulem',
    snippet: 'sout{${1:text}}',
  },
  {
    name: 'uwave',
    description: '波浪下划线',
    signature: '{text}',
    category: 'Text Formatting',
    package: 'ulem',
    snippet: 'uwave{${1:text}}',
  },
  {
    name: 'tiny',
    description: '极小字号',
    category: 'Fonts',
  },
  {
    name: 'scriptsize',
    description: '脚本字号',
    category: 'Fonts',
  },
  {
    name: 'footnotesize',
    description: '脚注字号',
    category: 'Fonts',
  },
  {
    name: 'small',
    description: '小字号',
    category: 'Fonts',
  },
  {
    name: 'normalsize',
    description: '正常字号',
    category: 'Fonts',
  },
  {
    name: 'large',
    description: '大字号',
    category: 'Fonts',
  },
  {
    name: 'Large',
    description: '更大字号',
    category: 'Fonts',
  },
  {
    name: 'LARGE',
    description: '特大字号',
    category: 'Fonts',
  },
  {
    name: 'huge',
    description: '巨大字号',
    category: 'Fonts',
  },
  {
    name: 'Huge',
    description: '最大字号',
    category: 'Fonts',
  },
  {
    name: 'frac',
    description: '分式',
    signature: '{num}{denom}',
    category: 'Mathematics',
    snippet: 'frac{${1:num}}{${2:denom}}',
  },
  {
    name: 'sqrt',
    description: '平方根（或 n 次方根）',
    signature: '[n]{expr}',
    category: 'Mathematics',
    snippet: 'sqrt{${1:x}}',
  },
  {
    name: 'sum',
    description: '求和符号',
    category: 'Mathematics',
    snippet: 'sum_{${1:i=1}}^{${2:n}}',
  },
  {
    name: 'prod',
    description: '求积符号',
    category: 'Mathematics',
    snippet: 'prod_{${1:i=1}}^{${2:n}}',
  },
  {
    name: 'int',
    description: '积分符号',
    category: 'Mathematics',
    snippet: 'int_{${1:a}}^{${2:b}}',
  },
  {
    name: 'lim',
    description: '极限符号',
    category: 'Mathematics',
    snippet: 'lim_{${1:x \\\\to \\\\infty}}',
  },
  {
    name: 'infty',
    description: '无穷符号',
    category: 'Mathematics',
  },
  {
    name: 'partial',
    description: '偏导数符号',
    category: 'Mathematics',
  },
  {
    name: 'nabla',
    description: 'nabla（梯度）算子',
    category: 'Mathematics',
  },
  {
    name: 'times',
    description: '叉乘符号',
    category: 'Mathematics',
  },
  {
    name: 'cdot',
    description: '居中点乘',
    category: 'Mathematics',
  },
  {
    name: 'div',
    description: '除号',
    category: 'Mathematics',
  },
  {
    name: 'pm',
    description: '正负号',
    category: 'Mathematics',
  },
  {
    name: 'mp',
    description: '负正号',
    category: 'Mathematics',
  },
  {
    name: 'leq',
    description: '小于等于',
    category: 'Mathematics',
  },
  {
    name: 'geq',
    description: '大于等于',
    category: 'Mathematics',
  },
  {
    name: 'neq',
    description: '不等号',
    category: 'Mathematics',
  },
  {
    name: 'approx',
    description: '近似等于',
    category: 'Mathematics',
  },
  {
    name: 'equiv',
    description: '等价/全等',
    category: 'Mathematics',
  },
  {
    name: 'alpha',
    description: '希腊字母 alpha',
    category: 'Mathematics',
  },
  {
    name: 'beta',
    description: '希腊字母 beta',
    category: 'Mathematics',
  },
  {
    name: 'gamma',
    description: '希腊字母 gamma',
    category: 'Mathematics',
  },
  {
    name: 'delta',
    description: '希腊字母 delta',
    category: 'Mathematics',
  },
  {
    name: 'epsilon',
    description: '希腊字母 epsilon',
    category: 'Mathematics',
  },
  {
    name: 'theta',
    description: '希腊字母 theta',
    category: 'Mathematics',
  },
  {
    name: 'lambda',
    description: '希腊字母 lambda',
    category: 'Mathematics',
  },
  {
    name: 'mu',
    description: '希腊字母 mu',
    category: 'Mathematics',
  },
  {
    name: 'pi',
    description: '希腊字母 pi',
    category: 'Mathematics',
  },
  {
    name: 'sigma',
    description: '希腊字母 sigma',
    category: 'Mathematics',
  },
  {
    name: 'omega',
    description: '希腊字母 omega',
    category: 'Mathematics',
  },
  {
    name: 'Omega',
    description: '希腊大写 Omega',
    category: 'Mathematics',
  },
  {
    name: 'Delta',
    description: '希腊大写 Delta',
    category: 'Mathematics',
  },
  {
    name: 'Sigma',
    description: '希腊大写 Sigma',
    category: 'Mathematics',
  },
  {
    name: 'Pi',
    description: '希腊大写 Pi',
    category: 'Mathematics',
  },
  {
    name: 'left',
    description: '可伸缩的左侧定界符',
    category: 'Mathematics',
  },
  {
    name: 'right',
    description: '可伸缩的右侧定界符',
    category: 'Mathematics',
  },
  {
    name: 'mathbf',
    description: '数学粗体',
    signature: '{text}',
    category: 'Mathematics',
    snippet: 'mathbf{${1:x}}',
  },
  {
    name: 'mathit',
    description: '数学斜体',
    signature: '{text}',
    category: 'Mathematics',
    snippet: 'mathit{${1:text}}',
  },
  {
    name: 'mathrm',
    description: '数学正体',
    signature: '{text}',
    category: 'Mathematics',
    snippet: 'mathrm{${1:text}}',
  },
  {
    name: 'mathcal',
    description: '花体（手写体）',
    signature: '{text}',
    category: 'Mathematics',
    snippet: 'mathcal{${1:A}}',
  },
  {
    name: 'mathbb',
    description: '空心粗体',
    signature: '{text}',
    category: 'Mathematics',
    package: 'amsfonts',
    snippet: 'mathbb{${1:R}}',
  },
  {
    name: 'vec',
    description: '向量箭头',
    signature: '{symbol}',
    category: 'Mathematics',
    snippet: 'vec{${1:v}}',
  },
  {
    name: 'overline',
    description: '上划线',
    signature: '{expr}',
    category: 'Mathematics',
    snippet: 'overline{${1:AB}}',
  },
  {
    name: 'overbrace',
    description: '表达式上方花括号',
    signature: '{expr}',
    category: 'Mathematics',
    snippet: 'overbrace{${1:expr}}^{${2:label}}',
  },
  {
    name: 'underbrace',
    description: '表达式下方花括号',
    signature: '{expr}',
    category: 'Mathematics',
    snippet: 'underbrace{${1:expr}}_{${2:label}}',
  },
  {
    name: 'label',
    description: '定义交叉引用标签',
    signature: '{key}',
    category: 'References & Citations',
    snippet: 'label{${1:key}}',
  },
  {
    name: 'ref',
    description: '引用标签（编号）',
    signature: '{key}',
    category: 'References & Citations',
    snippet: 'ref{${1:key}}',
  },
  {
    name: 'pageref',
    description: '引用标签（页码）',
    signature: '{key}',
    category: 'References & Citations',
    snippet: 'pageref{${1:key}}',
  },
  {
    name: 'cite',
    description: '引用文献条目',
    signature: '[note]{key}',
    category: 'References & Citations',
    snippet: 'cite{${1:key}}',
  },
  {
    name: 'footnote',
    description: '脚注',
    signature: '{text}',
    category: 'References & Citations',
    snippet: 'footnote{${1:text}}',
  },
  {
    name: 'href',
    description: '超链接',
    signature: '{url}{text}',
    category: 'References & Citations',
    package: 'hyperref',
    snippet: 'href{${1:url}}{${2:text}}',
  },
  {
    name: 'url',
    description: '显示 URL',
    signature: '{url}',
    category: 'References & Citations',
    package: 'hyperref',
    snippet: 'url{${1:url}}',
  },
  {
    name: 'includegraphics',
    description: '插入图片',
    signature: '[options]{file}',
    category: 'Graphics & Floats',
    package: 'graphicx',
    snippet: 'includegraphics[width=${1:0.8}\\\\textwidth]{${2:image}}',
  },
  {
    name: 'caption',
    description: '浮动体标题（图注/表注）',
    signature: '[short]{text}',
    category: 'Graphics & Floats',
    snippet: 'caption{${1:Caption text}}',
  },
  {
    name: 'centering',
    description: '环境内居中',
    category: 'Graphics & Floats',
  },
  {
    name: 'item',
    description: '列表项',
    signature: '[label]',
    category: 'Lists',
    snippet: 'item ${1}',
  },
  {
    name: 'hline',
    description: '表格横线',
    category: 'Tables',
  },
  {
    name: 'cline',
    description: '表格部分横线',
    signature: '{i-j}',
    category: 'Tables',
    snippet: 'cline{${1:1}-${2:2}}',
  },
  {
    name: 'multicolumn',
    description: '合并多列',
    signature: '{n}{align}{text}',
    category: 'Tables',
    snippet: 'multicolumn{${1:2}}{${2:c}}{${3:text}}',
  },
  {
    name: 'hspace',
    description: '水平间距',
    signature: '{length}',
    category: 'Spacing & Layout',
    snippet: 'hspace{${1:1cm}}',
  },
  {
    name: 'vspace',
    description: '垂直间距',
    signature: '{length}',
    category: 'Spacing & Layout',
    snippet: 'vspace{${1:1cm}}',
  },
  {
    name: 'hfill',
    description: '撑满水平空间',
    category: 'Spacing & Layout',
  },
  {
    name: 'vfill',
    description: '撑满垂直空间',
    category: 'Spacing & Layout',
  },
  {
    name: 'bigskip',
    description: '较大垂直间距',
    category: 'Spacing & Layout',
  },
  {
    name: 'medskip',
    description: '中等垂直间距',
    category: 'Spacing & Layout',
  },
  {
    name: 'smallskip',
    description: '较小垂直间距',
    category: 'Spacing & Layout',
  },
  {
    name: 'noindent',
    description: '取消段落缩进',
    category: 'Spacing & Layout',
  },
  {
    name: 'indent',
    description: '强制段落缩进',
    category: 'Spacing & Layout',
  },
  {
    name: 'par',
    description: '结束段落',
    category: 'Spacing & Layout',
  },
  {
    name: 'linebreak',
    description: '建议换行',
    category: 'Spacing & Layout',
  },
  {
    name: 'newline',
    description: '强制换行',
    category: 'Spacing & Layout',
  },
  {
    name: 'pagebreak',
    description: '建议换页',
    category: 'Spacing & Layout',
  },
  {
    name: 'nopagebreak',
    description: '禁止换页',
    category: 'Spacing & Layout',
  },
  {
    name: 'newcommand',
    description: '定义新命令',
    signature: '{cmd}[n]{def}',
    category: 'Document Structure',
    snippet: 'newcommand{\\\\${1:cmdname}}[${2:0}]{${3:definition}}',
  },
  {
    name: 'renewcommand',
    description: '重定义已有命令',
    signature: '{cmd}[n]{def}',
    category: 'Document Structure',
    snippet: 'renewcommand{\\\\${1:cmdname}}[${2:0}]{${3:definition}}',
  },
  {
    name: 'providecommand',
    description: '仅在未定义时定义命令',
    signature: '{cmd}[n]{def}',
    category: 'Document Structure',
    snippet: 'providecommand{\\\\${1:cmdname}}[${2:0}]{${3:definition}}',
  },
  {
    name: 'def',
    description: 'TeX 原生宏定义',
    signature: '\\cmd{def}',
    category: 'Document Structure',
  },
  {
    name: 'newenvironment',
    description: '定义新环境',
    signature: '{name}[n]{begin}{end}',
    category: 'Document Structure',
    snippet: 'newenvironment{${1:name}}{${2:begin code}}{${3:end code}}',
  },
  {
    name: 'ldots',
    description: '基线省略号',
    category: 'Symbols',
  },
  {
    name: 'cdots',
    description: '居中省略号',
    category: 'Symbols',
  },
  {
    name: 'vdots',
    description: '竖排省略号',
    category: 'Symbols',
  },
  {
    name: 'ddots',
    description: '斜排省略号',
    category: 'Symbols',
  },
  {
    name: 'LaTeX',
    description: 'LaTeX 标志',
    category: 'Symbols',
  },
  {
    name: 'TeX',
    description: 'TeX 标志',
    category: 'Symbols',
  },
  {
    name: 'today',
    description: '当前日期',
    category: 'Symbols',
  },
  {
    name: 'copyright',
    description: '版权符号',
    category: 'Symbols',
  },
  {
    name: 'euro',
    description: '欧元符号',
    category: 'Symbols',
    package: 'eurosym',
  },
  {
    name: 'if',
    description: 'TeX 条件判断',
    category: 'Conditionals',
  },
  {
    name: 'else',
    description: '条件的 else 分支',
    category: 'Conditionals',
  },
  {
    name: 'fi',
    description: '条件判断结束',
    category: 'Conditionals',
  },
  {
    name: 'ifx',
    description: '比较两个记号是否相同',
    category: 'Conditionals',
  },
  {
    name: 'ifnum',
    description: '数值比较',
    category: 'Conditionals',
  },
  {
    name: 'ifdim',
    description: '尺寸比较',
    category: 'Conditionals',
  },
]

/**
 * @description 全量环境数据表。
 */
export const LATEX_ENVIRONMENTS: LatexEnvironmentEntry[] = [
  {
    name: 'document',
    description: '文档主体环境',
    category: 'Document Structure',
    snippet: 'begin{document}\n\t${1}\n\\\\end{document}',
  },
  {
    name: 'abstract',
    description: '摘要环境',
    category: 'Document Structure',
    snippet: 'begin{abstract}\n\t${1}\n\\\\end{abstract}',
  },
  {
    name: 'equation',
    description: '带编号公式',
    category: 'Mathematics',
    snippet: 'begin{equation}\n\t${1}\n\\\\end{equation}',
  },
  {
    name: 'equation*',
    description: '不带编号公式',
    category: 'Mathematics',
    package: 'amsmath',
    snippet: 'begin{equation*}\n\t${1}\n\\\\end{equation*}',
  },
  {
    name: 'align',
    description: '多行对齐公式（带编号）',
    category: 'Mathematics',
    package: 'amsmath',
    snippet: 'begin{align}\n\t${1} &= ${2} \\\\\\\\\n\\\\end{align}',
  },
  {
    name: 'align*',
    description: '多行对齐公式（不带编号）',
    category: 'Mathematics',
    package: 'amsmath',
    snippet: 'begin{align*}\n\t${1} &= ${2} \\\\\\\\\n\\\\end{align*}',
  },
  {
    name: 'gather',
    description: '多公式居中排列',
    category: 'Mathematics',
    package: 'amsmath',
    snippet: 'begin{gather}\n\t${1}\n\\\\end{gather}',
  },
  {
    name: 'multline',
    description: '多行长公式',
    category: 'Mathematics',
    package: 'amsmath',
    snippet: 'begin{multline}\n\t${1}\n\\\\end{multline}',
  },
  {
    name: 'cases',
    description: '分段函数',
    category: 'Mathematics',
    package: 'amsmath',
    snippet: 'begin{cases}\n\t${1} & \\\\text{if } ${2} \\\\\\\\\n\t${3} & \\\\text{otherwise}\n\\\\end{cases}',
  },
  {
    name: 'matrix',
    description: '无定界符矩阵',
    category: 'Mathematics',
    package: 'amsmath',
    snippet: 'begin{matrix}\n\t${1} & ${2} \\\\\\\\\n\t${3} & ${4}\n\\\\end{matrix}',
  },
  {
    name: 'pmatrix',
    description: '圆括号矩阵',
    category: 'Mathematics',
    package: 'amsmath',
    snippet: 'begin{pmatrix}\n\t${1} & ${2} \\\\\\\\\n\t${3} & ${4}\n\\\\end{pmatrix}',
  },
  {
    name: 'bmatrix',
    description: '方括号矩阵',
    category: 'Mathematics',
    package: 'amsmath',
    snippet: 'begin{bmatrix}\n\t${1} & ${2} \\\\\\\\\n\t${3} & ${4}\n\\\\end{bmatrix}',
  },
  {
    name: 'vmatrix',
    description: '竖线矩阵（行列式）',
    category: 'Mathematics',
    package: 'amsmath',
    snippet: 'begin{vmatrix}\n\t${1} & ${2} \\\\\\\\\n\t${3} & ${4}\n\\\\end{vmatrix}',
  },
  {
    name: 'itemize',
    description: '无序列表',
    category: 'Lists',
    snippet: 'begin{itemize}\n\t\\\\item ${1}\n\\\\end{itemize}',
  },
  {
    name: 'enumerate',
    description: '有序列表',
    category: 'Lists',
    snippet: 'begin{enumerate}\n\t\\\\item ${1}\n\\\\end{enumerate}',
  },
  {
    name: 'description',
    description: '描述列表',
    category: 'Lists',
    snippet: 'begin{description}\n\t\\\\item[${1:term}] ${2:description}\n\\\\end{description}',
  },
  {
    name: 'figure',
    description: '浮动插图环境',
    category: 'Graphics & Floats',
    snippet: 'begin{figure}[${1:htbp}]\n\t\\\\centering\n\t\\\\includegraphics[width=${2:0.8}\\\\textwidth]{${3:image}}\n\t\\\\caption{${4:Caption}}\n\t\\\\label{fig:${5:label}}\n\\\\end{figure}',
  },
  {
    name: 'table',
    description: '浮动表格环境',
    category: 'Tables',
    snippet: 'begin{table}[${1:htbp}]\n\t\\\\centering\n\t\\\\begin{tabular}{${2:c|c}}\n\t\t${3:content}\n\t\\\\end{tabular}\n\t\\\\caption{${4:Caption}}\n\t\\\\label{tab:${5:label}}\n\\\\end{table}',
  },
  {
    name: 'tabular',
    description: '表格内容环境',
    category: 'Tables',
    snippet: 'begin{tabular}{${1:c|c}}\n\t${2:content}\n\\\\end{tabular}',
  },
  {
    name: 'center',
    description: '居中内容',
    category: 'Text Formatting',
    snippet: 'begin{center}\n\t${1}\n\\\\end{center}',
  },
  {
    name: 'flushleft',
    description: '左对齐内容',
    category: 'Text Formatting',
    snippet: 'begin{flushleft}\n\t${1}\n\\\\end{flushleft}',
  },
  {
    name: 'flushright',
    description: '右对齐内容',
    category: 'Text Formatting',
    snippet: 'begin{flushright}\n\t${1}\n\\\\end{flushright}',
  },
  {
    name: 'quote',
    description: '短引文',
    category: 'Text Formatting',
    snippet: 'begin{quote}\n\t${1}\n\\\\end{quote}',
  },
  {
    name: 'quotation',
    description: '长引文（带缩进）',
    category: 'Text Formatting',
    snippet: 'begin{quotation}\n\t${1}\n\\\\end{quotation}',
  },
  {
    name: 'verse',
    description: '诗歌环境',
    category: 'Text Formatting',
    snippet: 'begin{verse}\n\t${1}\n\\\\end{verse}',
  },
  {
    name: 'verbatim',
    description: '原样文本（代码）',
    category: 'Text Formatting',
    snippet: 'begin{verbatim}\n${1}\n\\\\end{verbatim}',
  },
  {
    name: 'minipage',
    description: '页内迷你排版区',
    category: 'Spacing & Layout',
    snippet: 'begin{minipage}[${1:t}]{${2:0.45}\\\\textwidth}\n\t${3}\n\\\\end{minipage}',
  },
  {
    name: 'tikzpicture',
    description: 'TikZ 绘图环境',
    category: 'Graphics & Floats',
    package: 'tikz',
    snippet: 'begin{tikzpicture}\n\t${1}\n\\\\end{tikzpicture}',
  },
]

/**
 * @description 命令名到条目的查找表。
 */
export const LATEX_COMMAND_MAP = new Map(LATEX_COMMANDS.map(entry => [entry.name, entry]))

/**
 * @description 环境名到条目的查找表。
 */
export const LATEX_ENVIRONMENT_MAP = new Map(LATEX_ENVIRONMENTS.map(entry => [entry.name, entry]))
