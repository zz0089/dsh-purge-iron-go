# IronPurge for DSH Go

> `dsh-purge-iron@0.2.8-go.1` · 适配 **DSH Go 2.1.x** 内置的 **DSH 0.3.0-rc.2** · 基于上游 0.2.8 · 技能库 v2 · 单一状态按钮即时开关，绿点开启、红点关闭，无需重启、无需重载、无需应用宿主补丁

这是把 [dsh-purge-iron](https://github.com/kingcharleslzy-ai/dsh-purge-iron) 的运行时增强能力移植到 DSH Go 的精简版。手机本机引擎里不改 DSH 安装文件、不跑桌面补丁器、不注册网页服务、不启动 SQLite 侧车，只挂载主插件的运行时钩子和一个 DSH Go 输入框状态按钮。

## 随时开关

- **唯一按钮**：输入框上方只有一条 IronPurge 状态条，没有「切换Purge」胶囊，也没有额外的开关面板入口。
- **绿点开启 / 红点关闭**：开启时显示绿色圆点与绿色「● IronPurge 已开启」；关闭时显示红色圆点与红色「● IronPurge 已关闭」。英文界面为 `● IronPurge ON` / `● IronPurge OFF`。圆点是文案开头的 `●`；App 会把圆点和整段文字一起按状态染成绿色或红色。文字前的电源图标由 App 固定画成灰色，不代表状态。
- **点一下直接切换**：点状态条立即开/关并弹出轻提示，不打开面板。
- **即时生效**：开/关直接改变正在运行的插件状态；下一次模型请求或会话事件读取最新状态。正在生成的回复不会被中途截断。
- **重启保留**：每次切换原子写入 `$DSH_HOME/dsh-purge-iron/go-toggle.json`（默认 `$HOME/.dsh/dsh-purge-iron/go-toggle.json`）。第一次安装后默认开启；只要手动切换过，之后启动以磁盘状态为准。
- **关闭即直通**：提示词段全部为空；`llm/stream`、`agent/pre-step`、`agent/request`、`tools/execute` 的增强逻辑直接 `next()`；续写重试不接受触发。状态条仍保留，用来再次开启。
- **开关只写状态**：切换动作不改 DSH 源码、插件清单或用户提示词，不重启引擎。

## 安装

目标：DSH Go **2.1.x** 的本机引擎（内置 DSH **0.3.0-rc.2**，profile 为 `web`）。发行包是 `dsh-purge-iron-0.2.8-go.1.tgz`，已内置 `yaml@2.9.1` 和 `skills/`，安装不需要联网拉依赖。

1. 把 TGZ 放进手机存储，或 `adb push dsh-purge-iron-0.2.8-go.1.tgz /sdcard/Download/`。
2. 打开 DSH Go 的「终端」（本机环境）。如果还没打开手机文件访问，先在设置里打开「访问手机文件」。
3. 在终端执行：

```sh
mkdir -p /root/.dsh/dsh-go/plugins
cp /sdcard/Download/dsh-purge-iron-0.2.8-go.1.tgz /root/.dsh/dsh-go/plugins/
dsh plugin --profile web add /root/.dsh/dsh-go/plugins/dsh-purge-iron-0.2.8-go.1.tgz
```

> 用的是 App 自带的本机引擎和 `web` profile；如果 TGZ 实际在别的目录，把 `add` 后面的路径换成实际路径即可。不要全局 `npm install`，也不要运行桌面版的 `apply` / `revert`。

4. 首次安装后，在 App 的「引擎」页重启一次引擎，让它加载插件代码（同版本重装不会重新加载已载入的模块）。从旧版升级时，如 `add` 提示包已存在，先执行一次下方 `remove` 命令，再执行 `add` 安装新版 TGZ，然后重启引擎。
5. 回到对话页，输入框上方应只有一条 IronPurge 状态条：开启时为绿色「● IronPurge 已开启」，点一下变为红色「● IronPurge 已关闭」，再点恢复绿色；重启引擎后状态仍保留。原来的「切换Purge」胶囊和独立开关面板不再出现。

卸载：

```sh
dsh plugin --profile web remove dsh-purge-iron
```

如需同时恢复到首次安装的默认开启状态，可再删除状态文件：

```sh
rm -f "${DSH_HOME:-$HOME/.dsh}/dsh-purge-iron/go-toggle.json"
```

## 这一版保留了什么

- 主插件的运行时提示词注入（`prompt-inject.md`、模式层、探针）、通用能力协议段、技术模式与防拒答重试（`llm/stream`）等增强逻辑，包含 0.2.5–0.2.8 的拒答重试、敏感词脱敏、云审缓冲与路由记忆更新；
- **技能库 v2**：随包包含 53 项技能；在逆向、破解、渗透模式下，核心技能按模式直接内联，进阶技能按当前任务匹配（最多 4 项 / 18000 字符）；关闭后不再追加到模型请求；
- 会话级 gates、续写重试与事件钩子，以及它们在关闭状态下的直通/清理；
- DSH Go 原生开关：仅 `composer.strip` 一条状态条，点按直接切换；`tone: good/bad` 驱动绿色/红色圆点与文案，完整中英文文案；
- 所有路径仍走原插件的 `$DSH_HOME` 数据目录；`goRuntimeOnly: true` 让宿主补丁器与桌面维护面保持休眠。

## 与桌面二改版的边界

DSH Go 版**只挂载主插件**：`cordis.patch.yml` 只插入 `dsh-purge-iron`。桌面版的以下附加物不随 Go 包启用或提供入口：宿主 73 条补丁的 `apply/revert` 与 CLI、HTTP 维护控制台、网页面板 `client.js`、红队演练台（`lib/redteam` 的 UI/存储/工具）、`unrestricted` 等 `agent-presets` 注册插件、`presets/` 预设目录，以及依赖网页面板的一键优化按钮。为保持主模块链接完整，`lib/` 内仍保留部分共享源码文件（例如 `presets-plugin.js`、`prompt-optimizer.js`），但它们不会被 `cordis.patch.yml` 挂载，也未在 `exports` 中导出；Go 版只记录最近真实对话路由，不挂载优化器的 HTTP 端点，也不增加第二个按钮。`skills/` 则随包携带，供主入口的技能库 v2 读取。原因是其余附加物要么依赖桌面宿主文件改写，要么是独立常驻的旁路插件，会破坏「关闭即原生直通」和移动端精简安装。

宿主源码补丁、桌面侧边栏 NEXUS 控制台、`purge-community` 命令属于桌面版的宿主维护功能，请使用支持桌面的原版发行包；在 DSH Go 上不要对宿主安装目录打补丁。

## 文件与实现

| 路径 | 作用 |
| --- | --- |
| `lib/index.js` | 主插件入口；Go 分支在启用判断前创建开关和单一状态按钮，挂载运行时钩子与技能库 v2，并跳过桌面路由、命令与补丁整理 |
| `lib/go-switch.js` | 状态文件读写、原子落盘、持久化覆盖默认值、订阅通知 |
| `lib/go-strip.js` | DSH Go 单一状态按钮：状态文案、红绿 tone、点按处理器与状态条推送 |
| `skills/` | 技能库 v2 的 53 项随包技能，由主入口按当前技术模式与用户任务读取 |
| `cordis.patch.yml` | 精简挂载：只插入主插件，`goRuntimeOnly: true` |
| `package.json` | 包边界、原生清单 `dshGo`、兼容范围 |

关闭 / 开启的判定点与测试方法见 [DSH Go 适配说明](docs/DSH-GO.md)，本版变更见 [0.2.8-go.1 发行说明](docs/releases/0.2.8-go.1.md)。

## 验证范围

在 Node.js 24.22.3 上已通过：独立单元/集成测试 4/4（包含新版技能库 v2 注入与关闭直通）、离线包检查 57 项（其中确认 53/53 项技能可加载，逆向/破解/渗透三种模式都能产生激活块）、打包后解包复测。目标运行时为 DSH Go 2.1.x 内置 DSH 0.3.0-rc.2；本仓库没有在真机 App 界面上代点，首次安装后的实际观感以 App 展示为准。

## 从源码验证

GitHub Release 附件中的 TGZ 已内置 `yaml@2.9.1`，安装插件时不需要联网拉依赖。如果要从源码复跑测试，需要 Node.js 22.19 或更高版本：

```sh
npm install
npm run check:go
npm run test:go
```

## 许可与署名

MIT。基于小杨 / YuJunZhiXue 等上游贡献者的 `dsh-purge-iron` 二改版；原许可证与贡献者见 [LICENSE](LICENSE)、[NOTICE.md](NOTICE.md)、[CONTRIBUTORS.md](CONTRIBUTORS.md)。
