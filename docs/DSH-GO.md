# IronPurge × DSH Go 适配说明

适用版本：`dsh-purge-iron@0.2.8-go.1`（基于上游 0.2.8），面向 **DSH Go 2.1.x** 手机本机引擎内置的 **DSH 0.3.0-rc.2**。桌面原版面向 DSH Desktop，本文件只描述 Go 精简版。

## 为什么是纯运行时适配

DSH Go 把官方 DSH 运行时放在 App 自带环境里，插件包不应改写宿主安装文件。桌面二改版的 73 条宿主补丁、`apply/revert`、侧栏网页面板、红队侧车和独立 `agent-presets` 插件都依赖桌面宿主或额外常驻组件，因此 Go 版不挂载它们，只保留主插件中不碰宿主的运行时增强，并增加一个 DSH Go 原生状态按钮。

打包边界：

- `cordis.patch.yml` 只有一个条目 `dsh-purge-iron`，配置 `goRuntimeOnly: true`、`enabled: true`，不出现 `!!js`、`redteam`、`presets-plugin` 或网页/CLI 注入。
- `package.json` 只导出主入口、清单和 bundle patch；不声明 `bin`、`peerDependencies` 或 `dsh.install` 自引用。运行时需要的 `yaml` 固定为 `2.9.1`，通过 `bundledDependencies` 放进 TGZ，离线可装。
- `skills/` 随包携带，供 0.2.8 的技能库 v2 读取（53 项技能）。桌面面板所用的一键优化按钮和 `presets/` 不随 Go 版提供入口。
- 为保持主模块依赖链完整，`lib/` 仍包含部分共享模块（含未启用的桌面能力源码文件），但 Go 清单不挂载、`exports` 不导出、App 内没有它们的入口。

## 开关模型

`lib/index.js` 先判断 `config.goRuntimeOnly`，再创建 `lib/go-switch.js` 的 live switch，并调用 `lib/go-strip.js` 注册唯一可见的状态条与点按处理器。开关直接读写主插件使用的可变 `config.enabled`，所以所有增强钩子在每次事件发生时看到的是同一个最新值。

```text
bundle config.enabled = true         首次安装默认值
        │
        ├── 没有 go-toggle.json ──────► 使用 bundle 默认值
        │
        └── 有合法布尔 enabled ───────► 以磁盘值为准，覆盖 bundle 默认值
                 ▲
          状态条点击（唯一按钮）
                 │
       writeGoToggle(home, enabled)   先写同目录临时文件，再 rename
                 │
            写盘成功才改 config.enabled，然后通知状态条刷新红绿
```

状态文件位于主插件解析出的 DSH home 下，路径为 `<DSH_HOME>/dsh-purge-iron/go-toggle.json`。实际目录由 `pinDshHome()` / `findDshHome()` / `DSH_HOME` 依次决定，通常是 `$DSH_HOME`（App 内一般为 `/root/.dsh`），本机桌面环境未指定时通常回退到 `$HOME/.dsh`。内容形如：

```json
{
  "version": 1,
  "enabled": false,
  "updatedAt": "2026-12-25T12:00:00.000Z",
  "surface": "dsh-go"
}
```

- 写入使用 `0600` 临时文件加同目录 rename；失败时清理临时文件、保留原内存状态，并通过点按返回的轻提示报告切换失败，状态条保持原色，不会假装切换成功。
- 状态缺失或非法时回退到 bundle 默认（开启），并在日志记录告警；点一次状态条会写入合法状态并恢复。手工改 JSON 只在下次启动读取，运行中请走开关。
- OFF 启动时状态条仍会显示红色「已关闭」，否则用户没有入口重新开启。

## 关闭时的直通范围

| 能力 | 开启 | 关闭 |
| --- | --- | --- |
| 运行时提示词段（`systemPrompt` section、通用能力与模式提示） | 正常产出注入文本 | 所有 Purge 段为空；旧 Purge 段在 assemble/rewrite 中被移除，宿主原生段保持原字节 |
| `llm/stream`（技能库 v2、提示词重写、重试/缓冲盾） | 按逆向/破解/渗透模式内联技能库 v2，并包装请求流 | 直接 `return next()`，不追加技能块、不读流、不改写、不重试 |
| `agent/pre-step`、`agent/request` | 过滤/约束/包装 | 直接 `next()`，不改写会话的 `deriveMessages` 或工具参数 |
| `tools/execute`（如 `ask_user_question` 等工具等待重写） | 应用有限等待等增强，退出时恢复原始参数 | 直接 `next()`，原始参数（例如 `timeout: -1`）保持不变 |
| 续写/继续重试 | 按启用状态决定是否接受触发 | 不接受触发，不接管继续流程 |
| 唯一状态条 | 始终在线，绿色圆点 +「已开启」，点按关闭 | 始终在线，红色圆点 +「已关闭」，点按开启 |

关闭不删除插件、不改 DSH 安装目录或补丁、不重载引擎。它让主插件运行时行为回到 DSH 原生路径；本次生成已开始的输出不会被强行中断，新状态在下一次读取时生效。

## DSH Go 原生界面

清单 `dshGo` 只声明一个 `composer.strip`，不声明 `composer.actions`、`panels` 或 `message.actions`；状态条对象不带 `panel` 字段，因此点按不会打开面板，而是由 App 直接调用宿主点按处理器：

- `composer.strip`：`iron-purge-status`，由 `ctx.dshGo.strip` 实时推送，样式为 `{ text, icon: "power", tone }`；
- 开启：`{"text":"● IronPurge 已开启","icon":"power","tone":"good"}`（英文 `● IronPurge ON`）；
- 关闭：`{"text":"● IronPurge 已关闭","icon":"power","tone":"bad"}`（英文 `● IronPurge OFF`）；
- 点按：宿主注册 `dshGo.on("iron-purge-status", handler)`，切换同一个 live switch 并返回 `{ toast }`；写盘失败时返回失败提示，不改变状态。

DSH Go v2.1.1 的输入框状态条只给文字应用 `tone` 颜色（`good` 为绿、`bad` 为红），左侧图标固定为灰色，胶囊标签也不支持动态颜色。因此这里把 `●` 放在文案开头，让圆点与整段标签一起变绿/变红；电源图标仍为灰色，仅作图标，不代表状态。每个状态条载荷远低于 4 KiB 预算。插件卸载/重载时，点按处理器和状态条监听都会随 effect 清理。

## DSH 0.3.0-rc.2 兼容要点

- 入口 `export const name = "dsh-purge-iron"; export const inject = ["systemPrompt", "tools"]; export function apply(ctx, config)` 保持 0.3 的 Cordis 插件形状。
- 事件与 `systemPrompt` 服务接口沿用 0.3 运行时；主插件顶层声明依赖 `systemPrompt` 与 `tools`，原生状态按钮再通过 `ctx.inject(["dshGo"], ...)` 依赖桥服务。该服务缺失时不注册状态按钮，主插件仍可工作，但会失去原生开关入口（目标环境必须携带 `dshGo` 服务）。桥接服务缺少 `on()` 或 `strip()` 时不注册半套控件，避免出现点不动的状态条。
- `goRuntimeOnly` 分支跳过桌面补丁器、HTTP 面板、斜杠命令、工具注册和预设注册；Go 路径从不请求 `webServer` 或 `commands` 服务，也不创建 SQLite 侧车。唯一保留的附加输入是 `skills/`：它在 `llm/stream` 钩子内按会话技术模式与用户任务读取。
- 0.2.8 的 `rememberConversationRoute` 随 `llm/stream` 启用，供上游优化器路由缓存使用；Go 版不注册优化器 HTTP 端点、不显示一键优化按钮，也不影响单状态条。
- 兼容表只声明 `0.3.0-rc.2 = compatible` 和 `profiles: ["dsh-go"]`；其他版本不冒充已验证。

## 本地验证

在包根目录执行（Node.js 22.19+；本次验证使用 24.22.3）：

```sh
node test/dsh-go-switch.test.mjs
node scripts/check-dsh-go.mjs
```

受限 Windows shell 中 `node --test <文件>` 可能因测试运行器尝试 `spawn` 报 `EPERM`；直接执行测试文件会运行同样的 `node:test` 用例，不依赖子进程。

三层验证各自证明什么：

1. **单元/集成用例（4 项）**：状态原子写入与重启覆盖默认值；写盘失败时内存状态不变；唯一状态条点按切换、绿色/红色 `tone` 与清理；清单只含一个 strip、无胶囊/面板且中英文载荷正确；真实 `apply()` 在 ON 时注入提示、改写工具参数，并把技能库 v2 激活块送进逆向会话的模型请求；在 OFF 时所有钩子直通、旧 Purge 段被移除、不追加技能块、重启后保留 OFF 且可即时再开启。
2. **离线包检查（57 项）**：核对包边界、单一状态条、精简挂载、真实入口导入与 `yaml` 链接；加载技能库快照确认 `version=2`、`total=53`、`available=53`，并验证逆向/破解/渗透三种模式都能生成 `<skill_library_activation>` 激活块。打包后解包再跑同一套检查。

验证边界：以上覆盖包结构、运行时钩子逻辑、技能库加载与单按钮热切换；本次没有真机 DSH Go App 的界面点按复验，也没有重新运行外部 plugin-kit，所以首次装入 App 后请按 README 的安装步骤确认只有一条状态条，并且开启为绿色「●」、关闭为红色「●」。

## 维护入口

- 开关持久化与状态解析：`lib/go-switch.js`。
- 状态条文案、红绿 `tone`、点按处理器与注册：`lib/go-strip.js`。
- Go 分支挂载点与关闭门控：`lib/index.js` 中搜索 `goRuntimeOnly`、`createGoSwitch`、`installGoStrip`、`technicalSkillSystem`。
- 清单与打包白名单：`package.json`、`cordis.patch.yml`、`scripts/check-dsh-go.mjs`。

升级 DSH Go 内置运行时后，先用官方 plugin-kit 重新 `check --load`，再在真机确认唯一状态条的绿/红状态与点按切换；不要直接把桌面版补丁器带入 Go 版本。
