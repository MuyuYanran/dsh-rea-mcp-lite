# dsh-rea-lite-panel

[rea-mcp-lite](https://github.com/MuyuYanran/dsh-rea-mcp-lite) 的设置页：在 **设置 → REA 工具** 里勾选功能族、看清每个族的上下文成本、约一秒热切换，不用改配置文件也不用重启 DSH。

要求 DSH **0.2.0 及以上**（含 0.2.1-rc.5、0.2.2-alpha.x 这类预发布）**到 0.3.x**（含 0.3.0-rc.1，已实测）；`0.1.6-alpha.1` 起的旧线也仍在支持范围内。这个范围写在本包 `package.json` 的 `engines.dsh` 与 `@deepseek-ai/dsh` peer 里，DSH 加载 bundle 时会真的拿它做判定，不匹配就整个 bundle 被跳过（设置页直接消失，默认不打日志）。0.3.0 起 `ctx.tools` 换成可组合注册表，面板「会话内实测」对新旧两代读法都兼容。

```
dsh plugin --profile desktop add link:/path/to/dsh-rea-mcp-lite/dsh-plugin
```

## 页面结构

设置页按**七个子菜单分区**（一级标签栏），每个分区里还有二级子菜单、筛选与分页：

| 分区 | 内容 | 子菜单 / 筛选 / 分页 |
| --- | --- | --- |
| 概览 | 此刻模型看到什么：元工具成本、已勾选族成本、合计与省下多少、会话内实测值；上下文构成条与快捷操作 | — |
| 功能族 | 勾选功能族，展开看族内工具 | 全部/内置/自定义；全部/已加载/未加载/需环境；名字筛选；每页 6 个 |
| 分组 | 自定义分组的可视化编辑 | — |
| 预设 | 命名预设的存下/读取/删除 | 全部预设/按保存时间；名字筛选；每页 5 个 |
| 工具 | 按名字或说明搜工具 | 每页 12 个 |
| 工具位置 | 39 个外部程序位置（objdump / tshark / gdb / Ghidra / adb…）：在哪、有没有配、路径对不对。**下拉菜单选一项、只编辑那一项**，页面内浏览本机目录挑文件或目录，改完一起保存。另有「一键检测」扫本机候选，以及「自定义」组登记名单外的 `REA_*` 键 | 名字筛选；只看已设置；本平台不适用的单独计数 |
| 更新与体检 | 本仓库/REA/覆盖三块结论、写动作、自动更新开关 | 向 REA 实时查询开关 |

## 它做什么

- **勾选功能族**（13 个族 + `all`，含 REA 6.5.0+ 新增的 `debug`/`formats`/`capture` 与 6.10.0+ 新增的 `appbuild`）：写回网关的 `config.json`；代理 `fs.watch` 该文件 → 发 `tools/list_changed` → DSH 当场换工具集。
- **族内工具可展开**：列出族内每个工具名与各自成本，省得为"这族到底有什么"翻文档。
- **风险与版本标记**：需目标环境或外部工具链的族标「需目标环境」；当前 REA 版本没有的族标「当前 REA 版本无此族」，避免"勾了没反应"的误判。
- **看清成本**：每个族标注工具数与约 token；顶部合计「元工具 + 已勾选族」，并给出相对全量加载省下的百分比。
- **会话内实测**：直接读 DSH 工具注册表里真实存在的 `mcp__rea__*` 工具数与字符数（与网关同一套 3.6 字符/token 口径），保存后约 1 秒跟随变化 —— 这是"热切换到底生效没有"的权威答案。
- **自定义分组（可视化编辑）**：左边列出全部工具（带一句话定义与成本）供勾选，右边是本组已选；支持拖动加入、整族一键并入、改组名时勾选自动跟随、随时编辑已有分组。以勾选为主是因为 WCAG 2.5.7 要求拖动必须有非拖动替代。
- **预设**：填个名字就能把「当前勾选 + 裁剪档」存下来，每条预设有「读取」「删除」，当前生效的那条会被标出；预设引用的族已不存在时（自定义组被删、或预设来自别的机器）当场标出来，读取时跳过而不是静默加载一个空组。预设不记 `child`（本机路径不跟着走）。模型侧同一件事：`bundles {"action":"save-preset"/"load-preset","preset":"…"}`。
- **查工具属于哪个族**：按名字/说明搜索（REA 6.4.0 是 170 个，6.7.0 是 207 个，6.8.0 是 229 个，6.10.1 是 263 个）。
- **工具位置**：REA 只按 `PATH` 或 `REA_*` 变量找外部程序，自己不装也不更新。这一页把 39 个位置按七个内置组（反汇编与调试 / 反编译器与 IDE / 托管代码与移动端 / 网络与信号 / 固件与系统 / 受限执行与构建 / 浏览器；第八组「自定义」装你自己登记的键）收进一个**下拉菜单**：全平铺一屏读不动，所以一次只画选中的那一项，打开时默认落在第一条「找不到 / 类型不对」的行上，选项里用 `!` / `✓` / `•` 标出「有问题 / 已找到 / 有未保存改动」。选中那行给出变量名、类型（文件/目录/命令/URL）、当前值与**探到的状态**（正常 / 未设置 / 找不到 / 类型不对 / 本平台不适用 + 原因）。「选择…」在页面内浏览本机目录挑文件或目录（`GET /rea-lite/toolchains?want=dir|file&path=…`，一次最多 800 条并标明截断），改完「保存改动」一起写回 `child.env` —— 代理会自己重启 REA 子进程再握手，不用重启 DSH。保存只认 `src/toolchains.mjs` 目录里的键（目录外的键一律 400），整批原子（一条非法就都不写）；`command` 类的裸名字按 `PATHEXT` 在 `PATH` 里查，**只 stat 不执行**。保存前还会按 REA 自己的 zod schema 预检格式与跨键互斥 —— 那套 schema 是整体校验，一个键不合格就 `exit 1`，263 个工具全没，所以不能留给运行时。
- **一键检测**：扫 `PATH` 附近（Windows 上再加 `Program Files`、`%LOCALAPPDATA%`、各盘 `_Tools` 之类）找候选，也可以指定根目录往下走三层（工具目录/版本/bin）。用了 `POST /rea-lite/toolchains/detect`，`command` 型只收可执行后缀（`.exe/.cmd/.bat/.com/.ps1`），不会把 `cutter\share\magic\python` 这种同名脚本当成 `REA_PWNTOOLS_PYTHON`。**只报告、不写盘**：每条候选点「用这个」才填进草稿，再统一保存。
- **自定义工具位置**：内置目录没覆盖的 `REA_*` 键要「先登记再填值」。登记走 `POST /rea-lite/toolchains/custom`（`action` = `add` / `remove`），写进 `config.json` 的 `toolchainCustom`；键名必须形如 `REA_SOMETHING`，`REA_TOKEN` / `REA_SOCKET` / `REA_LOG_LEVEL` 这类 REA 内部变量与内置键都拒绝登记。撤销登记会连带删掉已填的值，不留「页面上看不到却仍在生效」的键。
- **更新与体检**：一张卡片给出三块结论 —— 本仓库落后远端几个提交、REA 本体装的是哪版/npm 上有哪版、当前 REA 有多少工具还没归族。按钮是「更新本仓库」「升级 REA」「刷新快照」「写入高置信度归类」。默认读工具快照（一秒内出结果），勾「向 REA 实时查询」才真的起一次 REA。
- **归类预览**：列出每个未归族的新工具与建议归属，标出置信度（高/中/低）。高置信度可一键写入 `config.json` 的 `bundleExtras`；不确定的留给模型判断（CLI `classify` 会打印题面）。
- **服务器状态**：已连接 / 已停用 / 启用但未连上，并在被停用时提示去「MCP 管理」启用。

成本数据来自网关生成的 `data/tools-model.json`（当前 REA 版本的每个工具的字符数、一句话描述、所属族，不含完整 schema）。代理每次连上 REA 都会刷新它，也可以手动 `node src/cli.mjs snapshot` 重新生成。

## 安装与配置

```bash
# 从 npm 或插件市场（推荐日常使用）
dsh plugin --profile desktop add dsh-rea-lite-panel
# 预构建 tarball（等同上面那份包，只是不经 npm）
dsh plugin --profile desktop add "https://github.com/MuyuYanran/dsh-rea-mcp-lite/releases/latest/download/dsh-rea-lite-panel.tgz"
# 从源码（开发时用，改完即生效，不必发包）
dsh plugin --profile desktop add link:/path/to/dsh-rea-mcp-lite/dsh-plugin
```

发到 npm 的包里自带一份网关（`gateway/`：`src/` + 工具快照 + 配置模板），由 `scripts/pack-gateway.mjs`
在发包时从仓库根复制生成（不进版本库），所以装进 `node_modules` 后没有「仓库根的 `src/`」也能跑；
在仓库里开发时用的仍是仓库根的 `src/`。

`dsh plugin add` 会同时把包写进 profile 的 `dependencies` 与 `dsh.profile.bundles`；装完重启一次 DSH，设置页就会出现（侧边栏顺序 36）。

插件行可选的 `config`：

| 键 | 说明 |
| --- | --- |
| `root` | 网关仓库目录。默认按「插件行 `root` → `REA_LITE_ROOT` → 仓库布局（本包上一级）→ 包内 `gateway/`」依次找。 |
| `patchPath` | profile patch 路径（字符串或数组），用于判断 rea 是否被停用。默认自动找 `$DSH_HOME/cordis.patch.yml` 与 profile 的 `cordis.patch.yml`；DSH Desktop 把 profile 目录放在别处时才需要显式指定。 |

「更新与体检」的写动作（升级 REA / 更新仓库 / 写归类）走 `POST /rea-lite/maintenance`（`action` = `update-self` / `update-rea` / `refresh-snapshot` / `classify` / `refresh-all`）与 `POST /rea-lite/classify`；预设走 `POST /rea-lite/presets`（`action` = `save` / `apply` / `delete`）；工具位置读 `GET /rea-lite/toolchains`、写 `POST /rea-lite/toolchains`（body `{env:{REA_X:"…"}}`，空串表示删键）；一键检测 `POST /rea-lite/toolchains/detect`（body `{dirs:["D:/_Tools"]}`，空则扫 PATH 附近），自定义项 `POST /rea-lite/toolchains/custom`（body `{action:"add"|"remove", env, kind?, label?}`）。所有动作名白名单校验，未知动作报 400 并列出可用值。更新开关存在 `config.json` 的 `updates`，默认全关。

环境变量 `REA_LITE_ROOT` 也能指定网关目录（优先级低于插件行的 `root`）。

## 边界

- 只管「加载哪些族」，不管 MCP 服务器的启停 —— 那是「MCP 管理」的事。
- 只服务回环地址：`/rea-lite/*` 对非 `127.0.0.1`/`::1` 来源一律 403。
- 只写网关 `config.json` 的这几个字段：`activeBundles`（勾选）、`customBundles`（自定义分组）、`bundleExtras`（归类结果）、`presets`（预设）、`updates`（更新开关）、`child.env` 里的 39 个工具位置键、`toolchainCustom`（自定义工具位置的登记表）；其余字段原样保留（尤其 `child.command` / `child.args`，以及 `child.env` 里非工具位置的变量）。
- 自检：`node test/plugin.test.mjs`（142 项，用假 Cordis 上下文驱动真实的 `apply()`，含工具位置的浏览/保存/拒绝路径）+ `node test/maintenance.test.mjs`（198 项，含预设、预设独立存储、DSH 内核兼容声明与其它面板新增接口）+ `node test/panel-render.test.mjs`（110 项，真的重渲染整页，含各分区、一键检测与自定义组、筛选/分页与跟随宿主语言）+ `node test/panel-http.test.mjs`（15 项，真 `node:http` + 真 `fetch` 打接口）。
