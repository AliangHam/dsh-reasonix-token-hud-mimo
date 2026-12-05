import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// The bundle is written for the Web shell's module loader: it calls
// window.__ModuleLoader__.load({ factory }) and only requires 'react'. Capture
// the registration and materialize the factory with a minimal React stub so the
// pure pricing helpers can be exercised in Node.
const registered = [];
globalThis.window = {
	__ModuleLoader__: {
		load(definition) {
			registered.push(definition);
		}
	}
};

const ReactStub = {
	createElement: () => null,
	useEffect: () => {},
	useMemo: (factory) => factory(),
	useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}]
};

await import(pathToFileURL(join(import.meta.dirname, "..", "lib", "client.js")).href);

const definition = registered.find((entry) => entry.id === "reasonix-token-hud");
assert.ok(definition, "the bundle registers itself");
const client = definition.factory((name) => {
	if (name === "react") return ReactStub;
	throw new Error("unexpected module request: " + name);
});

const {
	priceBuckets,
	tierAt,
	fmtTokens,
	fmtCost,
	fmtMoney,
	pickBalance,
	normalizeRates,
	activeRates,
	officialPriceFor,
	ratesForBucket,
	fallbackBuckets,
	bucketCost,
	MIMO_PRICES,
	DEFAULT_FALLBACK,
	DEFAULT_RATES
} = client.__internal;

/** A normalized settings object in the given currency with untouched fallbacks. */
const settingsIn = (currency) => normalizeRates({ currency });

test("official MiMo prices match the published list per model and currency", () => {
	// CNY: flash ¥1 / ¥0.02 / ¥2, pro ¥3 / ¥0.025 / ¥6, ultraspeed ¥30 / ¥0.25 / ¥60.
	const flash = officialPriceFor("mi-plan/mimo-v2.6-flash", "CNY");
	assert.equal(flash.input, 1);
	assert.equal(flash.cacheRead, 0.02);
	assert.equal(flash.cacheWrite, 0);
	assert.equal(flash.output, 2);
	assert.equal(flash.offPeakHalf, false, "official prices carry no off-peak tier");
	const pro = officialPriceFor("mimo-v2.6-pro", "CNY");
	assert.equal(pro.input, 3);
	assert.equal(pro.output, 6);
	// Longest match wins: ultraspeed must not fall through to the plain pro price.
	const ultra = officialPriceFor("mi-api/mimo-v2.6-pro-ultraspeed", "CNY");
	assert.equal(ultra.input, 30);
	assert.equal(ultra.output, 60);
	// USD list: flash $0.14 / $0.0028 / $0.28.
	const usd = officialPriceFor("mimo-v2.6-flash", "USD");
	assert.equal(usd.input, 0.14);
	assert.equal(usd.cacheRead, 0.0028);
	assert.equal(usd.output, 0.28);
	// Unknown models are not in the table.
	assert.equal(officialPriceFor("deepseek-flash", "CNY"), null);
	assert.equal(officialPriceFor(null, "CNY"), null);
});

test("buckets price with the official rate when the model is listed, else the fallback set", () => {
	const settings = settingsIn("CNY");
	const listed = ratesForBucket({ model: "mi-plan/mimo-v2.6-pro" }, settings);
	assert.equal(listed.input, MIMO_PRICES.CNY["mimo-v2.6-pro"].input);
	const unknown = ratesForBucket({ model: "some-relay-model" }, settings);
	assert.equal(unknown.input, DEFAULT_FALLBACK.CNY.input);
	// Currency switch selects the other official table.
	const usd = ratesForBucket({ model: "mimo-v2.6-flash" }, settingsIn("USD"));
	assert.equal(usd.input, MIMO_PRICES.USD["mimo-v2.6-flash"].input);
});

test("peak bucket prices input and output at the official full rate", () => {
	const cost = bucketCost(
		{ model: "mimo-v2.6-flash", tier: "peak", uncachedInput: 1_000_000, cacheRead: 0, cacheWrite: 0, output: 1_000_000 },
		officialPriceFor("mimo-v2.6-flash", "CNY")
	);
	assert.equal(cost.total, 3); // ¥1 input + ¥2 output
	assert.equal(cost.saved, 0);
});

test("off-peak halves only when the rate bag opts in", () => {
	const halved = { ...DEFAULT_FALLBACK.CNY, offPeakHalf: true };
	const cost = bucketCost(
		{ tier: "off", uncachedInput: 1_000_000, cacheRead: 0, cacheWrite: 0, output: 1_000_000 },
		halved
	);
	assert.equal(cost.total, 1.5); // (¥1 + ¥2) / 2
	// The official bag never halves, whatever tier the fold tagged.
	const official = officialPriceFor("mimo-v2.6-flash", "CNY");
	const peakish = bucketCost(
		{ model: "mimo-v2.6-flash", tier: "off", uncachedInput: 1_000_000, cacheRead: 0, cacheWrite: 0, output: 1_000_000 },
		official
	);
	assert.equal(peakish.total, 3);
});

test("cache reads are cheap and their saving is reported", () => {
	const cost = bucketCost(
		{ tier: "peak", uncachedInput: 0, cacheRead: 1_000_000, cacheWrite: 0, output: 0 },
		DEFAULT_RATES
	);
	assert.equal(cost.cacheRead, 0.02);
	assert.equal(Math.round(cost.saved * 100) / 100, 0.98);
});

test("cache writes bill at their own (free) rate on the official table", () => {
	const cost = bucketCost(
		{ tier: "peak", uncachedInput: 0, cacheRead: 0, cacheWrite: 1_000_000, output: 0 },
		officialPriceFor("mimo-v2.6-pro", "CNY")
	);
	assert.equal(cost.cacheWrite, 0);
	assert.equal(cost.total, 0);
});

test("priceBuckets splits categories, tiers and models", () => {
	const buckets = [
		{ provider: "p", model: "deepseek-flash", tier: "peak", uncachedInput: 100, cacheRead: 900, cacheWrite: 0, output: 50 },
		{ provider: "p", model: "deepseek-flash", tier: "off", uncachedInput: 200, cacheRead: 0, cacheWrite: 0, output: 20 },
		{ provider: "p", model: "deepseek-pro", tier: "peak", uncachedInput: 0, cacheRead: 0, cacheWrite: 0, output: 10 }
	];
	const price = priceBuckets(buckets, settingsIn("CNY"));
	assert.equal(price.models.length, 2);
	assert.equal(price.models[0].name, "deepseek-flash");
	assert.equal(price.models[0].tokens, 1270);
	assert.equal(price.peakTokens, 1060);
	assert.equal(price.offTokens, 220);
	assert.ok(price.total > 0);
	assert.ok(price.cat.cacheRead < price.cat.input + 0.001);
});

test("priceBuckets prices a MiMo session with the official table", () => {
	const buckets = [
		{ provider: "p", model: "mi-plan/mimo-v2.6-flash", tier: "peak", uncachedInput: 1_000_000, cacheRead: 0, cacheWrite: 0, output: 1_000_000 },
		{ provider: "p", model: "mi-api/mimo-v2.6-pro", tier: "peak", uncachedInput: 0, cacheRead: 0, cacheWrite: 0, output: 1_000_000 }
	];
	const price = priceBuckets(buckets, settingsIn("CNY"));
	assert.equal(Math.round(price.total * 1000) / 1000, 9); // flash ¥3 + pro ¥6
	const usd = priceBuckets(buckets, settingsIn("USD"));
	assert.ok(usd.total < price.total, "USD total is a different scale than CNY");
});

test("settings normalize to a currency plus per-currency fallback sets", () => {
	const settings = normalizeRates({ input: -1, cacheRead: "0.5", offPeakHalf: false });
	assert.equal(settings.currency, "CNY");
	assert.equal(settings.sets.CNY.input, DEFAULT_FALLBACK.CNY.input);
	assert.equal(settings.sets.CNY.cacheRead, 0.5);
	assert.equal(settings.sets.CNY.offPeakHalf, false);
	assert.equal(activeRates(settings).cacheRead, 0.5);
	// Negative / missing values fall back; USD stays on its own defaults.
	const usd = normalizeRates({ currency: "USD" });
	assert.equal(usd.currency, "USD");
	assert.equal(usd.sets.USD.input, DEFAULT_FALLBACK.USD.input);
	assert.equal(normalizeRates(null).currency, "CNY");
	// Legacy flat storage (pre-currency) lands in the CNY set.
	const legacy = normalizeRates({ input: 7, cacheRead: 0.5 });
	assert.equal(legacy.sets.CNY.input, 7);
});

test("token and cost formatting stays compact", () => {
	assert.equal(fmtTokens(1234), "1,234");
	assert.equal(fmtTokens(12_345), "12.3K");
	assert.equal(fmtTokens(1_250_000), "1.25M");
	assert.equal(fmtCost(0), "¥0.00");
	assert.equal(fmtCost(0.0832), "¥0.083");
	assert.equal(fmtCost(0.0005), "¥0.0005");
});

test("fallback buckets mirror the built-in tokenUsage value", () => {
	const buckets = fallbackBuckets({
		uncachedInputTokens: 100,
		cacheReadTokens: 900,
		cacheWriteTokens: 0,
		outputTokens: 50
	});
	assert.equal(buckets.length, 1);
	assert.equal(buckets[0].cacheRead, 900);
	assert.equal(buckets[0].tier, tierAt(Date.now()));
	assert.deepEqual(fallbackBuckets(undefined), []);
});

test("balance amounts format with their currency", () => {
	assert.equal(fmtMoney(123.456, "CNY"), "¥123.46");
	assert.equal(fmtMoney(12.3, "USD"), "$12.30");
	assert.equal(fmtMoney(-1.2, "CNY"), "-¥1.20");
	assert.equal(fmtMoney(1234.5, "CNY"), "¥1,234.50");
	assert.equal(fmtMoney(Number.NaN, "CNY"), "—");
});

test("pickBalance sums topped-up and granted wallets and prefers CNY", () => {
	const picked = pickBalance({
		status: "ready",
		value: [
			{ currency: "USD", balance: "10.5" },
			{ currency: "CNY", balance: "123.45" }
		],
		bonusWallets: [
			{ currency: "CNY", balance: "23.45" },
			{ currency: "USD", balance: "1" }
		]
	});
	assert.equal(picked.currency, "CNY");
	assert.equal(picked.topUp, 123.45);
	assert.equal(picked.gift, 23.45);
	assert.equal(picked.amount, 146.9);
	assert.equal(typeof picked.fetchedAt, "number");
	assert.equal(pickBalance({ status: "failed" }), null);
	assert.equal(pickBalance(null), null);
	assert.equal(pickBalance({ status: "ready", value: [] }), null);
	assert.equal(pickBalance({ status: "ready", value: [{ currency: "CNY", balance: "n/a" }] }), null);
	assert.equal(pickBalance({ status: "ready", value: [{ currency: "CNY", balance: "0E-16" }] }).amount, 0);
});
