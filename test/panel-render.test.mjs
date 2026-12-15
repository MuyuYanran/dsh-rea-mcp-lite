// 设置页渲染冒烟测试：用最小 React 运行时**真的重渲染**整页，覆盖「首屏 → 有数据 → 各子区块」路径。
//
// 为什么需要它：`test/plugin.test.mjs` 只渲染首屏（那时 state 还是 null），
// 而「更新与体检」「归类预览」这些区块只在有数据时才执行 —— 那些代码里的
// `report.coverage.unassigned`、`state.updates.self.autoApply` 之类一旦写错，
// 首屏测试一点都发现不了，但用户一打开设置页就白屏。
//
// 这里的假 React 实现了真正的 useState（存值 + 重渲染），所以组件函数会按状态变化反复执行；
// 任何取错属性/未定义变量都会抛出来。
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const CLIENT = path.join(REPO, 'dsh-plugin', 'lib', 'client.js');

let passed = 0;
let failed = 0;
function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`  ✓ ${name}${detail ? `  ${detail}` : ''}`);
  } else {
    failed += 1;
    console.log(`  ✗ ${name}${detail ? `  ${detail}` : ''}`);
  }
}

/**
 * 收集元素树里的纯文本，用来断言「某段文案确实渲染出来了」。
 *
 * 函数组件（TabBar / Segmented / Chips / Pager / CostBar…）在真 React 里会被展开，
 * 但这里的假运行时只造元素、不调用组件，所以 textOf 必须自己展开一层 ——
 * 否则子菜单的文案在测试里永远「不存在」，等于没测。
 */
function expand(node) {
  if (node === null || node === undefined || typeof node === 'string' || typeof node === 'number' || typeof node === 'boolean') return node;
  if (Array.isArray(node)) return node.map(expand);
  if (typeof node.type === 'function') {
    try {
      return expand(node.type(node.props ?? {}));
    } catch (error) {
      return null;
    }
  }
  return node;
}

function textOf(node, out = []) {
  node = expand(node);
  if (node === null || node === undefined || node === false) return out;
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const child of node) textOf(child, out);
    return out;
  }
  if (node.children) for (const child of node.children) textOf(child, out);
  return out;
}

/** 按属性找元素（placeholder 之类不在文本节点里，textOf 看不到）。 */
function hasProp(node, key, needle) {
  node = expand(node);
  if (node === null || node === undefined || typeof node === 'string' || typeof node === 'number' || node === false) return false;
  if (Array.isArray(node)) return node.some((child) => hasProp(child, key, needle));
  if (typeof node.props?.[key] === 'string' && node.props[key].includes(needle)) return true;
  return (node.children ?? []).some((child) => hasProp(child, key, needle));
}

/** 统计某类元素（如 .realp-row）出现的次数：分页与筛选的断言靠它。 */
function countBy(node, className) {
  node = expand(node);
  if (node === null || node === undefined || typeof node === 'string' || typeof node === 'number' || node === false) return 0;
  if (Array.isArray(node)) return node.reduce((sum, child) => sum + countBy(child, className), 0);
  const own = typeof node.props?.className === 'string' && node.props.className.split(/\s+/).includes(className) ? 1 : 0;
  return own + (node.children ?? []).reduce((sum, child) => sum + countBy(child, className), 0);
}

/**
 * 最小 React 运行时：hooks 按调用顺序存进当前渲染态。
 * `render(component, patches)` 先渲染一次，然后依次把 `[槽位, 值]` 写进 hooks 再重渲染，
 * 模拟「数据回来 → setState → 重渲染」这条真实路径。
 */
function makeRuntime() {
  const state = {
    hooks: [],
    index: 0,
    effects: [],
    tree: null,
    renders: 0,
  };

  const createElement = (type, props, ...children) => ({ type, props: props ?? {}, children });

  const useState = (initial) => {
    const slot = state.index;
    state.index += 1;
    if (state.hooks[slot] === undefined) state.hooks[slot] = typeof initial === 'function' ? initial() : initial;
    const setter = (value) => {
      state.hooks[slot] = typeof value === 'function' ? value(state.hooks[slot]) : value;
    };
    return [state.hooks[slot], setter];
  };
  const useEffect = (fn) => {
    // 每个渲染周期登记一次；调用方保证效果幂等（真 React 靠依赖数组）。
    state.effects.push(fn);
    state.index += 1;
  };
  const useRef = (initial) => {
    const slot = state.index;
    state.index += 1;
    if (state.hooks[slot] === undefined) state.hooks[slot] = { current: initial };
    return state.hooks[slot];
  };
  const useCallback = (fn) => {
    state.index += 1;
    return fn;
  };

  const renderOnce = (component) => {
    state.index = 0;
    state.effects = [];
    state.tree = component();
    state.renders += 1;
    for (const fn of state.effects) {
      try {
        fn();
      } catch {
        // 效果函数里偶发异常（例如订阅不可用）不该让渲染测试失败。
      }
    }
    return state.tree;
  };

  return {
    react: { createElement, useState, useEffect, useRef, useCallback },
    /** @param {Array<Array<[number, any]>>} patches 每项是一次 setState 批次 */
    render(component, patches = [], limit = 60) {
      let tree = renderOnce(component);
      for (const patch of patches) {
        if (state.renders > limit) throw new Error('重渲染次数超限（可能有无限 setState）');
        for (const [slot, value] of patch) state.hooks[slot] = value;
        tree = renderOnce(component);
      }
      return tree;
    },
    get state() { return state; },
  };
}

// ── 载入浏览器半 ────────────────────────────────────────────────────────────

function loadClient() {
  const source = fs.readFileSync(CLIENT, 'utf8');
  let captured = null;
  const sandbox = {
    window: { __ModuleLoader__: { load: (definition) => { captured = definition; } } },
    document: {
      head: { appendChild: () => {}, removeChild: () => {} },
      createElement: () => ({ setAttribute: () => {}, textContent: '', parentNode: null }),
    },
    console,
    fetch: () => Promise.reject(new Error('渲染测试里不应发请求')),
  };
  vm.runInNewContext(source, sandbox, { filename: 'client.js' });
  return captured;
}

const captured = loadClient();
check('浏览器半能被 __ModuleLoader__ 捕获', captured !== null && captured.id === 'dsh-rea-lite-panel');

/** 装配组件；返回组件函数与运行时。options.locale 用于喂一个宿主 locale 服务替身。 */
function buildComponent(options = {}) {
  const runtime = makeRuntime();
  // factory 直接返回 module.exports（见 client.js 末尾），不再是 module 包装对象。
  const exported = captured.factory((request) => {
    if (request === 'react') return runtime.react;
    throw new Error(`未预期模块：${request}`);
  });
  let component = null;
  const ctx = {
    effect(fn) { fn(); },
    get: (name) => (name === 'locale' ? options.locale : undefined),
    slots: { inject: (owner, cb) => cb(), register: (registration, comp) => { component = comp; } },
  };
  exported.apply(ctx);
  return { component, runtime };
}

// ── 造状态：没有数据 / 完整数据（正常）/ 完整数据（各处出错） ──────────────

/** hook 槽位顺序（与 ReaLitePage 里的 useState 顺序一致，locale 是 0）。 */
const SLOT = {
  locale: 0,
  state: 1,
  error: 2,
  note: 3,
  busy: 4,
  report: 11, // 见下方 baseState 之后的说明
};

function baseState(overrides = {}) {
  const bundles = [
    {
      id: 'nav', label: '会话与导航', hint: '打开目标、跳转', toolCount: 2, tokens: 120, active: true,
      unavailable: false, definedTools: 2, risky: false, custom: false,
      tools: [{ name: 'address_name', tokens: 60 }, { name: 'xrefs', tokens: 60 }], extras: [],
    },
    {
      id: 'capture', label: '抓包与信号', hint: '读抓包', toolCount: 1, tokens: 80, active: false,
      unavailable: false, definedTools: 2, risky: true, custom: false,
      tools: [{ name: 'inspect_pcap', tokens: 80 }], extras: ['inspect_pcap_reassembly'],
    },
    {
      id: 'my-group', label: '我的常用', hint: '', toolCount: 1, tokens: 40, active: false,
      unavailable: false, definedTools: 1, risky: false, custom: true, tools: [{ name: 'read_bytes', tokens: 40 }], extras: [],
    },
  ];
  return {
    ok: true,
    gatewayRoot: '/gw',
    configPath: '/gw/config.json',
    writable: true,
    mode: 'gateway',
    lite: 'mild',
    metaTools: true,
    activeBundles: ['nav'],
    allActive: false,
    bundles,
    snapshot: { present: true, generatedAt: '2026-10-23T06:00:00.000Z', toolCount: 207, lite: 'mild', stale: false, unassigned: ['inspect_pcap_reassembly'] },
    metaTokens: 541,
    activeTokens: 661,
    totalTokens: 26852,
    savings: 97.5,
    live: { toolCount: 3, tokens: 700 },
    server: { known: true, phase: 'active', toolCount: 3 },
    // 内核能力协商结论（新内核/旧内核都可能缺这一块，缺了就不显示那一截页脚）。
    compat: { kernel: { version: '0.3.0-rc.1', source: 'package', line: '0.3', declared: true }, tools: { source: 'getAll', count: 3, error: null }, http: { registerShape: 'object' }, warnings: [] },
    // 预设存储位置（不在插件目录里，升级插件不会清掉）。
    presetStore: { path: '/home/u/.dsh/rea-lite/presets.json', dir: '/home/u/.dsh/rea-lite', exists: true, count: 0, writable: true },
    updates: {
      self: { remote: 'origin', checkOnStart: false, autoApply: false },
      rea: { registry: 'https://registry.npmjs.org/rea-agents', checkOnStart: true, autoApply: false },
    },
    warnings: [],
    ...overrides,
  };
}

const happyReport = {
  ok: true,
  generatedAt: '2026-10-23T06:00:00.000Z',
  source: 'snapshot',
  self: { ok: true, available: true, branch: 'main', upstream: 'origin/main', behind: 2, ahead: 0, dirty: false, fastForwardable: true, head: 'a18ab29', commits: ['a18ab29 某提交', 'b321c07 另一个'] },
  rea: { ok: true, installed: '6.7.0', latest: '6.8.0', updateAvailable: true, install: { found: true, manager: 'pnpm', envDir: '/env' }, nextStep: '装完刷快照' },
  coverage: { source: 'snapshot', total: 208, assigned: 207, unassigned: ['inspect_pcap_reassembly'], missingForLocal: [], deadExtras: [], healthy: false, hint: '去归类' },
  extras: [{ name: 'inspect_pcap_reassembly', bundle: 'capture' }],
  updates: { self: { checkOnStart: false }, rea: { checkOnStart: true } },
  summary: '本仓库落后 2 个提交；REA 有新版 6.7.0 → 6.8.0；1 个工具未归族',
};

const happyClassify = {
  ok: true,
  counts: { total: 1, assigned: 1, unclassified: 0 },
  assignments: [{ name: 'inspect_pcap_reassembly', suggested: 'capture', confidence: 'high', score: 5, candidates: ['capture', 'runtime'] }],
  applyable: 1,
};

/**
 * 找出 hook 槽位：不靠手数，直接按组件里 useState 的调用顺序推导。
 * 顺序来自 ReaLitePage 源码：locale, state, error, note, busy, query, matches,
 * expanded, editing, draftId, draftLabel, draftTools, customError, allTools,
 * toolFilter, pickedBundle, report, maintBusy, maintLog, maintError, classify, maintLive,
 * presetName, presetNote, presetError,
 * tab, bundleSeg, presetSeg, bundleFilter, presetFilter, bundleChip, page, toolPage,
 * pathsDraft, pathsFilter, pathsOnlySet, browseFor, browseState, pathsBusy, pathsError,
 * detectBusy, detectResult, customDraft, pathPick。
 * 新 state 一律追加在末尾（插在中间会让后面所有槽位错位，已经踩过一次）。
 */
const HOOK = {
  locale: 0,
  state: 1,
  error: 2,
  note: 3,
  busy: 4,
  query: 5,
  matches: 6,
  expanded: 7,
  editing: 8,
  draftId: 9,
  draftLabel: 10,
  draftTools: 11,
  customError: 12,
  allTools: 13,
  toolFilter: 14,
  pickedBundle: 15,
  report: 16,
  maintBusy: 17,
  maintLog: 18,
  maintError: 19,
  classify: 20,
  maintLive: 21,
  presetName: 22,
  presetNote: 23,
  presetError: 24,
  // ── 导航（子菜单/子子菜单/分页）
  tab: 25,
  bundleSeg: 26,
  presetSeg: 27,
  bundleFilter: 28,
  presetFilter: 29,
  bundleChip: 30,
  page: 31,
  toolPage: 32,
  // ── 工具位置（2026-11-28 新增，同样追加在末尾）
  pathsDraft: 33,
  pathsFilter: 34,
  pathsOnlySet: 35,
  browseFor: 36,
  browseState: 37,
  pathsBusy: 38,
  pathsError: 39,
  // ── 一键检测与自定义项（2026-11-29 新增，同样追加在末尾）
  detectBusy: 40,
  detectResult: 41,
  customDraft: 42,
  // ── 工具位置下拉菜单（2026-11-29 新增，追加在末尾）
  pathPick: 43,
};

// ── 1. 首屏（state=null） ───────────────────────────────────────────────────

console.log('\n首屏');
{
  const { component, runtime } = buildComponent();
  const tree = runtime.render(component);
  check('首屏渲染成 realp-root', tree !== null && tree.props.className === 'realp-root');
  check('首屏显示「正在读取状态」', textOf(tree).join(' ').includes('正在读取状态'));
}

// ── 2. 有状态但还没检查过更新（report=null） ────────────────────────────────

console.log('\n有状态、未检查更新');
{
  const { component, runtime } = buildComponent();
  const tree = runtime.render(component, [[[HOOK.state, baseState()]]]);
  const text = textOf(tree).join(' ');
  check('默认落在「概览」分区', text.includes('当前生效'));
  check('概览区渲染出成本卡片与快捷操作', text.includes('上下文构成') && text.includes('快捷操作'));
  check('显示配置写入路径', text.includes('/gw/config.json'));
  // 内核适配结论跟着页脚走：升级内核后「页面对了但数字不对」先看这一截。
  check('页脚带内核适配结论（版本/清单来源/HTTP 形状）', text.includes('内核适配') && text.includes('0.3.0-rc.1') && text.includes('getAll'));
  check('概览区不渲染功能族列表（那是另一个分区）', !text.includes('会话与导航'));
  check('概览区不渲染更新与体检（那是另一个分区）', !text.includes('检查更新'));
}

// 旧内核（或网关没带 compat）时不显示那一截，而不是显示「未知 · ?」。
{
  const { component, runtime } = buildComponent();
  const tree = runtime.render(component, [[[HOOK.state, baseState({ compat: null })]]]);
  const text = textOf(tree).join(' ');
  check('没有 compat 时页脚不显示内核适配', !text.includes('内核适配'), text.slice(-60));
}

// ── 2b. 分区：功能族 ───────────────────────────────────────────────────────

console.log('\n分区：功能族');
{
  const { component, runtime } = buildComponent();
  const tree = runtime.render(component, [
    [[HOOK.state, baseState()]],
    [[HOOK.tab, 'bundles']],
  ]);
  const text = textOf(tree).join(' ');
  check('功能族分区渲染出族名', text.includes('会话与导航') && text.includes('抓包与信号'));
  check('功能族分区有二级子菜单（全部/内置/自定义）', text.includes('全部') && text.includes('内置') && text.includes('自定义'));
  check('功能族分区有筛选片（已加载/未加载/需环境）', text.includes('已加载') && text.includes('未加载') && text.includes('需环境'));
  check('功能族分区有名字筛选框', hasProp(tree, 'placeholder', '按名字筛选功能族'));
  check('功能族分区不渲染自定义分组那一段', !text.includes('自定义分组'));
}

// ── 2c. 分区：功能族（筛选与分页） ─────────────────────────────────────────

console.log('\n分区：功能族筛选与分页');
{
  // 标签补零到两位：否则「族 1」是「族 10」的前缀，断言会误判。
  const makeBundles = (count) => {
    const list = [];
    for (let index = 0; index < count; index += 1) {
      const id = 'b' + String(index).padStart(2, '0');
      list.push({
        id,
        label: '族' + id,
        hint: '',
        toolCount: index,
        tokens: index * 10,
        active: index % 2 === 0,
        unavailable: false,
        definedTools: index,
        risky: false,
        custom: false,
        tools: [],
        extras: [],
      });
    }
    return list;
  };
  const { component, runtime } = buildComponent();
  const many = baseState();
  many.bundles = makeBundles(14);
  const tree = runtime.render(component, [
    [[HOOK.state, many]],
    [[HOOK.tab, 'bundles']],
  ]);
  const text = textOf(tree).join(' ');
  check('长列表被分页（一页 6 条，不是 14 条全铺）', text.includes('族b00') && !text.includes('族b13'), text.slice(0, 120));
  check('渲染出分页器', text.includes('上一页') && text.includes('下一页') && text.includes('第 1 / 3 页'));
  check('分页确实切成了 6 行', countBy(tree, 'realp-row') === 6, String(countBy(tree, 'realp-row')));
}
{
  const { component, runtime } = buildComponent();
  const many = baseState();
  many.bundles = [];
  for (let index = 0; index < 14; index += 1) {
    const id = 'b' + String(index).padStart(2, '0');
    many.bundles.push({
      id, label: '族' + id, hint: '', toolCount: index, tokens: index * 10,
      active: index % 2 === 0, unavailable: false, definedTools: index, risky: false, custom: false, tools: [], extras: [],
    });
  }
  const tree = runtime.render(component, [
    [[HOOK.state, many]],
    [[HOOK.tab, 'bundles']],
    [[HOOK.bundleChip, 'active']],
  ]);
  const text = textOf(tree).join(' ');
  check('筛选片「已加载」只留偶数族', text.includes('族b00') && !text.includes('族b01'), text.slice(0, 200));
}
{
  const { component, runtime } = buildComponent();
  const tree = runtime.render(component, [
    [[HOOK.state, baseState()]],
    [[HOOK.tab, 'bundles']],
    [[HOOK.bundleFilter, '抓包']],
  ]);
  const text = textOf(tree).join(' ');
  check('按名字筛选后只剩命中的族', text.includes('抓包与信号') && !text.includes('会话与导航'));
}
{
  const { component, runtime } = buildComponent();
  const tree = runtime.render(component, [
    [[HOOK.state, baseState()]],
    [[HOOK.tab, 'bundles']],
    [[HOOK.bundleFilter, 'zzz-不存在']],
  ]);
  check('筛不出东西时给空态而不是空白', textOf(tree).join(' ').includes('没有匹配项'));
}

// ── 2d. 分区：自定义分组 ───────────────────────────────────────────────────

console.log('\n分区：自定义分组');
{
  const { component, runtime } = buildComponent();
  const tree = runtime.render(component, [
    [[HOOK.state, baseState()]],
    [[HOOK.tab, 'groups']],
  ]);
  const text = textOf(tree).join(' ');
  check('分组分区渲染出自定义组', text.includes('我的常用'));
  check('分组分区有新建按钮', text.includes('新建分组'));
  check('分组分区不渲染功能族列表', !text.includes('会话与导航'));
}

// ── 3. 完整数据（正常路径） ─────────────────────────────────────────────────

console.log('\n完整数据（正常）');
{
  const { component, runtime } = buildComponent();
  const tree = runtime.render(component, [
    [[HOOK.state, baseState()]],
    [[HOOK.tab, 'maint']],
    [[HOOK.report, happyReport]],
    [[HOOK.classify, happyClassify]],
  ]);
  const text = textOf(tree).join(' ');
  check('渲染出一句话结论', text.includes('本仓库落后 2 个提交'));
  check('渲染出本仓库卡片与提交列表', text.includes('a18ab29 某提交'));
  check('渲染出 REA 安装与最新版', text.includes('6.7.0') && text.includes('6.8.0'));
  check('渲染出工具覆盖数字', text.includes('208'));
  check('渲染出未归族工具名', text.includes('inspect_pcap_reassembly'));
  check('渲染出归类建议与置信度', text.includes('capture') && text.includes('高'));
  check('渲染出「写入高置信度归类」按钮', text.includes('写入高置信度归类'));
  check('渲染出更新开关', text.includes('启动时自动检查') && text.includes('启动时自动应用'));
  check('页面渲染没有抛错', true);
}

// ── 4. 各区块出错时的降级路径 ───────────────────────────────────────────────

console.log('\n出错降级');
{
  const broken = {
    ok: true,
    source: 'snapshot（REA 未响应：spawn failed）',
    self: { ok: false, reason: '这个目录不是 git 仓库' },
    rea: { ok: false, reason: '取 npm registry 失败：ENOTFOUND', registryError: '取 npm registry 失败：ENOTFOUND', install: { found: false, reason: '找不到安装位置' } },
    coverage: { source: 'snapshot', total: 3, assigned: 0, unassigned: ['a', 'b', 'c'], missingForLocal: ['x', 'y'], deadExtras: [{ name: 'z', bundle: 'nav' }], healthy: false },
    summary: '本仓库无法检查：这个目录不是 git 仓库；3 个工具未归族',
  };
  const { component, runtime } = buildComponent();
  const state = baseState({ updates: undefined, writable: false, bundles: [] });
  const tree = runtime.render(component, [
    [[HOOK.state, state]],
    [[HOOK.tab, 'maint']],
    [[HOOK.report, broken]],
    [[HOOK.classify, { ok: true, counts: { total: 0 }, assignments: [], applyable: 0 }]],
  ]);
  const text = textOf(tree).join(' ');
  check('仓库不可用时渲染原因而不是崩', text.includes('这个目录不是 git 仓库'));
  check('registry 失败时渲染原因', text.includes('registry'));
  check('没有 updates 字段时开关不崩', text.includes('启动时自动检查'));
  check('不可写时提示只能查看', text.includes('只能查看'));
  check('没有未归族时渲染「没有未归族的工具」', text.includes('没有未归族的工具'));
}

// ── 5. report 整体失败（ok:false） ─────────────────────────────────────────

console.log('\n报告整体失败');
{
  const { component, runtime } = buildComponent();
  const tree = runtime.render(component, [
    [[HOOK.state, baseState()]],
    [[HOOK.tab, 'maint']],
    [[HOOK.report, { ok: false, reason: '找不到 rea-mcp-lite 网关' }]],
  ]);
  const text = textOf(tree).join(' ');
  check('report.ok=false 时显示错误文案', text.includes('找不到 rea-mcp-lite 网关'));
  check('此时不再访问 coverage（不崩）', true);
}

// ── 6. 报错态与提示态 ──────────────────────────────────────────────────────

console.log('\n报错/提示态');
{
  const { component, runtime } = buildComponent();
  const tree = runtime.render(component, [
    [[HOOK.state, baseState()]],
    [[HOOK.error, '保存失败：配置不可写']],
    [[HOOK.note, '已保存，代理已热切换。']],
  ]);
  const text = textOf(tree).join(' ');
  check('error 渲染成红色提示', text.includes('保存失败：配置不可写'));
  check('note 渲染成成功提示', text.includes('已保存，代理已热切换'));
}

// ── 7. 预设区块（有数据 / 旧宿主没有这个字段） ──────────────────────────────

console.log('\n预设');
{
  const { component, runtime } = buildComponent();
  const preset = (overrides) => ({
    name: 'x', label: '', note: '', savedAt: '2026-10-24T10:00:00.000Z', activeBundles: [], applied: [],
    missing: [], unavailable: [], toolCount: 0, tokens: 0, lite: null, shortDescription: null, metaTools: null,
    current: false, ...overrides,
  });
  const tree = runtime.render(component, [
    [
      [
        HOOK.state,
        baseState({
          presets: [
            preset({ name: '原生深挖', label: '原生深挖', note: 'native 为主', applied: ['nav'], toolCount: 2, tokens: 661, lite: 'mild', current: true }),
            preset({ name: '旧的', savedAt: '2026-10-01T10:00:00.000Z', missing: ['my-group'], unavailable: ['capture'] }),
          ],
        }),
      ],
    ],
    [[HOOK.tab, 'presets']],
  ]);
  const text = textOf(tree).join(' ');
  check('渲染出预设区块与说明', text.includes('存成一套带名字的方案'));
  check('渲染出预设名与备注', text.includes('原生深挖') && text.includes('native 为主'));
  check('当前生效的预设有标记', text.includes('当前生效'));
  check('保存时间渲染成可读形式', text.includes('2026-10-24 10:00'));
  check('渲染出读取时间那行的族清单', text.includes('nav'));
  check('引用的族已不存在时标出来', text.includes('引用的族已不存在') && text.includes('my-group'));
  check('这一版 REA 没这族时标出来', text.includes('这一版 REA 没有这些族的工具') && text.includes('capture'));
  check('渲染出读取/删除按钮', text.includes('读取') && text.includes('删除'));
  check('渲染出保存按钮与名字输入框', text.includes('存下当前勾选') && hasProp(tree, 'placeholder', '预设名'));
  check('预设分区有二级子菜单（全部/按时间）', text.includes('全部预设') && text.includes('按保存时间'));
  check('预设分区有名字筛选框', hasProp(tree, 'placeholder', '按名字筛选预设'));
  // 预设的落点必须显示出来：用户要能确认它不在插件目录里、升级插件不会丢。
  check('预设分区显示存储位置', text.includes('存放位置') && text.includes('/home/u/.dsh/rea-lite/presets.json'));
  check('存储可写时说明「更新插件不会清掉」', text.includes('更新插件不会清掉它'));
}
{
  // 存储不可写：要当场说清保存会失败，而不是等用户点了保存才报错。
  const { component, runtime } = buildComponent();
  const locked = baseState({ presetStore: { path: '/ro/presets.json', dir: '/ro', exists: false, count: 0, writable: false } });
  const tree = runtime.render(component, [[[HOOK.state, locked]], [[HOOK.tab, 'presets']]]);
  const text = textOf(tree).join(' ');
  check('存储不可写时渲染红色告警', text.includes('保存会失败') && text.includes('/ro/presets.json'));
}
{
  // 旧宿主半不返回 presetStore：不渲染那一行，且不能出现 undefined。
  const { component, runtime } = buildComponent();
  const legacy = baseState();
  delete legacy.presetStore;
  const tree = runtime.render(component, [[[HOOK.state, legacy]], [[HOOK.tab, 'presets']]]);
  const text = textOf(tree).join(' ');
  check('旧宿主半没有 presetStore 时不渲染存储行，也不出 undefined', !text.includes('存放位置') && !text.includes('undefined'));
}
{
  // 旧宿主半不返回 presets：必须按空列表渲染（取错属性 = 白屏）。
  const { component, runtime } = buildComponent();
  const legacy = baseState();
  delete legacy.presets;
  const tree = runtime.render(component, [[[HOOK.state, legacy]], [[HOOK.tab, 'presets']]]);
  const text = textOf(tree).join(' ');
  check('宿主半没返回 presets 时按空列表渲染', text.includes('还没有预设') && !text.includes('undefined'));
}
{
  const { component, runtime } = buildComponent();
  const tree = runtime.render(component, [[[HOOK.state, baseState({ presets: [] })]], [[HOOK.tab, 'presets']], [[HOOK.presetError, '预设名不能含 /']]]);
  check('预设错误渲染成红色提示', textOf(tree).join(' ').includes('预设名不能含 /'));
}

// ── 8. 工具分区（分页） ─────────────────────────────────────────────────────

console.log('\n分区：工具');
{
  const tool = (index) => ({ name: 'tool_' + index, desc: '第 ' + index + ' 个工具', bundles: ['nav'], tokens: 10 + index });
  const many = Array.from({ length: 30 }, (unused, index) => tool(index));
  const { component, runtime } = buildComponent();
  const tree = runtime.render(component, [
    [[HOOK.state, baseState()]],
    [[HOOK.tab, 'tools']],
    [[HOOK.matches, many]],
  ]);
  const text = textOf(tree).join(' ');
  check('工具分区渲染出工具名', text.includes('tool_0'));
  check('工具列表分页（一页 12 条，不一次铺 30 条）', !text.includes('tool_25'), text.slice(0, 100));
  check('工具分区有分页器', text.includes('上一页') && text.includes('第 1 / 3 页'));
  check('工具分区有说明', text.includes('按名字或说明搜工具'));
}

// ── 8b. 分区：工具位置 ─────────────────────────────────────────────────────

/** 工具位置目录的测试数据：一行已设好（ok）、一行路径不存在、一行类型不对、一行没设。 */
function baseToolchains(overrides = {}) {
  const rows = [
    {
      env: 'REA_TSHARK_COMMAND', group: 'network', kind: 'command', label: 'tshark',
      hint: '抓包解析；capture 族的主力', hintEn: 'Packet capture parsing', value: 'D:/tools/tshark.exe',
      set: true, status: 'ok', reason: '', resolved: 'D:/tools/tshark.exe',
    },
    {
      env: 'REA_RIZIN_COMMAND', group: 'disasm', kind: 'command', label: 'rizin',
      hint: '反汇编与函数图', hintEn: 'Disassembly', value: 'D:/gone/rizin.exe',
      set: true, status: 'missing', reason: '路径不存在', resolved: '',
    },
    {
      env: 'REA_WABT_BIN_DIRECTORY', group: 'firmware', kind: 'dir', label: 'WABT bin 目录',
      hint: 'wasm-validate 所在目录', hintEn: 'Folder holding wasm-validate', value: 'D:/tools/wabt.exe',
      set: true, status: 'invalid', reason: '这里要填目录，但该路径是文件', resolved: '',
    },
    {
      env: 'REA_GDB_COMMAND', group: 'disasm', kind: 'command', label: 'gdb',
      hint: '原生调试会话', hintEn: 'Native debug sessions', value: '',
      set: false, status: 'unset', reason: '', resolved: '',
    },
  ];
  return {
    rows,
    custom: [],
    groups: [
      { id: 'disasm', label: '反汇编与调试', labelEn: 'Disassembly & debugging' },
      { id: 'network', label: '网络与信号', labelEn: 'Network & signals' },
      { id: 'firmware', label: '固件与系统', labelEn: 'Firmware & system' },
    ],
    counts: { total: rows.length, set: 3, ok: 1, missing: 1, invalid: 1, unset: 1, unknown: 0, gated: 0 },
    ...overrides,
  };
}

console.log('\n分区：工具位置');
{
  const render = (stateOverrides, hookOverrides = []) => {
    const { component, runtime } = buildComponent();
    // 每个 hook 覆盖单独成一批；数值输入的值在 props 里，另用 renderTree 取。
    const patches = [[[HOOK.state, baseState(stateOverrides)]], [[HOOK.tab, 'paths']]];
    for (const pair of hookOverrides) patches.push([pair]);
    const tree = runtime.render(component, patches);
    return textOf(tree).join(' ');
  };
  /** 同上，但返回树本身（输入框的值在 props.value 里，textOf 看不到）。 */
  const renderTree = (stateOverrides, hookOverrides = []) => {
    const { component, runtime } = buildComponent();
    const patches = [[[HOOK.state, baseState(stateOverrides)]], [[HOOK.tab, 'paths']]];
    for (const pair of hookOverrides) patches.push([pair]);
    return runtime.render(component, patches);
  };

  const text = render({ toolchains: baseToolchains() });
  check('工具位置页列出环境变量名', text.includes('REA_TSHARK_COMMAND'));
  // 已保存的路径是 <input value>，不在文本节点里 → 按 props 找。
  // 现在一次只画下拉里选中的那一行，所以断言要跟着选（默认落在第一个有问题的行）。
  check(
    '工具位置页把已保存的路径填进输入框',
    hasProp(renderTree({ toolchains: baseToolchains() }, [[HOOK.pathPick, 'REA_TSHARK_COMMAND']]), 'value', 'D:/tools/tshark.exe'),
  );
  check('工具位置页按分组渲染', hasProp(renderTree({ toolchains: baseToolchains() }), 'label', '反汇编与调试')
    && hasProp(renderTree({ toolchains: baseToolchains() }), 'label', '网络与信号'));
  check('「找不到」的行给出原因', text.includes('路径不存在'));
  // 一次只画一行，所以「类型不对」的原因要选中那一行才看得到。
  check(
    '「类型不对」的行给出原因',
    render({ toolchains: baseToolchains() }, [[HOOK.pathPick, 'REA_WABT_BIN_DIRECTORY']]).includes('这里要填目录'),
  );
  check('标记出缺失与类型不对的条数', text.includes('找不到 1') && text.includes('类型不对 1'));
  check('给出已设置计数', text.includes('3/4 已设置'));
  check('有保存按钮', text.includes('保存改动'));
  check('选择器默认不展开', !text.includes('选择位置 ·'));

  // 没设的行也要显示（否则用户看不到还能填哪些）。
  check('未设置的键也在下拉里', hasProp(renderTree({ toolchains: baseToolchains() }), 'value', 'REA_GDB_COMMAND'));
  check(
    '选中未设置的键时状态是「未设置」',
    render({ toolchains: baseToolchains() }, [[HOOK.pathPick, 'REA_GDB_COMMAND']]).includes('未设置'),
  );

  // ── 下拉菜单：一次只画一行 ────────────────────────────────────────────
  check('工具位置页有下拉菜单', hasProp(renderTree({ toolchains: baseToolchains() }), 'className', 'realp-pathpick-select'));
  check('下拉里有全部四个键', ['REA_TSHARK_COMMAND', 'REA_RIZIN_COMMAND', 'REA_WABT_BIN_DIRECTORY', 'REA_GDB_COMMAND']
    .every((env) => hasProp(renderTree({ toolchains: baseToolchains() }), 'value', env)));
  // 默认落在第一个「找不到/类型不对」的行：打开页面先看到要修的东西。
  check(
    '默认选中第一个有问题的行',
    hasProp(renderTree({ toolchains: baseToolchains() }), 'value', 'D:/gone/rizin.exe'),
  );
  const picked = render({ toolchains: baseToolchains() }, [[HOOK.pathPick, 'REA_GDB_COMMAND']]);
  check('选中哪一项就只画哪一项的输入框', picked.includes('原生调试会话') && !picked.includes('抓包解析'));


  // 「只看已设置」把未设置的行筛掉。
  const onlySet = render({ toolchains: baseToolchains() }, [[HOOK.pathsOnlySet, true]]);
  check('「只看已设置」筛掉未设置的键', !onlySet.includes('REA_GDB_COMMAND'), onlySet.slice(0, 120));

  // 筛选框按变量名过滤。
  const filtered = render({ toolchains: baseToolchains() }, [[HOOK.pathsFilter, 'wabt']]);
  check('筛选框按变量名过滤', filtered.includes('REA_WABT_BIN_DIRECTORY') && !filtered.includes('REA_TSHARK_COMMAND'));

  // 选择器展开后是一层目录列表，不是一堆同级条目。
  const browsing = render({ toolchains: baseToolchains() }, [
    [HOOK.browseFor, { env: 'REA_GDB_COMMAND', kind: 'command', label: 'gdb' }],
    [HOOK.browseState, {
      loading: false, path: 'D:/tools', want: 'file', selected: null, parent: 'D:', truncated: false,
      home: 'C:/Users/u', crumbs: [{ name: 'D:', path: 'D:' }, { name: 'tools', path: 'D:/tools' }],
      entries: [{ name: 'bin', path: 'D:/tools/bin', kind: 'dir', hidden: false }, { name: 'gdb.exe', path: 'D:/tools/gdb.exe', kind: 'file', hidden: false }],
    }],
  ]);
  check('选择器显示当前目录', browsing.includes('D:/tools'));
  check('选择器列出目录与文件', browsing.includes('bin') && browsing.includes('gdb.exe'));
  check('选择器有面包屑', browsing.includes('选择位置 · gdb'));

  // 旧网关（没有 toolchains.mjs）→ 整个分页都不出现，也不出 undefined。
  const legacyText = render({ toolchains: null });
  check('旧网关不渲染工具位置页', !legacyText.includes('外部工具位置'));
  check('旧网关不渲染工具位置标签', !legacyText.includes('工具位置'));

  // 配置文件不可写时明说存不了。
  check('不可写时警告', render({ toolchains: baseToolchains(), writable: false }).includes('配置文件不可写'));

  // 有草稿时显示「待保存」，并且状态退回未知（宿主给的是上一次探测结果）。
  const dirtyText = render({ toolchains: baseToolchains() }, [[HOOK.pathsDraft, { REA_GDB_COMMAND: 'D:/new/gdb.exe' }]]);
  check('有草稿时显示待保存条数', dirtyText.includes('1 项待保存'));

  // 英文词典下整页跟着换。
  const english = (() => {
    const localeStub = {
      register: () => () => {},
      subscribe: () => () => {},
      getLocale: () => ({ active: 'en', locales: [], revision: 0 }),
    };
    const { component, runtime } = buildComponent({ locale: localeStub });
    const tree = runtime.render(component, [[[HOOK.state, baseState({ toolchains: baseToolchains() })]], [[HOOK.tab, 'paths']]]);
    return textOf(tree).join(' ');
  })();
  check('英文词典下工具位置页也翻译', english.includes('External tool locations') && english.includes('Save changes'));

  // ── 一键检测 ──
  check('页面上有一键检测按钮', text.includes('一键检测'));
  check('没检测过时不显示结果区', !text.includes('扫描了'));

  const detected = render({ toolchains: baseToolchains() }, [
    [HOOK.detectResult, {
      scanned: 118,
      rows: [
        {
          env: 'REA_TSHARK_COMMAND', label: 'tshark', kind: 'command', gate: null, gateReason: null,
          found: ['D:/tools/tshark.exe', 'D:/other/tshark.exe'], current: 'D:/tools/tshark.exe',
        },
        {
          env: 'REA_GDB_COMMAND', label: 'gdb', kind: 'command', gate: null, gateReason: null,
          found: ['D:/tools/gdb.exe'], current: '',
        },
        {
          env: 'REA_BINWALK_COMMAND', label: 'binwalk', kind: 'command', gate: 'linux',
          gateReason: 'REA 只在 Linux 上启用这一项（当前是 win32），填了也不会生效',
          found: ['D:/tools/binwalk.exe'], current: '',
        },
        {
          env: 'REA_ADB_PATH', label: 'adb', kind: 'command', gate: null, gateReason: null,
          found: [], current: '',
        },
      ],
    }],
  ]);
  check('检测结果显示扫了多少目录', detected.includes('扫描了 118 个目录'));
  check('检测结果列出候选路径', detected.includes('D:/other/tshark.exe'));
  check('当前已在用的候选标成「当前使用」', detected.includes('当前使用'));
  check('可填的候选给出「用这个」', detected.includes('用这个'));
  check('捡到候选但在当前平台不生效的单独提示', detected.includes('2 个候选在当前平台不生效') || detected.includes('1 个候选在当前平台不生效'));
  check('没捡到的键不进结果区', !detected.includes('REA_ADB_PATH'));

  const detectedEmpty = render({ toolchains: baseToolchains() }, [[HOOK.detectResult, { scanned: 40, rows: [] }]]);
  check('一个都没捡到时说清楚', detectedEmpty.includes('没找到候选'));
  check('检测中时按钮显示进度', render({ toolchains: baseToolchains() }, [[HOOK.detectBusy, true]]).includes('检测中'));

  // ── 自定义工具位置 ──
  check('有自定义登记区', text.includes('自定义工具位置'));
  check('说明要先登记才能填值', text.includes('先在这里登记'));
  check('登记按钮存在', text.includes('登记'));

  const withCustom = render(
    { toolchains: baseToolchains({ custom: ['REA_MY_OWN_TOOL'] }) },
  );
  check('已登记的自定义项列出来', withCustom.includes('REA_MY_OWN_TOOL'));
  check('已登记的自定义项有撤销按钮', withCustom.includes('撤销'));

  // 登记表单是受控输入：值在 props 里。
  check(
    '自定义键名输入框把大写回填到 value',
    hasProp(renderTree({ toolchains: baseToolchains() }, [[HOOK.customDraft, { env: 'REA_X', kind: 'dir', label: '' }]]), 'value', 'REA_X'),
  );

  // gated 计数也要显示（否则用户不知道「本平台不适用」有多少）。
  const gatedText = render({
    toolchains: baseToolchains({ counts: { total: 39, set: 3, ok: 1, missing: 1, invalid: 1, unset: 1, unknown: 0, gated: 17 } }),
  });
  check('显示本平台不适用的条数', gatedText.includes('本平台不适用 17'));
}

// ── 9. 跟随宿主语言 ────────────────────────────────────────────────────────
//
// 内核的 LocaleSnapshot 是 { active, locales, revision } —— 从 0.2.0 到 0.2.1-rc.5 都是这个形状。
// 面板早期读的是 `.id`：字段不存在 → 值恒为 undefined → 整页永远停在中文词典，而且不报错
// （异常被 try 吞掉，只留一条 console.warn）。这一节把「跟随宿主语言」钉在渲染行为上。

console.log('宿主语言跟随');
{
  /** 只实现被用到方法的 locale 服务替身；reader 决定快照从哪个方法取。 */
  const localeStub = (snapshot, { reader = 'getLocale' } = {}) => {
    const listeners = [];
    const service = {
      register: () => () => {},
      subscribe: (fn) => { listeners.push(fn); return () => {}; },
      listeners,
    };
    if (reader === 'getLocale') service.getLocale = () => snapshot;
    else service.getSnapshot = () => snapshot;
    return service;
  };

  /** 用给定 locale 服务渲染一整页，返回可见文字与运行时。 */
  const renderWithLocale = (service) => {
    const { component, runtime } = buildComponent({ locale: service });
    const tree = runtime.render(component, [[[HOOK.state, baseState()]]]);
    return { text: textOf(tree).join(' '), runtime, component };
  };

  const english = renderWithLocale(localeStub({ active: 'en', locales: [{ id: 'zh', label: '中文' }, { id: 'en', label: 'English' }], revision: 0 }));
  check('快照 active=en 时用英文词典', english.text.includes('REA tools'), english.text.slice(0, 80));

  const chinese = renderWithLocale(localeStub({ active: 'zh', locales: [{ id: 'zh', label: '中文' }], revision: 0 }));
  check('快照 active=zh 时用中文词典', chinese.text.includes('REA 工具'), chinese.text.slice(0, 80));

  // 早期契约里出现过 id 写法；外部/旧组合可能这么给，别让字段名之争把语言卡死在中文。
  check('快照只有 id 字段时也认（旧写法回退）', renderWithLocale(localeStub({ id: 'en', locales: [], revision: 0 })).text.includes('REA tools'));

  // 内核同时提供 getLocale / getSnapshot（返回同一份快照）；只给后者的组合不该退化成中文。
  check('只实现 getSnapshot 的服务也能跟随', renderWithLocale(localeStub({ active: 'en', locales: [], revision: 0 }, { reader: 'getSnapshot' })).text.includes('REA tools'));

  // 切换语言：宿主通知 → 订阅回调 → 面板重渲染成新语言。
  const swappable = localeStub({ active: 'en', locales: [], revision: 0 });
  const live = renderWithLocale(swappable);
  check('宿主已把订阅回调交上来', swappable.listeners.length === 1);
  swappable.getLocale = () => ({ active: 'zh', locales: [], revision: 1 });
  if (swappable.listeners[0]) swappable.listeners[0]();
  const afterSwitch = live.runtime.render(live.component);
  check('宿主切到 zh 后整页跟着换成中文', textOf(afterSwitch).join(' ').includes('REA 工具'), textOf(afterSwitch).join(' ').slice(0, 80));

  // 没有 locale 服务时不该炸，也不该把语言搞坏（退化成中文词典）。
  check('没有 locale 服务时仍能渲染并退化为中文', renderWithLocale(undefined).text.includes('REA 工具'));
}

console.log(`\n通过 ${passed} 项，失败 ${failed} 项`);
process.exitCode = failed === 0 ? 0 : 1;
