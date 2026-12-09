# Reasonix Token HUD · dsh-go

> ⚠️ **非官方声明**：本仓库是 [beijiangwx/dsh-reasonix-token-hud](https://github.com/beijiangwx/dsh-reasonix-token-hud) 的**非官方分支（fork）**，专注小米 MiMo API 的 Token Plan 适配，**与小米公司 / Xiaomi MiMo 开放平台无隶属、许可或背书关系**，不是小米官方项目。MiMo、Xiaomi 等名称与商标归小米公司所有；文中「官方」仅指接口与牌价来自小米开放平台公开文档。插件只用你自己的 API Key 调用公开查询接口，使用风险自负。

Reasonix Token HUD 的手机原生适配版：不依赖 Harness Web Client，直接在 dsh-go 的输入框上方显示一条实时状态。

- npm：`dsh-reasonix-token-hud-mimo`
- GitHub：<https://github.com/AliangHam/dsh-reasonix-token-hud-mimo/tree/main/dshgo>
- Cordis（网页 / 桌面）版仍是 `reasonix-token-hud`，两者互不干扰。

## 安装

```sh
dsh plugin --profile web add dsh-reasonix-token-hud-mimo
```

安装后打开 App；如果状态条没出现，到「引擎」页重启一次引擎。

## 在哪看

- **输入框上方状态条**：`flash·估¥3·套餐3%·余额¥17·2M` —— 当前模型开头、每段带标签（估 / 套餐 / 余额），一眼分清哪个模型在跑；夜间（00:00–08:00）开头自动加 🌙。健康绿、余额 <5 或占用 ≥75% 变黄、余额 <1 或占用 ≥90% 变红；**当前模型不是 MiMo 系（id 不含 `mimo`，如 deepseek）时去掉模型与估价段，只留 `套餐3%·余额¥17` 并整条转蓝（info）**，未配 Key 时兜底显示 tokens；24 字符放不下时按优先级丢段（先丢 tokens）。
- **点状态条**：打开「用量与费用」面板，含费用、**API 余额（现金/赠送明细）**、**套餐占用进度条**、**夜间闲时状态**、tokens、缓存命中、上下文占用、四类 token、按模型费用与缓存节省。
- **「HUD 设置」面板**（对话详情「插件」页签 / 「全部功能」）：填 `sk-` Key 与 `tp-` Key、切换显示货币与套餐区域、编辑每个模型的 CNY/USD 单价，一键「拉取价格」从官网预填，「恢复默认」回到内置牌价。存到 `~/.dsh/reasonix-hud.json`（0600）。
- 面板也会出现在对话详情的「插件」页签和「全部功能」里。

## 数据口径

- 费用按**小米官方牌价**逐模型估算（每百万 tokens，缓存写入限时免费）：
  flash ¥1 / ¥0.02 / ¥2，pro ¥3 / ¥0.025 / ¥6，ultraspeed ¥30 / ¥0.25 / ¥60（输入未命中 / 命中缓存 / 输出）；
  表外模型用回退单价（默认 flash 价）。官方价没有峰谷，不做半价折算。
- **计价货币**：设置面板可选 `CNY`（默认）/ `USD`，价目与金额符号同步切换；也可写插件配置 `currency`。
- **单价可改**：设置面板里每个模型一行，按 `输入/缓存命中/输出` 格式填（如 `1/0.02/2`，CNY、USD 各一页），保存后估算立即生效；「拉取价格」解析官网价格页 + `/v1/models` 模型列表预填，「恢复默认」清掉自定义价。
- **API 余额**（`sk-` Key）：`GET https://api.xiaomimimo.com/v1/platform/balance`，现金 + 赠送合计；不可达时显示 `—`，不影响 token 与费用统计。
- **套餐占用**（`tp-` Key）：`GET https://token-plan-<region>.xiaomimimo.com/v1/platform/token_plan`（cn / sgp / ams，控制台 plan-manage 页可见专属区域与 Key），`used_credits / total_credits` 画成进度条，状态条段为 `套餐3%`，附套餐码与到期日；占用 ≥75% 状态条变黄、≥90% 变红。
- **夜间闲时折扣**：北京时间 00:00–08:00（UTC 16:00–24:00，按 UTC 判断、不受手机时区影响）套餐 Credits 按 **0.8x** 扣量；状态条开头自动加 🌙，面板「夜间闲时」行显示 `0.8x 生效中 · 08:00 结束` 或 `00:00 开始 · 还有 X 小时`。
- Key 来源优先级：`~/.dsh/reasonix-hud.json`（设置面板填写）→ 插件配置 `mimoApiKey` / `mimoTokenPlanKey` → 凭据库 `MIMO_API_KEY` / `MIMO_TOKEN_PLAN_KEY`；未配置时显示「未配置 sk- / tp- Key」，不发请求。结果缓存 5 分钟。
- 扫描当前会话事件，按 `turn:step` 替换、重试另计，与 token-meter 的 `tokenUsage` 口径一致。

## 开发

```sh
node /root/.dsh/skills/dsh-go-plugin/kit/bin/check.mjs . --load
```

`lib/` 改动后需在 App 的「引擎」页重启引擎。

## License

MIT
