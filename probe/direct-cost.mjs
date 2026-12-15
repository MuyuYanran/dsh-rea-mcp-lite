// 一次性量 REA 直连成本（模型可见部分 = name + description + inputSchema），
// 以及报文里各部分的占比。README / AGENTS 的数字由它产出，别手抄。
// 用法：node probe/direct-cost.mjs
import { readFileSync } from 'node:fs';
import { probeTools } from '../src/probe-client.mjs';

const config = JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
const { tools } = await probeTools(config.child, { timeoutMs: 120_000 });

const chars = (value) => (typeof value === 'string' ? value.length : value === undefined ? 0 : JSON.stringify(value).length);
const tokens = (n) => Math.round(n / 3.6);

let visible = 0;
let payload = 0;
let withOutput = 0;
let withAnnotations = 0;
let titles = 0;
for (const tool of tools) {
  visible += chars(tool.name) + chars(tool.description) + chars(tool.inputSchema);
  payload += chars(JSON.stringify(tool));
  if (tool.outputSchema !== undefined) withOutput += 1;
  if (tool.annotations !== undefined) withAnnotations += 1;
  if (typeof tool.title === 'string') titles += 1;
}

console.log(`工具数        ${tools.length}`);
console.log(`模型可见字符  ${visible}  (≈${tokens(visible)} tok)`);
console.log(`报文全文      ${payload}`);
console.log(`outputSchema  ${withOutput} 个`);
console.log(`annotations   ${withAnnotations} 个`);
console.log(`title         ${titles} 个`);