/**
 * 内核能力协商 —— 插件对 DSH 各版本（含尚未发布的）的适配层。
 *
 * 为什么不在代码里写死「DSH 版本 ≥ x 就用 A，否则用 B」：
 * 版本号只能告诉你「这里可能变了」，不能告诉你「现在这个 ctx 上有哪些方法」。
 * 而插件真正会踩的坑，全都是「方法在不在、返回什么形状」，所以这里一律**探测能力**，
 * 版本号只用来做诊断展示（面板上告诉用户「你跑的是哪一代、走的是哪条通路」）。
 *
 * 已发布版本的真凭据（从 npm 上取历史包实测，不是猜的）：
 *
 * | 版本          | 宿主 patch 层 | 兼容判定（谁会跳过插件）        | ctx.tools 读法        |
 * | ------------- | ------------- | ------------------------------- | --------------------- |
 * | ≤ 0.1.6        | 无            | 无（不认 engines/peers）        | schemas()             |
 * | 0.1.7 – 0.2.0  | 有            | 只认 peerDependencies           | schemas()             |
 * | 0.2.1 – 0.2.2  | 有            | `engines.dsh` 独占，否则 peers  | schemas(scope, toolSet) |
 * | 0.3.x          | 有            | 同上                            | getAll()（schemas 已删） |
 *
 * 注：≤0.1.6 没有 `dsh.bundle.patch`（0.1.6 里那个 `patch` 字样是 cordis include 的补丁语义），
 * 所以宿主半在那些内核上根本不会加载 —— 本插件的兼容下界就定在 0.1.7-alpha.1。
 *
 * webServer 的注册形状从 0.0.1-rc.1 到 0.3.x 一直是同一个
 * （`register({ kind, path, handler })` 返回 disposer），但这里仍做形状探测：
 * 未来的内核若改成位置参数，我们退一格而不是让整页 500。
 */

import fs from 'node:fs';
import { createRequire } from 'node:module';

/** 证据表：只用于诊断展示与测试断言，不参与分支判断。 */
export const KERNEL_MATRIX = [
  { line: '<=0.1.6', patchLayer: false, judge: 'none', tools: 'schemas', note: '没有 dsh.bundle.patch，宿主半不会加载' },
  { line: '0.1.7 – 0.2.0', patchLayer: true, judge: 'peers', tools: 'schemas', note: '只认 peerDependencies，engines.dsh 被忽略' },
  { line: '0.2.1 – 0.2.2', patchLayer: true, judge: 'engines', tools: 'schemas', note: 'engines.dsh 独占判定，semver includePrerelease=true' },
  { line: '0.3.x', patchLayer: true, judge: 'engines', tools: 'getAll', note: 'schemas() 已移除，清单走 getAll()' },
  { line: '>0.3（未发布）', patchLayer: true, judge: 'engines', tools: 'probe', note: '靠能力探测降级，不靠版本号猜' },
];

/**
 * package.json 里 `engines.dsh` / peer 声明覆盖的内核次版本线。
 * 与那句范围字符串必须一致（`test/maintenance.test.mjs` 从 package.json 反解出来对账），
 * 只用来在「内核跳到了没声明过的新线」时给一条告警 —— 不是加载开关。
 */
export const DECLARED_MINORS = ['0.1', '0.2', '0.3', '0.4'];

/** ctx.tools 的读法候选：新→旧。返回第一个可用的。 */
const TOOL_READERS = ['getAll', 'schemas', 'list', 'entries'];

/**
 * 从工具注册表读出条目。
 * 各代返回形状不同（ToolDefinition[] / ToolSchema[]），但模型可见字段都是
 * name + description + parameters（0.2.x 及更早叫 inputSchema，两种都认）。
 */
export function readToolEntries(service) {
  if (service === null || service === undefined) return { entries: [], source: 'none', error: null };
  const errors = [];
  for (const reader of TOOL_READERS) {
    if (typeof service?.[reader] !== 'function') continue;
    try {
      const value = service[reader]();
      if (Array.isArray(value)) return { entries: value, source: reader, error: null };
      errors.push(`${reader}() 返回的不是数组`);
    } catch (error) {
      // getAll() 在根注册表未就绪时会抛 ToolRegistryUnavailableError：继续试下一档。
      errors.push(`${reader}(): ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { entries: [], source: 'none', error: errors.length > 0 ? errors.join('; ') : null };
}

/** 统一取模型可见的三件套：跨版本字段名差异收敛在这里。 */
export function modelVisiblePart(entry) {
  const name = typeof entry?.name === 'string' ? entry.name : '';
  const description = typeof entry?.description === 'string' ? entry.description : '';
  const schema = entry?.parameters ?? entry?.inputSchema ?? {};
  return { name, description, inputSchema: schema };
}

/** 内核版本：只做诊断，取不到就如实说不知道。 */
export function kernelRelease() {
  try {
    // 打包版里 node_modules 在 app.asar 内，Electron 的 fs 补丁让这条路径可读。
    const here = import.meta.url;
    const require = createRequire(here);
    const manifestPath = require.resolve('@deepseek-ai/dsh/package.json');
    const raw = fs.readFileSync(manifestPath, 'utf8');
    const version = JSON.parse(raw).version;
    return typeof version === 'string' ? { version, source: 'manifest' } : { version: null, source: 'unknown' };
  } catch {
    return { version: null, source: 'unknown' };
  }
}

/** 版本字符串 → 兼容线标签，仅用于展示。 */
export function kernelLine(version) {
  if (typeof version !== 'string') return null;
  const match = /^(\d+)\.(\d+)\./u.exec(version);
  return match === null ? null : `${match[1]}.${match[2]}`;
}

/**
 * 注册 HTTP 路由，兼容两种形状：
 * - 对象形状（0.0.1-rc.1 起全部已发布版本）：`register({ kind, path, handler })` → disposer
 * - 位置形状（假想的未来/分支实现）：`register(path, handler)` → disposer
 * 「重复路由」的报错直接抛：那是同一路径被别人占了，换形状重试只会更乱。
 */
export function registerHttpRoute(webServer, spec) {
  const { handler, path: routePath, kind = 'prefix' } = spec;
  if (webServer === null || webServer === undefined || typeof webServer.register !== 'function') {
    return { dispose: () => {}, shape: 'none', error: 'ctx.webServer 不存在或没有 register()' };
  }
  let firstError = null;
  try {
    const dispose = webServer.register({ kind, path: routePath, handler });
    if (typeof dispose === 'function') return { dispose, shape: 'object', error: null };
    // 对象形状**被接受了**（没抛），只是没给 disposer。这时绝不能回退到位置形状：
    // 对象形状已经生效，再按位置参数调一次就是同一路径注册两遍。退化为空 disposal。
    return { dispose: () => {}, shape: 'object-no-disposer', error: null };
  } catch (error) {
    if (/duplicate|已存在|already/u.test(String(error?.message ?? ''))) throw error;
    firstError = error;
  }
  try {
    const dispose = webServer.register(routePath, handler);
    if (typeof dispose === 'function') return { dispose, shape: 'positional', error: null };
  } catch {
    // 位置形状也不行：把第一次的错报出去，那才是这对内核的真实原因。
  }
  return { dispose: () => {}, shape: 'unsupported', error: firstError?.message ?? 'register() 形状无法识别' };
}

/**
 * 汇总一次能力协商结果。面板 `/rea-lite/state` 的 `compat` 字段就是它 ——
 * 用户升级内核后如果发现「页面对了但数字不对」，先看这里。
 */
export function compatReport(ctx, extra = {}) {
  const release = kernelRelease();
  const tools = readToolEntries(ctx?.get?.('tools'));
  const webServer = ctx?.get?.('webServer');
  const warnings = [];
  const line = kernelLine(release.version);
  // 读不到版本号不算缺陷（CLI/测试里本来就没有内核），所以只留在字段里，不当告警。
  // 只有「读到了、但不在声明范围内」才值得喊一声：那正是升级后静默不兼容的入口。
  if (line !== null && !DECLARED_MINORS.includes(line)) {
    warnings.push(`内核 ${line} 不在声明覆盖的 ${DECLARED_MINORS.join('/')} 之内：适配层已按能力探测降级，行为可能不完整。`);
  }
  if (tools.source === 'none') {
    warnings.push(
      tools.error === null
        ? '这个内核的 ctx.tools 上没有可用的清单方法：实时成本只能退回快照口径。'
        : `读工具清单失败（${tools.error}）：实时成本退回快照口径。`,
    );
  }
  if (typeof webServer?.register !== 'function') warnings.push('ctx.webServer 不可用：设置页的接口和浏览器半都拿不到数据。');
  return {
    kernel: { version: release.version, source: release.source, line, declared: line === null ? null : DECLARED_MINORS.includes(line) },
    tools: { source: tools.source, count: tools.entries.length, error: tools.error },
    http: { registerShape: extra.httpShape ?? null },
    warnings,
  };
}
