# Changelog

> ⚠️ 本仓库是 [beijiangwx/dsh-reasonix-token-hud](https://github.com/beijiangwx/dsh-reasonix-token-hud) 的**非官方分支（fork）**，专注小米 MiMo API 的 Token Plan 适配；与小米公司 / Xiaomi MiMo 开放平台无隶属或背书关系，非小米官方项目。以下版本号为本分支的修订记录。

## 1.4.1 — 2026-12-08

状态条两处观感修正。

- **非 MiMo 模型更诚实**：当前模型 id 不含 `mimo`（如切到 deepseek）时，状态条
  去掉模型前缀与估价段（回退牌价估不准），只显示 `套餐3%·余额¥17`，整条转为
  蓝色（info）；未配 Key 时兜底显示 tokens。
- **`余` → `余额`**：余额段改读 `余额¥17`，不再用单字缩写。
- 70 Node tests：新增非 MiMo 蓝字与 tokens 兜底；`usageCache` 纳入
  `resetForTests`，避免跨测试复用同一会话。

## 1.4.0 — 2026-12-06

状态条方案 A（色调版 + 模型前缀）与夜间闲时折扣。

- **状态条重排**：当前模型开头（`mi-plan/mimo-v2.6-flash` → `flash`），每段带
  标签——`flash·估¥3·套餐3%·余¥17·2M`；24 字符内按优先级逐段追加，放不下先丢
  tokens。无模型时月亮直接黏在估算前（`🌙估¥3·…`），不出现 `🌙·`。
- **健康色**：资产健康时状态条变绿；余额 <1 或套餐占用 ≥90% 变红、余额 <5 或
  占用 ≥75% 变黄；未配置 Key 保持无色，不给假绿。
- **夜间闲时折扣**：北京时间 00:00–08:00（UTC 16:00–24:00，按 UTC 判断、不受
  手机时区影响）Token Plan Credits 按 **0.8x** 扣量；状态条开头自动加 🌙，面板
  资产区新增「夜间闲时」行（`0.8x 生效中 · 08:00 结束` / `00:00 开始 · 还有 X
  小时`），随 3 秒 tick 刷新。
- **当前模型追踪**：会话汇总记录最新请求头的模型 id，短名规则
  `mimo-v2.6-pro-ultraspeed` → `ultraspeed`。
- 69 Node tests：新增模型短名 / 闲时窗口（UTC 边界）/ strip 精确文案与宽度预算。

## 1.3.1 — 2026-12-06

面板排版优化（资产前置 + 合并，方案 B）。

- **两个大数字并排**：「本会话估算」与「API 余额」合成一行，现金/赠送明细降为
  余额下方的 caption；原 3-metric 行的 2+1 换行消失，「总 tokens / 缓存命中」
  正好一行。
- **去重**：资产区不再重复显示「API 余额」；「套餐占用 + 套餐周期」两行合并为
  一行 `套餐 · 3.1% · 剩 11G · 12-29`。
- **修复截断**：套餐进度条 caption 缩为 `732M / 11G`（label 不再被挤成「套…」），
  未配置/出错时 caption 显示 `—`，提示保留在明细行。
- **设置按钮移到面板最下方**：顶部不再被全宽「设置 Key 与价格」占用。
- 66 Node tests：断言同步为新结构（caption 承载余额明细、合并的套餐单行）。

## 1.3.0 — 2026-12-05

Token Plan occupancy returns to the dsh-go version via the official credits API.

- **套餐占用回归**（dsh-go 版）：小米 2026-11-03 上线官方余量查询接口
  （`GET https://token-plan-<region>.xiaomimimo.com/v1/platform/token_plan`，
  `api-key: tp-…`），不再需要网页 cookie。面板新增「套餐占用」进度条
  （已用/总额 + 套餐码 + 到期日），资产行显示 `3.1% · 剩 11G credits`；
  状态条追加 `TP3%` 段（24 字符预算内逐段追加，放不下先丢余额段）。
  占用 ≥75% 状态条变黄、≥90% 变红；进度条 ≥60% 黄、≥85% 红。
- **设置面板新增**：`tp-` Key 输入框与「套餐区域」选择（cn / sgp / ams，
  对应控制台 plan-manage 页的专属 Base URL），与显示货币并排成行；保存时
  校验 `tp-` 前缀，区域非法时保持原值。Key 来源优先级：设置文件 →
  插件配置 `mimoTokenPlanKey` / `planRegion` → 凭据 `MIMO_TOKEN_PLAN_KEY`。
- **数字格式**：`fmtTokens` 新增 G 档（套餐总额 110 亿 credits 显示 `11G`
  而非 `10661M`）；余额与套餐并行拉取（`Promise.all`），任一失败互不影响。
- 66 Node tests：新增套餐进度条/状态条段落/tp- Key 保存与校验/区域回退。

## 1.2.0 — 2026-11-29

dsh-go settings panel, narrower strip, Token Plan dropped.

- **「HUD 设置」面板**（dsh-go，第二个 panel）：App 内填写 `sk-` Key、切换
  CNY/USD、按模型编辑 CNY/USD 单价（每百万 tokens，缓存写入免费）；「拉取价格」
  解析官网价格页并用 Key 调 `/v1/models` 预填模型列表与单价，「恢复默认」回到
  内置牌价。设置持久化到 `~/.dsh/reasonix-hud.json`（0600），优先级高于插件
  配置与凭据库。App 不支持 v2 表单时降级为文件路径说明。
- **状态条更窄**：分隔符去空格、金额去尾零（`¥3.00 · 2M · 套15% · 余¥17` →
  `¥3·2M·余¥17`），并移除 Token Plan 段，典型宽度从 24 字符降到 10–14。
- **Token Plan 占用移除**（dsh-go 版）：`tp-` Key 没有可从主机调用的查询
  接口，套餐进度条、状态条段落与摘要行全部去掉，只保留 `sk-` API 余额。
  网页版 1.1.0 的实现保留不动。
- **逐模型单价可覆盖**：`officialPriceFor` 改为最长子串匹配任意表内模型
  （不再硬编码三个 id），设置里的自定义价与内置牌价合并后参与估算。
- **设置页排版压缩**：价格编辑从「模型名一行 + 输入/缓存/输出三个大框」改为
  每模型一个 `输入/缓存命中/输出` 单行（如 `1/0.02/2`），标签直接用模型 id，
  页签说明合并为一行，表单纵向长度约降到原来的三分之一。
- **「复制用量」动作移除**（dsh-go 版）：输入框菜单里的复制摘要入口及其
  `summaryText` 实现删掉，胶囊槽位不再占用。
- 62 Node tests：余额展示、状态条宽度预算、设置保存/重拉/恢复/格式校验、
  价格页解析、模型列表过滤。

## 1.1.0 — 2026-11-29

MiMo adaptation: three new capabilities plus official price sync.

- **Official API balance** — pay-as-you-go balance
  (`GET https://api.xiaomimimo.com/v1/platform/balance`, `api-key: sk-…`)
  shown as a「小米 MiMo 账户」card in the sidebar panel and in the dsh-go
  strip/panel, with cash / gift / credit split and a manual refresh. The host
  fetches it through the new same-origin route `GET /api/mimo-hud` because the
  endpoint sends no CORS headers.
- **Token Plan occupancy percentage** — used / total credits as a percentage
  bar with plan code and period end (`GET https://token-plan-<region>.xiaomimimo.com/v1/platform/token_plan`,
  `api-key: tp-…`), on the same card in the web panel and as a dedicated
  `progress` row in the dsh-go panel.
- **Official price sync + currency switch** — per-model Xiaomi list prices
  (flash / pro / pro-ultraspeed, cache write free) in both CNY and USD replace
  the old single DeepSeek rate; the settings card switches the display and
  pricing currency (default CNY). Unknown models fall back to an editable
  per-currency rate set. MiMo has no peak/off-peak tier, so official buckets
  are never halved.
- Keys come from plugin config (`mimoApiKey`, `mimoTokenPlanKey`,
  `mimoPlanRegion`) or the credential store (`MIMO_API_KEY`,
  `MIMO_TOKEN_PLAN_KEY`, …); a missing key reports `no-key` without sending a
  request. Asset results are cached five minutes; `?refresh=1` bypasses.
- 46 Node tests covering the asset parsers, HTTP classification, key
  resolution, official price lookup, currency settings and the route.

## 1.0.2 — 2026-11-01

Metadata fix: the package now points at the actual repository,
<https://github.com/beijiangwx/dsh-reasonix-token-hud>. No runtime changes.

## 1.0.1 — 2026-11-01

First public release, renamed from the internal `dsh-usage-hud` build.

- Right-sidebar tab「用量与费用」: session cost, context occupancy, token
  breakdown, cost composition, per-model peak/off-peak split and editable rates.
- Conversation-header cost pill; click opens the sidebar tab.
- Composer-dock balance chip next to「缓存命中」, fed by the first-party account
  controller (`ctx.remote.account.getBalance`) and refreshed on click / every
  five minutes.
- Host-side `usageMeter` session projection: per-sample provider/model and
  peak/off-peak attribution with token-meter-compatible replacement and retry
  semantics.
- 29 Node tests covering the fold, pricing, rendering and plugin registration.

## 0.1.0 — 2026-11-01

Internal build before the public rename: sidebar tab, header pill, cost estimate.
