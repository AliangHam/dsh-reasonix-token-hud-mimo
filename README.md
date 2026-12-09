# Reasonix Token HUD

[![npm version](https://img.shields.io/npm/v/reasonix-token-hud.svg)](https://www.npmjs.com/package/reasonix-token-hud)
[![npm license](https://img.shields.io/npm/l/reasonix-token-hud.svg)](./LICENSE)

GitHub: <https://github.com/AliangHam/dsh-reasonix-token-hud-mimo>

> ⚠️ **非官方声明**：本仓库是 [beijiangwx/dsh-reasonix-token-hud](https://github.com/beijiangwx/dsh-reasonix-token-hud) 的**非官方分支（fork）**，专注小米 MiMo API 的 Token Plan 适配，**与小米公司 / Xiaomi MiMo 开放平台无隶属、许可或背书关系**，不是小米官方项目。MiMo、Xiaomi 等名称与商标归小米公司所有；文中「官方」仅指接口、牌价与文档来自小米开放平台公开页面。插件只用你自己的 API Key 调用公开查询接口，数据准确性、可用性与使用风险自负。

DeepSeek Harness 的右侧栏插件：实时监控**当前会话**的 token 用量、上下文占用与会话费用，并显示小米官方 API 余额与 Token Plan 额度占用百分比。

## 两个版本

- **网页 / 桌面（Cordis）**：`reasonix-token-hud` —— 右侧栏标签页、头部费用胶囊、底栏余额。
- **手机 dsh-go 原生**：`dsh-reasonix-token-hud-mimo` —— 输入框上方状态条 + 原生面板，源码在 [`dshgo/`](./dshgo)。

> 名字里的 “Reasonix” 只是向 Reasonix 的 HUD 思路致敬；本项目是独立的 DSH 插件，与 DeepSeek-Reasonix 项目没有隶属或背书关系。

- **右侧栏「用量与费用」标签页** —— 费用大数字、**小米 MiMo 账户卡（Token Plan 占用百分比 + API 余额）**、上下文占用条、四类 token 明细、费用构成、按模型拆分，以及可切换 CNY/USD 的计价设置。
- **对话头部费用胶囊** —— 始终显示的实时估算费用，点击直接打开侧栏标签页；会话还没有用量时自动隐藏。
- **对话底栏余额胶囊** —— 和「缓存命中」同一行的账户余额（走宿主自带的 Account Remote，与「设置 → 账户」同源），点击立即刷新；未登录或只有 API Key 时自动隐藏。
- **小米官方资产** —— API 余额（sk- Key）与 Token Plan 额度占用百分比（tp- Key）经插件同源路由 `/api/mimo-hud` 由 Host 代取，5 分钟缓存。
- **官方牌价同步** —— mimo-v2.6-flash / pro / pro-ultraspeed 按小米官方价逐模型计价（缓存写入免费），可切换人民币 / 美元，默认人民币。
- 没有轮询会话数据：所有用量数字来自 Session 投影（projection）推送，随事件实时更新，断线重连后自动恢复。

## 界面

```
┌ 用量与费用 ───────────────────────┐
│ ● 运行中                 侧边栏用量插件 │
│ ¥0.0832                            │
│ 本会话估算 · CNY · 7 次计费 · 已省 ¥0.03 │
│ ┌ 小米 MiMo 账户               刷新 ┐│
│ │ Token Plan 额度占用 · pro     15% ││
│ │ █████░░░░░░░░░░░░░░            ││
│ │ 1.50M / 10.0M credits  至2027-09-21│
│ │ API 余额                  ¥17.30 ││
│ │ 现金 ¥12.30 · 赠送 ¥5.00         ││
│ └──────────────────────────────┘ │
│ ┌──────────────────────────────┐ │
│ │ 上下文占用              72% │ │
│ │ ██████████████░░░░ 92.0K / 128K │
│ └──────────────────────────────┘ │
│ Token 用量            缓存命中 96% │
│ 1,200   48,000   0   3,400        │
│ 未缓存输入 缓存读取 缓存写入 输出    │
│ ┌ 费用构成                  ¥0.0832 ┐
│ │ ███████████████░░░░              │
│ │ ● 未缓存输入  1,200   ¥0.0012    │
│ │ ● 缓存读取   48,000   ¥0.0010    │
│ │ ● 输出        3,400   ¥0.0068    │
│ └ 缓存命中已省 ¥0.009 ─────────────┘
│ 按模型                    7 次请求 │
│ mi-plan/mimo-v2.6-flash    ¥0.0832 │
│ 51.6K tokens                        │
│ ⚙ 计价设置 · CNY / 百万 tokens      │
│   计价货币 [人民币 CNY] [美元 USD]   │
│ 数据来自本次会话的用量投影……        │
└────────────────────────────────────┘

输入框下方（底栏）：
  12 turns · 34 steps   缓存命中 96%   余额 ¥123.45   ◔
```

## 数据从哪来

| 投影 / 接口 | 提供方 | 用途 |
| --- | --- | --- |
| `usageMeter` | **本插件的 Host 半** | 按 provider/model 与高峰/空闲时段拆分的计费总量 |
| `tokenUsage` | `@deepseek-ai/dsh-token-meter` | 未缓存输入、缓存读取、缓存写入、输出总量（Host 半缺失时的回退） |
| `contextPressure` | 同上 | 下一次请求预计占用的上下文、上下文窗口 |
| `contextBreakdown` | 同上 | 系统 / 工具 / 消息的近似构成 |
| `GET /api/mimo-hud` | **本插件的 Host 半** | 小米官方 API 余额 + Token Plan 额度占用（浏览器不直连，Host 代理并缓存 5 分钟） |

为什么要自己的投影：内置 `tokenUsage` 只有总量，没有「哪一次请求发生在高峰还是空闲」。本插件在 Host 侧折叠 `session/event` 时给每个用量样本打上时段与模型标签，再让界面按标签计价，因此跨峰谷边界的会话不会被整体按「当前时段」错算。

### 小米官方资产的来源

三个新功能都走小米开放平台的正式查询接口（<https://mimo.mi.com/docs/zh-CN/api/asset/balance-get>、<https://mimo.mi.com/docs/zh-CN/api/asset/credits-get>）：

- **API 余额**（`sk-` Key）：`GET https://api.xiaomimimo.com/v1/platform/balance`，显示现金 + 赠送合计，授信额度单列不计入。
- **Token Plan 占用百分比**（`tp-` Key）：`GET https://token-plan-<region>.xiaomimimo.com/v1/platform/token_plan`，`used_credits / total_credits` 画成进度条，附套餐码与到期日。
- 两个端点都**不发 CORS 头**，所以浏览器半只请求插件自己的同源路由 `GET /api/mimo-hud`（`?refresh=1` 强制刷新），由 Host 半代为取数并缓存 5 分钟。
- **Key 从哪来**：插件配置 `mimoApiKey` / `mimoTokenPlanKey` / `mimoPlanRegion`（cn / sgp / ams），或凭据库 `MIMO_API_KEY` / `MIMO_TOKEN_PLAN_KEY`。没配 Key 时返回 `no-key`，不发任何请求，卡片显示配置提示。
- 中转站（如 magpie 网关）没有这些端点，读不到官方余额与套餐占用——这是接口归属决定的，不是插件缺陷。

### 余额的来源

底栏余额胶囊仍走宿主自带的一等 Account Remote（`ctx.remote.account.getBalance`），和「设置 → 账户」显示的是同一份平台余额（充值钱包 + 赠送钱包）。底栏胶囊出现时读一次，之后每 5 分钟刷新；点胶囊立即重查。未登录、只有 API Key、或组合里没有 account 服务时拿不到余额，胶囊自动隐藏。

## 计价规则

默认按**小米官方牌价**逐模型计价（每百万 tokens，实时推理，缓存写入限时免费）：

| 模型 | 输入（命中缓存） | 输入（未命中） | 输出 |
| --- | --- | --- | --- |
| mimo-v2.6-flash | ¥0.02 / $0.0028 | ¥1.00 / $0.14 | ¥2.00 / $0.28 |
| mimo-v2.6-pro | ¥0.025 / $0.0036 | ¥3.00 / $0.435 | ¥6.00 / $0.87 |
| mimo-v2.6-pro-ultraspeed | ¥0.25 / $0.036 | ¥30.00 / $4.35 | ¥60.00 / $8.70 |

- **货币切换**：计价设置里可选 CNY / USD（默认 CNY），官方价目、回退单价与所有金额显示同步切换；两种货币的自定义单价分别保存。
- **表外模型**（中转站自定义 id、非 mimo-v2.6 系列）用可编辑的回退单价计价，默认等于 flash 官方价。
- 小米官方**没有峰谷价**，官方价目不做半价折算；回退单价保留「空闲时段 50%」选项（默认关）。
- 单价与货币保存在浏览器 `localStorage`（键 `reasonix-token-hud/rates/v1`），对头部胶囊立即生效。
- 价格来源：<https://mimo.mi.com/docs/zh-CN/pricing>。
- 所有金额都是**估算**，以官方账单为准。

## 安装

### npm / tarball

```bash
# 发布到 npm 之后
dsh plugin add reasonix-token-hud

# 或者直接用打包好的 tarball
dsh plugin add ./reasonix-token-hud-1.0.2.tgz
```

### Desktop（本机 profile）

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

脚本做两件事：

1. 把本目录复制到 `%USERPROFILE%\.dsh\profiles\desktop\node_modules\reasonix-token-hud`；
2. 在 `%USERPROFILE%\.dsh\profiles\desktop\cordis.patch.yml` 末尾追加：

```yaml
# reasonix-token-hud
- insert:
    - id: reasonix-token-hud
      name: 'reasonix-token-hud'
```

然后重启 DeepSeek Harness。

也可以手动完成上面两步。不想改 `package.json` / 依赖：这个插件不依赖任何 npm 包，直接放进 profile 的 `node_modules` 并由 patch 插入即可，`pnpm` 不会参与。

### Web profile

把目录放到对应 profile 的 `node_modules`，并在该 profile 的 `cordis.patch.yml` 追加同一段 `insert`，重启 `dsh web`。

### 卸载

```powershell
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1
```

或删除 `node_modules/reasonix-token-hud` 目录，并从 `cordis.patch.yml` 删掉上面那段。

## 兼容性

- DSH `>= 0.2.0`（在 `0.2.1-rc.5` 上开发）。
- 需要组合提供 `sessionProjections` 与右侧栏；两者都是 Web / Desktop 默认组合的一部分。
- Host 半缺失时插件仍可用：费用按内置 `tokenUsage` 总量、当前时段单价估算，面板会明确标注。

## 目录

```
lib/index.js      Host 半：注册 usageMeter 投影 + /api/mimo-hud 资产路由
lib/fold.js       投影的纯折叠逻辑（可单测）
lib/mimo.js       小米官方余额 / Token Plan 接口的取数与解析（可单测）
lib/client.js     浏览器半：右侧栏标签页 + 头部费用胶囊 + 底栏余额胶囊
cordis.patch.yml  插入 Host 入口（含可选 Key 配置说明）
install.ps1       安装到 Desktop profile
uninstall.ps1     卸载
test/             Node 单元测试
LICENSE           MIT
CHANGELOG.md      版本记录
```

## 开发

```bash
node --test test/*.mjs
```

或使用 DSH 自带的 Node（本机）：

```powershell
& "C:\Users\<you>\AppData\Local\Programs\DeepSeek Harness\DeepSeek Harness.exe" --test test
```

测试覆盖：峰谷判定、用量替换/重试语义、按模型拆桶、视图记忆化、官方牌价与货币切换、资产接口解析与错误分类、Key 解析、价格计算、组件在完整/回退/空数据下的渲染、Host 注册契约。
