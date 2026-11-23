// 用真实 config.json 拉起 REA，确认它真的能起来并给出工具清单。
//
// 这里**不写死工具数**：那个数随 REA 版本漂移（6.4.0=170、6.7.0=207、6.8.0=229、6.10.1=263），
// 写死它会让「版本演进」看起来像「配置坏了」。真正该验的是两件事：
//   1. 按当前 config.json 能连上、能拿到非空工具清单；
//   2. 拿到的工具名集合与 data/tools-model.json 快照一致 —— 不一致说明快照过期
//      （升了 REA 却没跑 node src/cli.mjs snapshot），那才会让面板数字与实际不符。
// 需要更新快照时跑 `node src/cli.mjs snapshot`，不是改这里的期望值。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { loadConfig, CONFIG_PATH } from "../src/config.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const c = loadConfig();
console.log("配置:", CONFIG_PATH);
console.log("启动:", c.child.command);
console.log("参数:", c.child.args.join(" "));

function readSnapshot() {
  try {
    return JSON.parse(fs.readFileSync(path.join(REPO, "data", "tools-model.json"), "utf8"));
  } catch {
    return null;
  }
}

const snapshot = readSnapshot();
const child = spawn(c.child.command, c.child.args, { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...c.child.env }, windowsHide: true });
const t0 = Date.now();
let buf = "";

function finish(code) {
  try { child.kill(); } catch {}
  process.exit(code);
}

child.stderr.on("data", (d) => process.stderr.write("[rea] " + d));
child.stdout.on("data", (ch) => {
  buf += ch;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let m;
    try { m = JSON.parse(line); } catch { continue; }

    if (m.id === 1) {
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\n");
    }
    if (m.id === 2) {
      const names = (m.result?.tools ?? []).map((t) => t.name).sort();
      console.log(`工具数: ${names.length}  耗时 ${Date.now() - t0}ms`);
      if (names.length === 0) {
        console.log("失败：工具清单为空");
        return finish(1);
      }
      if (!snapshot) {
        console.log("失败：读不到 data/tools-model.json，无法核对（跑 node src/cli.mjs snapshot）");
        return finish(1);
      }
      const snapNames = (snapshot.tools ?? []).map((t) => t.name).sort();
      const missing = names.filter((n) => !snapNames.includes(n));
      const stale = snapNames.filter((n) => !names.includes(n));
      if (missing.length || stale.length) {
        console.log(`失败：快照与实际不一致（快照 ${snapNames.length} 个 / 实际 ${names.length} 个）`);
        if (missing.length) console.log(`  实际有、快照没有（${missing.length}）：${missing.slice(0, 20).join(", ")}`);
        if (stale.length) console.log(`  快照有、实际没有（${stale.length}）：${stale.slice(0, 20).join(", ")}`);
        console.log("  跑 node src/cli.mjs snapshot 更新快照");
        return finish(1);
      }
      console.log(`快照一致：${snapNames.length} 个工具（${snapshot.lite ?? "?"} 裁剪，约 ${snapshot.totalTokens} tok）`);
      return finish(0);
    }
  }
});
child.on("exit", (code) => {
  if (code !== null && code !== 0) {
    console.log("REA 提前退出 code=" + code);
    process.exit(1);
  }
});
child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "check", version: "0" } } }) + "\n");
setTimeout(() => { console.log("超时"); finish(1); }, 90000);
