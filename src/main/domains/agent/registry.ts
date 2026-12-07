/**
 * @description agent 清单与启动解析：PaperBrain 永不下载引擎，
 * 只探测用户机器上已有的 agent。探测与解析为纯 fs 读取；进程结束（连接测试清场）
 * 与引擎版本探测会 spawn 系统命令/引擎自身，见 probe.ts。
 * Windows：Codex 引擎经 MSIX 执行别名 reparse point / 官方安装器 / PATH（npm 包内平台二进制）；
 * dsh 经桌面应用内置 CLI；Gemini/opencode 与 npm 全局安装的原生 ACP CLI（NPM_ACP_AGENTS 表）经 node 直跑
 * js 入口；Cursor/Antigravity/Hermes 等安装器落地的原生 exe（EXE_ACP_AGENTS 表）直跑；
 * Claude Code 仅检测（接入需外部适配器，不自动安装）。
 * macOS/Linux：占位返回 null，桌面应用探测待平台接入时实现。
 */

import { dirname, join } from 'node:path'
import { existsSync, readdirSync, readFileSync, readlinkSync } from 'fs-extra'

/**
 * @description 已知 agent 清单（面板展示与探测的单一事实源；新增 agent 在此扩条目＋resolveAgentSpawn 加分支）。
 */
export interface AgentDef {
  id: string
  name: string
  // 手动选择引擎目录时展示的目录与入口说明。
  engineDirHint?: string
}

/**
 * @description 内置 agent 清单（面板展示与探测顺序即此表顺序）。
 */
export const AGENTS: AgentDef[] = [
  {
    id: 'codex',
    name: 'Codex CLI',
    engineDirHint: '选 Codex CLI 安装根目录（app\\resources\\codex.exe 或 resources\\codex.exe）、直接含 codex.exe 的目录，或 npm prefix（node_modules\\@openai\\codex\\vendor）。',
  },
  {
    id: 'dsh',
    name: 'DeepSeek Harness',
    engineDirHint: '选 DeepSeek Harness 安装根目录；目录中须同时有 DeepSeek Harness.exe 和 resources\\app\\dsh\\node_modules\\@deepseek-ai\\dsh-desktop-host\\lib\\cli.js。',
  },
  {
    id: 'zcode',
    name: 'ZCode',
    engineDirHint: '选 ZCode 安装根目录（resources\\glm\\zcode.cjs）、glm 子目录，或直接含 zcode.cjs 的目录。',
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    engineDirHint: '选 npm 全局 prefix（默认 %APPDATA%\\npm，含 node_modules\\@google\\gemini-cli），或直接选 @google\\gemini-cli 包目录。',
  },
  { id: 'claude', name: 'Claude Code CLI' },
  {
    id: 'opencode',
    name: 'opencode CLI',
    engineDirHint: '选 npm 全局 prefix（默认 %APPDATA%\\npm，含 node_modules\\opencode-ai），或直接选 opencode-ai 包目录。',
  },
  {
    id: 'cursor',
    name: 'Cursor CLI',
    engineDirHint: '选包含 cursor-agent.exe 的目录，或其上一级（bin\\cursor-agent.exe）；官方用户级目录通常是 %USERPROFILE%\\.local\\bin。',
  },
  {
    id: 'grok',
    name: 'Grok Build CLI',
    engineDirHint: '选 npm 全局 prefix（默认 %APPDATA%\\npm，含 node_modules\\@xai-official\\grok），或直接选 @xai-official\\grok 包目录。',
  },
  {
    id: 'kimi',
    name: 'Kimi Code CLI',
    engineDirHint: '选 npm 全局 prefix（默认 %APPDATA%\\npm，含 node_modules\\@moonshot-ai\\kimi-code），或直接选 @moonshot-ai\\kimi-code 包目录。',
  },
  {
    id: 'codebuddy',
    name: 'CodeBuddy CLI',
    engineDirHint: 'npm 安装选全局 prefix（默认 %APPDATA%\\npm，含 node_modules\\@tencent-ai\\codebuddy-code）或包目录；桌面 CLI 选安装根目录（bin\\codebuddy.exe）或直接含 codebuddy.exe 的目录。',
  },
  {
    id: 'qoder',
    name: 'Qoder CLI',
    engineDirHint: '选 npm 全局 prefix（默认 %APPDATA%\\npm，含 node_modules\\@qoder-ai\\qodercli\\package.json），或直接选 @qoder-ai\\qodercli 包目录。',
  },
  {
    id: 'qodercn',
    name: 'Qoder CN CLI',
    engineDirHint: '选 npm 全局 prefix（默认 %APPDATA%\\npm，含 node_modules\\@qodercn-ai\\qoderclicn\\package.json），或直接选 @qodercn-ai\\qoderclicn 包目录。',
  },
  {
    id: 'minimax',
    name: 'MiniMax Code CLI',
    engineDirHint: '选 npm 全局 prefix（默认 %APPDATA%\\npm，含 node_modules\\@minimax-ai\\code），或直接选 @minimax-ai\\code 包目录。',
  },
  {
    id: 'mimo',
    name: 'MiMo Code CLI',
    engineDirHint: '选 npm 全局 prefix（默认 %APPDATA%\\npm，含 node_modules\\mimocode），或直接选 mimocode 包目录。',
  },
  {
    id: 'antigravity',
    name: 'Antigravity CLI',
    engineDirHint: '选包含 agy.exe 的目录，或其上一级（bin\\agy.exe）；官方用户级目录通常是 %USERPROFILE%\\.local\\bin。',
  },
  {
    id: 'hermes',
    name: 'Hermes CLI',
    engineDirHint: '选包含 hermes.exe 的目录，或其上一级（bin\\hermes.exe）。',
  },
]

/**
 * @description 引擎来源：手动目录 > 桌面应用内置 > 官方安装器 > PATH CLI。
 */
export type EngineSource = 'manual' | 'desktop-app' | 'installer' | 'path'

/**
 * @description agent 启动描述：适配器/ACP 服务器的 spawn 参数（叠加到主进程继承环境上）。
 */
export interface AgentSpawn {
  command: string
  args: string[]
  env: Record<string, string>
  source: EngineSource
  /** 探测命中的引擎入口绝对路径（设置页详情展示实际落点） */
  enginePath: string
}

/**
 * @description Codex 桌面应用的 MSIX 包 family name（稳定，不随版本更新变化）。
 */
const CODEX_FAMILY = 'OpenAI.Codex_2p2nqsd0c76g0'

/**
 * @description 执行别名目录里的 reparse point 文件（任一存在即可解析出包内路径）。
 */
const CODEX_ALIAS_EXES = ['codex-core-command-runner.exe', 'codex-chrome-native-host.exe', 'chatgpt-desktop.exe']

/**
 * @description 引擎文件名候选（Windows 可执行）。
 */
const ENGINE_EXES = ['codex.exe']
/**
 * @description npm 全局安装的 Codex 包装器名（.cmd shim 直接 spawn 会抛 EINVAL，须解析包内平台二进制）。
 */
const CODEX_NPM_SHIM = 'codex.cmd'

/**
 * @description npm 安装的 @openai/codex 包内平台二进制（vendor/<三元组>/codex/codex.exe）。
 * @returns 二进制绝对路径；目录不存在或非 Windows 三元组返回 null。
 */
function codexNpmVendorExe(nodeModulesParentDir: string): string | null {
  const vendorDirs = [
    join(nodeModulesParentDir, 'node_modules', '@openai', 'codex', 'vendor'),
    join(nodeModulesParentDir, 'vendor'),
  ]
  for (const vendorDir of vendorDirs) {
    try {
      for (const triple of readdirSync(vendorDir)) {
        if (!/windows/i.test(triple))
          continue
        const exe = join(vendorDir, triple, 'codex', 'codex.exe')
        if (existsSync(exe))
          return exe
      }
    }
    catch {
      /* vendor 目录不存在：换下一个已知布局 */
    }
  }
  return null
}

/**
 * @description dsh 桌面应用安装位置与其内置 dsh CLI 入口。
 */
const DSH_INSTALL_DIR = () => join(process.env.LOCALAPPDATA ?? '', 'Programs', 'DeepSeek Harness')
const DSH_EXE_NAME = 'DeepSeek Harness.exe'
const DSH_CLI_JS = join('resources', 'app', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')

/**
 * @description Codex 适配器包入口（随项目依赖安装）。
 */
function codexAdapterJs(): string {
  return require.resolve('@agentclientprotocol/codex-acp')
}

/**
 * @description ZCode 桌面应用安装位置（按探测顺序：用户级安装、系统级安装）。
 */
function zcodeInstallDirs(): string[] {
  return [
    join(process.env.LOCALAPPDATA ?? '', 'Programs', 'ZCode'),
    join(process.env.ProgramFiles ?? '', 'ZCode'),
    join(process.env['ProgramFiles(x86)'] ?? '', 'ZCode'),
  ]
}
// ZCode 桌面应用内 zcode.cjs 相对路径
const ZCODE_CLI_REL = join('resources', 'glm', 'zcode.cjs')

/**
 * @description zcode-acp-server 包入口（随项目依赖安装；bin 与 server 入口同文件）。
 */
function zcodeAcpJs(): string | null {
  try {
    const pkgDir = dirname(require.resolve('zcode-acp-server/package.json'))
    for (const rel of ['dist/cli.js', 'dist/index.js']) {
      const p = join(pkgDir, rel)
      if (existsSync(p))
        return p
    }
  }
  catch {
    /* 包未安装：按未检测到处理 */
  }
  return null
}

/**
 * @description npm 全局 bin 目录候选（PATH 各段 + npm 默认 prefix；.cmd shim 与 node_modules 同目录）。
 */
function npmBinDirs(): string[] {
  const dirs = (process.env.PATH ?? '')
    .split(';')
    .map(s => s.trim().replace(/^"|"$/g, ''))
    .filter(Boolean)
  const appData = join(process.env.APPDATA ?? '', 'npm')
  if (!dirs.includes(appData))
    dirs.unshift(appData)
  return dirs
}

/**
 * @description 读取 npm 包声明的 CLI 入口。
 * @param packageDir npm 包目录。
 * @param binName 包声明的 CLI 名称。
 * @returns 存在的 JS 入口绝对路径；元数据无效或入口不存在时返回 null。
 */
function npmPackageCliEntry(packageDir: string, binName: string): string | null {
  try {
    const meta = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as {
      bin?: string | Record<string, string>
    }
    const rel = typeof meta.bin === 'string'
      ? meta.bin
      : meta.bin?.[binName]
    if (!rel)
      return null
    const entry = join(packageDir, rel)
    return existsSync(entry)
      ? entry
      : null
  }
  catch {
    /* package.json 缺失或损坏：换下一个已知布局 */
    return null
  }
}

/**
 * @description 解析 npm 包声明的 CLI 入口；自动探测要求全局 `.cmd` shim 存在，手动路径按包元数据定位。
 * @param pkg 包名（含 scope，如 @google/gemini-cli）。
 * @param binName shim 名（如 gemini）。
 * @param overrideDir 用户手动选择的目录；缺省时使用自动探测路径。
 * @param manualOnly true 时仅解析手动目录，不回退到自动探测。
 * @returns 真实 JS 入口及来源；未安装时返回 null。
 * @remarks Windows 上不能直接 spawn `.cmd`，因此解析到 JS 入口后由 Node 运行。
 */
function resolveNpmCliEntry(
  pkg: string,
  binName: string,
  overrideDir?: string,
  manualOnly = false,
): { path: string, source: EngineSource } | null {
  if (overrideDir) {
    const packageDirs = [
      join(overrideDir, 'node_modules', ...pkg.split('/')),
      overrideDir,
      dirname(overrideDir),
    ]
    for (const packageDir of [
      ...new Set(packageDirs),
    ]) {
      const entry = npmPackageCliEntry(packageDir, binName)
      if (entry)
        return { path: entry, source: 'manual' }
    }
  }
  if (manualOnly)
    return null

  for (const dir of npmBinDirs()) {
    if (!existsSync(join(dir, `${binName}.cmd`)))
      continue
    const entry = npmPackageCliEntry(join(dir, 'node_modules', ...pkg.split('/')), binName)
    if (entry)
      return { path: entry, source: 'path' }
  }
  return null
}

/**
 * @description 用户级 bin 目录（官方安装脚本在 Windows 的落地位置，如 Cursor/Antigravity）。
 */
function userLocalBinDirs(): string[] {
  return [
    join(process.env.USERPROFILE ?? '', '.local', 'bin'),
  ]
}

/**
 * @description CodeBuddy 官方安装器的固定布局目录。
 */
function codebuddyInstallDirs(): string[] {
  return [
    join(process.env.LOCALAPPDATA ?? '', 'codebuddy', 'bin'),
  ]
}

/**
 * @description npm 全局安装且原生 ACP 的 agent 表：js 入口经 node 直跑，spawn 追加 ACP 参数。
 */
const NPM_ACP_AGENTS: Record<string, { pkg: string, bin: string, acpArgs: string[] }> = {
  grok: {
    pkg: '@xai-official/grok',
    bin: 'grok',
    acpArgs: ['agent', 'stdio'],
  },
  kimi: {
    pkg: '@moonshot-ai/kimi-code',
    bin: 'kimi',
    acpArgs: ['acp'],
  },
  codebuddy: {
    pkg: '@tencent-ai/codebuddy-code',
    bin: 'codebuddy',
    acpArgs: ['--acp'],
  },
  qoder: {
    pkg: '@qoder-ai/qodercli',
    bin: 'qodercli',
    acpArgs: ['--acp'],
  },
  qodercn: {
    pkg: '@qodercn-ai/qoderclicn',
    bin: 'qodercn',
    acpArgs: ['--acp'],
  },
  minimax: {
    pkg: '@minimax-ai/code',
    bin: 'mcode',
    acpArgs: ['acp'],
  },
  mimo: {
    pkg: 'mimocode',
    bin: 'mimo',
    acpArgs: ['acp'],
  },
}

/**
 * @description 安装器落地的原生 exe ACP agent 表：exe 直跑；npm 形态存在时优先走 NPM_ACP_AGENTS。
 */
const EXE_ACP_AGENTS: Record<string, { exe: string, acpArgs: string[], extraDirs?: () => string[] }> = {
  cursor: {
    exe: 'cursor-agent.exe',
    acpArgs: ['acp'],
    extraDirs: userLocalBinDirs,
  },
  antigravity: {
    exe: 'agy.exe',
    acpArgs: ['acp'],
    extraDirs: userLocalBinDirs,
  },
  hermes: {
    exe: 'hermes.exe',
    acpArgs: ['acp'],
  },
  codebuddy: {
    exe: 'codebuddy.exe',
    acpArgs: ['--acp'],
    extraDirs: codebuddyInstallDirs,
  },
}

/**
 * @description 用户指定目录下的 Codex 引擎布局候选（MSIX 包根、resources 层、便携目录、npm 包内平台二进制）。
 */
export function engineDirCandidates(dir: string): string[] {
  const vendor = codexNpmVendorExe(dir)
  return [
    join(dir, 'app', 'resources', 'codex.exe'),
    join(dir, 'resources', 'codex.exe'),
    ...ENGINE_EXES.map(n => join(dir, n)),
    ...(vendor
      ? [vendor]
      : []),
  ]
}

/**
 * @description 用户指定目录下的 ZCode CLI 布局候选（应用根目录、resources 层、glm 层、直接指到文件所在目录）。
 */
export function zcodeDirCandidates(dir: string): string[] {
  return [
    join(dir, ZCODE_CLI_REL),
    join(dir, 'glm', 'zcode.cjs'),
    join(dir, 'zcode.cjs'),
  ]
}

/**
 * @description ZCode CLI 解析：手动目录 > 桌面应用默认安装位置 > PATH 上的 zcode.cjs；探测不到返回 null。
 */
function resolveZcodeCli(overrideDir?: string, manualOnly = false): { path: string, source: EngineSource } | null {
  if (process.platform !== 'win32')
    return null
  if (overrideDir) {
    for (const p of zcodeDirCandidates(overrideDir)) {
      if (existsSync(p))
        return { path: p, source: 'manual' }
    }
  }
  if (manualOnly)
    return null
  for (const installDir of zcodeInstallDirs()) {
    for (const p of zcodeDirCandidates(installDir)) {
      if (existsSync(p))
        return { path: p, source: 'desktop-app' }
    }
  }
  for (const seg of (process.env.PATH ?? '').split(';')) {
    const dir = seg.trim().replace(/^"|"$/g, '')
    if (!dir)
      continue
    const p = join(dir, 'zcode.cjs')
    if (existsSync(p))
      return { path: p, source: 'path' }
  }
  return null
}

/**
 * @description Codex 引擎解析：手动目录 > 桌面应用别名 readlink > 官方安装器布局 > PATH；探测不到返回 null。
 */
function resolveCodexEngine(overrideDir?: string, manualOnly = false): { path: string, source: EngineSource } | null {
  if (process.platform !== 'win32')
    return null
  if (overrideDir) {
    for (const p of engineDirCandidates(overrideDir)) {
      if (existsSync(p))
        return { path: p, source: 'manual' }
    }
  }
  if (manualOnly)
    return null
  const aliasDir = join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'WindowsApps', CODEX_FAMILY)
  for (const exe of CODEX_ALIAS_EXES) {
    try {
      const target = readlinkSync(join(aliasDir, exe))
      const m = /^(.*WindowsApps\\[^\\]+)/i.exec(target)
      if (!m)
        continue
      const engine = join(m[1], 'app', 'resources', 'codex.exe')
      if (existsSync(engine))
        return { path: engine, source: 'desktop-app' }
    }
    catch {
      /* 别名缺失或非 reparse point：换下一个 */
    }
  }
  // 官方安装器布局（install.ps1 装机位置）：%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe
  const installerEngine = join(process.env.LOCALAPPDATA ?? '', 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe')
  if (existsSync(installerEngine))
    return { path: installerEngine, source: 'installer' }
  for (const seg of (process.env.PATH ?? '').split(';')) {
    const dir = seg.trim().replace(/^"|"$/g, '')
    // Store 执行别名目录整段跳过：别名是 reparse point 而非真实可执行，撞上会误判来源与版本
    if (!dir || /Microsoft\\WindowsApps/i.test(dir))
      continue
    for (const name of ENGINE_EXES) {
      const p = join(dir, name)
      if (existsSync(p))
        return { path: p, source: 'path' }
    }
    // npm 全局安装形态（bin 目录只有 .cmd shim）：解析包内平台二进制，
    // shim 本身不能作为引擎路径（适配器/探测直 spawn .cmd 会抛 EINVAL）
    if (existsSync(join(dir, CODEX_NPM_SHIM))) {
      const exe = codexNpmVendorExe(dir)
      if (exe)
        return { path: exe, source: 'path' }
    }
  }
  return null
}

/**
 * @description 解析指定 agent 的启动描述（每次 spawn 前调用：MSIX 版本路径随应用更新漂移，不可缓存）。
 * @param id 目标 agent 标识。
 * @param overrideDir 用户手动指定的引擎安装目录；布局不命中时继续自动探测。
 * @param manualOnly true 时只检查 overrideDir，用于保存前验证。
 * @returns 启动描述；该 agent 未安装返回 null（面板显示「未检测到」）。
 * @remarks 仅实现 Windows。Codex = 适配器（随项目安装）经 node 直跑 + CODEX_PATH 指向已装引擎；dsh = 桌面应用。
 *          自带 dsh CLI，按官方 cmd 的等价形态直跑（ELECTRON_RUN_AS_NODE + --expose-internals），不经 .cmd 包装器；
 *          ZCode = zcode-acp-server 桥接桌面应用内置 CLI，ZCODE_BIN 指到 zcode.cjs、ZCODE_NODE 用当前 node；
 *          npm 形态原生 ACP 走 NPM_ACP_AGENTS 表（node 直跑 js 入口）、安装器 exe 走 EXE_ACP_AGENTS 表。
 */
export function resolveAgentSpawn(id: string, overrideDir?: string, manualOnly = false): AgentSpawn | null {
  if (process.platform !== 'win32')
    return null
  if (id === 'codex') {
    const engine = resolveCodexEngine(overrideDir, manualOnly)
    if (!engine)
      return null
    return {
      command: process.execPath,
      args: [
        codexAdapterJs(),
      ],
      env: { ELECTRON_RUN_AS_NODE: '1', CODEX_PATH: engine.path, INITIAL_AGENT_MODE: 'read-only' },
      source: engine.source,
      enginePath: engine.path,
    }
  }
  if (id === 'dsh') {
    const manualExe = overrideDir
      ? join(overrideDir, DSH_EXE_NAME)
      : ''
    const manualCliJs = overrideDir
      ? join(overrideDir, DSH_CLI_JS)
      : ''
    const manualFound = !!overrideDir && existsSync(manualExe) && existsSync(manualCliJs)
    if (!manualFound && manualOnly)
      return null
    const installDir = manualFound && overrideDir
      ? overrideDir
      : DSH_INSTALL_DIR()
    const exe = manualFound
      ? manualExe
      : join(installDir, DSH_EXE_NAME)
    const cliJs = manualFound
      ? manualCliJs
      : join(installDir, DSH_CLI_JS)
    if (!existsSync(exe) || !existsSync(cliJs))
      return null
    return {
      command: exe,
      args: [
        '--expose-internals',
        cliJs,
        '--profile',
        'acp',
      ],
      env: { ELECTRON_RUN_AS_NODE: '1' },
      source: manualFound ? 'manual' : 'desktop-app',
      enginePath: cliJs,
    }
  }
  if (id === 'zcode') {
    // ZCode：zcode-acp-server 桥接桌面应用内置 CLI（ZCODE_BIN 指到 zcode.cjs，ZCODE_NODE 用当前 node）
    const cli = resolveZcodeCli(overrideDir, manualOnly)
    const entry = zcodeAcpJs()
    if (!cli || !entry)
      return null
    return {
      command: process.execPath,
      args: [entry],
      env: { ELECTRON_RUN_AS_NODE: '1', ZCODE_BIN: cli.path, ZCODE_NODE: process.execPath },
      source: cli.source,
      enginePath: cli.path,
    }
  }
  if (id === 'gemini') {
    // Gemini CLI 原生 ACP：--experimental-acp 起 stdio server
    const entry = resolveNpmCliEntry('@google/gemini-cli', 'gemini', overrideDir, manualOnly)
    if (!entry)
      return null
    return {
      command: process.execPath,
      args: [entry.path, '--experimental-acp'],
      env: { ELECTRON_RUN_AS_NODE: '1' },
      source: entry.source,
      enginePath: entry.path,
    }
  }
  if (id === 'opencode') {
    // opencode 原生 ACP：`opencode acp` 子命令
    const entry = resolveNpmCliEntry('opencode-ai', 'opencode', overrideDir, manualOnly)
    if (!entry)
      return null
    return {
      command: process.execPath,
      args: [entry.path, 'acp'],
      env: { ELECTRON_RUN_AS_NODE: '1' },
      source: entry.source,
      enginePath: entry.path,
    }
  }
  const npmAcp = NPM_ACP_AGENTS[id]
  const exeAcp = EXE_ACP_AGENTS[id]
  const manualNpm = overrideDir && npmAcp
    ? resolveNpmCliEntry(npmAcp.pkg, npmAcp.bin, overrideDir, true)
    : null
  if (manualNpm && npmAcp) {
    return {
      command: process.execPath,
      args: [manualNpm.path, ...npmAcp.acpArgs],
      env: { ELECTRON_RUN_AS_NODE: '1' },
      source: 'manual',
      enginePath: manualNpm.path,
    }
  }
  const manualExe = overrideDir && exeAcp
    ? [
        overrideDir,
        join(overrideDir, 'bin'),
      ]
        .map(dir => join(dir, exeAcp.exe))
        .find((p) => {
          try {
            return existsSync(p)
          }
          catch {
            return false
          }
        })
    : undefined
  if (manualExe && exeAcp) {
    return {
      command: manualExe,
      args: exeAcp.acpArgs,
      env: {},
      source: 'manual',
      enginePath: manualExe,
    }
  }
  if (manualOnly)
    return null
  if (npmAcp) {
    const entry = resolveNpmCliEntry(npmAcp.pkg, npmAcp.bin)
    if (entry) {
      return {
        command: process.execPath,
        args: [entry.path, ...npmAcp.acpArgs],
        env: { ELECTRON_RUN_AS_NODE: '1' },
        source: entry.source,
        enginePath: entry.path,
      }
    }
  }
  if (exeAcp) {
    // 安装器固定布局优先，其次 PATH（跳过 WindowsApps 别名段）
    const exe = [
      ...(exeAcp.extraDirs?.() ?? []),
      ...(process.env.PATH ?? '')
        .split(';')
        .map(s => s.trim().replace(/^"|"$/g, ''))
        .filter(d => d && !/Microsoft\\WindowsApps/i.test(d)),
    ]
      .map(dir => join(dir, exeAcp.exe))
      .find((p) => {
        try {
          return existsSync(p)
        }
        catch {
          return false
        }
      })
    if (!exe)
      return null
    return {
      command: exe,
      args: exeAcp.acpArgs,
      env: {},
      source: 'path',
      enginePath: exe,
    }
  }
  if (id === 'claude') {
    // Claude Code 无原生 ACP：接入需外部适配器（claude-agent-acp），PaperBrain 不自动安装 → 恒无启动描述
    return null
  }
  return null
}

/**
 * @description 读取 dsh 主包版本号（纯 fs 读桌面应用内 package.json；读不到返回空串）。
 * @param enginePath dsh 内置 CLI 路径；缺省时使用默认安装位置。
 * @returns 版本串（如 0.2.1-rc.3）。
 */
export function dshVersion(enginePath?: string): string {
  try {
    const pkgPath = enginePath
      ? join(dirname(enginePath), '..', '..', '..', '@deepseek-ai', 'dsh', 'package.json')
      : join(DSH_INSTALL_DIR(), 'resources', 'app', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: string }
    return String(pkg.version ?? '')
  }
  catch {
    return ''
  }
}

/**
 * @description 各 agent 探测不到时的面板提示文案（只报状态，不给安装指引）。
 * @remarks Claude Code 已安装但缺适配器时给出具体说明（不自动安装，由用户自行决定）。
 */
export function agentMissingReason(id: string): string {
  if (id === 'claude' && resolveNpmCliEntry('@anthropic-ai/claude-code', 'claude')) {
    return '已安装 Claude Code CLI；接入需 ACP 适配器 claude-agent-acp（PaperBrain 不自动安装）'
  }
  if (id === 'zcode')
    return '未检测到 ZCode 桌面应用内置 CLI（zcode.cjs）'
  return '未检测到'
}
