/**
 * dsh-reasonix-token-hud-mimo — persisted settings + official price prefetch.
 *
 * The dsh-go settings panel edits values the Cordis config file cannot reach
 * at runtime. Everything lives in one JSON document under `$DSH_HOME`:
 *
 *   ~/.dsh/reasonix-hud.json   (mode 0600)
 *   {
 *     "mimoApiKey": "sk-…",     // pay-as-you-go key → API balance + /v1/models
 *     "mimoTokenPlanKey": "tp-…",  // Token Plan key → quota occupancy percent
 *     "planRegion": "cn",       // Token Plan cluster: cn | sgp | ams
 *     "currency": "CNY",        // display currency of every money figure
 *     "models": ["mimo-v2.6-flash", …],   // rows shown in the price editor
 *     "prices": {               // per-million-token overrides, per currency
 *       "CNY": { "mimo-v2.6-flash": { "input": 1, "cacheRead": 0.02, "output": 2 } },
 *       "USD": { … }
 *     }
 *   }
 *
 * Token Plan occupancy uses the official credits endpoint (docs updated
 * 2026-11-03): `GET token-plan-<region>.xiaomimimo.com/v1/platform/token_plan`
 * with the `tp-` key — no browser cookie needed. Precedence everywhere: this
 * file → plugin config → credential store.
 *
 * `parsePricePage` reads the official pricing docs page (no auth needed) so the
 * "拉取官方价格" action can prefill real list prices for both currencies;
 * `fetchAsset` from mimo.js pulls `/v1/models` with the saved sk- key.
 *
 * Every parser is pure; the fetch wrapper takes `fetchImpl` for tests.
 */
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Settings file name under `$DSH_HOME`. */
export const SETTINGS_FILENAME = "reasonix-hud.json";

/** Official pricing docs page (HTML tables; no auth needed). */
export const PRICE_PAGE_URL = "https://mimo.mi.com/docs/zh-CN/price/pay-as-you-go";

/** Model list endpoint; auth: `api-key: sk-…`. Docs: /api/model/list-models-get. */
export const MODELS_ENDPOINT = "https://api.xiaomimimo.com/v1/models";

/** Maximum price rows the settings form can render (32-input budget with chrome). */
export const MAX_PRICE_ROWS = 4;

/**
 * Absolute path of the settings file.
 * @param env - environment (tests inject a fake `DSH_HOME`).
 * @returns file path.
 */
export function settingsPath(env = process.env) {
	const home = typeof env.DSH_HOME === "string" && env.DSH_HOME !== "" ? env.DSH_HOME : join(env.HOME ?? "/root", ".dsh");
	return join(home, SETTINGS_FILENAME);
}

/**
 * Defaults; `currency` stays `null` so plugin config can still win when the
 * file has never been written.
 * @returns a fresh settings object.
 */
export function defaultSettings() {
	return { mimoApiKey: "", mimoTokenPlanKey: "", planRegion: "cn", currency: null, models: [], prices: { CNY: {}, USD: {} } };
}

/** Token Plan cluster regions accepted by the settings form. */
export const PLAN_REGIONS = ["cn", "sgp", "ams"];

const isPlain = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

const cleanRate = (rate) => {
	if (!isPlain(rate)) return null;
	const pick = (key) => {
		const n = Number(rate[key]);
		return Number.isFinite(n) && n >= 0 ? n : null;
	};
	const input = pick("input");
	const cacheRead = pick("cacheRead");
	const output = pick("output");
	if (input === null || cacheRead === null || output === null) return null;
	return { input, cacheRead, cacheWrite: 0, output };
};

/**
 * Read and sanitize the settings file; a missing or broken file yields defaults.
 * @param path - file path; empty string disables persistence (in-memory only).
 * @returns settings object.
 */
export function loadSettings(path) {
	const base = defaultSettings();
	if (typeof path !== "string" || path === "") return base;
	let parsed;
	try {
		parsed = JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return base;
	}
	if (!isPlain(parsed)) return base;
	if (typeof parsed.mimoApiKey === "string") base.mimoApiKey = parsed.mimoApiKey.trim();
	if (typeof parsed.mimoTokenPlanKey === "string") base.mimoTokenPlanKey = parsed.mimoTokenPlanKey.trim();
	if (PLAN_REGIONS.includes(parsed.planRegion)) base.planRegion = parsed.planRegion;
	if (parsed.currency === "CNY" || parsed.currency === "USD") base.currency = parsed.currency;
	if (Array.isArray(parsed.models)) {
		base.models = parsed.models.filter((m) => typeof m === "string" && m.trim() !== "").map((m) => m.trim().toLowerCase());
	}
	if (isPlain(parsed.prices)) {
		for (const cur of ["CNY", "USD"]) {
			const table = parsed.prices[cur];
			if (!isPlain(table)) continue;
			for (const [model, rate] of Object.entries(table)) {
				const clean = cleanRate(rate);
				if (typeof model === "string" && model !== "" && clean !== null) base.prices[cur][model] = clean;
			}
		}
	}
	return base;
}

/**
 * Persist settings (best effort; never throws into the UI path).
 * @param settings - full settings object.
 * @param path - file path; empty string skips the write.
 */
export function saveSettings(settings, path) {
	if (typeof path !== "string" || path === "") return;
	try {
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, JSON.stringify(settings, null, "\t") + "\n", { mode: 0o600 });
		chmodSync(path, 0o600);
	} catch {
		// Read-only or full disk: the in-memory copy still applies for this run.
	}
}

const MODEL_CODE_RE = /<code class="mdx-code-inline">([^<]+)<\/code>/g;
const CELL_RE = />([¥$])([0-9]+(?:\.[0-9]+)?)</g;

/**
 * Parse the official pricing page into per-currency real-time price tables.
 *
 * Every table row repeats the model id in a `<code>` cell followed by three
 * price cells ordered 输入（命中缓存）| 输入（未命中）| 输出. The page carries
 * four tables per model (real-time + batch, CNY + USD); taking the FIRST ¥-row
 * and the FIRST $-row per model lands on the real-time tables because they
 * appear first in document order. ASR (one cell) and TTS ("限时免费", no cells)
 * rows are skipped naturally by the three-same-symbol-cells requirement.
 * @param html - raw pricing page HTML.
 * @returns `{ CNY: { model: rate }, USD: { model: rate } }`, possibly partial.
 */
export function parsePricePage(html) {
	const out = { CNY: {}, USD: {} };
	if (typeof html !== "string" || html === "") return out;
	const codes = [];
	MODEL_CODE_RE.lastIndex = 0;
	let match;
	while ((match = MODEL_CODE_RE.exec(html)) !== null) {
		codes.push({ id: match[1].trim(), start: match.index + match[0].length });
	}
	for (let i = 0; i < codes.length; i += 1) {
		const { id, start } = codes[i];
		if (!id.toLowerCase().startsWith("mimo-")) continue;
		const end = i + 1 < codes.length ? Math.min(codes[i + 1].start, start + 1400) : start + 1400;
		const segment = html.slice(start, end);
		const cells = [];
		CELL_RE.lastIndex = 0;
		let cell;
		while (cells.length < 3 && (cell = CELL_RE.exec(segment)) !== null) cells.push(cell);
		if (cells.length < 3) continue;
		const symbol = cells[0][1];
		if (cells.some((entry) => entry[1] !== symbol)) continue;
		const currency = symbol === "¥" ? "CNY" : "USD";
		if (out[currency][id] !== undefined) continue; // first row per currency wins (real-time before batch)
		out[currency][id] = {
			cacheRead: Number(cells[0][2]),
			input: Number(cells[1][2]),
			cacheWrite: 0,
			output: Number(cells[2][2])
		};
	}
	return out;
}

/**
 * Fetch and parse the official pricing page.
 * @param options - `{ fetchImpl, timeoutMs }`.
 * @returns `{ prices }` or `{ error }` with a mimo.js error class.
 */
export async function fetchOfficialPrices(options = {}) {
	const doFetch = options.fetchImpl ?? globalThis.fetch;
	if (typeof doFetch !== "function") return { error: "unreachable" };
	const timeoutMs = typeof options.timeoutMs === "number" && options.timeoutMs > 0 ? options.timeoutMs : 15000;
	let html;
	try {
		const response = await doFetch(PRICE_PAGE_URL, {
			headers: { accept: "text/html" },
			signal: typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(timeoutMs) : undefined
		});
		html = await response.text();
		if (!response.ok) return { error: "http" };
	} catch {
		return { error: "unreachable" };
	}
	const prices = parsePricePage(html);
	if (Object.keys(prices.CNY).length === 0 && Object.keys(prices.USD).length === 0) return { error: "parse" };
	return { prices };
}

/**
 * Filter `/v1/models` ids down to token-billed language models.
 * @param ids - raw model ids from the endpoint.
 * @returns lowercase ids that look like language models, deduplicated.
 */
export function languageModels(ids) {
	if (!Array.isArray(ids)) return [];
	const seen = new Set();
	for (const raw of ids) {
		if (typeof raw !== "string") continue;
		const id = raw.trim().toLowerCase();
		if (!id.startsWith("mimo-v")) continue;
		if (id.includes("asr") || id.includes("tts")) continue;
		seen.add(id);
	}
	return [...seen];
}
