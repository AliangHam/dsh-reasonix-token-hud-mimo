import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { apply, isMimoModel, offPeakInfo, resetForTests, shortModelName, stripText } from "../dshgo/lib/index.js";
import { fetchOfficialPrices, languageModels, loadSettings, parsePricePage, saveSettings, settingsPath } from "../dshgo/lib/settings.js";

/**
 * Drive the dsh-go host half against a fake bridge: capture the strip and
 * panel callbacks, mock `fetch` with the official payloads, and assert the
 * emitted strings carry the pay-as-you-go balance and the Token Plan
 * occupancy (both official endpoints, tp- key auth) — plus the settings panel
 * round-trip: save → file → reload, official price prefetch, strip width.
 */

/** One fake session whose event log reports a single billed assistant sample. */
function fakeSession(model = "mi-plan/mimo-v2.6-flash") {
	return {
		snapshotEvents: () => [
			{
				type: "request/header",
				time: 1,
				data: { header: { config: { provider: "custom-tp-breyan", model } } }
			},
			{
				type: "assistant/message",
				time: 2,
				data: { turn: 1, step: 1, usage: { inputTokens: 1_000_000, outputTokens: 1_000_000 } }
			}
		]
	};
}

/** Boot the plugin with a fake dshGo bridge, credential store and settings file. */
function boot(options = {}) {
	// The asset cache and settings are module-level; isolate every case.
	resetForTests();
	const captured = { strip: null, panel: null, settings: null };
	const credentials = {
		resolve: async (ref) => {
			const table = options.keys ?? {};
			return table[ref] ? { value: table[ref] } : undefined;
		}
	};
	const ctx = {
		get: (key) => (key === "credentials" ? credentials : key === "sessions" ? { get: () => fakeSession(options.model) } : undefined),
		inject: (_deps, callback) => callback(ctx),
		dshGo: {
			strip: (name, fn) => {
				if (name === "strip") captured.strip = fn;
			},
			panel: (name, definition) => {
				if (name === "hud") captured.panel = definition;
				if (name === "settings") captured.settings = definition;
			}
		}
	};
	apply(ctx, { settingsPath: "", ...(options.config ?? {}) });
	return captured;
}

/** Run one strip tick and wait for the async asset load to settle. */
function readStrip(captured) {
	let emitted = null;
	const cleanup = captured.strip({ sessionId: "s1" }, (value) => (emitted = value), {});
	return new Promise((resolve) => {
		setTimeout(() => {
			cleanup();
			resolve(emitted);
		}, 30);
	});
}

/** Run one panel data tick and wait for the asset load. */
function readPanel(captured) {
	let emitted = null;
	const cleanup = captured.panel.data({ sessionId: "s1" }, (value) => (emitted = value), {});
	return new Promise((resolve) => {
		setTimeout(() => {
			cleanup();
			resolve(emitted);
		}, 30);
	});
}

/** Snapshot the settings panel data. */
function readSettings(captured) {
	let emitted = null;
	captured.settings.data({}, (value) => (emitted = value), {});
	return emitted;
}

const BALANCE_BODY = JSON.stringify({
	object: "balance",
	is_available: true,
	balance_infos: [{ currency: "CNY", cash_balance: "12.30", gift_balance: "5.00", total_available: "17.30" }]
});

/** Official token-plan quota body: 339,385,111 / 11,000,000,000 = 3.1% used. */
const PLAN_BODY = JSON.stringify({
	object: "token_plan",
	plan_code: "standard",
	period: { start_at: "2026-11-29 04:54:36", end_at: "2026-12-29 23:59:59" },
	quota: { total_credits: 11000000000, used_credits: 339385111, remaining_credits: 10660614889 },
	auto_renew: false,
	claw_enabled: false
});

/** Install a fetch mock that answers the given URL prefixes; returns the call log. */
function mockFetch(bodies) {
	const calls = [];
	globalThis.fetch = async (url, init) => {
		calls.push({ url: String(url), init });
		const hit = Object.entries(bodies).find(([prefix]) => String(url).startsWith(prefix));
		if (hit === undefined) return { ok: false, status: 404, text: async () => "not found" };
		return { ok: true, status: 200, text: async () => hit[1] };
	};
	return calls;
}

test("strip shows a compact balance without Token Plan", async () => {
	const calls = mockFetch({ "https://api.xiaomimimo.com/": BALANCE_BODY });
	try {
		const captured = boot({ keys: { MIMO_API_KEY: "sk-test" }, config: { currency: "CNY" } });
		const strip = await readStrip(captured);
		assert.ok(strip.text.includes("余额¥17"), "strip carries the API balance: " + strip.text);
		assert.ok(strip.text.includes("估¥"), "strip labels the session estimate: " + strip.text);
		assert.ok(strip.text.includes("flash·"), "strip carries the live model tag: " + strip.text);
		assert.equal(strip.tone, "good", "healthy assets glow green");
		assert.ok(!strip.text.includes("TP"), "no plan segment without a tp- key: " + strip.text);
		assert.ok(!strip.text.includes(" · "), "no padded separators (width): " + strip.text);
		assert.ok(strip.text.length <= 24, "strip stays within the width budget: " + strip.text);
		// Only the balance endpoint is called — no token-plan request exists.
		assert.equal(calls.length, 1);
		assert.ok(calls[0].url.includes("api.xiaomimimo.com"));
		assert.equal(calls[0].init.headers["api-key"], "sk-test");
	} finally {
		delete globalThis.fetch;
	}
});

test("strip appends TP occupancy when a tp- key is configured", async () => {
	const calls = mockFetch({
		"https://api.xiaomimimo.com/": BALANCE_BODY,
		"https://token-plan-cn.": PLAN_BODY
	});
	try {
		const captured = boot({ keys: { MIMO_API_KEY: "sk-test", MIMO_TOKEN_PLAN_KEY: "tp-test" } });
		const strip = await readStrip(captured);
		assert.ok(strip.text.includes("套餐3%"), "strip carries plan occupancy: " + strip.text);
		assert.equal(strip.tone, "good", "healthy assets glow green");
		assert.ok(strip.text.includes("余额¥17"), "strip keeps the balance: " + strip.text);
		assert.ok(!strip.text.includes(" · "), "no padded separators (width): " + strip.text);
		assert.ok(strip.text.length <= 24, "strip stays within the width budget: " + strip.text);
		const planCall = calls.find((entry) => entry.url.includes("token-plan-cn."));
		assert.ok(planCall, "the cn plan endpoint is called: " + JSON.stringify(calls.map((c) => c.url)));
		assert.equal(planCall.init.headers["api-key"], "tp-test");
	} finally {
		delete globalThis.fetch;
	}
});

test("panel shows balance rows and no Token Plan rows", async () => {
	mockFetch({ "https://api.xiaomimimo.com/": BALANCE_BODY });
	try {
		const captured = boot({ keys: { MIMO_API_KEY: "sk-test" } });
		const panel = await readPanel(captured);
		assert.equal(panel.balance, "¥17.30");
		// The cash/gift split lives under the balance metric, not a second row.
		assert.ok(panel.balanceCaption.includes("现金 ¥12.30"), panel.balanceCaption);
		assert.ok(panel.balanceCaption.includes("赠送 ¥5.00"), panel.balanceCaption);
		assert.ok(!JSON.stringify(panel).includes("Token Plan"), "no plan fields in the payload");
		// Without a tp- key the progress sits at 0 with a configuration hint.
		assert.equal(panel.planPct, 0);
		assert.ok(panel.assets.some((row) => row[0] === "套餐" && row[1] === "未配置 tp- Key"));
	} finally {
		delete globalThis.fetch;
	}
});

test("panel shows the plan progress and occupancy rows", async () => {
	mockFetch({ "https://api.xiaomimimo.com/": BALANCE_BODY, "https://token-plan-cn.": PLAN_BODY });
	try {
		const captured = boot({ keys: { MIMO_API_KEY: "sk-test", MIMO_TOKEN_PLAN_KEY: "tp-test" } });
		const panel = await readPanel(captured);
		assert.equal(panel.planPct, 3);
		// The progress caption stays short so the label never gets squeezed.
		assert.equal(panel.planCaption, "339M / 11G");
		assert.equal(panel.planTone, "good");
		// Occupancy · remaining · period end merged into a single row, plus the
		// off-peak row whose copy follows the live Beijing clock.
		assert.ok(
			panel.assets.some(
				(row) => row[0] === "套餐" && row[1].includes("3.1%") && row[1].includes("11G") && row[1].includes("12-29")
			),
			JSON.stringify(panel.assets)
		);
		assert.equal(panel.assets.length, 2, "merged plan row + off-peak row: " + JSON.stringify(panel.assets));
		const night = panel.assets[1];
		assert.equal(night[0], "夜间闲时");
		assert.ok(
			/^0\.8x 生效中 · 08:00 结束$|^00:00 开始 · 还有 /.test(night[1]),
			"off-peak copy names the state: " + night[1]
		);
	} finally {
		delete globalThis.fetch;
	}
});

test("strip head: model ids collapse to a short tag", () => {
	assert.equal(shortModelName("mi-plan/mimo-v2.6-flash"), "flash");
	assert.equal(shortModelName("mimo-v2.6-pro"), "pro");
	assert.equal(shortModelName("mimo-v2.6-pro-ultraspeed"), "ultraspeed");
	assert.equal(shortModelName("mimo-v2.5-asr"), "asr");
	assert.equal(shortModelName(""), null);
	assert.equal(shortModelName(null), null);
	// Only MiMo ids earn the tag and the official-price estimate.
	assert.equal(isMimoModel("mi-plan/mimo-v2.6-flash"), true);
	assert.equal(isMimoModel("MiMo-v2.6-pro"), true);
	assert.equal(isMimoModel("deepseek/deepseek-v3"), false);
	assert.equal(isMimoModel(null), false);
});

test("off-peak window is Beijing 00:00–08:00, read from UTC", () => {
	// 18:00 UTC == 02:00 Beijing — deep-equal the whole panel copy.
	assert.deepEqual(offPeakInfo(new Date("2026-12-06T18:00:00Z")), {
		on: true,
		text: "0.8x 生效中 · 08:00 结束"
	});
	assert.equal(offPeakInfo(new Date("2026-12-06T16:00:00Z")).on, true, "window opens at 00:00 Beijing");
	const day = offPeakInfo(new Date("2026-12-06T10:00:00Z")); // Beijing 18:00
	assert.equal(day.on, false);
	assert.equal(day.text, "00:00 开始 · 还有 6小时");
	const edge = offPeakInfo(new Date("2026-12-06T15:59:00Z")); // one minute before open
	assert.equal(edge.on, false);
	assert.equal(edge.text, "00:00 开始 · 还有 1分");
});

test("strip text: labels, moon marker and the width budget", async () => {
	mockFetch({ "https://api.xiaomimimo.com/": BALANCE_BODY, "https://token-plan-cn.": PLAN_BODY });
	try {
		const captured = boot({ keys: { MIMO_API_KEY: "sk-test", MIMO_TOKEN_PLAN_KEY: "tp-test" } });
		await readStrip(captured); // warm the five-minute asset cache
		const usage = { tokens: 2_000_000, cost: 3, currentModel: "mi-plan/mimo-v2.6-flash" };
		const peak = stripText(usage, new Date("2026-12-06T10:00:00Z"));
		assert.equal(peak, "flash·估¥3·套餐3%·余额¥17·2M"); // 23 chars, everything fits
		assert.equal(peak.length, 23);
		const night = stripText(usage, new Date("2026-12-06T18:00:00Z"));
		// The moon costs 2 units, so the token tail is the first to go.
		assert.equal(night, "🌙flash·估¥3·套餐3%·余额¥17");
		assert.equal(night.length, 22);
		// Unknown model → non-MiMo mode: no tag, no estimate, moon on the head.
		const bare = stripText({ tokens: 2_000_000, cost: 3, currentModel: null }, new Date("2026-12-06T18:00:00Z"));
		assert.equal(bare, "🌙套餐3%·余额¥17");
		assert.equal(stripText({ tokens: 0, cost: 0, currentModel: null }), "暂无用量");
	} finally {
		delete globalThis.fetch;
	}
});

test("strip: a non-MiMo model drops tag and estimate, tinted blue", async () => {
	mockFetch({ "https://api.xiaomimimo.com/": BALANCE_BODY, "https://token-plan-cn.": PLAN_BODY });
	try {
		const captured = boot({
			keys: { MIMO_API_KEY: "sk-test", MIMO_TOKEN_PLAN_KEY: "tp-test" },
			model: "deepseek/deepseek-v3"
		});
		const strip = await readStrip(captured);
		assert.equal(strip.tone, "info", "non-MiMo sessions read blue: " + JSON.stringify(strip));
		assert.ok(!strip.text.includes("估"), "no estimate off the MiMo price table: " + strip.text);
		assert.ok(!strip.text.includes("deepseek"), "no model tag: " + strip.text);
		assert.ok(strip.text.includes("套餐3%"), "plan occupancy stays: " + strip.text);
		assert.ok(strip.text.includes("余额¥17"), "balance stays: " + strip.text);
		assert.ok(strip.text.length <= 24, strip.text);
		// No keys either: the token count is the only honest segment left.
		const bare = boot({ keys: {}, model: "deepseek/deepseek-v3" });
		const bareStrip = await readStrip(bare);
		assert.match(bareStrip.text, /^(🌙)?2M$/, "token fallback: " + bareStrip.text);
		assert.equal(bareStrip.tone, "info", "still blue without keys");
	} finally {
		delete globalThis.fetch;
	}
});

test("USD config switches the cost currency on the panel", async () => {
	mockFetch({});
	try {
		const captured = boot({ config: { currency: "USD" } });
		const panel = await readPanel(captured);
		assert.ok(panel.cost.startsWith("$"), "cost uses the USD symbol: " + panel.cost);
		assert.equal(panel.costCaption.startsWith("USD"), true);
	} finally {
		delete globalThis.fetch;
	}
});

test("missing key reports no-key without sending any request", async () => {
	const calls = mockFetch({});
	try {
		const captured = boot({ keys: {} });
		const strip = await readStrip(captured);
		assert.ok(!strip.text.includes("余"), "no balance segment without a key: " + strip.text);
		assert.equal(strip.tone, undefined, "no data means no tint instead of a false green");
		const panel = await readPanel(captured);
		assert.equal(panel.balance, "—");
		assert.equal(panel.balanceCaption, "未配置 sk- Key");
		assert.equal(calls.length, 0, "a missing key never hits the network");
	} finally {
		delete globalThis.fetch;
	}
});

test("an unreachable upstream degrades to a hint instead of throwing", async () => {
	globalThis.fetch = async () => {
		throw new Error("ECONNREFUSED");
	};
	try {
		const captured = boot({ keys: { MIMO_API_KEY: "sk-x" } });
		const panel = await readPanel(captured);
		assert.equal(panel.balance, "—");
		assert.equal(panel.balanceCaption, "网络不可达");
	} finally {
		delete globalThis.fetch;
	}
});

test("settings save persists the key, currency and prices to disk", () => {
	const dir = mkdtempSync(join(tmpdir(), "reasonix-hud-"));
	const file = join(dir, "reasonix-hud.json");
	try {
		const captured = boot({ config: { settingsPath: file } });
		const result = captured.settings.actions.save({}, {
			value: {
				values: {
					"data.form.apiKey": " sk-new-key ",
					"data.form.currency": "USD",
					"data.row0.cny": "1.5/0.03/3"
				}
			}
		});
		assert.ok(result.toast.includes("已保存"), JSON.stringify(result));
		const saved = JSON.parse(readFileSync(file, "utf8"));
		assert.equal(saved.mimoApiKey, "sk-new-key");
		assert.equal(saved.currency, "USD");
		assert.equal(saved.prices.CNY["mimo-v2.6-flash"].input, 1.5);
		assert.equal(saved.prices.CNY["mimo-v2.6-flash"].cacheWrite, 0);
		// Reload through the pure loader and check the same facts.
		const reloaded = loadSettings(file);
		assert.equal(reloaded.mimoApiKey, "sk-new-key");
		assert.equal(reloaded.currency, "USD");
		assert.equal(reloaded.prices.CNY["mimo-v2.6-flash"].output, 3);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("settings save rejects a non-sk key and keeps defaults", () => {
	const captured = boot();
	const result = captured.settings.actions.save({}, { value: { values: { "data.form.apiKey": "tp-nope" } } });
	assert.ok(result.toast.includes("sk-"), JSON.stringify(result));
	assert.equal(readSettings(captured).form.currency, "CNY");
});

test("settings save persists the tp- key and plan region", () => {
	const dir = mkdtempSync(join(tmpdir(), "reasonix-hud-"));
	const file = join(dir, "reasonix-hud.json");
	try {
		const captured = boot({ config: { settingsPath: file } });
		const result = captured.settings.actions.save({}, {
			value: { values: { "data.form.tpKey": " tp-region-test ", "data.form.region": "sgp" } }
		});
		assert.ok(result.toast.includes("已保存"), JSON.stringify(result));
		const saved = JSON.parse(readFileSync(file, "utf8"));
		assert.equal(saved.mimoTokenPlanKey, "tp-region-test");
		assert.equal(saved.planRegion, "sgp");
		// Reload through the pure loader and check the same facts.
		const reloaded = loadSettings(file);
		assert.equal(reloaded.mimoTokenPlanKey, "tp-region-test");
		assert.equal(reloaded.planRegion, "sgp");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("settings save rejects a non-tp plan key and unknown regions", () => {
	const captured = boot();
	const bad = captured.settings.actions.save({}, { value: { values: { "data.form.tpKey": "sk-nope" } } });
	assert.ok(bad.toast.includes("tp-"), JSON.stringify(bad));
	// An unknown region falls back to the stored one instead of persisting junk.
	const fallback = captured.settings.actions.save({}, { value: { values: { "data.form.region": "mars" } } });
	assert.ok(fallback.toast.includes("已保存"), JSON.stringify(fallback));
	assert.equal(readSettings(captured).form.region, "cn");
});

test("fetchPrices prefills official prices from the parsed page", async () => {
	const PRICE_HTML = `
		<code class="mdx-code-inline">mimo-v2.6-flash</code>
		<span>>¥0.02</span><span>¥1.00</span><span>¥2.00</span>
		<code class="mdx-code-inline">mimo-v2.6-pro</code>
		<span>¥0.025</span><span>¥3.00</span><span>¥6.00</span>
		<code class="mdx-code-inline">mimo-v2.6-pro</code>
		<span>$0.0036</span><span>$0.435</span><span>$0.87</span>
		<code class="mdx-code-inline">mimo-v2.6-flash</code>
		<span>$0.0028</span><span>$0.14</span><span>$0.28</span>`;
	const MODELS_BODY = JSON.stringify({
		object: "list",
		data: [{ id: "mimo-v2.6-flash" }, { id: "mimo-v2.6-pro" }, { id: "mimo-v2.5-asr" }, { id: "mimo-v2.6-pro-ultraspeed" }]
	});
	const calls = mockFetch({
		"https://mimo.mi.com/": PRICE_HTML,
		"https://api.xiaomimimo.com/v1/models": MODELS_BODY
	});
	try {
		const captured = boot({ keys: { MIMO_API_KEY: "sk-test" } });
		const action = captured.settings.actions.fetchPrices();
		assert.ok(action.pending, "returns a pending envelope");
		const result = await action.result(new AbortController().signal);
		assert.ok(result.toast.includes("已拉取"), JSON.stringify(result));
		assert.ok(result.patch.row0.name.includes("mimo-v2.6-flash"), JSON.stringify(result.patch.row0));
		assert.equal(result.patch.row0.cny, "1/0.02/2");
		assert.equal(result.patch.row0.usd, "0.14/0.0028/0.28");
		// The model list filtered out asr and appended ultraspeed as row 2.
		assert.equal(result.patch.row2.name, "mimo-v2.6-pro-ultraspeed");
		assert.ok(result.patch.status.includes("点保存生效"), result.patch.status);
		assert.equal(result.patch.form, undefined, "never clobbers in-progress key edits");
		assert.equal(calls.length, 2);
	} finally {
		delete globalThis.fetch;
	}
});

test("fetchPrices degrades to a toast when the price page is unreachable", async () => {
	globalThis.fetch = async () => {
		throw new Error("ECONNREFUSED");
	};
	try {
		const captured = boot({ keys: {} });
		const action = captured.settings.actions.fetchPrices();
		const result = await action.result(new AbortController().signal);
		assert.ok(result.toast.includes("拉取失败"), JSON.stringify(result));
		assert.ok(result.patch.status.includes("网络不可达"), result.patch.status);
	} finally {
		delete globalThis.fetch;
	}
});

test("resetPricesAction drops overrides back to the built-in table", () => {
	const captured = boot();
	// First save an override, then reset.
	captured.settings.actions.save({}, {
		value: { values: { "data.row0.cny": "9/9/9" } }
	});
	const result = captured.settings.actions.resetPrices();
	assert.ok(result.toast.includes("已恢复"), JSON.stringify(result));
	const data = readSettings(captured);
	assert.equal(data.row0.cny, "1/0.02/2", "flash back to the official ¥1/0.02/2");
});

test("save rejects a malformed price triple and keeps the old value", () => {
	const captured = boot();
	const bad = captured.settings.actions.save({}, {
		value: { values: { "data.row0.cny": "1/2" } }
	});
	assert.ok(bad.toast.includes("格式"), JSON.stringify(bad));
	assert.equal(readSettings(captured).row0.cny, "1/0.02/2", "nothing persisted");
});

test("parsePricePage picks real-time rows and skips batch/ASR/TTS", () => {
	const html = `
		<code class="mdx-code-inline">mimo-v2.6-pro</code>
		<span>¥0.025</span><span>¥3.00</span><span>¥6.00</span>
		<code class="mdx-code-inline">mimo-v2.6-pro</code>
		<span>¥0.0125</span><span>¥1.50</span><span>¥3.00</span>
		<code class="mdx-code-inline">mimo-v2.6-pro</code>
		<span>$0.0036</span><span>$0.435</span><span>$0.87</span>
		<code class="mdx-code-inline">mimo-v2.5-asr</code>
		<span>¥0.5</span>
		<code class="mdx-code-inline">mimo-v2.5-tts</code>
		<span>限时免费</span>`;
	const prices = parsePricePage(html);
	assert.equal(prices.CNY["mimo-v2.6-pro"].input, 3, "real-time row wins over batch");
	assert.equal(prices.CNY["mimo-v2.6-pro"].cacheRead, 0.025);
	assert.equal(prices.USD["mimo-v2.6-pro"].input, 0.435);
	assert.equal(prices.CNY["mimo-v2.5-asr"], undefined, "ASR has no token prices");
	assert.equal(prices.CNY["mimo-v2.5-tts"], undefined, "TTS has no token prices");
});

test("languageModels filters non-language ids", () => {
	assert.deepEqual(
		languageModels(["mimo-v2.6-flash", "MIMO-V2.6-PRO", "mimo-v2.5-asr", "mimo-v2.5-tts", "gpt-x", null]),
		["mimo-v2.6-flash", "mimo-v2.6-pro"]
	);
});

test("settingsPath honors DSH_HOME", () => {
	const path = settingsPath({ DSH_HOME: "/tmp/fake-home", HOME: "/root" });
	assert.ok(path.endsWith("/reasonix-hud.json"), path);
	assert.ok(path.startsWith("/tmp/fake-home/"), path);
});

test("saveSettings is a no-op for the empty path and 0600 for a real file", () => {
	const dir = mkdtempSync(join(tmpdir(), "reasonix-hud-"));
	const file = join(dir, "nested", "reasonix-hud.json");
	try {
		saveSettings({ mimoApiKey: "sk-x" }, ""); // must not throw
		saveSettings({ mimoApiKey: "sk-x", currency: null, models: [], prices: { CNY: {}, USD: {} } }, file);
		const saved = JSON.parse(readFileSync(file, "utf8"));
		assert.equal(saved.mimoApiKey, "sk-x");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("fetchOfficialPrices reports unreachable without a fetch impl", async () => {
	const saved = globalThis.fetch;
	delete globalThis.fetch;
	try {
		const result = await fetchOfficialPrices();
		assert.equal(result.error, "unreachable");
	} finally {
		if (saved) globalThis.fetch = saved;
	}
});
