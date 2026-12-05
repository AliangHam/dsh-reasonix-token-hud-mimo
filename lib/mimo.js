/**
 * reasonix-token-hud — official Xiaomi MiMo asset endpoints (host side).
 *
 * The browser cannot call these two endpoints directly (they send no CORS
 * headers), so the host half fetches them and the client reads the plugin's
 * own same-origin route `/api/mimo-hud`:
 *
 *   · Pay-as-you-go balance — `GET https://api.xiaomimimo.com/v1/platform/balance`
 *     auth: `api-key: sk-…` (or `Authorization: Bearer sk-…`), ordinary API key.
 *     Docs: <https://mimo.mi.com/docs/zh-CN/api/asset/balance-get>
 *   · Token Plan quota — `GET https://token-plan-<region>.xiaomimimo.com/v1/platform/token_plan`
 *     auth: `api-key: tp-…` (Token Plan key, regions cn / sgp / ams).
 *     Docs: <https://mimo.mi.com/docs/zh-CN/api/asset/credits-get>
 *
 * Every exported function is pure or a thin fetch wrapper so the fold-style
 * Node tests can exercise the parsers without a network.
 */

/** Pay-as-you-go balance endpoint (fixed; region-independent). */
export const BALANCE_ENDPOINT = "https://api.xiaomimimo.com/v1/platform/balance";

/** Token Plan quota endpoints by cluster region. */
export const PLAN_ENDPOINTS = {
	cn: "https://token-plan-cn.xiaomimimo.com/v1/platform/token_plan",
	sgp: "https://token-plan-sgp.xiaomimimo.com/v1/platform/token_plan",
	ams: "https://token-plan-ams.xiaomimimo.com/v1/platform/token_plan"
};

/** Credential reference candidates, tried in order after an explicit config value. */
export const BALANCE_KEY_REFS = ["MIMO_API_KEY", "XIAOMI_API_KEY", "MIMO_APIKEY", "XIAOMI_MIMO_API_KEY"];
export const PLAN_KEY_REFS = ["MIMO_TOKEN_PLAN_KEY", "MIMO_TP_KEY"];

/** Failure classes the client renders verbatim; `null` means "no failure". */
export const MIMO_ERRORS = ["no-key", "auth", "http", "unreachable", "parse"];

const numberOrNull = (value) => {
	if (value === null || value === undefined || value === "") return null;
	const n = Number(value);
	return Number.isFinite(n) ? n : null;
};

/**
 * Normalize one `balance_infos[]` entry into a display balance.
 *
 * `amount` is cash + gift (both spendable per the console; credit limits are
 * deliberately excluded so "what I can spend" never counts borrowed money),
 * falling back to `total_available` when either field is missing.
 * @param data - parsed JSON body of the balance endpoint.
 * @returns normalized balance, or null when the body carries no usable amount.
 */
export function parseBalance(data) {
	const info = Array.isArray(data?.balance_infos)
		? data.balance_infos.find((entry) => entry !== null && typeof entry === "object")
		: null;
	if (info === null) return null;
	const cash = numberOrNull(info.cash_balance);
	const gift = numberOrNull(info.gift_balance);
	const total = numberOrNull(info.total_available);
	const amount = cash !== null && gift !== null ? cash + gift : (cash ?? gift ?? total);
	if (amount === null) return null;
	const currency =
		typeof info.currency === "string" && info.currency.trim() !== ""
			? info.currency.trim().toUpperCase()
			: "CNY";
	const credit = numberOrNull(info.credit_available);
	return {
		amount,
		cash,
		gift,
		credit: credit !== null && credit > 0 ? credit : null,
		currency,
		available: data?.is_available === true
	};
}

/**
 * Normalize a Token Plan quota body into occupancy numbers.
 * @param data - parsed JSON body of the token-plan endpoint.
 * @returns quota snapshot with `percent` = used / total * 100, or null.
 */
export function parseTokenPlan(data) {
	if (data === null || typeof data !== "object" || data.object !== "token_plan") return null;
	const quota = data.quota;
	if (quota === null || typeof quota !== "object") return null;
	const total = numberOrNull(quota.total_credits);
	const used = numberOrNull(quota.used_credits);
	if (total === null || used === null || total <= 0) return null;
	const remaining = numberOrNull(quota.remaining_credits) ?? Math.max(0, total - used);
	const period =
		data.period !== null && typeof data.period === "object"
			? { startAt: data.period.start_at ?? null, endAt: data.period.end_at ?? null }
			: { startAt: null, endAt: null };
	return {
		planCode: typeof data.plan_code === "string" ? data.plan_code : null,
		total,
		used,
		remaining,
		percent: Math.min(100, Math.max(0, (used / total) * 100)),
		startAt: period.startAt,
		endAt: period.endAt,
		autoRenew: data.auto_renew === true
	};
}

/**
 * Map an HTTP failure onto one of the stable error classes.
 * @param status - HTTP status code, or null for a transport failure.
 * @param body - raw response text, used to recognize `invalid_api_key`.
 * @returns one of {@link MIMO_ERRORS}.
 */
export function classifyHttpError(status, body) {
	if (status === 401 || status === 403) return "auth";
	if (status !== null && /invalid[ _-]?api[ _-]?key|unauthor|forbidden/i.test(body ?? "")) return "auth";
	if (status !== null) return "http";
	return "unreachable";
}

/**
 * Fetch and parse one JSON endpoint with a MiMo API key.
 * @param url - absolute endpoint URL.
 * @param apiKey - `sk-…` / `tp-…` key.
 * @param options - `{ fetchImpl, timeoutMs }` for tests and timeouts.
 * @returns `{ data }` on success or `{ error }` with a {@link MIMO_ERRORS} class.
 */
export async function fetchAsset(url, apiKey, options = {}) {
	const doFetch = options.fetchImpl ?? globalThis.fetch;
	if (typeof doFetch !== "function") return { error: "unreachable" };
	if (typeof apiKey !== "string" || apiKey.trim() === "") return { error: "no-key" };
	const timeoutMs = typeof options.timeoutMs === "number" && options.timeoutMs > 0 ? options.timeoutMs : 8000;
	let response;
	try {
		response = await doFetch(url, {
			headers: { "api-key": apiKey.trim(), accept: "application/json" },
			signal: typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(timeoutMs) : undefined
		});
	} catch {
		return { error: "unreachable" };
	}
	const body = await response.text().catch(() => "");
	if (!response.ok) return { error: classifyHttpError(response.status, body) };
	try {
		return { data: JSON.parse(body) };
	} catch {
		return { error: "parse" };
	}
}

/**
 * Resolve an API key: explicit config value first, then the credential store
 * references in order. Empty strings count as absent everywhere.
 * @param credentials - `ctx.credentials` when present.
 * @param explicit - plugin config value (`mimoApiKey` / `mimoTokenPlanKey`).
 * @param refs - credential reference candidates.
 * @returns the first non-empty value, or undefined.
 */
export async function resolveMimoKey(credentials, explicit, refs) {
	if (typeof explicit === "string" && explicit.trim() !== "") return explicit.trim();
	if (credentials === undefined || credentials === null || typeof credentials.resolve !== "function") return undefined;
	for (const ref of refs) {
		try {
			const hit = await credentials.resolve(ref);
			if (hit !== undefined && hit !== null && typeof hit.value === "string" && hit.value.trim() !== "") {
				return hit.value.trim();
			}
		} catch {
			// Try the next reference.
		}
	}
	return undefined;
}

/**
 * Pick the Token Plan endpoint for a region, defaulting to the China cluster.
 * @param region - `cn` | `sgp` | `ams`.
 * @returns absolute endpoint URL.
 */
export function planEndpoint(region) {
	const key = typeof region === "string" && region.toLowerCase() in PLAN_ENDPOINTS ? region.toLowerCase() : "cn";
	return PLAN_ENDPOINTS[key];
}
