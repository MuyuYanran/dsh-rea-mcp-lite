---
name: rea-tool-gateway
description: Use when REA tools appear as the mcp__rea__ meta tools (search_tools / tool_schema / call_tool / bundles / maintenance) instead of the full set (263 tools on REA 6.10.1). Explains how to reach every REA reverse-engineering tool through the gateway, when to load a bundle, how to switch tool sets at runtime, where external tools live on this machine (maintenance action=paths), and how to check/apply gateway and REA updates plus classify newly added tools.
metadata:
  version: "1"
---

# REA 网关模式

当 REA 的工具列表里只有几个元工具（`mcp__rea__search_tools`、`mcp__rea__tool_schema`、
`mcp__rea__call_tool`、`mcp__rea__bundles`、`mcp__rea__maintenance`）时，说明 `rea-mcp-lite` 代理正在把关：
REA 的全部工具（6.10.1 为 263 个）**没有消失**，只是默认不摆到桌面上（省约 88k token 上下文）。

## 调用任何 REA 工具

不需要先加载功能族。两条路：

```
mcp__rea__call_tool  { "tool": "analyze_function", "arguments": { "procedure": "main" } }
```

或先用 `search_tools` 找名字：

```
mcp__rea__search_tools { "query": "pseudocode" }   → analyze_function / procedure_pseudo_code / …
mcp__rea__tool_schema  { "tool": "analyze_function" }  → 完整未裁剪的 inputSchema
```

- 工具返回 REA 自己的结构化错误（例如 `{"error":{"code":"target_unavailable"}}`）说明**转发成功**而目标未就绪 —— 按 REA 技能里的流程先 `open` 目标。
- 参数报错时用 `tool_schema` 取原始 schema：代理在暴露时会裁掉 `pattern`/`format`/`minLength` 之类的约束，服务端仍会校验。

## 什么时候加载功能族

加载族 = 把那一族工具的完整说明书摆到桌面上，便于多步流程里连续调用、避免每次猜名字。
单次、零散调用用 `call_tool` 更省。

```
mcp__rea__bundles { "action": "list" }                              # 看族、工具数、token 成本
mcp__rea__bundles { "action": "activate",   "bundles": ["native"] }  # 增量加载
mcp__rea__bundles { "action": "deactivate", "bundles": ["native"] }  # 卸载
mcp__rea__bundles { "action": "set",        "bundles": ["js","web"] }# 直接替换
```

族（REA 6.10.1 计数）：`nav`(25) `native`(60) `apple`(14) `managed`(8) `js`(13) `web`(17)
`android`(41) `debug`(20) `formats`(16) `capture`(6) `evidence`(23) `runtime`(16) `appbuild`(10) `all`(263)。

按任务挑族：Electron/JS 应用 → `js`；网页/CDP → `web`；原生二进制 → `nav` + `native`；
.NET → `managed`；Android/APK → `android`；跨版本对比与证据包 → `evidence`；
需要在隔离环境里真跑应用、抓构建过程 → `appbuild`（要 Docker + agentenv，会下载安装包）。

## 体检与更新

```
mcp__rea__maintenance { "action": "report" }    # 本仓库 / REA 本体 / 工具覆盖（默认只读）
mcp__rea__maintenance { "action": "classify" }  # 未归族的新工具 + 建议（含给你判断的题面）
mcp__rea__maintenance { "action": "snapshot" }  # 刷新工具成本快照
mcp__rea__maintenance { "action": "paths" }     # 外部工具位置（objdump/tshark/gdb…在哪、配没配、路径对不对）
```

`paths` 回答「这台机器到底有没有装某个外部工具」。REA 自己不装也不更新它们，只按 `PATH` 或
`REA_*` 变量找；缺了就是运行时 `capability_unavailable`。看到某族的工具报不可用、或者要判断能不能
做外部二进制分析（`e2e-check` 那类），先查这里，别靠猜。

改这些位置有三条路：

- 面板「工具位置」页 —— 39 个键收在一个下拉菜单里，选一项就能浏览本机目录挑文件、改完一起保存。
  另有**一键检测**（扫 `PATH` 附近与各盘 `_Tools`，列出每个键的候选；只报告不写盘，点「用这个」才填）
  和**「自定义」组**（内置目录外的 `REA_*` 键要「先登记再填值」，登记写 `config.json` 的 `toolchainCustom`）。
- CLI：`node src/cli.mjs toolchains detect D:/_Tools` 看候选 →
  `node src/cli.mjs toolchains set REA_TSHARK_COMMAND=D:/…/tshark.exe` 保存
  （写 `child.env`，代理会自动重启 REA 子进程）。`toolchains add REA_X --kind=file` 登记自定义键。
- 别手改 `config.json`：一个键格式不对（例如 `REA_GHIDRA_CHECKPOINT_DIR` 填 Windows 盘符路径，它只收 POSIX）
  REA 就整体 `exit 1`、263 个工具全不出来。两个写入口都会在保存前按 REA 自己的 schema 预检。

`report` 里的「未归族」意味着 REA 升级后新增的工具还没进任何族：**这些工具仍然能用 `call_tool`
调用**，只是不会被 `bundles` 加载进来。要用族的方式用它们，先归类：
`{"action":"classify","apply":true}` 写高置信度的，`{"action":"classify","manual":{"工具名":"族id"}}`
写你判断的。写动作才改 `config.json`，只读动作不改任何东西。

## 注意

- 切换是**热更新**：代理发 `notifications/tools/list_changed`，DSH 立刻换工具集，无需重启。
- 加载族会立刻增加上下文占用（见 `bundles` 输出的 token 估算）。**长任务结束后用
  `{"action":"set","bundles":[]}` 卸载**，把上下文还回去。
- 运行时切换会写回 `config.json`，重启后仍生效；想改回默认就 `set` 成 `[]`。
