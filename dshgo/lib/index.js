// dsh-reasonix-token-hud-mimo — native dsh-go HUD for the current session's token
// usage, context occupancy, estimated cost (official Xiaomi MiMo list prices,
// CNY or USD), pay-as-you-go API balance and Token Plan quota occupancy.
//
// Token Plan uses the official credits endpoint (docs 2026-11-03):
// `GET token-plan-<region>.xiaomimimo.com/v1/platform/token_plan` with the
// `tp-` key — no browser cookie involved. The dsh-go app draws the manifest
// surfaces; this file only folds the live session's event log and emits
// strip / panel data. It reuses the same replacement + retry semantics as
// dsh-token-meter's `tokenUsage` projection, but keeps per-sample timestamps
// and models so per-model pricing is exact instead of "price everything at
// one flat rate".
import {
	BALANCE_ENDPOINT,
	BALANCE_KEY_REFS,
	PLAN_KEY_REFS,
	fetchAsset,
	parseBalance,
	parseTokenPlan,
	planEndpoint,
	resolveMimoKey
} from './mimo.js'
import {
	MAX_PRICE_ROWS,
	MODELS_ENDPOINT,
	defaultSettings,
	fetchOfficialPrices,
	languageModels,
	loadSettings,
	saveSettings,
	settingsPath
} from './settings.js'

export const name = 'dsh-reasonix-token-hud-mimo'

const TICK_MS = 3000
const ASSET_TTL_MS = 5 * 60 * 1000

/**
 * Official Xiaomi MiMo pay-as-you-go list prices, per million tokens
 * (<https://mimo.mi.com/docs/zh-CN/pricing>, real-time inference). Cache write
 * is limited-time free; official prices carry no peak/off-peak tier.
 */
const MIMO_PRICES = {
	CNY: {
		'mimo-v2.6-flash': { input: 1, cacheRead: 0.02, cacheWrite: 0, output: 2 },
		'mimo-v2.6-pro': { input: 3, cacheRead: 0.025, cacheWrite: 0, output: 6 },
		'mimo-v2.6-pro-ultraspeed': { input: 30, cacheRead: 0.25, cacheWrite: 0, output: 60 }
	},
	USD: {
		'mimo-v2.6-flash': { input: 0.14, cacheRead: 0.0028, cacheWrite: 0, output: 0.28 },
		'mimo-v2.6-pro': { input: 0.435, cacheRead: 0.0036, cacheWrite: 0, output: 0.87 },
		'mimo-v2.6-pro-ultraspeed': { input: 4.35, cacheRead: 0.036, cacheWrite: 0, output: 8.7 }
	}
}

/** Fallback rates for models outside the official table (one set per currency). */
const DEFAULT_FALLBACK = {
	CNY: { input: 1, cacheRead: 0.02, cacheWrite: 0, output: 2 },
	USD: { input: 0.14, cacheRead: 0.0028, cacheWrite: 0, output: 0.28 }
}

/** Display currency of every money figure; `CNY` unless settings/config say otherwise. */
let displayCurrency = 'CNY'

/** Persisted settings (sk- key, currency, price overrides); see settings.js. */
let settings = defaultSettings()

/** Absolute path of the settings file; empty string keeps everything in memory. */
let settingsFile = ''

/**
 * Effective price table for a currency: built-in official list prices with
 * the user's saved overrides applied on top.
 * @param currency - `CNY` | `USD`.
 * @returns model id → rate bag.
 */
function priceTableFor(currency) {
	const base = MIMO_PRICES[currency] ?? MIMO_PRICES.CNY
	return { ...base, ...(settings.prices?.[currency] ?? {}) }
}

/**
 * List price for a model id, or null when it is not listed. Matches the
 * longest table key contained in the id so `…-pro-ultraspeed` never lands on
 * the plain pro price, and covers any model the user added in settings.
 * @param model - model id from the request header (e.g. `mi-plan/mimo-v2.6-flash`).
 * @returns rate bag or null.
 */
function officialPriceFor(model) {
	if (typeof model !== 'string' || model === '') return null
	const id = model.toLowerCase()
	const table = priceTableFor(displayCurrency)
	let best = null
	for (const key of Object.keys(table)) {
		const k = key.toLowerCase()
		if (id.includes(k) && (best === null || k.length > best.length)) best = k
	}
	if (best === null) return null
	const hit = Object.entries(table).find(([key]) => key.toLowerCase() === best)
	return hit === undefined ? null : hit[1]
}

/** Official price when the model is listed, else the currency's fallback set. */
function ratesFor(model) {
	return officialPriceFor(model) ?? DEFAULT_FALLBACK[displayCurrency] ?? DEFAULT_FALLBACK.CNY
}

function service(ctx, key) {
  try {
    return typeof ctx.get === 'function' ? ctx.get(key, false) : undefined
  } catch {
    return undefined
  }
}

const num = (value) => {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : 0
}

const totalOf = (b) => b.uncachedInput + b.cacheRead + b.cacheWrite + b.output

/** Beijing peak: weekdays 09:00–12:00 and 14:00–18:00; everything else is half price. */
function tierAt(time) {
  const t = typeof time === 'number' && Number.isFinite(time) ? time : Date.now()
  const d = new Date(t + 8 * 60 * 60 * 1000)
  const day = d.getUTCDay()
  if (day === 0 || day === 6) return 'off'
  const minutes = d.getUTCHours() * 60 + d.getUTCMinutes()
  const peak = (minutes >= 9 * 60 && minutes < 12 * 60) || (minutes >= 14 * 60 && minutes < 18 * 60)
  return peak ? 'peak' : 'off'
}

function streamUsage(stream) {
  if (!Array.isArray(stream)) return null
  for (let i = stream.length - 1; i >= 0; i -= 1) {
    const record = stream[i]
    if (record?.type === 'chunk' && record.chunk?.type === 'usage' && record.chunk.usage) return record.chunk.usage
  }
  return null
}

function usageOf(event) {
  if (event === null || typeof event !== 'object') return null
  const data = event.data ?? {}
  if (event.type === 'assistant/chunk') {
    const chunk = data.chunk
    if (!chunk || chunk.type !== 'usage' || !chunk.usage) return null
    return { turn: data.turn, step: data.step, time: event.time, usage: chunk.usage }
  }
  if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') return null
  const usage = data.usage ?? streamUsage(data.stream)
  if (!usage) return null
  return { turn: data.turn, step: data.step, time: event.time, usage }
}

const bucketsOf = (usage) => ({
  uncachedInput: num(usage.inputTokens ?? usage.uncachedInputTokens),
  cacheRead: num(usage.cacheReadTokens),
  cacheWrite: num(usage.cacheWriteTokens),
  output: num(usage.outputTokens)
})

function addTotals(totals, b, sign) {
  totals.uncachedInput = Math.max(0, totals.uncachedInput + sign * b.uncachedInput)
  totals.cacheRead = Math.max(0, totals.cacheRead + sign * b.cacheRead)
  totals.cacheWrite = Math.max(0, totals.cacheWrite + sign * b.cacheWrite)
  totals.output = Math.max(0, totals.output + sign * b.output)
  totals.requests = Math.max(0, totals.requests + sign)
}

const bucketKey = (rec) => `${rec.provider ?? ''}\u0000${rec.model ?? ''}\u0000${rec.tier}`

function addBucket(map, rec, sign) {
  const key = bucketKey(rec)
  const previous = map.get(key)
  const next = {
    provider: rec.provider ?? null,
    model: rec.model ?? null,
    tier: rec.tier,
    uncachedInput: Math.max(0, (previous?.uncachedInput ?? 0) + sign * rec.uncachedInput),
    cacheRead: Math.max(0, (previous?.cacheRead ?? 0) + sign * rec.cacheRead),
    cacheWrite: Math.max(0, (previous?.cacheWrite ?? 0) + sign * rec.cacheWrite),
    output: Math.max(0, (previous?.output ?? 0) + sign * rec.output)
  }
  if (totalOf(next) === 0) map.delete(key)
  else map.set(key, next)
}

function costOfBucket(b) {
  const rates = ratesFor(b.model)
  const input = b.uncachedInput * rates.input
  const cacheWrite = b.cacheWrite * (rates.cacheWrite ?? rates.input)
  const cacheRead = b.cacheRead * rates.cacheRead
  const output = b.output * rates.output
  return (input + cacheWrite + cacheRead + output) / 1e6
}

function savedOfBucket(b) {
  const rates = ratesFor(b.model)
  return Math.max(0, b.cacheRead * (rates.input - rates.cacheRead)) / 1e6
}

function emptyUsage() {
  return {
    tokens: 0,
    cost: 0,
    saved: 0,
    cacheHit: null,
    contextPct: null,
    contextWindow: null,
    lastPrompt: null,
    uncachedInput: 0,
    cacheRead: 0,
    cacheWrite: 0,
    output: 0,
    requests: 0,
    peakTokens: 0,
    offTokens: 0,
    currentModel: null,
    models: []
  }
}

/**
 * Fold the complete live session log into one usage summary.
 * @param {object | undefined} session - live Session object.
 * @returns usage summary.
 */
function foldSession(session) {
  const summary = emptyUsage()
  if (!session || typeof session.snapshotEvents !== 'function') return summary

  let events
  try {
    events = session.snapshotEvents()
  } catch {
    return summary
  }
  if (!Array.isArray(events)) return summary

  const totals = { uncachedInput: 0, cacheRead: 0, cacheWrite: 0, output: 0, requests: 0 }
  const buckets = new Map()
  let last = null
  let origin = null
  let contextWindow = null
  let lastPrompt = null

  for (const event of events) {
    try {
      if (event.type === 'request/header') {
        const config = event.data?.header?.config
        if (config && typeof config.model === 'string' && config.model !== '') {
          origin = { provider: config.provider ?? null, model: config.model }
        }
        continue
      }
      if (event.type === 'request/context') {
        const data = event.data ?? {}
        if (typeof data.contextWindow === 'number' && data.contextWindow > 0) contextWindow = data.contextWindow
        if (typeof data.model === 'string' && data.model !== '') {
          origin = { provider: data.provider ?? null, model: data.model }
        }
        continue
      }
      if (event.type === 'llm/retry-started') {
        if (last && last.turn === event.data?.turn && last.step === event.data?.step) last = null
        continue
      }
      const sample = usageOf(event)
      if (!sample) continue
      if (!Number.isInteger(sample.turn) || !Number.isInteger(sample.step)) continue
      const b = bucketsOf(sample.usage)
      if (totalOf(b) === 0) continue
      const rec = {
        turn: sample.turn,
        step: sample.step,
        time: typeof sample.time === 'number' ? sample.time : null,
        provider: origin?.provider ?? null,
        model: origin?.model ?? null,
        tier: tierAt(typeof sample.time === 'number' ? sample.time : Date.now()),
        ...b
      }
      if (last && last.turn === rec.turn && last.step === rec.step) {
        addTotals(totals, last, -1)
        addBucket(buckets, last, -1)
      }
      addTotals(totals, rec, 1)
      addBucket(buckets, rec, 1)
      last = rec
      lastPrompt = b.uncachedInput + b.cacheRead + b.cacheWrite
    } catch {
      // A malformed event must never break the HUD.
    }
  }

  summary.uncachedInput = totals.uncachedInput
  summary.cacheRead = totals.cacheRead
  summary.cacheWrite = totals.cacheWrite
  summary.output = totals.output
  summary.requests = totals.requests
  summary.tokens = totalOf(totals)
  summary.contextWindow = contextWindow
  summary.lastPrompt = lastPrompt
  summary.contextPct =
    lastPrompt !== null && contextWindow !== null ? Math.min(100, (lastPrompt / contextWindow) * 100) : null

  const inputBase = totals.uncachedInput + totals.cacheRead + totals.cacheWrite
  summary.cacheHit = inputBase > 0 ? (totals.cacheRead / inputBase) * 100 : null

  const models = new Map()
  for (const bucket of buckets.values()) {
    summary.cost += costOfBucket(bucket)
    summary.saved += savedOfBucket(bucket)
    if (bucket.tier === 'off') summary.offTokens += totalOf(bucket)
    else summary.peakTokens += totalOf(bucket)
    const name = bucket.model ?? '未知模型'
    const model = models.get(name) ?? { name, tokens: 0, cost: 0 }
    model.tokens += totalOf(bucket)
    model.cost += costOfBucket(bucket)
    models.set(name, model)
  }
  summary.models = [...models.values()].sort((a, b) => b.cost - a.cost)
  // The newest request header wins: it names the model being called right now,
  // even before its first billed sample lands.
  summary.currentModel = origin?.model ?? last?.model ?? null
  return summary
}

// ── formatting ───────────────────────────────────────────────────────────────
/** Symbol of the active display currency (`CNY` unless config says otherwise). */
const currencySymbol = () => (displayCurrency === 'USD' ? '$' : '¥')

function fmtMoney(value) {
  const n = Number(value) || 0
  const symbol = currencySymbol()
  if (n === 0) return symbol + '0.00'
  if (n < 0.01) return symbol + n.toFixed(4)
  if (n < 1) return symbol + n.toFixed(3)
  return symbol + n.toFixed(2)
}

function fmtTokens(value) {
  const n = Number(value) || 0
  if (n >= 1e9) return (n / 1e9).toFixed(n >= 1e10 ? 0 : 1).replace(/\.0$/, '') + 'G'
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M'
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e5 ? 0 : 1).replace(/\.0$/, '') + 'K'
  return String(Math.round(n))
}

function fmtExact(value) {
  return Math.round(Number(value) || 0).toLocaleString('en-US')
}

function fmtPct(value) {
  if (value === null || value === undefined) return '—'
  const n = Number(value) || 0
  return (n >= 10 ? n.toFixed(0) : n.toFixed(1)) + '%'
}

function fmtBalance(amount, currency) {
  const symbol = currency === 'USD' ? '$' : currency === 'CNY' || !currency ? '¥' : currency + ' '
  const n = Math.abs(Number(amount) || 0)
  const text = n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return (Number(amount) < 0 ? '-' : '') + symbol + text
}

function fmtBalanceShort(amount, currency) {
  const symbol = currency === 'USD' ? '$' : '¥'
  const n = Math.abs(Number(amount) || 0)
  if (n >= 10) return symbol + n.toFixed(0)
  if (n >= 1) return symbol + n.toFixed(1)
  return symbol + n.toFixed(2)
}

// ── official MiMo asset: balance + Token Plan quota ─────────────────────────
/**
 * The sk- key is resolved on the phone host: saved settings first, then
 * plugin config (`mimoApiKey`), then the credential store (`MIMO_API_KEY`, …).
 * The tp- key follows the same ladder (`mimoTokenPlanKey` / `MIMO_TOKEN_PLAN_KEY`)
 * against the region endpoint (`planRegion`: cn / sgp / ams). Results are
 * cached for five minutes; a missing key is a permanent `no-key` that never
 * triggers a request.
 */
const mimoState = {
  at: 0,
  balance: null, // { amount, cash, gift, credit, currency, available }
  plan: null, // { planCode, total, used, remaining, percent, startAt, endAt, autoRenew }
  errors: { balance: undefined, plan: undefined }
}
let mimoInflight = null

/** Row config captured at apply() so refreshes do not need the ctx argument. */
let mimoConfig = {}

/** Resolve both keys in parallel against the same ladder as `fetchAsset`. */
async function resolveAssetKeys(credentials) {
  const [balanceKey, planKey] = await Promise.all([
    resolveMimoKey(credentials, settings.mimoApiKey || mimoConfig.mimoApiKey, BALANCE_KEY_REFS),
    resolveMimoKey(credentials, settings.mimoTokenPlanKey || mimoConfig.mimoTokenPlanKey, PLAN_KEY_REFS)
  ])
  return { balanceKey, planKey }
}

/** Fetch + parse one asset; returns `{ value }` or `{ error }`. */
async function loadOneAsset(key, endpoint, parse) {
  if (key === undefined) return { error: 'no-key' }
  const outcome = await fetchAsset(endpoint, key)
  if (outcome.error !== undefined) return { error: outcome.error }
  const value = parse(outcome.data)
  return value === null ? { error: 'parse' } : { value }
}

async function loadMimoAssets() {
  const credentials = (() => {
    try {
      return service(rootCtx, 'credentials')
    } catch {
      return undefined
    }
  })()

  const { balanceKey, planKey } = await resolveAssetKeys(credentials)
  const region = settings.planRegion || mimoConfig.planRegion || 'cn'
  const [balanceOutcome, planOutcome] = await Promise.all([
    loadOneAsset(balanceKey, BALANCE_ENDPOINT, parseBalance),
    loadOneAsset(planKey, planEndpoint(region), parseTokenPlan)
  ])

  mimoState.balance = balanceOutcome.value ?? null
  mimoState.plan = planOutcome.value ?? null
  mimoState.errors = { balance: balanceOutcome.error, plan: planOutcome.error }
  mimoState.at = Date.now()
}

/** Root context captured at apply(); only used to look up the credential store. */
let rootCtx = null

/**
 * Drop every module-level asset/config snapshot. Test-only: the Node suite
 * boots the plugin several times against different keys and currencies, and
 * the five-minute asset cache would otherwise leak between cases.
 */
export function resetForTests() {
  mimoState.at = 0
  mimoState.balance = null
  mimoState.plan = null
  mimoState.errors = { balance: undefined, plan: undefined }
  mimoInflight = null
  mimoConfig = {}
  rootCtx = null
  displayCurrency = 'CNY'
  settings = defaultSettings()
  settingsFile = ''
  priceRows = []
  priceDraft = null
  settingsStatus = ''
  usageCache = { sessionId: null, at: 0, value: null }
}

function refreshMimo() {
  if (Date.now() - mimoState.at < ASSET_TTL_MS) return Promise.resolve()
  if (mimoInflight) return mimoInflight
  mimoInflight = loadMimoAssets()
    .catch(() => {
      mimoState.at = Date.now()
    })
    .finally(() => {
      mimoInflight = null
    })
  return mimoInflight
}

// ── session lookup + short cache ─────────────────────────────────────────────
let usageCache = { sessionId: null, at: 0, value: null }

function computeUsage(ctx, sessionId) {
  if (!sessionId) return emptyUsage()
  const now = Date.now()
  if (usageCache.sessionId === sessionId && now - usageCache.at < 1000) return usageCache.value
  const sessions = service(ctx, 'sessions')
  const session = sessions && typeof sessions.get === 'function' ? sessions.get(sessionId) : undefined
  const value = foldSession(session)
  usageCache = { sessionId, at: now, value }
  return value
}

// ── dsh-go surfaces ──────────────────────────────────────────────────────────
/** Strip-width budget: the App sizes the pill from the text, so keep it short. */
const STRIP_MAX_CHARS = 24

/** Compact money for the strip: `¥3` / `¥0.5` / `¥12.34` (trailing zeros trimmed). */
function fmtCostCompact(value) {
  const n = Number(value) || 0
  const symbol = currencySymbol()
  if (n === 0) return symbol + '0'
  if (n < 0.01) return symbol + n.toFixed(3)
  const text = n.toFixed(2).replace(/\.?0+$/, '')
  return symbol + text
}

/**
 * Short model tag for the strip head: `mi-plan/mimo-v2.6-flash` → `flash`.
 * Over-long ids collapse to the last segment so the head never eats the budget.
 * @param {string | null} model - model id from the live session.
 * @returns short lowercase tag, or null when unknown.
 */
export function shortModelName(model) {
  if (typeof model !== 'string' || model === '') return null
  const id = model.split('/').pop().toLowerCase()
  const short = id.replace(/^mimo-v\d+\.\d+-/, '')
  if (short.length <= 10) return short
  const tail = short.split('-').pop()
  return tail.length > 0 ? tail.slice(0, 10) : short.slice(0, 10)
}

/**
 * True when the live session runs a MiMo model — only then do the official
 * price table, the model tag and the estimate on the strip mean anything.
 * @param {string | null} model - model id from the live session.
 * @returns whether the id belongs to the MiMo family.
 */
export function isMimoModel(model) {
  return typeof model === 'string' && model.toLowerCase().includes('mimo')
}

/**
 * MiMo Token Plan off-peak: Beijing 00:00–08:00 == UTC 16:00–24:00, credits
 * burn at 0.8x. Derived from UTC so the phone's timezone cannot drift it.
 * @param {Date} now - clock to read (injectable for tests).
 * @returns {{ on: boolean, text: string }} live state + panel copy.
 */
export function offPeakInfo(now = new Date()) {
  const h = now.getUTCHours()
  const m = now.getUTCMinutes()
  if (h >= 16) return { on: true, text: '0.8x 生效中 · 08:00 结束' }
  const mins = (16 - h) * 60 - m
  const hh = Math.floor(mins / 60)
  const mm = mins % 60
  const left = hh > 0 ? (mm > 0 ? `${hh}小时${mm}分` : `${hh}小时`) : `${mm}分`
  return { on: false, text: `00:00 开始 · 还有 ${left}` }
}

/**
 * One strip line. MiMo sessions get [🌙]model ·估cost · 套餐pct% · 余balance ·
 * tokens; any other model drops the tag and the estimate (the fallback price
 * would be a guess) and keeps only 套餐 · 余 — the caller tints that blue.
 * Segments are appended in priority order and stop at the width budget, so
 * the sacrificial tail (tokens first) disappears before identity or money does.
 * @param usage - live session summary.
 * @param {Date} now - clock for the off-peak marker (injectable for tests).
 * @returns strip text, at most STRIP_MAX_CHARS code units.
 */
export function stripText(usage, now = new Date()) {
  if (!usage || usage.tokens === 0) return '暂无用量'
  const moon = offPeakInfo(now).on ? '🌙' : ''
  const mimo = isMimoModel(usage.currentModel)
  const segs = []
  if (mimo) {
    const model = shortModelName(usage.currentModel)
    if (model) segs.push(model)
    segs.push(`估${fmtCostCompact(usage.cost)}`)
  }
  const plan = mimoState.plan
  if (plan !== null) segs.push(`套餐${Math.round(plan.percent)}%`)
  const balance = mimoState.balance
  if (balance !== null) segs.push(`余额${fmtBalanceShort(balance.amount, balance.currency)}`)
  // The session's own token count is the honest fallback when nothing else fits.
  if (mimo || segs.length === 0) segs.push(fmtTokens(usage.tokens))
  if (moon) segs[0] = moon + segs[0] // glue, never `🌙·`
  let text = ''
  for (const seg of segs) {
    const next = text === '' ? seg : `${text}·${seg}`
    if (next.length > STRIP_MAX_CHARS) break
    text = next
  }
  return (text === '' ? segs[0] : text).slice(0, STRIP_MAX_CHARS)
}

/** Human label for one asset failure class; null when there is nothing to say. */
function assetErrorText(value) {
  if (value === 'auth') return 'Key 无效'
  if (value === 'unreachable') return '网络不可达'
  if (value === 'parse') return '响应异常'
  if (value === 'http') return '上游错误'
  return null
}

/** Strip/panel tint from the two live assets: worst class wins. */
function assetTone() {
  let tone = null
  const balance = mimoState.balance
  if (balance !== null) {
    if (balance.available === false || balance.amount < 1) tone = 'bad'
    else if (balance.amount < 5) tone = 'warn'
  }
  const plan = mimoState.plan
  if (plan !== null) {
    if (plan.percent >= 90) tone = 'bad'
    else if (plan.percent >= 75 && tone !== 'bad') tone = 'warn'
  }
  return tone
}

/**
 * Strip tint: a non-MiMo session reads blue (info) — its estimate is off the
 * table; otherwise the worst asset class wins, healthy assets glow green,
 * and a missing-key start stays flat instead of lying.
 * @param usage - live session summary (may be empty).
 * @returns tone for the pill, or null to keep the default color.
 */
function stripTone(usage) {
  if (usage && usage.tokens > 0 && !isMimoModel(usage.currentModel)) return 'info'
  const worst = assetTone()
  if (worst !== null) return worst
  return mimoState.balance !== null || mimoState.plan !== null ? 'good' : null
}

/** Right-side caption of the plan progress: used / total, or a dash. */
function planProgressCaption() {
  const plan = mimoState.plan
  if (plan === null) return '—'
  return `${fmtTokens(plan.used)} / ${fmtTokens(plan.total)}`
}

/** One merged plan row: occupancy · remaining · period end (or the hint). */
function planAssetRows() {
  const plan = mimoState.plan
  if (plan !== null) {
    const end = plan.endAt ? ` · ${String(plan.endAt).slice(5, 10)}` : ''
    return [['套餐', `${plan.percent.toFixed(1)}% · 剩 ${fmtTokens(plan.remaining)}${end}`]]
  }
  const error = mimoState.errors.plan
  if (error === 'no-key') return [['套餐', '未配置 tp- Key']]
  const text = assetErrorText(error)
  return text === null ? [] : [['套餐', text]]
}

/** Caption under the balance metric: cash/gift split, or the failure hint. */
function balanceCaption() {
  const balance = mimoState.balance
  if (balance !== null) {
    const parts = []
    if (balance.cash !== null) parts.push(`现金 ${fmtBalance(balance.cash, balance.currency)}`)
    if (balance.gift !== null) parts.push(`赠送 ${fmtBalance(balance.gift, balance.currency)}`)
    return parts.join(' · ')
  }
  if (mimoState.errors.balance === 'no-key') return '未配置 sk- Key'
  return assetErrorText(mimoState.errors.balance) ?? ''
}

function panelData(usage, now = new Date()) {
  const pct = usage.contextPct
  const balance = mimoState.balance
  const plan = mimoState.plan
  const assetRows = planAssetRows()
  return {
    cost: fmtMoney(usage.cost),
    costCaption: `${displayCurrency} · 以官方账单为准`,
    tokens: fmtTokens(usage.tokens),
    cacheHit: fmtPct(usage.cacheHit),
    balance: balance !== null ? fmtBalance(balance.amount, balance.currency) : '—',
    balanceCaption: balanceCaption(),
    planPct: plan !== null ? Math.round(plan.percent) : 0,
    planCaption: planProgressCaption(),
    planTone: plan === null ? 'info' : plan.percent >= 85 ? 'bad' : plan.percent >= 60 ? 'warn' : 'good',
    contextPct: pct === null ? 0 : Math.round(pct),
    contextText:
      usage.lastPrompt !== null && usage.contextWindow !== null
        ? `${fmtTokens(usage.lastPrompt)} / ${fmtTokens(usage.contextWindow)}`
        : '等待请求',
    contextTone: pct === null ? 'info' : pct >= 85 ? 'bad' : pct >= 60 ? 'warn' : 'good',
    breakdown: [
      ['未缓存输入', fmtExact(usage.uncachedInput)],
      ['缓存读取', fmtExact(usage.cacheRead)],
      ['缓存写入', fmtExact(usage.cacheWrite)],
      ['输出', fmtExact(usage.output)]
    ],
    assets: [...assetRows, ['夜间闲时', offPeakInfo(now).text]],
    modelRows:
      usage.models.length === 0
        ? [['暂无模型', '—', '—']]
        : usage.models.slice(0, 8).map((model) => [model.name, fmtTokens(model.tokens), fmtMoney(model.cost)]),
    tiers: [
      ['计费请求', `${usage.requests} 次`],
      ['缓存节省', fmtMoney(usage.saved)]
    ]
  }
}

const VIEW = {
  type: 'stack',
  title: '用量与费用',
  children: [
    {
      type: 'row',
      children: [
        { type: 'metric', label: '本会话估算', value: { $: 'data.cost' }, caption: { $: 'data.costCaption' } },
        { type: 'metric', label: 'API 余额', value: { $: 'data.balance' }, caption: { $: 'data.balanceCaption' } }
      ]
    },
    {
      type: 'row',
      children: [
        { type: 'metric', label: '总 tokens', value: { $: 'data.tokens' } },
        { type: 'metric', label: '缓存命中', value: { $: 'data.cacheHit' } }
      ]
    },
    { type: 'keyValue', items: { $: 'data.assets' } },
    {
      type: 'progress',
      label: '上下文占用',
      value: { $: 'data.contextPct' },
      max: 100,
      caption: { $: 'data.contextText' },
      tone: { $: 'data.contextTone' }
    },
    {
      type: 'progress',
      label: '套餐占用',
      value: { $: 'data.planPct' },
      max: 100,
      caption: { $: 'data.planCaption' },
      tone: { $: 'data.planTone' }
    },
    { type: 'keyValue', items: { $: 'data.breakdown' } },
    {
      type: 'table',
      columns: ['模型', 'tokens', '费用'],
      rows: { $: 'data.modelRows' }
    },
    { type: 'keyValue', items: { $: 'data.tiers' } },
    {
      type: 'callout',
      text: '估算值，以官方账单为准；mimo-v2.6 系列按小米官方牌价计价。',
      tone: 'info'
    },
    {
      type: 'actions',
      items: [{ label: '设置 Key 与价格', action: 'openSettings', icon: 'settings' }]
    }
  ]
}

// ── settings panel (v2 form: sk- key, currency, per-model prices) ────────────
/** Row models shown in the price editor; initialized from settings at apply(). */
let priceRows = []

/** Fetched-but-unsaved official prices; overlays the saved table until save. */
let priceDraft = null

/** Status line under the settings form. */
let settingsStatus = ''

/** Rate shown for one model/currency: draft → saved override → built-in → fallback. */
function rowRate(model, cur) {
	const draft = priceDraft?.[cur]?.[model]
	if (draft) return draft
	return priceTableFor(cur)[model] ?? DEFAULT_FALLBACK[cur]
}

/** Render one rate triple as the compact editor format `in/cache/out`. */
function formatRateTriple(rate) {
	const trim = (n) => String(Number(n))
	return `${trim(rate.input)}/${trim(rate.cacheRead)}/${trim(rate.output)}`
}

/**
 * Parse the compact editor format. Returns the rate object, `undefined` when
 * the field is absent from a stale view (keep the displayed rate) or `null`
 * when the text does not hold three non-negative numbers.
 */
function parseRateTriple(raw) {
	if (raw === null || raw === undefined) return undefined
	const text = String(raw).trim()
	if (text === '') return undefined
	const parts = text.split(/[/／,，、\s]+/).filter(Boolean)
	if (parts.length !== 3) return null
	const nums = parts.map(Number)
	if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null
	return { input: nums[0], cacheRead: nums[1], output: nums[2] }
}

/** Full data payload for the settings panel (also used as save/fetch patch). */
function settingsData() {
	const data = {
		form: { apiKey: '', tpKey: '', region: settings.planRegion ?? 'cn', currency: displayCurrency },
		keyHint: settings.mimoApiKey ? '已配置，留空不修改' : '未配置 sk- Key',
		tpHint: settings.mimoTokenPlanKey ? '已配置，留空不修改' : '未配置 tp- Key（控制台 plan-manage 页获取）',
		status: settingsStatus
	}
	// One block per real model only — no placeholder rows.
	for (let i = 0; i < priceRows.length; i += 1) {
		const model = priceRows[i]
		data[`row${i}`] = {
			name: model,
			cny: formatRateTriple(rowRate(model, 'CNY')),
			usd: formatRateTriple(rowRate(model, 'USD'))
		}
	}
	return data
}

/**
 * One currency tab: one compact input per model (`in/cache/out`) instead of
 * three stacked fields — the label carries the model id, so no extra name row.
 */
function priceTab(pfx) {
	const children = []
	for (let i = 0; i < priceRows.length; i += 1) {
		children.push({
			type: 'textField',
			label: priceRows[i],
			bind: `data.row${i}.${pfx}`,
			placeholder: '输入/缓存命中/输出，如 1/0.02/2',
			maxLength: 64
		})
	}
	return children
}

/** Built per request: the row count follows the current model list. */
function settingsView() {
	return {
		v: 2,
		type: 'stack',
		title: '设置',
		children: [
			{
				type: 'form',
				submit: 'save',
				submitLabel: '保存',
				children: [
					{
						type: 'textField',
						label: 'API Key（sk-）',
						bind: 'data.form.apiKey',
						placeholder: { $: 'data.keyHint' },
						maxLength: 200
					},
					{
						type: 'textField',
						label: 'Token Plan Key（tp-）',
						bind: 'data.form.tpKey',
						placeholder: { $: 'data.tpHint' },
						maxLength: 200
					},
					{
						type: 'row',
						children: [
							{
								type: 'segmented',
								label: '显示货币',
								bind: 'data.form.currency',
								options: [
									{ label: '人民币 CNY', value: 'CNY' },
									{ label: '美元 USD', value: 'USD' }
								]
							},
							{
								type: 'segmented',
								label: '套餐区域',
								bind: 'data.form.region',
								options: [
									{ label: '中国 cn', value: 'cn' },
									{ label: '新加坡 sgp', value: 'sgp' },
									{ label: '欧洲 ams', value: 'ams' }
								]
							}
						]
					},
					{
						type: 'text',
						text: '单价格式 输入/缓存命中/输出（每百万 tokens，缓存写入限时免费）',
						tone: 'muted'
					},
					{
						type: 'tabs',
						items: [
							{ label: '人民币价格', children: priceTab('cny') },
							{ label: '美元价格', children: priceTab('usd') }
						]
					}
				]
			},
			{
				type: 'actions',
				items: [
					{ label: '拉取价格', action: 'fetchPrices', icon: 'refresh' },
					{ label: '恢复默认', action: 'resetPrices' }
				]
			},
			{ type: 'text', text: { $: 'data.status' }, tone: 'muted' }
		]
	}
}

/** Shown when the App cannot render v2 forms: fall back to file instructions. */
const SETTINGS_FALLBACK_VIEW = {
	type: 'stack',
	title: '设置',
	children: [
		{ type: 'text', text: '当前 App 版本不支持设置表单，请升级 App，或直接编辑配置文件：' },
		{
			type: 'keyValue',
			items: [
				['配置文件', settingsFile || '（仅内存）'],
				['API Key', 'mimoApiKey'],
				['货币', displayCurrency],
				['模型单价', 'prices.CNY / prices.USD']
			]
		}
	]
}

const formSupported = (caps) =>
	!caps || typeof caps !== 'object' || !Array.isArray(caps.components) || caps.components.includes('form')

/** Save the form: validate, persist, switch currency, refresh the balance. */
function saveSettingsAction(event) {
	const values = event?.value?.values ?? {}
	const read = (path) => values[path]
	const apiKey = typeof read('data.form.apiKey') === 'string' ? read('data.form.apiKey').trim() : ''
	if (apiKey !== '' && !apiKey.startsWith('sk-')) return { toast: 'Key 需以 sk- 开头' }
	const tpKey = typeof read('data.form.tpKey') === 'string' ? read('data.form.tpKey').trim() : ''
	if (tpKey !== '' && !tpKey.startsWith('tp-')) return { toast: 'Token Plan Key 需以 tp- 开头' }
	const currency = read('data.form.currency') === 'USD' ? 'USD' : 'CNY'
	const regionRaw = read('data.form.region')
	const planRegion = ['cn', 'sgp', 'ams'].includes(regionRaw) ? regionRaw : settings.planRegion ?? 'cn'
	const prices = { CNY: { ...settings.prices.CNY }, USD: { ...settings.prices.USD } }
	const models = []
	for (let i = 0; i < MAX_PRICE_ROWS; i += 1) {
		const model = priceRows[i]
		if (model === undefined) continue
		models.push(model)
		for (const [cur, pfx] of [['CNY', 'cny'], ['USD', 'usd']]) {
			const rate = parseRateTriple(read(`data.row${i}.${pfx}`))
			if (rate === null) return { toast: '单价格式：输入/缓存命中/输出，如 1/0.02/2' }
			// Field not in the form (row added after the view was built): persist
			// the currently displayed rate — draft → saved override → built-in.
			const kept = rate ?? rowRate(model, cur)
			prices[cur][model] = { input: kept.input, cacheRead: kept.cacheRead, cacheWrite: 0, output: kept.output }
		}
	}
	const next = {
		...settings,
		mimoApiKey: apiKey || settings.mimoApiKey,
		mimoTokenPlanKey: tpKey || settings.mimoTokenPlanKey,
		planRegion,
		currency,
		models,
		prices
	}
	saveSettings(next, settingsFile)
	settings = next
	displayCurrency = currency
	priceDraft = null
	settingsStatus = `已保存 · ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`
	mimoState.at = 0 // re-fetch the assets when the keys/region may have changed
	void refreshMimo()
	const patch = settingsData()
	// Row count may have changed (models fetched since the view was built).
	return { patch, refresh: true, toast: '已保存' }
}

/** Fetch official prices + the model list (deferred; result may only patch/toast). */
function fetchPricesAction() {
	return {
		pending: { label: '正在拉取官方价格', timeoutMs: 30000 },
		result: async (signal) => {
			const [page, ids] = await Promise.all([fetchOfficialPrices(), fetchModelIds()])
			if (signal?.aborted) return { toast: '已取消' }
			if (page.error !== undefined) {
				const why = assetErrorText(page.error) ?? '未知错误'
				settingsStatus = `价格页拉取失败：${why}`
				return { patch: { status: settingsStatus }, toast: `拉取失败：${why}` }
			}
			const found = [...new Set([...Object.keys(page.prices.CNY), ...Object.keys(page.prices.USD)])]
			const merged = [...priceRows]
			for (const model of [...found, ...(ids ?? [])]) {
				if (!merged.includes(model) && merged.length < MAX_PRICE_ROWS) merged.push(model)
			}
			priceRows = merged
			priceDraft = page.prices
			settingsStatus =
				ids === null
					? `已拉取官方价（${found.length} 个模型）· 未配置 Key 未拉模型列表 · 点保存生效`
					: `已拉取官方价与模型列表（${merged.length} 个模型）· 点保存生效`
			const patch = settingsData()
			delete patch.form // never clobber in-progress key/currency edits
			return { patch, toast: '已拉取官方价格' }
		}
	}
}

/** Drop all overrides and row customizations back to the built-in table. */
function resetPricesAction() {
	priceDraft = null
	priceRows = Object.keys(MIMO_PRICES.CNY)
	const next = { ...settings, models: [...priceRows], prices: { CNY: {}, USD: {} } }
	saveSettings(next, settingsFile)
	settings = next
	settingsStatus = '已恢复官方默认价'
	const patch = settingsData()
	delete patch.form
	return { patch, refresh: true, toast: '已恢复默认价' }
}

/** `/v1/models` ids filtered to language models; null when no key / upstream error. */
async function fetchModelIds() {
	try {
		const credentials = service(rootCtx, 'credentials')
		const key = await resolveMimoKey(credentials, settings.mimoApiKey || mimoConfig.mimoApiKey, BALANCE_KEY_REFS)
		if (key === undefined) return null
		const outcome = await fetchAsset(MODELS_ENDPOINT, key)
		if (outcome.error !== undefined) return null
		const list = Array.isArray(outcome.data?.data) ? outcome.data.data.map((entry) => entry?.id) : []
		return languageModels(list)
	} catch {
		return null
	}
}

export function apply(ctx, config) {
  rootCtx = ctx
  mimoConfig = config !== null && typeof config === 'object' ? config : {}
  settingsFile = typeof mimoConfig.settingsPath === 'string' ? mimoConfig.settingsPath : settingsPath()
  settings = loadSettings(settingsFile)
  displayCurrency = settings.currency ?? (mimoConfig.currency === 'USD' ? 'USD' : 'CNY')
  priceRows = settings.models.length > 0 ? settings.models.slice(0, MAX_PRICE_ROWS) : Object.keys(MIMO_PRICES.CNY)
  priceDraft = null
  settingsStatus = `官方牌价 · ${priceRows.length} 个模型`
  ctx.inject(['dshGo'], (ctx) => {
    ctx.dshGo.strip('strip', (scope, emit, caps) => {
      let stopped = false
      const render = () => {
        if (stopped) return
        const usage = computeUsage(ctx, scope.sessionId)
        const effect = { text: stripText(usage), icon: 'coin' }
        // Healthy assets glow green; a low balance or an almost-exhausted
        // Token Plan tint it yellow/red — the worse class wins.
        const tone = stripTone(usage)
        if (tone !== null) effect.tone = tone
        emit(effect)
      }
      const tick = () => {
        render()
        void refreshMimo().then(render)
      }
      tick()
      const timer = setInterval(tick, TICK_MS)
      return () => {
        stopped = true
        clearInterval(timer)
      }
    })

    ctx.dshGo.panel('hud', {
      view: () => VIEW,
      actions: {
        openSettings: () => ({ open: 'panel:settings' })
      },
      data: (scope, emit, caps) => {
        let stopped = false
        const push = () => {
          if (stopped) return
          emit(panelData(computeUsage(ctx, scope.sessionId)))
        }
        const tick = () => {
          push()
          void refreshMimo().then(push)
        }
        tick()
        const timer = setInterval(tick, TICK_MS)
        return () => {
          stopped = true
          clearInterval(timer)
        }
      }
    })

    ctx.dshGo.panel('settings', {
      view: (_scope, caps) => (formSupported(caps) ? settingsView() : SETTINGS_FALLBACK_VIEW),
      data: (_scope, emit) => {
        emit(settingsData())
        return () => {}
      },
      actions: {
        save: (_scope, event) => saveSettingsAction(event),
        fetchPrices: () => fetchPricesAction(),
        resetPrices: () => resetPricesAction()
      }
    })
  })
}
