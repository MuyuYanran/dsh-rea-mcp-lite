# AGENTS.md

给接手这个仓库的 AI 代理（和人类）看的。README 讲**这个项目是什么、怎么用**；这里讲**改代码前必须知道什么、哪些坑已经踩过、验收怎么做**。

先读这三段，能省掉大半返工。

---

## 一、这个仓库到底在解决什么问题

REA（`rea-agents`）是一个 MCP 服务器，提供 285 个逆向工程工具（7.1.0）。直连它，模型每次都要吃掉约 114k token 的工具定义。本仓库是一个 **stdio MCP 代理**，把「工具定义」变成按需加载：默认只暴露 5 个元工具（约 646 tok），其余工具随时可通过 `call_tool` 调用。

核心设计取舍是 **按需暴露（progressive disclosure），不是压缩 schema**。理由在 README 的「为什么不是压缩 schema」一节。注意这个论证在 6.10 之后换了依据：6.10 起 `outputSchema` 默认不发（`REA_MCP_OUTPUT_SCHEMA_PROFILE` 默认 `off`，285 个工具里 0 个带它），所以报文里 88.3% 都是**会进上下文**的部分；7.1.0 实测各手段收益是「把描述压成一句省 46%、只裁 schema 省 11.8%」，而省不掉的是「每个工具的存在成本」。别再把精力花在砍 schema 上。

架构一句话：

```
DSH ──stdio──> src/proxy.mjs ──stdio──> rea.mjs mcp（子进程）
                    │
                    └─ 5 个元工具 + 当前加载族的工具（热切换）
```

---

## 二、动手前必须知道的十一条

### 1. 不要把 REA 的工具数量或 token 总量写进代码或断言

这两个数**随 REA 版本漂移，而且方向来回摆**：

| REA | 工具数 | 全量成本（含元工具） |
| --- | --- | --- |
| 6.4.0 | 170 | ~49k tok |
| 6.7.0 | 207 | ~26.9k tok |
| 6.8.0 | 229 | ~35.5k tok |
| 6.10.1 | 263 | 50.0k tok |
| 7.1.0 | 285 | 55.8k tok |

6.4.0 → 6.7.0 工具多了 37 个，成本反而降了 44%——因为 6.7.0 的 `compact` schema profile 裁得更狠（最大的几个工具 schema 从 6–9k 字符压到 500–900）。我为此白查了一轮「快照生成是不是有 bug」。6.8.0 裁剪强度没再变，成本跟着工具数涨回去（+32%）；6.10.1 工具再多 34 个、成本继续涨（50.0k）；7.1.0 又多 22 个、55.8k。所以「工具多了成本反而降」不是规律，只是那一次的事实。

**正确做法**：一切以 `data/tools-model.json` 为准，测试从它派生基准。参见 `test/plugin.test.mjs` 里的写法——那里曾经写死 `49k`、`99%`、`170`，升级后三个断言全红，而那是版本演进不是回归。

工具描述里也别写数量。`src/meta-tools.mjs` 里那些是**模型直接读到的文本**，写死会让模型拿着过期数字行动。

### 2. 改 `child`（command/args/env）会重启 REA 子进程

`config.json` 的 `child.env` 是给 REA 指定外部工具的入口。子进程的启动参数在 spawn 那一刻就定死了，所以 `watchConfig` 检测到 `child` 变更会：杀掉旧进程 → 用新配置 spawn → **重放握手** → 重取工具列表 → 发 `tools/list_changed`。

两个容易踩的点（都踩过）：

- **重放必须带 `jsonrpc` 字段**。第一版只存了 `{method, params}`，REA 静默丢弃，表现是握手超时而不是报错，查了三轮。
- **握手方法不一定是 `initialize`**。REA 6.5+ 协商到 2026-07-28 协议后**不再接受 `initialize`**（回 `Method not found`），改用 `server/discover`。所以存的是 `lastHandshake`，不是固定的 initialize。
- 旧进程的 `exit`/`error` 回调必须用 `isCurrent()` 守卫，否则主动重启时旧进程退出会把新进程状态改写成「已退出」。

### 3. MCP 2026-07-28 协议有三条硬要求

DSH 内置客户端会自动协商到这个版本。代理必须满足（否则面板显示 0 工具，且 `failOnStartupError:false` 会静默吞掉错误）：

1. 每个出站请求带 `_meta` 信封（`io.modelcontextprotocol/protocolVersion` + `.../clientCapabilities` + `.../clientInfo`）——代理内部向 REA 发的请求也要带，所以 `routeClient` 捕获 `clientMeta` 后 `request()` 复用。
2. 结果对象顶层 `resultType: "complete"`。
3. `tools/list` 结果带 `ttlMs`（整数 ≥0）+ `cacheScope`（`"public"|"private"`）。

排查这类问题**必须用真的 MCP 客户端复现**——手写 JSON-RPC 走旧协议版本复现不出来。

### 4. 三族的外部工具不在这个仓库里

`debug` / `formats` / `capture` 需要外部原生工具（objdump、rizin、GDB、tshark、WABT、sigrok-cli、Cutter）。REA 明确「不安装、不更新」它们，只按 `PATH` 或 `REA_*_COMMAND` 找。

安装方法、选型理由、以及**哪些通路在 Windows 上被 REA 源码硬判平台而根本调不通**，见 `_Tools/README-rea-target-env.md`（在用户机器上，不在这个仓库）。摘要：

- Cutter 只能用 **2.4.1**（2.5.0 的 Windows 构建无法加载任何 Python 插件，最小插件即可复现）
- Cutter 两个版本的 Windows 包都缺 `libffi-8.dll`，不补任何 Python 插件都起不来
- `start_gdb_session`、`start_rizin_debug_session`、`inspect_packet_capture`、`decode_signal_recording` 等要求 Linux + `/proc` 或 `prlimit`，Windows 上无解

改这些相关代码时注意：**路径必须是盘符形式**（`D:/...`），Git Bash 的 `/d/...` 是 MSYS 形式，原生 Windows 进程认不出来。

### 5. 族是静态清单，新增工具必须归族

`src/bundles.mjs` 里的 `BUNDLES` 是显式工具名列表。REA 升级后新增的工具若没归族：

- 会出现在 `bundles` 元工具的 `unassigned` 里
- 会出现在 `node src/cli.mjs status` 的提示里
- 面板上看不到它属于哪族

已归族但当前 REA 版本没有的工具不会报错，只显示为 `missing`。这是有意的：跨版本共存。

**自动归类**（`src/classify.mjs`）：`node src/cli.mjs classify` 给未归族工具打分并给建议，`--apply` 把高置信度的写进 `config.json` 的 `bundleExtras`，`--set tool=bundle,…` 手工指定。`update-rea --apply` 升级完会自动跑一遍。

三个坑（都踩过）：

- **别用硬编码关键词表**。第一版给每族列关键词，结果 `verify_swift_protocol_conformance` 被 `verify` 拉去 evidence 而不是 apple。现在用**词元稀有度**（df：一个词出现在几个族里）+ 停用词表：专属词（dart/pcap/frida）权重高，通用动词（inspect/verify/compare）权重低。
- **置信度要诚实**。高置信度不仅要求分数，还要求明显领先第二名（`CONFIDENT_MARGIN`）。同分就写「不确定」，别自动写。
- **归类结果写 `bundleExtras`，不改 `bundles.mjs`**。`effectiveBundles(custom, extras)` 做增量合并；内置清单保持人工维护，机器判断另存一层，删掉就回到原样。

### 6. 自定义族、内置族、追加归类是**三者并列**，不是覆盖

`effectiveBundles(custom, extras)` 依次合并：内置族 → 自定义族 → 追加归类。让用户改写内置族会在升级时产生难以解释的漂移；自定义族是用户自己的视角，同一个工具可以既在 `native` 又在自定义族里（内置族本来就有重叠）。

**第四层是「预设」（`src/presets.mjs` 的纯逻辑 + `src/preset-store.mjs` 的存储），和前三层不是同类**：前三层存的是**定义**，预设存的是**选择** —— 勾了哪些族 + `lite`/`shortDescription`/`metaTools` 三档开关，用来一键切回。

- 三条写入口（CLI 的 `preset` 子命令、面板 `POST /rea-lite/presets`、元工具 `bundles` 的 `save-preset`/`load-preset`）**必须共用 presets.mjs 的纯函数**；判断写三遍迟早分叉（归类那边已经踩过一次）。
- **预设不许记 `child`**：子进程命令与 env 是本机专属（`JAVA_HOME`、外部工具路径），跟着预设走 = 把一台机器的路径读到另一台上。
- 读取时**引用的族不存在就跳过并报 `missing`**，族在但这一版 REA 没有它的工具则报 `unavailable` —— 两者用户要做的事不同，别合成一个数。
- **预设存在独立文件里，不在 `config.json`**（`preset-store.mjs`）：`<用户数据根>/rea-lite/presets.json`，用户数据根 = `DSH_HOME` 或 `~/.dsh`。这是 2026-10-27 的修复，起因见下。
- 预设存储路径**故意不跟随 `REA_LITE_CONFIG`**。跟着走的话，`config.json` 装在插件包内时预设也会进包内 —— 等于没修。**改这里时别"顺手"把它接到 config 目录上。**
- `saveConfig` 只在 `config.presets !== undefined` 时才写存储；不关心预设的调用方（只改勾选/归类）传进来的对象没有这个键，就**不该动**用户的预设。
- 迁移：老版本的 `config.json` 里的 `presets` 会在**第一次 `loadConfig`**（代理启动、面板打开、跑一次 CLI 都算）时搬进独立存储，并清掉旧副本。两份数据会各自漂移，所以只留一处。顺序是「先落盘、再清旧副本」，中途失败最坏是旧副本还在。
- 预设带 `lite` 时，读取会改成本口径：代理会重刷快照并发 `list_changed`，面板会提示数字已变，别把这些当成异常。

### 7. 自动更新默认全关，写动作必须显式

`src/updates.mjs` + `src/maintenance.mjs` 做三件事：查本仓库（git 远端）、查 REA 本体（npm registry）、算工具覆盖差集。

- `config.updates.*.checkOnStart` 只记日志；`autoApply` 才会改本机。
- `checkSelfUpdate` 只做 `git fetch` 与 `rev-list`，**从不** merge；`applySelfUpdate` 只走 `git merge --ff-only`，并且**脏工作区或有本地提交时直接拒绝** —— 那不是脚本能替人决定的事。
- `applyReaUpdate` 先把清单/锁文件备份到 `_upgrade-backup-<时间戳>/`，装失败会把清单拷回并重装。
- 面板与元工具的写动作都是白名单 action，未知 action 报出可用列表。

### 8. `CONFIG_PATH` 常量会把真实配置写脏

`config.mjs` 导出的 `CONFIG_PATH` 是**模块求值那一刻**的路径；之后改 `REA_LITE_CONFIG` 它不会跟着变。第一版 `saveConfig` 用了常量，自检脚本于是把真实 `config.json` 写了 `bundleExtras`。现在读写都走 `configPath()`（每次读环境变量）。在同进程里换配置目录时，别再引用常量。

### 8b. 自检脚本必须**同时**隔离 `REA_LITE_CONFIG` 与 `REA_LITE_DATA_DIR`

预设存储与配置文件是**两条独立的路径**（见第 6 条：预设故意不跟随 `REA_LITE_CONFIG`）。
所以「只设 `REA_LITE_CONFIG` 指向临时目录」已经不足以隔离自检了：

```js
process.env.REA_LITE_CONFIG   = <临时目录>/config.json
process.env.REA_LITE_DATA_DIR = <同一个临时目录>        // ← 少了这行，预设会写进真实用户目录
```

2026-10-27 踩过一次：改完 `config.mjs` 直接跑 `test/maintenance.test.mjs`，
`~/.dsh/rea-lite/presets.json` 里出现了测试用的「漂移档」「带自定义组」。
（当时真实 `config.json` 的 `presets` 是空的，没有用户数据受损，但这条路必须堵死。）

- 需要指定到具体文件时用 `REA_LITE_PRESETS`（优先级更高）。
- 收尾时两个变量都要还原（原来未定义就 `delete`）。
- 合成子进程的脚本（`test/probe.mjs`、`test/reload-child.mjs`、`e2e-check.mjs`）要把这两个变量一起放进子进程 `env`，并清理临时目录。
- 已按此隔离：`test/maintenance.test.mjs`、`test/plugin.test.mjs`、`test/panel-http.test.mjs`、`test/probe.mjs`、`test/reload-child.mjs`、`e2e-check.mjs`。

### 9. 发 npm 与上架市场：包内的网关副本是生成物，别当源码改

`dsh-plugin/` 就是发到 npm 的那个包（`dsh-rea-lite-panel`）。npm 只能打包自己目录以内的文件，
装进 `node_modules` 后没有「仓库根的 `src/`」，所以 `scripts/pack-gateway.mjs` 在 `prepack` 时把
`../src`、`../data/tools-model.json`、`../config.example.json`、`../LICENSE` 复制成
`dsh-plugin/gateway/` 与 `dsh-plugin/LICENSE`（两者都在 `.gitignore`）。

- **改网关只改仓库根的 `src/`**，副本每次 pack 重新生成。改副本等于下次发包被覆盖。
- 面板找网关的顺序在 `lib/index.js` 的 `gatewayCandidates`：插件行 `root` → `REA_LITE_ROOT` →
  `REA_LITE_CONFIG` 所在目录 → 仓库布局 → 包内副本。**副本必须排最后**，否则本地开发会读到旧代码。
- 副本脚本的日志一律走 stderr：`npm pack --json` / `npm publish` 读的是 stdout，往 stdout 打印会把 JSON 弄坏。
- 上架 dsh-market **不是**往 `dshmarket` 仓库提 PR。条目在 `awesome-dsh-plugin/awesome-dsh-plugin` 的
  `data/plugins/<owner>__<repo>[--<子目录>].yml`，一个插件一个文件，两个 README 由脚本生成（别手改）。
  子包条目写成 `url: https://github.com/<owner>/<repo>/tree/main/dsh-plugin` + `name: <owner>/<repo>#dsh-plugin`
  + 文件名 `<owner>__<repo>--dsh-plugin.yml`。CI 会真的去读那个子目录的 `dsh.bundle`，并核对描述里的每个声明。

### 10. DSH 兼容范围是**加载开关**，而且 semver 的预发布规则会骗人

`dsh-plugin/package.json` 里的 `engines.dsh` / `peerDependencies["@deepseek-ai/dsh"]` 不是说明文字：

- `dsh-app-boot` 用 `semver.satisfies(runtime, range, { includePrerelease: true })` 评估它们。
  `engines.dsh` 存在时**独占判定、完全忽略 peers**（0.2.1 起）；0.2.0 那代只认 peers。
- 判不满足的后果不是警告：整个 bundle 被跳过（记进 `skippedBundles`），**补丁层不会加载、插件行不会插入，
  设置页直接消失**，而且默认不打日志。`dsh-plugin-manager`（安装时）与 `dsh-plugin-market` 用同一套判定。

坑在 semver 的预发布规则：一条 `>=0.2.0-rc.1 <0.3.0-0` **看着**覆盖 `0.2.1-rc.5`，但在**不开**
`includePrerelease` 的调用方（pnpm/npm、第三方脚本）眼里不满足 —— 目标带预发布时，这一组比较子里必须有一个
「同 `major.minor.patch` 三元组且自身带预发布」的界。内核开了 `includePrerelease`，pnpm 没开。
所以范围按每条预发布线显式列出（下界 0.1.7-alpha.1 是宿主开始认 `dsh.bundle.patch` 的版本，0.4 段是前瞻声明 —— 适配层靠能力探测而不是版本分支，所以敢提前覆盖）：

```
>=0.1.7-alpha.1 <0.2.0-0 || >=0.2.0-rc.1 <0.2.1-0 || >=0.2.1-0 <0.2.2-0
  || >=0.2.2-0 <0.3.0-0 || >=0.3.0-0 <0.3.1-0 || >=0.3.1-0 <0.4.0-0
  || >=0.4.0-0 <0.5.0-0
```

`engines.dsh` 与 `peerDependencies["@deepseek-ai/dsh"]` 必须写成**同一串**（`test/maintenance.test.mjs` 第 16 节断言 `engineRange === peerRange`）。

**跨内核适配层在 `dsh-plugin/lib/compat.js`（靠能力探测，不按版本号分支）**：

| 导出 | 作用 |
| --- | --- |
| `KERNEL_MATRIX` | 取证表：≤0.1.6 无补丁层 / 0.1.7–0.2.0 判定走 peers / 0.2.1–0.2.2 走 engines / 0.3.x 清单读法 `getAll` / >0.3 全部探测 |
| `DECLARED_MINORS` | `['0.1','0.2','0.3','0.4']`，与 `engines.dsh` 的次版本段对账，只在「跳到未声明新线」时告警 |
| `readToolEntries(service)` | 依次试 `getAll` → `schemas` → `list` → `entries`，返回 `{entries, source, error}`；全失败返回 `source:'none'` 且不抛 |
| `modelVisiblePart(entry)` | 收敛两代字段：`inputSchema = entry.parameters ?? entry.inputSchema ?? {}`（0.3 起叫 `parameters`） |
| `registerHttpRoute(webServer, {kind, path, handler})` | 返回 `{dispose, shape, error}`，`shape ∈ object | object-no-disposer | positional | unsupported | none`；**对象形状没抛就不回退位置形状**（否则同路径注册两遍），`/duplicate|已存在|already/` 的错直接透传 |
| `compatReport(ctx, {httpShape})` | 汇总 `{kernel:{version,source,line,declared}, tools:{source,count,error}, http:{registerShape}, warnings}`；存活在 `GET /rea-lite/state` 的 `compat` 字段、设置页页脚一行、启动日志一行 |
| `modelVisiblePart` / `readToolEntries` | `lib/index.js` 的 `liveReaTools` 改用它，于是 0.2/0.3 两代内核都能实测会话内工具数 |

踩过的坑：`register()` 返回 `undefined` 时若判失败会回退位置形状 → `panel-http.test.mjs` 崩在 `handler is not a function`；`compat.js` 里 `register` 成功但没给 disposer 时必须算成功（`object-no-disposer`，退化为空 disposal）。

2026-12-14 就是这条坑的第二次实例：桌面端内核升到 **0.3.0-rc.1**，`engines.dsh` 还停在
`<0.3.0-0`，于是整个 bundle 被跳过 —— 表现是设置页消失、`GET /rea-lite/state` 直接 404，
而内核默认不打日志（用户数据根下也没有 logs 目录可查）。**判断"插件有没有被加载"要用活的
请求探，不要靠日志**：`/rea-lite/state` 404 而 `/` 与 `/api/*` 都 401 时，基本就是 bundle
被跳过。同一轮还发现 `ctx.tools.schemas()` 在 0.3.0 被换成可组合注册表的 `getAll()`
（返回 `ToolDefinition[]`，字段仍是 name/description/parameters），`lib/index.js` 的
`liveReaTools` 现在两代读法都兼容；`webServer.register({kind:'prefix'})`、`settings.section`、
`LocaleSnapshot.active`、`loader.entries()` 均未变。

两种语义下结论一致，`test/maintenance.test.mjs` 的「DSH 内核兼容声明」一节逐版本复算这点，并把比较器本身也钉住
（否则「测试通过」可能只是比较器在自说自话）。**内核开新预发布线时，把版本加进那一节的 `claimed` 列表**——
忘了加就会以「测试还是绿的、插件却不见了」的形式暴露。

同一个 `package.json` 里内核还会读这些字段，改动前先看测试里的清单断言：`dsh.bundle.patch` 指向的补丁文件、
`dsh.client.platform`、`exports` 里的 `./client` / `./icon` / `./locale/*.json`、`files` 是否覆盖这些资源、
以及客户端半 `window.__ModuleLoader__.load({ id })` 的 id **必须等于包名**（宿主按 row 名找浏览器半）。

客户端半还有一条同类的「取错字段不报错」的坑：内核的 `LocaleSnapshot` 自 0.2.0 起就是
`{ active, locales, revision }`，字段名是 `active`。读 `.id` 得到的是 `undefined` —— 不抛异常（那段在
`try` 里），只是整页永远停在中文词典。`test/panel-render.test.mjs` 的「跟随宿主语言」一节按渲染结果钉住它。

### 11. `child.env` 里一个键格式不对，REA 整体起不来（工具位置页必须在保存时拦）

REA 的 `environmentSchema`（`dist/cli-runtime/environment-*.js`）是 **zod 整体校验**：
`environmentSchema.safeParse(literals)` 任一键失败就 `ConfigurationError` + `exit 1`，
**285 个工具一个都不出来** —— 不是「那个工具不可用」。2026-11-28 实测：
把 `REA_GHIDRA_CHECKPOINT_DIR` 填成 `D:\_paths\Applications\_Tools\ghidra-checkpoints` 之后

```
[rea] REA configuration is invalid: REA_GHIDRA_CHECKPOINT_DIR: must be an absolute POSIX directory path.
REA 提前退出 code=1
```

而且 REA **不告诉你还有哪些键错了**，一次只报一条。所以「写 `child.env`」这个动作必须自己先按同一套规则预检，
否则面板上点一下就能把 REA 打死，且用户看不出是哪一步的错。

有严格格式约束的键（改 `src/toolchains.mjs` 时照这份核对，别漏）：

| 键 | 约束 |
| --- | --- |
| `REA_IDA_MCP_CONFIG`、`REA_GHIDRA_NATIVEAOT_JAR`、`REA_ILSPY_CMD_PATH`、`GHIDRA_INSTALL_DIR`、`JAVA_HOME` | 绝对路径（`node:path.isAbsolute`）。**裸命令名会被拒**，与 `*_COMMAND` 类不同 |
| `REA_GHIDRA_PROJECT_PATH` | 绝对路径 **且** 以 `.gpr` 结尾、basename 长度 > 4（它是项目标记，不是目录）；`.gzf` 另报打包恢复提示 |
| `REA_GHIDRA_CHECKPOINT_DIR` | **只接受 POSIX**（以 `/` 开头、不含 NUL）—— Windows 上无解，留空 |
| `REA_JEB_MCP_URL` | http/https + 字面 loopback（`127.0.0.1` 或 `[::1]`）+ 无凭据 + path 恰好 `/mcp`(`/`) + 无 query/fragment |
| `REA_LOG_LEVEL` | 枚举 `trace\|debug\|info\|warn\|error\|fatal\|silent` |

**跨键互斥**（独立于 zod，在 `parseEnvironment` 里）：

- 设了 `REA_GHIDRA_CHECKPOINT_DIR` 就不能再有 `REA_GHIDRA_PROJECT_PATH` / `_SEED_FILE` / `_NATIVEAOT_JAR` / `_LANGUAGE_ID` / `_DISABLED_ANALYZERS`（检查点只支持 stock fresh-import）。
- 设了 `REA_GHIDRA_PROJECT_PATH` 就不能再有 `_LANGUAGE_ID` / `_COMPILER_SPEC_ID` / `_SEED_FILE` / `_DISABLED_ANALYZERS` / `_NATIVEAOT_JAR`（已有项目不接受导入与分析覆盖）。

未知键 REA **不报错**（zod 默认 strip，不是 strict），所以目录外的键不会弄坏 REA；但 `src/toolchains.mjs`
的白名单仍然要拦 —— 那是防「回环面板变成任意环境注入入口」，不是防 REA 崩溃，两件事别混。

实现在 `src/toolchains.mjs`：`TOOLCHAINS` 条目上的 `require`（`absolute` / `posixDir` / `jebUrl` / `suffix`）
与 `exclusive`，判定函数 `constraintViolation(def, value, platform)`，`probeOne` 里格式错优先于「路径不存在」，
`setToolchains` 写盘前再跑一遍 `exclusiveViolations`，任一条不过就整批不写。
`test/plugin.test.mjs` 的「工具位置（外部程序目录）」一节逐条钉住（POSIX 拒绝、`.gpr` 必填、ILSpy 要绝对路径、
JEB 要 loopback、互斥连带拒绝、正常值放行）。**负向对照**：把 `constraintViolation` 短路成 `return null`
应该立刻有 7 条断言红 —— 改这里时用这个办法确认断言还有效。

---

## 三、代码地图

| 文件 | 职责 | 改动时的注意点 |
| --- | --- | --- |
| `src/proxy.mjs` | 代理主体：路由、预取、暴露计算、配置热重载 | 改握手/热重载逻辑后必跑 `test/reload-child.mjs` |
| `src/meta-tools.mjs` | 5 个元工具的定义 | 这里的文本模型会直接读到，别写死版本相关数字 |
| `src/bundles.mjs` | 族清单与族运算（`effectiveBundles` / `normalizeCustomBundle` / `describeBundles` / `unassignedTools`） | 新增工具归族只改这里 |
| `src/lite.mjs` | schema 裁剪与成本口径（`projectTool` / `modelVisibleChars` / `estimateTokens`） | 成本口径必须与 DSH 的 LLM 层一致：只算 name + description + inputSchema |
| `src/snapshot.mjs` | 工具成本快照生成 | `data/tools-model.json` 是派生数据，可随时重生成 |
| `src/config.mjs` | 配置读写与默认值 | 加新配置键时同步 `config.example.json`；读写走 `configPath()` 而非 `CONFIG_PATH` |
| `src/presets.mjs` | 命名预设：名字校验、拍取、读取（含 missing/unavailable）、成本、删除；纯函数、不碰磁盘 | 三处写入口共用它；预设**不许**记 `child`；纯逻辑别混进磁盘读写（那在 preset-store.mjs） |
| `src/preset-store.mjs` | 预设的落盘位置与读写：路径解析、原子写、坏文件容错、展示信息 | 路径**故意不跟随 `REA_LITE_CONFIG`**（跟随就会随插件包一起被替换掉）；`REA_LITE_PRESETS`/`REA_LITE_DATA_DIR` 可覆盖；改这里必跑 `test/maintenance.test.mjs` 的「预设独立存储」一节 |
| `src/classify.mjs` | 智能归类：词元稀有度打分、置信度分级、写入 `bundleExtras` | 别退回硬编码关键词表；置信度必须要求领先第二名 |
| `src/updates.mjs` | 更新检查与应用（git 快进 / npm 升级 / 工具覆盖差集） | 检查必须只读；快进只在干净且无本地提交时执行 |
| `src/maintenance.mjs` | 把体检/更新/归类/快照串成流水线，CLI 与面板与元工具共用 | 写动作只在这里实现一份，别在入口处复制判断 |
| `src/probe-client.mjs` | 一次性 REA 会话取 `tools/list`（兼容现代/旧握手） | 现代协议要带 `_meta`；两代握手都要能连 |
| `src/toolchains.mjs` | 外部工具位置目录：40 个 `REA_*` 路径变量的分组、类型（command/file/dir/url）、探测（`stat` + `PATH` 查找，**不执行**程序）、白名单与格式预检、平台门禁（`gate`）、一键检测（`detectToolchains` + `expandDirs` 深扫）、自定义键登记（`customDef` / `normalizeCustom` / `addCustomToolchain` / `removeCustomToolchain`）、写回 `child.env` | 新键只加进这份清单，别在面板里散着写；探测**绝不允许跑程序**（否则回环面板就是命令执行入口）；存时不做存在性校验，但 URL 类必须校验协议；**格式必须按 REA 的 zod schema 预检**（见第 11 条），否则一个键就能让 REA 整体起不来；面板/CLI/元工具三处共用 `setToolchains`，别各写一份；**检测只报告、绝不写盘**（猜出来的路径不许悄悄生效）；`command` 型候选必须过 `executableName`（Windows 只认 `.exe/.cmd/.bat/.com/.ps1`），否则同名脚本会被当成可执行文件；自定义键**先登记再填值**，撤销登记要连带删 `child.env` 里的值 |
| `src/cli.mjs` | 命令行：`status` / `list` / `use` / `custom` / `preset` / `toolchains` / `snapshot` / `classify` / `check` / `doctor` / `update-self` / `update-rea` | 新增子命令要同步分派分支与帮助文本两处 |
| `dsh-plugin/` | DSH 设置页（宿主 + 客户端两半），也是发布到 npm 的包 | 客户端的幂等守卫用 `Symbol.for`，不能用模块级 `Symbol()`（HMR 会重复求值）；**新增 `useState` 一律追加在 `ReaLitePage` 末尾**（`test/panel-render.test.mjs` 按位置索引 hook 槽位，插在中间会让后面所有槽位错位）；`gateway/` 与 `LICENSE` 是 prepack 生成物，别手改（见第 9 条） |
| `test/` | 见下节 | |
| `probe/` | 推导文档里那些数字的一次性分析脚本 | 大体积产物已 gitignore |

`dsh-plugin/lib/index.js` 里有个点容易忘：面板走的是「读取 config → 改 → 写回」的流程，写回时**必须保留 `child` 整块**，否则面板一保存就把外部工具路径抹掉。`saveConfig` 会处理，但别在别处绕开它。

设置页客户端半（`dsh-plugin/lib/client.js`）还有两条硬约束：

- **模块级组件不能引用组件内的 `t`**。`t` 是 `ReaLitePage` 的局部变量；`TabBar` / `Segmented` / `Chips` / `Pager` 这些定义在模块作用域，在里面写 `t(...)` 在浏览器里就是 ReferenceError、整页白屏。要用模块级的 `tr()`（它按 `localeRef` 取词）。自检脚本的假 React 会把这个异常吞掉，所以更危险。
- **新增 `useState` 一律追加在 `ReaLitePage` 末尾**。`test/panel-render.test.mjs` 按位置索引 hook 槽位，插在中间会让后面所有槽位错位（已踩过一次：新增三个 state 后 panel-render 26 项里 11 项红）。改完记得同步 `test/panel-render.test.mjs` 的 `HOOK` 表与它上面的注释名单。
- **删掉一段 JSX 要连带 grep 变量名**。整页是一个函数，留下对已删变量的引用在浏览器里是 `ReferenceError` → 整页白屏，而 `test/panel-render.test.mjs` 只表现为若干项失败（工具位置改成下拉菜单时删了平铺区、留下 `pathProblemRows`，面板 3 项红）。改完先 `node --check dsh-plugin/lib/client.js`，再跑 panel-render。

---

## 四、验收：八个脚本，职责不重叠

```bash
node test/plugin.test.mjs    # 147 项：假 Cordis 上下文驱动面板 API（含工具位置的浏览、保存与拒绝路径）
node test/maintenance.test.mjs # 228 项：归类打分、追加归类、工具覆盖、版本比较、临时真仓库的 git 快进、预设、预设独立存储、DSH 内核兼容声明、更新路径的命令执行、探针提前退出、面板新接口
node test/panel-render.test.mjs # 112 项：最小 React 运行时重渲染整页（plugin.test.mjs 只覆盖首屏）
node test/panel-http.test.mjs  # 15 项：真 node:http + 真 fetch 打面板接口（中文/空格路径、坏 JSON、目录外键）
node test/probe.mjs          # 32 项：真代理 + 真 REA，握手/元工具/转发/热加载/自定义族/预设/外部工具位置
node test/reload-child.mjs   # 6 项：改 child.env → 重启 → 重新握手 → 重取工具 → 通知客户端
node test/check-config.mjs   # 用真实 config.json 拉起 REA，确认全部工具可达
node e2e-check.mjs           # 9 项：真实代理 → 真实 REA → 真实外部二进制
```

`panel-http.test.mjs` 与 `plugin.test.mjs` 的分工：后者用假 `req`/`res` 直接调 handler（快、能造任意畸形输入），前者起真服务器走真 `fetch`（能暴露 URL 编码、Content-Length、中文路径这类只有过网络栈才会出问题的地方）。两边都要跑。

`e2e-check.mjs` 需要外部工具已装（见上面第 4 条）；没装时它会明确报出缺哪个，而不是假装通过。它的样本是**脚本自己生成**的（pcap 手写最小帧、SQLite 用 `node:sqlite`、WASM 用一份已过 `wasm-validate` 的 base64 常量），所以仓库里不塞二进制，也不让被测工具反过来生产测试数据。

**写新断言时**：不要 `sleep` 固定时长赌时序（`reload-child.mjs` 用 `waitFor` 等通知），不要写死版本相关数字，不要用绝对路径（用 `process.execPath` 或临时目录）。

---

## 五、提交约定

- 提交信息用中文，**先写起因（为什么改），再写方案与具体改动，最后写验证结果**。这个仓库的历史提交都是这个结构，照做即可。
- 一次提交一件事。修完一批 bug 再提交，别一个问题一个提交。
- 推送前自查：不能含本机绝对路径、用户名、token。`config.json` 已被 gitignore（模板是 `config.example.json`），实际路径只应该出现在那里。
- **README 有两份，改一份等于没改**：`README.md` 是中文，`README.en.md` 是英文，两份章节结构必须一一对应、数字必须一致，顶部有互链。改动 README 时两份一起改，只改一份视为未完成。
- 不要动 `.git` 目录本身，git 操作一律走 git 命令。

---

## 六、常见故障速查

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 设置页白屏 / 「更新与体检」区块不显示 | 渲染层取错属性（首屏测试覆盖不到） | `node test/panel-render.test.mjs`，它会用带数据的状态重渲染整页 |
| 面板显示 0 工具 | MCP 协议三条要求没满足（见第 3 条），错误被 `failOnStartupError:false` 吞掉 | 用真 MCP 客户端复现，别手写 JSON-RPC |
| 改了 `config.json` 但 REA 还是找不到工具 | 改的是 `child.env`，需要重启子进程 | 已实现自动重启；确认日志里有「子进程启动参数/env 变了，重启 REA」 |
| 某个族显示「0 个工具」 | 当前 REA 版本没有这些工具 | 正常，不是坏了 |
| 工具数比文档写的多/少 | 文档数字是按某版本写的 | 以 `data/tools-model.json` 为准 |
| `test/plugin.test.mjs` 报「全量成本」不符 | 快照过期 | `node src/cli.mjs snapshot` |
| Windows 上 `start_gdb_session` 等报 `capability_unavailable` | REA 源码硬判 Linux | 无解，用 Frida 替代 |
| REA 升级后出现「未归族」工具 | 族清单是静态的 | `node src/cli.mjs classify`，高置信度 `--apply` |
| `update-rea --apply` 后工具列表还是旧的 | 子进程没重启 | 代理自己会重启；面板/CLI 单独跑时需重启 DSH 或让代理重连 |
| 面板「更新与体检」结论显示「无法检查：这个目录不是 git 仓库」 | 网关目录不在 git 仓库里（plugin 的 root 指错） | 检查插件行 `config.root` / `REA_LITE_ROOT` |
| 读取预设后提示「引用的族已不存在」 | 预设里的自定义组被删了，或预设是从别的机器拷来的 | 正常行为：读取时跳过它；重建那个组，或按当前勾选重存一次预设 |
| 更新插件后预设全没了 | 预设曾被写进 `config.json`，而 npm 安装时它在插件包内，升级整目录替换 | 已修：预设存在 `<用户数据根>/rea-lite/presets.json`。若还复现，检查 `presetStorePath()` 是否被改回跟随 `REA_LITE_CONFIG`（见第 6 条） |
| 跑完自检后 `~/.dsh/rea-lite/presets.json` 里冒出测试预设 | 测试只隔离了 `REA_LITE_CONFIG`，没有隔离预设存储（二者路径相互独立） | 在测试里**同时**设 `REA_LITE_DATA_DIR=<临时目录>`，收尾一并还原（见第 6 条） |
| 保存勾选后预设全没了 | `saveConfig` 误把 `presets` 当空值写回存储 | `saveConfig` 只在 `config.presets !== undefined` 时才写存储；检查调用方是不是传了个空对象而不是不带这个键 |
| 装完插件设置页里没有「REA 工具」，也不报错 | bundle 的 DSH 兼容范围与当前内核不匹配 → `dsh-app-boot` 把整个 bundle 跳过（`skippedBundles`） | 看 `dsh-plugin/package.json` 的 `engines.dsh` / `@deepseek-ai/dsh` peer 是否覆盖当前内核版本；`node test/maintenance.test.mjs` 的「DSH 内核兼容声明」会逐版本复算（见第 10 条） |
| 升级插件后界面文案怎么切都还是中文 | 客户端半读 `locale.getLocale().id`，而 `LocaleSnapshot` 的字段是 `active` | 已修：读 `active` 并保留 `id` 回退；`node test/panel-render.test.mjs` 的「跟随宿主语言」一节按渲染结果断言 |
| 内核发新版后要求改兼容范围 | semver 的预发布规则：没有同 `major.minor.patch` 三元组的预发布界就判不满足 | 按 0.2.x 每条预发布线加一段 `>=x.y.z-0 <下一段`，同时把版本加进维护测试的 `claimed` 列表（见第 10 条） |
| `update-rea --apply` 报「安装失败：」后面什么都没有，而手工跑同一个命令却能装上 | Windows 上 pnpm/npm 是 `.cmd` 垫片，`spawn(..., {shell:false})` 起不来；失败只走 `error` 事件，stdout/stderr 全空，而报错只取了后两者 | 已修：包管理器走 shell（且命令行拼成一个字符串，避开 Node 的 DEP0190），并把 `result.error` 一起报出来；`test/maintenance.test.mjs` 的「更新路径的命令执行」一节钉住这两点 |
| 面板/CLI 报「REA 工具列表超时」，而 REA 手工跑一下就退 | REA 6.10+ 的 `engines` 卡 Node 版本（实测 `^22.23.4 \|\| ^24.22.1 \|\| >=26.12.1`），DSH 内置 node 24.21.0 不满足；REA 只往 stderr 写一行就 exit 1，stdout 一个字节都没有 | 已修：探针接 `close` 事件并把 stderr 尾巴带进错误（`test/maintenance.test.mjs` 的「探针：子进程提前退出」）；真要跑 REA 就换 node（`child.command` 指向 `>=26.12.1`），别再等超时 |
| 设置页里没有「工具位置」分页，或接口报「未知接口：/toolchains」 | **宿主半不会热重载**：DSH 只热替换客户端 bundle，`lib/index.js` 留在进程内存里（`client-hmr` 也只管浏览器侧）。磁盘代码是新的，但跑的是旧副本 | 重启 DSH 一次。验证：`GET /rea-lite/state` 的 `toolchains` 不为 `false`。别用 touch `profiles/<p>/package.json` 之类的办法试——重组合换不掉已加载的宿主半 |
| 「工具位置」页看不到，但 `state.toolchains` 有值 | 前端 `TABS` 里那一项是 `state.toolchains ? {...} : null`，旧网关返回 `toolchains: null` 时**故意不显示分页**（而不是显示一个空页） | 这是设计：网关没有 `src/toolchains.mjs` 就不出现该分页。更新网关，而不是去改客户端 |
| 改完工具位置后 REA 起不来，stderr 一行 `REA configuration is invalid: REA_XXX: …` 然后 `exit 1` | REA 的 `environmentSchema` 是整体校验，`child.env` 里一个键格式不对就整进程退出，285 个工具全没（见第 11 条）。REA 一次只报一条，别以为只有那一处错 | 工具位置页已在保存时预检（`constraintViolation`）；若绕过面板直接改了 `config.json`，用 `node src/cli.mjs toolchains list` 看哪几行被标成 `invalid`，再 `toolchains clear KEY` 清掉 |
| 探测报「PATH 里找不到」，但那个程序确实装了 | `command` 类的裸名字只按当前进程的 `PATH` + `PATHEXT` 找，而 DSH 的 `PATH` 可能和你的终端不同（尤其刚装完没重启） | 填绝对路径（`D:/…/tshark.exe`）最稳；或确认跑 DSH 的那个进程继承到了新的 `PATH` |

---

## 七、这个仓库不做什么

- **不安装外部工具**。那是操作系统层面的事，见 `_Tools/README-rea-target-env.md`。
- **不代理 SSE / HTTP 类 MCP**。只做 stdio。`mode: "direct"` 是预留字段，未实现。
- **不改 REA 的行为**。所有工具调用原样转发，参数不加工（只有在暴露时裁剪 schema，且服务端仍校验完整参数）。
