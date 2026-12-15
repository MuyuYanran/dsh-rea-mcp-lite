// 真 HTTP 下的面板接口验证。
//
// test/plugin.test.mjs 用 fakeReq/fakeRes 直接调 handler，覆盖不到「真实请求体流、
// 真实 Content-Type、真实 URL 编码」。这一份起一个真的 node:http 服务器，把插件注册的
// handler 挂上去，然后用真 fetch 打 —— 专门钉住「浏览器真来的时候也这样」。
//
// 重点是工具位置那两条接口：浏览（GET）与保存（POST），因为它们是这一版新增的、
// 唯一会碰文件系统与写配置的面板入口。
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const PLUGIN = path.join(REPO, 'dsh-plugin', 'lib', 'index.js');

// 键数与分组数从目录本身派生（加一个外部工具位置不该弄红这条断言）。
const { TOOLCHAINS, GROUPS } = await import(pathToFileURL(path.join(REPO, 'src', 'toolchains.mjs')).href);

let passed = 0;
let failed = 0;
function check(name, ok, detail) {
  if (ok) {
    passed += 1;
    console.log(`  ✓ ${name}${detail ? '  ' + detail : ''}`);
  } else {
    failed += 1;
    console.log(`  ✗ ${name}${detail ? '  ' + detail : ''}`);
  }
}

// 配置与预设存储都要隔离（AGENTS.md 第 8b 条：两个路径相互独立，只设一个不够）。
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rea-lite-http-'));
const configPath = path.join(tmp, 'config.json');
fs.writeFileSync(configPath, JSON.stringify({
  activeBundles: [],
  lite: 'mild',
  shortDescription: true,
  child: { command: process.execPath, args: ['x.mjs', 'mcp'], env: {} },
}, null, 2));
const savedConfig = process.env.REA_LITE_CONFIG;
const savedData = process.env.REA_LITE_DATA_DIR;
process.env.REA_LITE_CONFIG = configPath;
process.env.REA_LITE_DATA_DIR = tmp;

/** 起服务器、挂 handler，返回基地址与关闭函数。 */
async function startPanel() {
  const plugin = await import(pathToFileURL(PLUGIN).href);
  let handler = null;
  const ctx = {
    effect(fn) { fn(); },
    get(name) {
      if (name === 'tools') return { list: () => [] };
      if (name === 'loader') return { entries: () => [] };
      return undefined;
    },
    webServer: { register(registration) { handler = registration.handler; } },
    logger: { info() {}, warn() {}, error() {} },
  };
  await plugin.apply(ctx, { root: REPO });
  if (handler === null) throw new Error('插件没有注册 handler');

  const server = http.createServer((req, res) => handler(req, res));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

console.log('真 HTTP（工具位置接口）');
const panel = await startPanel();
try {
  const state = await (await fetch(`${panel.base}/rea-lite/state`)).json();
  check('GET /state 返回状态本体', state.ok === true && typeof state.configPath === 'string');
  check('状态里带工具位置目录', state.toolchains !== null && Array.isArray(state.toolchains.rows));
  check('工具位置覆盖全部键与分组', state.toolchains.rows.length === TOOLCHAINS.length && state.toolchains.groups.length === GROUPS.length,
    `${state.toolchains.rows.length}/${TOOLCHAINS.length} 键，${state.toolchains.groups.length}/${GROUPS.length} 组`);

  const asDir = await (await fetch(`${panel.base}/rea-lite/toolchains?want=dir&path=${encodeURIComponent(REPO)}`)).json();
  check('GET 浏览：列出仓库根目录', asDir.ok === true && asDir.entries.some((entry) => entry.name === 'src'));
  check('GET 浏览：want=dir 只给目录', asDir.entries.every((entry) => entry.kind === 'dir'));

  const asFile = await (await fetch(`${panel.base}/rea-lite/toolchains?want=file&path=${encodeURIComponent(REPO)}`)).json();
  check('GET 浏览：want=file 也给文件', asFile.entries.some((entry) => entry.kind === 'file'));

  // 中文/空格路径要走真实的 URL 编码，fakeReq 那层是感觉不到编码问题的。
  const written = path.join(tmp, '含 空格 的目录');
  fs.mkdirSync(written, { recursive: true });
  fs.writeFileSync(path.join(written, '工具.exe'), '');
  const spaced = await (await fetch(`${panel.base}/rea-lite/toolchains?want=file&path=${encodeURIComponent(written)}`)).json();
  check('GET 浏览：中文与空格路径能打开', spaced.ok === true && spaced.entries.some((entry) => entry.name === '工具.exe'), spaced.error ?? '');

  const saveRes = await fetch(`${panel.base}/rea-lite/toolchains`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ env: { REA_TSHARK_COMMAND: 'D:/tools/tshark.exe', REA_GDB_COMMAND: 'node' } }),
  });
  const saved = await saveRes.json();
  check('POST 保存：返回 applied 两项', saved.ok === true && saved.applied.length === 2, JSON.stringify(saved.applied));
  const onDisk = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  check('POST 保存：写进 config.child.env', onDisk.child.env.REA_TSHARK_COMMAND === 'D:/tools/tshark.exe');
  check('POST 保存：child 其余字段没被抹', Array.isArray(onDisk.child.args) && onDisk.child.args[0] === 'x.mjs');
  check('POST 保存：返回的状态里已是新值', saved.state.toolchains.rows.find((row) => row.env === 'REA_GDB_COMMAND').value === 'node');
  check('POST 保存：裸命令名在 PATH 里能探测到', saved.state.toolchains.rows.find((row) => row.env === 'REA_GDB_COMMAND').status === 'ok');

  const rejected = await fetch(`${panel.base}/rea-lite/toolchains`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ env: { NODE_PATH: 'x' } }),
  });
  check('POST 保存：目录外的键被拒（400）', rejected.status === 400);
  check('POST 保存：被拒时磁盘未变', JSON.parse(fs.readFileSync(configPath, 'utf8')).child.env.NODE_PATH === undefined);

  const broken = await fetch(`${panel.base}/rea-lite/toolchains`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{ 不是 json',
  });
  check('POST 保存：坏 JSON 返回 400 而不是崩', broken.status === 400);
} finally {
  await panel.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  if (savedConfig === undefined) delete process.env.REA_LITE_CONFIG;
  else process.env.REA_LITE_CONFIG = savedConfig;
  if (savedData === undefined) delete process.env.REA_LITE_DATA_DIR;
  else process.env.REA_LITE_DATA_DIR = savedData;
}

console.log(`\n通过 ${passed} 项，失败 ${failed} 项`);
process.exit(failed === 0 ? 0 : 1);
