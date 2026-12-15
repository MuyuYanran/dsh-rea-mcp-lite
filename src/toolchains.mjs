// 外部工具位置目录：REA 靠 child.env 里的这些变量找本机程序。
//
// REA 明确「不安装、不更新」外部工具，只按 PATH 或这些 REA_* 变量去找。
// 以前这些值只能手改 config.json（一个键一个绝对路径，错一个字母就是
// capability_unavailable），这个模块把它们变成一份可枚举、可探测、可校验的目录，
// 让面板能「列出来、点着选、保存前就知道对不对」。
//
// 三个约束：
//   1. 这里只收「位置」类变量。协议档位（REA_MCP_*）、预算调优（REA_JADX_HEAP_MIB 之类）、
//      运行期内部变量（REA_SOCKET / REA_TOKEN …）一律不在目录里 —— 那些不是「工具在哪」，
//      让它们出现在这个页面只会诱导用户填坏。
//   2. 探测只做只读检查（stat + PATH 查找），绝不执行用户填的程序。
//      「探测这个 exe 是否可用」如果靠跑它，等于把面板变成任意命令执行入口。
//   3. 保存时要按 REA 自己的 zod schema 预检（见 CONSTRAINTS）。这不是洁癖：
//      REA 的 environmentSchema 是「一个键不合格就整体 ConfigurationError」，
//      进程直接 exit 1，**263 个工具一个都不出来**。实测踩过：
//      REA_GHIDRA_CHECKPOINT_DIR 填 D:\... 会让 REA 报
//      "must be an absolute POSIX directory path" 并拒绝启动。
//      所以宁可在这里拒存，也不能让它落到 child.env 里。
import fsDefault from 'node:fs';
import pathDefault from 'node:path';

/** 分组：面板按这个顺序渲染，组内按 TOOLCHAINS 的顺序。 */
export const GROUPS = [
  { id: 'disasm', label: '反汇编与调试', labelEn: 'Disassembly & debugging' },
  { id: 'decompiler', label: '反编译器与 IDE', labelEn: 'Decompilers & IDEs' },
  { id: 'managed', label: '托管代码与移动端', labelEn: 'Managed code & mobile' },
  { id: 'network', label: '网络与信号', labelEn: 'Network & signals' },
  { id: 'firmware', label: '固件与系统', labelEn: 'Firmware & system' },
  { id: 'sandbox', label: '受限执行与构建', labelEn: 'Sandboxed execution & build' },
  { id: 'triage', label: '样本分诊', labelEn: 'Sample triage' },
  { id: 'browser', label: '浏览器', labelEn: 'Browser' },
  { id: 'custom', label: '自定义', labelEn: 'Custom' },
];

// kind 的三个值决定 UI 给什么按钮、探测怎么做：
//   command → 可执行文件，允许填 PATH 里的裸命令名（如 tshark）
//   file    → 具体文件（jar / gdbinit / json），必须是完整路径
//   dir     → 目录
//   url     → 网络地址，只校验形状，不连
export const TOOLCHAINS = [
  // ── 反汇编与调试 ──────────────────────────────────────────────
  { env: 'REA_OBJDUMP_COMMAND', group: 'disasm', kind: 'command', label: 'objdump', hint: '反汇编与节表；formats 族的 ELF/PE 解析靠它', hintEn: 'Disassembly and section tables; the formats bundle uses it for ELF/PE parsing' },
  { env: 'REA_RIZIN_COMMAND', group: 'disasm', kind: 'command', label: 'rizin', hint: '反汇编与函数图；native 族的行内反汇编走它', hintEn: 'Disassembly and function graphs; the native bundle uses it for inline disassembly' },
  { env: 'REA_GDB_COMMAND', group: 'disasm', kind: 'command', label: 'gdb', hint: '原生调试会话（debug 族）', hintEn: 'Native debug sessions (debug bundle)' },
  { env: 'REA_PWNDBG_GDB', group: 'disasm', kind: 'command', label: 'pwndbg gdb', gate: 'linux', hint: '带 pwndbg 的 gdb；不填就退回 REA_GDB_COMMAND', hintEn: 'A pwndbg-enabled gdb; falls back to REA_GDB_COMMAND when blank' },
  { env: 'REA_PWNDBG_GDBINIT', group: 'disasm', kind: 'file', label: 'pwndbg gdbinit', gate: 'linux', hint: 'gdbinit 脚本，启动调试会话时 source 它', hintEn: 'gdbinit script sourced when a debug session starts' },
  { env: 'REA_PWNDBG_VENV_PATH', group: 'disasm', kind: 'dir', label: 'pwndbg venv', gate: 'linux', hint: 'pwndbg 所在的 Python 虚拟环境根目录', hintEn: 'Root of the Python virtualenv that holds pwndbg' },
  { env: 'REA_CUTTER_BRIDGE_DIR', group: 'disasm', kind: 'dir', label: 'Cutter 桥接目录', hint: 'Cutter 的 Python 桥接脚本目录（Cutter 2.4.1 是唯一可用版本）', hintEn: 'Folder holding the Cutter Python bridge scripts (Cutter 2.4.1 is the only working release)' },

  // ── 反编译器与 IDE ───────────────────────────────────────────
  { env: 'REA_GHIDRA_PROJECT_PATH', group: 'decompiler', kind: 'file', label: 'Ghidra 项目', hint: '已解包的 .gpr 项目标记文件（.gzf 要先还原成 .grez 再展开）；不能与检查点目录或 NativeAOT 插件同时填', hintEn: 'An expanded .gpr project marker (restore .grez first; a .gzf is a packed program, not a project); cannot be combined with the checkpoint dir or the NativeAOT plugin', require: { absolute: true, suffix: ['.gpr'] }, exclusive: ['REA_GHIDRA_CHECKPOINT_DIR', 'REA_GHIDRA_NATIVEAOT_JAR'] },
  { env: 'REA_GHIDRA_CHECKPOINT_DIR', group: 'decompiler', kind: 'dir', label: 'Ghidra 检查点目录', gate: 'posix', hint: '反编译检查点落盘位置；REA 只接受 POSIX 绝对路径，且不能与已有项目或 NativeAOT 插件同时填', hintEn: 'Where decompile checkpoints are written; REA only accepts an absolute POSIX path, and it cannot be combined with an existing project or the NativeAOT plugin', require: { posixDir: true }, exclusive: ['REA_GHIDRA_PROJECT_PATH', 'REA_GHIDRA_NATIVEAOT_JAR'] },
  { env: 'REA_GHIDRA_NATIVEAOT_JAR', group: 'decompiler', kind: 'file', label: 'NativeAOT 插件 jar', gate: 'linux', hint: 'Ghidra 的 NativeAOT 分析插件；NativeAOT 恢复只在 Linux 验证过，一般留空', hintEn: 'The Ghidra NativeAOT analyzer plugin; NativeAOT recovery is verified on Linux only, so this is normally blank', require: { absolute: true }, exclusive: ['REA_GHIDRA_PROJECT_PATH', 'REA_GHIDRA_CHECKPOINT_DIR'] },
  { env: 'REA_IDA_MCP_CONFIG', group: 'decompiler', kind: 'file', label: 'IDA MCP 注册表', hint: '上游 IDA MCP 的 JSON 注册文件', hintEn: 'JSON registration file of the upstream IDA MCP server', require: { absolute: true } },
  { env: 'REA_JEB_MCP_URL', group: 'decompiler', kind: 'url', label: 'JEB MCP 地址', hint: '默认 http://127.0.0.1:8425/mcp；只认 loopback 主机与 /mcp 路由', hintEn: 'Defaults to http://127.0.0.1:8425/mcp; only literal loopback hosts and the /mcp route are accepted', require: { jebUrl: true } },
  { env: 'REA_KUNA_COMMAND', group: 'decompiler', kind: 'command', label: 'kuna', gate: 'linux', hint: 'kuna 反编译器可执行文件', hintEn: 'The kuna decompiler executable' },
  { env: 'REA_KUNA_CACHE_DIR', group: 'decompiler', kind: 'dir', label: 'kuna 缓存目录', gate: 'linux', hint: 'kuna 工程缓存位置', hintEn: 'Where kuna caches its projects' },
  { env: 'REA_MANAGED_LINUX_HOPPER_LAUNCHER', group: 'decompiler', kind: 'command', label: 'Hopper 启动器', gate: 'linux', hint: '托管代码（.NET）在 Linux 上走 Hopper 时的启动器', hintEn: 'Launcher used for managed (.NET) code through Hopper on Linux' },

  // ── 托管代码与移动端 ─────────────────────────────────────────
  { env: 'REA_ILSPY_CMD_PATH', group: 'managed', kind: 'command', label: 'ILSpy', hint: 'ILSpy 命令行；.NET 程序集反编译。必须是绝对路径（裸命令名会被 REA 拒绝）', hintEn: 'ILSpy command line; decompiles .NET assemblies. Must be an absolute path (REA rejects a bare command name)', require: { absolute: true } },
  { env: 'REA_JADX_MCP_JAR', group: 'managed', kind: 'file', label: 'jadx MCP jar', hint: 'jadx 的 MCP 插件 jar', hintEn: 'The jadx MCP plugin jar' },
  { env: 'REA_APKTOOL_COMMAND', group: 'managed', kind: 'command', label: 'apktool', hint: 'APK 解包与重打包', hintEn: 'APK unpacking and repacking' },
  { env: 'REA_BINWALK_COMMAND', group: 'managed', kind: 'command', label: 'binwalk', gate: 'linux', hint: '固件与镜像里的内嵌文件系统', hintEn: 'Embedded filesystems inside firmware and images' },
  { env: 'REA_ADB_PATH', group: 'managed', kind: 'command', label: 'adb', hint: 'Android 设备与模拟器通道', hintEn: 'Android device and emulator channel' },

  // ── 网络与信号 ──────────────────────────────────────────────
  { env: 'REA_TSHARK_COMMAND', group: 'network', kind: 'command', label: 'tshark', hint: '抓包解析；capture 族的主力', hintEn: 'Packet capture parsing; the workhorse of the capture bundle' },
  { env: 'REA_CAPINFOS_COMMAND', group: 'network', kind: 'command', label: 'capinfos', hint: '抓包文件摘要（时长、包数、端点）', hintEn: 'Capture-file summaries (duration, packet count, endpoints)' },
  { env: 'REA_SIGROK_COMMAND', group: 'network', kind: 'command', label: 'sigrok-cli', hint: '逻辑/信号记录解码', hintEn: 'Logic and signal recording decoding' },
  { env: 'REA_MITMDUMP_COMMAND', group: 'network', kind: 'command', label: 'mitmdump', gate: 'linux', hint: 'TLS 拦截与流量落盘', hintEn: 'TLS interception and traffic dumps' },

  // ── 固件与系统 ──────────────────────────────────────────────
  { env: 'REA_DCONF_COMMAND', group: 'firmware', kind: 'command', label: 'dconf', gate: 'linux', hint: 'Linux 桌面配置读取（dconf-cli）', hintEn: 'Linux desktop configuration reader (dconf-cli)' },
  { env: 'REA_XPROP_COMMAND', group: 'firmware', kind: 'command', label: 'xprop', gate: 'linux', hint: 'X11 窗口属性读取', hintEn: 'X11 window property reader' },
  { env: 'REA_UNBLOB_COMMAND', group: 'firmware', kind: 'command', label: 'unblob', gate: 'linux', hint: '固件解包（比 binwalk 更细）', hintEn: 'Firmware extraction, finer-grained than binwalk' },
  { env: 'REA_WABT_BIN_DIRECTORY', group: 'firmware', kind: 'dir', label: 'WABT bin 目录', hint: 'wasm-validate / wasm2wat 所在目录', hintEn: 'Folder holding wasm-validate / wasm2wat' },
  { env: 'REA_WAKARU_COMMAND', group: 'firmware', kind: 'command', label: 'wakaru', gate: 'linux', hint: 'JavaScript 反混淆', hintEn: 'JavaScript deobfuscation' },
  { env: 'REA_DARWIN_SWIFTC_PATH', group: 'firmware', kind: 'command', label: 'swiftc', gate: 'darwin', hint: 'macOS 上编译 Swift 探针', hintEn: 'Compiles Swift probes on macOS' },

  // ── 受限执行与构建 ───────────────────────────────────────────
  { env: 'REA_AGENT_ENV_COMMAND', group: 'sandbox', kind: 'command', label: 'agentenv', hint: 'appbuild 族的执行后端；没它这一族整体不可用', hintEn: 'Execution backend for the appbuild bundle; without it that whole bundle is unavailable' },
  { env: 'REA_DOCKER_COMMAND', group: 'sandbox', kind: 'command', label: 'docker', hint: 'appbuild 族起隔离环境用它', hintEn: 'Starts the isolated environment for the appbuild bundle' },
  { env: 'REA_PWNTOOLS_PYTHON', group: 'sandbox', kind: 'command', label: 'pwntools python', gate: 'linux', hint: '带 pwntools 的 Python 解释器', hintEn: 'A Python interpreter with pwntools installed' },
  { env: 'REA_EVM_PRLIMIT_COMMAND', group: 'sandbox', kind: 'command', label: 'prlimit (EVM)', gate: 'linux', hint: 'EVM 分析用的 prlimit（Linux）', hintEn: 'prlimit used for EVM analysis (Linux)' },
  { env: 'REA_FIRMWARE_PRLIMIT_COMMAND', group: 'sandbox', kind: 'command', label: 'prlimit (固件)', gate: 'linux', hint: '固件分析用的 prlimit（Linux）', hintEn: 'prlimit used for firmware analysis (Linux)' },
  { env: 'REA_SIGROK_PRLIMIT_COMMAND', group: 'sandbox', kind: 'command', label: 'prlimit (sigrok)', gate: 'linux', hint: '信号解码用的 prlimit（Linux）', hintEn: 'prlimit used for signal decoding (Linux)' },
  { env: 'REA_TSHARK_PRLIMIT_COMMAND', group: 'sandbox', kind: 'command', label: 'prlimit (tshark)', gate: 'linux', hint: '抓包解析用的 prlimit（Linux）', hintEn: 'prlimit used for packet parsing (Linux)' },
  { env: 'REA_JAVASCRIPT_PRLIMIT_COMMAND', group: 'sandbox', kind: 'command', label: 'prlimit (JS)', gate: 'linux', hint: 'JS 分析用的 prlimit（Linux）', hintEn: 'prlimit used for JS analysis (Linux)' },

  // ── 样本分诊 ────────────────────────────────────────────────
  // 7.1.0 的 inspect_yara_matches 用它；不填时 REA 会退回 PATH 里的 yara。
  { env: 'REA_YARA_COMMAND', group: 'triage', kind: 'command', label: 'yara', hint: 'YARA 规则扫描（inspect_yara_matches）；不填就用 PATH 里的 yara', hintEn: 'YARA rule scanning (inspect_yara_matches); falls back to yara on PATH when blank' },

  // ── 浏览器 ─────────────────────────────────────────────────
  { env: 'REA_BROWSER_EXECUTABLE', group: 'browser', kind: 'command', label: '浏览器', hint: 'Playwright 用的 Chromium 可执行文件', hintEn: 'Chromium executable used by Playwright' },
];

/** 目录里所有合法的键。写入口只认这个集合。 */
export const TOOLCHAIN_KEYS = TOOLCHAINS.map((entry) => entry.env);

const BY_ENV = new Map(TOOLCHAINS.map((entry) => [entry.env, entry]));

// ── 自定义项 ─────────────────────────────────────────────────────────
//
// 「工具位置」页面除了上面 39 个已知变量，还需要能写别的 REA_* 变量：
// REA 的版本会加新键，用户也可能有自己的一批。两条路都走同一个白名单，
// 但自定义项必须**先登记**（存在 config.toolchainCustom 里），而不是
// 「任何 REA_ 开头的键都放行」—— 后者等于把回环面板变成任意环境注入入口，
// 一个页面上的 XSS 就能改 PATH / NODE_OPTIONS / LD_PRELOAD。
//
// 登记本身是显式动作（面板「添加自定义项」/ `toolchains add`），且仍然要过：
//   - 键名形状 `REA_[A-Z0-9_]+`（REA 只读这个前缀）
//   - 不在保留名单里（内部运行期变量、协议档位，写进去只会把 REA 弄坏）
//   - 值格式按登记的 kind 走同一套 constraintViolation / 探测
export const CUSTOM_KEY_PATTERN = /^REA_[A-Z0-9_]+$/;

/** 不允许当「自定义工具位置」的键：内部运行期变量与协议档位，不是「工具在哪」。 */
export const RESERVED_KEYS = new Set([
  'REA_MCP_INPUT_SCHEMA_PROFILE',
  'REA_MCP_OUTPUT_SCHEMA_PROFILE',
  'REA_SOCKET',
  'REA_TOKEN',
  'REA_RUN_ID',
  'REA_STATE_FORMAT',
  'REA_PAYLOAD',
  'REA_LOG_LEVEL',
  'REA_TIMEOUT_S',
  'REA_TARGET_PATH',
  'REA_ANALYSIS_PROVIDER',
  'REA_WORKFLOW_PROVIDER',
]);

const CUSTOM_KINDS = new Set(['command', 'file', 'dir', 'url']);

/**
 * 校验一个自定义键的登记信息。返回 { def } 或 { error }。
 * def 与内置条目同形，所以后面的探测/校验代码不用分叉。
 */
export function customDef(env, spec, platform = process.platform) {
  void platform;
  if (typeof env !== 'string' || !CUSTOM_KEY_PATTERN.test(env)) {
    return { error: '键名必须形如 REA_SOMETHING（大写字母、数字与下划线）' };
  }
  if (RESERVED_KEYS.has(env)) {
    return { error: `${env} 是 REA 的内部变量，不是「工具在哪」，不能登记成自定义位置` };
  }
  if (BY_ENV.has(env)) {
    return { error: `${env} 已经在内置目录里了，不用重复登记` };
  }
  const kind = spec?.kind;
  if (typeof kind !== 'string' || !CUSTOM_KINDS.has(kind)) {
    return { error: '类型必须是 command / file / dir / url 之一' };
  }
  const label = typeof spec?.label === 'string' ? spec.label.trim() : '';
  return {
    def: {
      env,
      group: 'custom',
      kind,
      label: label === '' ? env : label.slice(0, 60),
      hint: typeof spec?.hint === 'string' ? spec.hint.slice(0, 200) : '',
      hintEn: typeof spec?.hintEn === 'string' ? spec.hintEn.slice(0, 200) : '',
      custom: true,
    },
  };
}

/** 把 config.toolchainCustom 规范成 { env: { label, kind, hint } }，坏条目按条丢弃。 */
export function normalizeCustom(raw) {
  const out = {};
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [env, spec] of Object.entries(raw)) {
    const result = customDef(env, spec);
    if (result.error !== undefined) continue;
    const { def } = result;
    out[env] = { label: def.label, kind: def.kind, hint: def.hint, hintEn: def.hintEn };
  }
  return out;
}

// ── 一键检测用到的候选文件名 ─────────────────────────────────────────
//
// 「一键检测」= 去 PATH 与本机常见安装目录里找这些程序，把找到的路径提上来，
// 用户点一下就填。它不执行任何程序（见文件头第二个约束），只做 stat。
//
// 表与 TOOLCHAINS 分开写，因为「变量叫什么」和「程序文件叫什么」是两件事：
// REA_WABT_BIN_DIRECTORY 要的是目录，靠目录里有没有 wasm2wat 认出来。
const DETECT_FILES = {
  REA_OBJDUMP_COMMAND: ['objdump'],
  REA_RIZIN_COMMAND: ['rizin', 'rizin.exe'],
  REA_GDB_COMMAND: ['gdb'],
  REA_PWNDBG_GDB: ['gdb'],
  REA_PWNDBG_GDBINIT: ['gdbinit', 'gdbinit.py'],
  REA_KUNA_COMMAND: ['kuna'],
  REA_ILSPY_CMD_PATH: ['ilspycmd'],
  REA_JADX_MCP_JAR: ['jadx-headless-mcp-0.7.1-all.jar', 'jadx-headless-mcp-all.jar'],
  REA_APKTOOL_COMMAND: ['apktool', 'apktool.jar'],
  REA_BINWALK_COMMAND: ['binwalk'],
  REA_ADB_PATH: ['adb'],
  REA_TSHARK_COMMAND: ['tshark'],
  REA_CAPINFOS_COMMAND: ['capinfos'],
  REA_SIGROK_COMMAND: ['sigrok-cli'],
  REA_MITMDUMP_COMMAND: ['mitmdump'],
  REA_DCONF_COMMAND: ['dconf'],
  REA_XPROP_COMMAND: ['xprop'],
  REA_UNBLOB_COMMAND: ['unblob'],
  REA_WAKARU_COMMAND: ['wakaru'],
  REA_DARWIN_SWIFTC_PATH: ['swiftc'],
  REA_AGENT_ENV_COMMAND: ['agent-env'],
  REA_DOCKER_COMMAND: ['docker'],
  REA_PWNTOOLS_PYTHON: ['python3', 'python'],
  REA_BROWSER_EXECUTABLE: ['chrome', 'chromium', 'chrome.exe', 'chromium.exe', 'msedge', 'msedge.exe'],
  REA_IDA_MCP_CONFIG: ['ida-mcp.json', 'mcp-ida.json'],
  REA_GHIDRA_NATIVEAOT_JAR: ['NativeAOT.jar'],
  REA_GHIDRA_PROJECT_PATH: [],
};

// dir 型：靠目录里的标记文件认出来。
const DETECT_MARKERS = {
  REA_WABT_BIN_DIRECTORY: ['wasm2wat', 'wasm2wat.exe', 'wasm-validate', 'wasm-validate.exe'],
  REA_CUTTER_BRIDGE_DIR: ['rea_bridge.py'],
  REA_PWNDBG_VENV_PATH: ['bin/gdbinit.py', 'Scripts/python.exe', 'pyvenv.cfg'],
  REA_KUNA_CACHE_DIR: [],
  REA_GHIDRA_CHECKPOINT_DIR: [],
};

/**
 * 一键检测：在 searchDirs 里找每个键对应的程序。
 *
 * 只 stat，不执行；找不到就是找不到，不改动任何配置（检测与写入是两件事，
 * 用户看过结果再决定填哪个 —— 自动填一份猜出来的路径比让他手填更危险）。
 *
 * 扫描深度：PATH 里的目录只看一层（那是「命令直接放这」的位置）；用户显式给的
 * 根目录（deep）再往下走 depth 层，因为绿色版工具常常是
 * `_Tools/wireshark-4.7.4/bin/tshark.exe` 这种套一层的布局。
 *
 * @param {object} options { searchDirs, deep, depth, extraCustom, fs, path, platform, maxPerKey }
 * @returns {{ rows: Array, scanned: number, searchDirs: string[] }}
 */
export function detectToolchains(options = {}) {
  const fs = options.fs ?? fsDefault;
  const path = options.path ?? pathDefault;
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const maxPerKey = Number.isFinite(options.maxPerKey) ? Math.max(1, options.maxPerKey) : 6;
  const custom = normalizeCustom(options.extraCustom);
  const deep = options.deep === true;
  const depth = Number.isFinite(options.depth) ? Math.max(0, Math.min(4, options.depth)) : 2;
  // 递归展开的子目录总数上限：防止用户拿 C:\ 当根目录把面板卡死。
  const maxDirs = Number.isFinite(options.maxDirs) ? Math.max(1, options.maxDirs) : 2000;

  const roots = Array.isArray(options.searchDirs) && options.searchDirs.length > 0
    ? options.searchDirs.filter((dir) => typeof dir === 'string' && dir !== '')
    : String(env.PATH ?? env.Path ?? '').split(path.delimiter).filter((dir) => dir !== '');

  const dirs = deep ? expandDirs(roots, { fs, path, depth, maxDirs }) : roots;

  const suffixes = platform === 'win32'
    ? ['', ...String(env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)]
    : [''];
  const defs = [
    ...TOOLCHAINS,
    ...Object.entries(custom).map(([key, spec]) => customDef(key, spec).def).filter(Boolean),
  ];

  const rows = [];
  for (const def of defs) {
    const names = DETECT_FILES[def.env] ?? (def.custom === true ? [def.label] : []);
    const markers = DETECT_MARKERS[def.env] ?? [];
    // url 型与「已有项目」型没有可检测的文件；没有候选名的自定义项也不猜。
    if (names.length === 0 && markers.length === 0) continue;

    const found = [];
    const seenValues = new Set();
    const push = (value) => {
      if (value === '' || found.length >= maxPerKey) return;
      // Windows 上 rizin.EXE 与 rizin.exe 是同一个文件，别列两遍。
      const key = platform === 'win32' ? value.toLowerCase() : value;
      if (seenValues.has(key)) return;
      seenValues.add(key);
      found.push(value);
    };

    for (const dir of dirs) {
      if (def.kind === 'dir') {
        for (const marker of markers) {
          const candidate = path.join(dir, marker);
          try {
            if (fs.statSync(candidate).isFile()) push(dir);
          } catch {
            // 没有就继续。
          }
        }
        continue;
      }
      for (const name of names) {
        // 候选名已经带扩展名时不要重复拼 PATHEXT（tshark.exe.exe）。
        const variants = /\.[a-z0-9]+$/i.test(name) ? [''] : suffixes;
        for (const suffix of variants) {
          const candidate = path.join(dir, name + suffix);
          try {
            const stat = fs.statSync(candidate);
            if (def.kind === 'dir' && stat.isDirectory()) push(candidate);
            else if (def.kind !== 'dir' && stat.isFile()) {
              // Windows 上「可执行命令」必须有可执行后缀：`cutter\share\magic\python`
              // 这种同名脚本会把 REA_PWNTOOLS_PYTHON 指到一个跑不起来的文件上。
              if (def.kind === 'command' && !executableName(candidate, platform)) continue;
              push(candidate);
            }
          } catch {
            // 没有就继续。
          }
        }
      }
    }

    const gateReason = hostGateReason(def, platform);
    rows.push({
      env: def.env,
      label: def.label,
      kind: def.kind,
      gate: def.gate ?? null,
      gateReason,
      found,
      current: typeof (options.childEnv ?? {})[def.env] === 'string' ? options.childEnv[def.env] : '',
    });
  }

  return { rows, scanned: dirs.length, searchDirs: dirs.slice(0, 40) };
}

/**
 * 把根目录展开成「根 + 若干层子目录」。
 *
 * 只用来做浅层探索，所以：跳过隐藏目录与 node_modules（几十万个文件、而且不是
 * 工具安装位置），按路径去重，总数撞上 maxDirs 就直接停（宁可少扫不可卡死）。
 */
function expandDirs(roots, { fs, path, depth, maxDirs }) {
  const seen = new Set();
  const out = [];
  const skip = new Set(['node_modules', '.git', '.cache', '__pycache__', 'site-packages']);

  const visit = (dir, level) => {
    if (out.length >= maxDirs) return;
    const key = process.platform === 'win32' ? dir.toLowerCase() : dir;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(dir);
    if (level >= depth) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= maxDirs) return;
      if (!entry.isDirectory() || entry.name.startsWith('.') || skip.has(entry.name)) continue;
      visit(path.join(dir, entry.name), level + 1);
    }
  };

  for (const root of roots) visit(path.resolve(root), 0);
  return out;
}


/** 该键在目录里的定义；不在目录里返回 undefined。 */
export function toolchainDef(env) {
  return BY_ENV.get(env);
}

/** 值里带路径分隔符 / 盘符 = 用户给的是路径，否则是命令名。 */
function looksLikePath(value) {
  return /[\\/]/.test(value) || /^[a-zA-Z]:/.test(value);
}

/**
 * 这个文件名在目标平台上算不算「能直接执行的东西」。
 *
 * 只判后缀，不看权限位：Windows 的 PATHEXT 是可执行后缀清单，而 POSIX 上
 * 任意文件都可能带 +x（stat 里也能查，但检测的语义是「像不像工具」，不是「能不能跑」）。
 */
function executableName(candidate, platform) {
  if (platform !== 'win32') return true;
  return /\.(exe|cmd|bat|com|ps1)$/i.test(candidate);
}


/**
 * 按 REA 自己的 schema 预检一个值。返回 null 表示通过，否则返回给人看的原因。
 *
 * 为什么必须在这里做：REA 的 environmentSchema 是一个整体 zod 对象，
 * 任何一个键不合格 → ConfigurationError → 进程 exit 1 → 263 个工具全没。
 * 也就是说「面板放行了一个格式不对的值」的代价不是「那个工具不可用」，
 * 而是「整个 REA 不可用」。这不是可以留给运行时去报的错。
 *
 * 规则逐条对应 REA 源码（rea-agents 6.10.1，
 * `dist/cli-runtime/environment-BysPqLj9.js` 的 environmentSchema 与
 * `dist/config/jebMcpEndpoint.js` 的 parseJebMcpEndpoint）：
 *   - absolute  → node:path 的 isAbsolute（原值直接用，不做 win32/posix 混判）
 *   - posixDir  → value.startsWith("/") && !value.includes("\0")
 *   - jebUrl    → http(s) + 字面 loopback（127.0.0.1 / [::1]）+ 无凭据 + /mcp + 无 query/fragment
 *   - suffix    → 文件后缀白名单
 *
 * @returns {string|null}
 */
export function constraintViolation(def, value, platform = process.platform) {
  const rule = def.require;
  if (rule === undefined) return null;
  const text = String(value);

  if (rule.posixDir === true) {
    if (!text.startsWith('/') || text.includes('\u0000')) {
      return 'REA 只接受 POSIX 绝对路径（以 / 开头）；Windows 盘符路径会让 REA 拒绝启动，请留空';
    }
    return null;
  }

  if (rule.absolute === true) {
    // 用目标平台语义判：Win32 下 D:\x 与 \\srv\x 都算绝对，/x 不算。
    const absolute = platform === 'win32'
      ? /^[a-zA-Z]:[\\/]/.test(text) || text.startsWith('\\\\') || /^\/[/\\]/.test(text)
      : text.startsWith('/');
    if (!absolute) {
      return '这里必须是绝对路径（相对路径会被 REA 拒绝，并连带整个服务起不来）';
    }
  }

  if (Array.isArray(rule.suffix) && rule.suffix.length > 0) {
    const lower = text.toLowerCase();
    const wanted = rule.suffix.map((suffix) => String(suffix).toLowerCase());
    if (!wanted.some((suffix) => lower.endsWith(suffix))) {
      return `这里要填 ${rule.suffix.join(' / ')} 文件`;
    }
  }

  if (rule.jebUrl === true) {
    let parsed = null;
    try {
      parsed = new URL(text);
    } catch {
      return '不是合法的绝对 http(s) URL';
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return `只支持 http/https，这里是 ${parsed.protocol}`;
    }
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== '[::1]') {
      return '主机必须是字面 loopback（127.0.0.1 或 [::1]）';
    }
    if (parsed.username !== '' || parsed.password !== '') {
      return 'URL 里不能带凭据';
    }
    if (parsed.pathname !== '/mcp' && parsed.pathname !== '/mcp/') {
      return '路由必须是 /mcp';
    }
    if (parsed.search !== '' || parsed.hash !== '') {
      return '不能带 query 或 fragment';
    }
  }

  return null;
}

/**
 * 在 PATH 里找命令。Windows 上按 PATHEXT 逐个后缀试（tshark 实际是 tshark.exe）。
 * 只 stat，不执行。
 */
function findOnPath(command, { fs, path, platform, env }) {
  const raw = String(env.PATH ?? env.Path ?? '');
  if (raw === '') return null;
  const dirs = raw.split(path.delimiter).filter((dir) => dir !== '');
  const suffixes = platform === 'win32' ? ['', ...String(env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)] : [''];
  for (const dir of dirs) {
    for (const suffix of suffixes) {
      const candidate = path.join(dir, command + suffix);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
        // 不存在就继续 —— 这是查找，不是错误。
      }
    }
  }
  return null;
}

/**
 * 这个键在目标平台上有没有意义。
 *
 * REA 的主机检查是硬编码 `platform === "linux"`，在 Windows 上填了也只会
 * 得到 capability_unavailable。所以页面必须把「装了也没用」和「装了能用」
 * 分开说 —— 否则用户会花一整天去装 unblob，然后以为是插件坏了。
 *
 *   gate: 'linux'  → 只在这台机器是 Linux 时有意义
 *   gate: 'darwin' → 只在 macOS 上有意义
 *   gate: 'posix'  → 只接受 POSIX 路径（REA 的 schema 层面，不是主机能力）
 *
 * 返回 null 表示这个键在本平台可用，否则返回给人看的原因。
 */
export function hostGateReason(def, platform = process.platform) {
  const gate = def?.gate;
  if (gate === undefined) return null;
  if (gate === 'linux' && platform !== 'linux') {
    return `REA 只在 Linux 上启用这一项（当前是 ${platform}），填了也不会生效`;
  }
  if (gate === 'darwin' && platform !== 'darwin') {
    return `REA 只在 macOS 上启用这一项（当前是 ${platform}），填了也不会生效`;
  }
  if (gate === 'posix' && platform === 'win32') {
    return '这一项在 Windows 上不可用（REA 只接受 POSIX 路径，Windows 盘符路径会让它拒绝启动）';
  }
  return null;
}

/** 单个键的探测结果：{ status, reason, resolved }。status ∈ unset|ok|missing|invalid|unknown|gated */
function probeOne(def, value, io) {
  const { fs, path, platform, env } = io;
  if (value === undefined || value === null || String(value).trim() === '') {
    return { status: 'unset', reason: '', resolved: '' };
  }
  const text = String(value).trim();

  // 格式不合 REA schema 的值，先在这里就报出来 —— 它比「路径不存在」严重得多：
  // 这种值一旦写进 child.env，REA 会整体拒绝启动。
  const violation = constraintViolation(def, text, platform);
  if (violation !== null) {
    return { status: 'invalid', reason: violation, resolved: '' };
  }

  if (def.kind === 'url') {
    let parsed = null;
    try {
      parsed = new URL(text);
    } catch {
      return { status: 'invalid', reason: '不是合法的 URL', resolved: '' };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { status: 'invalid', reason: `只支持 http/https，这里是 ${parsed.protocol}`, resolved: '' };
    }
    return { status: 'ok', reason: '', resolved: text };
  }

  // 命令名（不带路径）→ 查 PATH。file 类型不接受裸名字，因为 jar/gdbinit 不会在 PATH 里。
  if (!looksLikePath(text)) {
    if (def.kind === 'command') {
      const found = findOnPath(text, io);
      if (found !== null) return { status: 'ok', reason: `在 PATH 里找到：${found}`, resolved: found };
      return { status: 'missing', reason: 'PATH 里找不到这个命令', resolved: '' };
    }
    return { status: 'missing', reason: '这里是文件名，请填完整路径或点「选择…」', resolved: '' };
  }

  let stat = null;
  try {
    stat = fs.statSync(text);
  } catch (error) {
    const code = error?.code;
    if (code === 'ENOENT') return { status: 'missing', reason: '路径不存在', resolved: '' };
    if (code === 'EACCES') return { status: 'invalid', reason: '没有权限读取这个路径', resolved: '' };
    return { status: 'missing', reason: String(error?.message ?? error), resolved: '' };
  }

  if (def.kind === 'dir') {
    if (stat.isDirectory()) return { status: 'ok', reason: '', resolved: text };
    return { status: 'invalid', reason: '这里要填目录，但该路径是文件', resolved: '' };
  }
  // command / file 都要文件。
  if (stat.isFile()) return { status: 'ok', reason: '', resolved: text };
  return { status: 'invalid', reason: '这里要填文件，但该路径是目录', resolved: '' };
}

/**
 * 组内互斥检查：REA 会因为「两个键同时存在」直接拒绝启动（Ghidra 那三条）。
 * 传入完整的 env，返回 { 键: 原因 }。
 */
function exclusiveViolations(env) {
  const out = {};
  for (const def of TOOLCHAINS) {
    const list = def.exclusive;
    if (!Array.isArray(list) || list.length === 0) continue;
    if (env[def.env] === undefined) continue;
    for (const other of list) {
      if (env[other] !== undefined) {
        out[def.env] = `不能与 ${other} 同时设置（REA 会拒绝启动）`;
        break;
      }
    }
  }
  return out;
}

/**
 * 生成面板要的行。probe=false 时只报「设没设」，不碰文件系统。
 *
 * @param {object} childEnv config.child.env
 * @param {object} options { probe, fs, path, platform, env, custom }
 */
export function listToolchains(childEnv, options = {}) {
  const io = {
    fs: options.fs ?? fsDefault,
    path: options.path ?? pathDefault,
    platform: options.platform ?? process.platform,
    env: options.env ?? process.env,
  };
  const probe = options.probe !== false;
  const source = childEnv && typeof childEnv === 'object' ? childEnv : {};
  const conflicts = exclusiveViolations(source);
  const custom = normalizeCustom(options.custom);
  const customDefs = Object.entries(custom)
    .map(([key, spec]) => customDef(key, spec).def)
    .filter(Boolean);
  const defs = [...TOOLCHAINS, ...customDefs];

  const rows = defs.map((def) => {
    const raw = source[def.env];
    const value = raw === undefined || raw === null ? '' : String(raw);
    const result = probe ? probeOne(def, value, io) : { status: value === '' ? 'unset' : 'unknown', reason: '', resolved: '' };
    // 互斥冲突优先于探测结果：REA 根本不看路径对不对，它先拒绝启动。
    const conflict = conflicts[def.env];
    // 主机门禁只影响「值了也没用」的提示，不覆盖 invalid —— 格式错仍然是最严重的。
    const gateReason = hostGateReason(def, io.platform);
    const status = conflict !== undefined
      ? 'invalid'
      : result.status === 'invalid'
        ? 'invalid'
        : value !== '' && gateReason !== null
          ? 'gated'
          : result.status;
    const reason = conflict !== undefined
      ? conflict
      : result.status === 'invalid'
        ? result.reason
        : value !== '' && gateReason !== null
          ? gateReason
          : result.reason;
    return {
      env: def.env,
      group: def.group,
      kind: def.kind,
      label: def.label,
      hint: def.hint,
      hintEn: def.hintEn,
      gate: def.gate ?? null,
      custom: def.custom === true,
      value,
      set: value !== '',
      status,
      reason,
      resolved: conflict !== undefined ? '' : result.resolved,
    };
  });

  const counts = { total: rows.length, set: 0, ok: 0, missing: 0, invalid: 0, unset: 0, unknown: 0, gated: 0 };
  for (const row of rows) {
    if (row.set) counts.set += 1;
    counts[row.status] += 1;
  }
  return { rows, groups: GROUPS, counts, custom: Object.keys(custom) };
}

/**
 * 把面板提交的补丁合并进 config.child.env。
 *
 * 规则：
 *   - 只认目录里的键（否则回环面板就成了任意环境注入入口）；
 *   - 空字符串 = 删除该键（回到「不指定」）；
 *   - 值必须是字符串；
 *   - 格式必须过得了 REA 自己的 schema（见 constraintViolation）；
 *   - 不能造成组内互斥冲突（Ghidra 那三条会让 REA 拒绝启动）；
 *   - 全部校验通过才返回新 config，任何一条非法就抛错、不写盘 —— 不留半份配置。
 *
 * @returns {{ config: object, applied: string[], removed: string[] }}
 */
export function setToolchains(config, patch, options = {}) {
  if (config === null || typeof config !== 'object') throw new Error('config 必须是对象');
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('env 必须是 { 键: 值 } 对象');

  const platform = options.platform ?? process.platform;
  const applied = [];
  const removed = [];
  const nextEnv = { ...(config.child?.env ?? {}) };
  // 自定义项也进白名单：登记过的才认，没登记的 REA_* 仍然拒收。
  const known = new Map(BY_ENV);
  const custom = normalizeCustom(config.toolchainCustom);
  for (const [key, spec] of Object.entries(custom)) {
    const built = customDef(key, spec);
    if (built.def !== undefined) known.set(key, built.def);
  }

  for (const [key, value] of Object.entries(patch)) {
    if (!known.has(key)) {
      throw new Error(`不认识的键：${key}（只接受「工具位置」目录里的变量，或先在页面上登记为自定义项）`);
    }
    if (typeof value !== 'string') {
      throw new Error(`${key} 的值必须是字符串`);
    }
    const text = value.trim();
    if (text === '') {
      if (Object.prototype.hasOwnProperty.call(nextEnv, key)) {
        delete nextEnv[key];
        removed.push(key);
      }
      continue;
    }
    if (text.includes('\u0000')) throw new Error(`${key} 的值里不能有 NUL 字符`);
    // 存的时候不做「存在性」校验：用户完全可能先填好、稍后再装那个程序。
    // 但「格式不合 REA schema」必须拦住 —— 那种值写进去会让 REA 整体起不来，
    // 不是某一个工具不可用，而是 263 个工具全没。
    const violation = constraintViolation(known.get(key), text, platform);
    if (violation !== null) {
      throw new Error(`${key} ${violation}`);
    }
    nextEnv[key] = text;
    applied.push(key);
  }

  if (applied.length === 0 && removed.length === 0) {
    return { config, applied, removed };
  }

  const conflicts = exclusiveViolations(nextEnv);
  const blocking = Object.keys(conflicts);
  if (blocking.length > 0) {
    const detail = blocking.map((key) => `${key} ${conflicts[key]}`).join('；');
    throw new Error(detail);
  }

  return {
    config: { ...config, child: { ...(config.child ?? {}), env: nextEnv } },
    applied,
    removed,
  };
}

/** CLI 用的摘要（不含逐行 hint）。 */
export function toolchainSummary(childEnv, options = {}) {
  const { counts } = listToolchains(childEnv, options);
  return counts;
}

/**
 * 登记一个自定义位置（只改 config.toolchainCustom，不动 child.env）。
 *
 * 为什么「登记」和「填值」分开：白名单必须是显式产生的。如果只要 `REA_*` 形状
 * 就放行，一个页面上的 XSS 就能把 PATH / NODE_OPTIONS 之外的环境变量注进去；
 * 分开之后，「这个键存在」这件事本身是用户按下按钮的结果，可审计、可撤销。
 *
 * @returns {{ config: object, custom: object }}
 */
export function addCustomToolchain(config, env, spec) {
  if (config === null || typeof config !== 'object') throw new Error('config 必须是对象');
  const built = customDef(env, spec);
  if (built.error !== undefined) throw new Error(built.error);
  const current = normalizeCustom(config.toolchainCustom);
  if (Object.keys(current).length >= 40) {
    throw new Error('自定义项最多 40 个；再多就该考虑让 REA 侧统一加键了');
  }
  const { def } = built;
  const next = { ...current, [def.env]: { label: def.label, kind: def.kind, hint: def.hint, hintEn: def.hintEn } };
  return { config: { ...config, toolchainCustom: next }, custom: next };
}

/**
 * 撤销一个自定义项的登记，并把它在 child.env 里的值一起删掉
 * （留着值但不认它，会让「页面上看不到却仍在生效」这种状态出现）。
 */
export function removeCustomToolchain(config, env) {
  if (config === null || typeof config !== 'object') throw new Error('config 必须是对象');
  const current = normalizeCustom(config.toolchainCustom);
  if (!Object.prototype.hasOwnProperty.call(current, env)) {
    throw new Error(`${env} 不是已登记的自定义项`);
  }
  const next = { ...current };
  delete next[env];
  const nextEnv = { ...(config.child?.env ?? {}) };
  delete nextEnv[env];
  return {
    config: { ...config, toolchainCustom: next, child: { ...(config.child ?? {}), env: nextEnv } },
    custom: next,
  };
}
