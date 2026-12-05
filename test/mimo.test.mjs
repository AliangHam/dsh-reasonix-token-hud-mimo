import assert from "node:assert/strict";
import test from "node:test";

import {
	BALANCE_ENDPOINT,
	PLAN_ENDPOINTS,
	classifyHttpError,
	fetchAsset,
	parseBalance,
	parseTokenPlan,
	planEndpoint,
	resolveMimoKey
} from "../lib/mimo.js";

test("parseBalance sums cash and gift and keeps the split", () => {
	const parsed = parseBalance({
		object: "balance",
		is_available: true,
		balance_infos: [
			{
				currency: "CNY",
				cash_balance: "12.30",
				gift_balance: "5.00",
				frozen_balance: "0.00",
				credit_limit: "0.00",
				credit_available: "0.00",
				total_available: "17.30"
			}
		]
	});
	assert.equal(parsed.amount, 17.3);
	assert.equal(parsed.cash, 12.3);
	assert.equal(parsed.gift, 5);
	assert.equal(parsed.credit, null, "zero credit is not advertised as available");
	assert.equal(parsed.currency, "CNY");
	assert.equal(parsed.available, true);
});

test("parseBalance falls back to total_available and tolerates a missing body", () => {
	const partial = parseBalance({
		is_available: false,
		balance_infos: [{ currency: "usd", total_available: "3.50" }]
	});
	assert.equal(partial.amount, 3.5);
	assert.equal(partial.currency, "USD");
	assert.equal(partial.available, false);
	assert.equal(parseBalance({}), null);
	assert.equal(parseBalance(null), null);
	assert.equal(parseBalance({ balance_infos: [{ cash_balance: "n/a" }] }), null);
});

test("parseTokenPlan computes occupancy percent from the quota", () => {
	const parsed = parseTokenPlan({
		object: "token_plan",
		plan_code: "pro",
		period: { start_at: "2026-09-21 23:59:59", end_at: "2027-09-21 23:59:59" },
		quota: { total_credits: 10_000_000, used_credits: 1_500_000, remaining_credits: 8_500_000 },
		auto_renew: false
	});
	assert.equal(parsed.planCode, "pro");
	assert.equal(parsed.total, 10_000_000);
	assert.equal(parsed.used, 1_500_000);
	assert.equal(parsed.remaining, 8_500_000);
	assert.equal(parsed.percent, 15);
	assert.equal(parsed.endAt, "2027-09-21 23:59:59");
	assert.equal(parsed.autoRenew, false);
});

test("parseTokenPlan derives remaining credits and rejects foreign bodies", () => {
	const derived = parseTokenPlan({
		object: "token_plan",
		quota: { total_credits: 100, used_credits: 40 }
	});
	assert.equal(derived.remaining, 60);
	assert.equal(derived.percent, 40);
	assert.equal(derived.planCode, null);
	// Occupancy never exceeds 100 even if upstream over-reports.
	const over = parseTokenPlan({ object: "token_plan", quota: { total_credits: 10, used_credits: 12 } });
	assert.equal(over.percent, 100);
	assert.equal(parseTokenPlan({ object: "balance" }), null);
	assert.equal(parseTokenPlan(null), null);
	assert.equal(parseTokenPlan({ object: "token_plan", quota: { total_credits: 0, used_credits: 0 } }), null);
});

test("classifyHttpError maps statuses and key rejections onto stable classes", () => {
	assert.equal(classifyHttpError(401, ""), "auth");
	assert.equal(classifyHttpError(403, ""), "auth");
	assert.equal(classifyHttpError(400, '{"code":"invalid_api_key"}'), "auth");
	assert.equal(classifyHttpError(500, "boom"), "http");
	assert.equal(classifyHttpError(null, "ECONNRESET"), "unreachable");
});

test("fetchAsset sends the api-key header and parses the body", async () => {
	const seen = [];
	const fetchImpl = async (url, options) => {
		seen.push({ url, options });
		return { ok: true, status: 200, text: async () => '{"object":"balance","balance_infos":[]}' };
	};
	const outcome = await fetchAsset(BALANCE_ENDPOINT, "sk-test", { fetchImpl });
	assert.equal(outcome.error, undefined);
	assert.equal(seen[0].url, BALANCE_ENDPOINT);
	assert.equal(seen[0].options.headers["api-key"], "sk-test");
	assert.equal(outcome.data.object, "balance");
	// Empty / missing keys short-circuit with `no-key` and never hit the network.
	let called = 0;
	const counting = async () => {
		called += 1;
	};
	assert.equal((await fetchAsset(BALANCE_ENDPOINT, "", { fetchImpl: counting })).error, "no-key");
	assert.equal((await fetchAsset(BALANCE_ENDPOINT, undefined, { fetchImpl: counting })).error, "no-key");
	assert.equal(called, 0);
});

test("fetchAsset classifies HTTP, transport and body failures", async () => {
	const http = await fetchAsset(BALANCE_ENDPOINT, "sk-x", {
		fetchImpl: async () => ({ ok: false, status: 401, text: async () => "invalid api key" })
	});
	assert.equal(http.error, "auth");
	const server = await fetchAsset(BALANCE_ENDPOINT, "sk-x", {
		fetchImpl: async () => ({ ok: false, status: 503, text: async () => "down" })
	});
	assert.equal(server.error, "http");
	const down = await fetchAsset(BALANCE_ENDPOINT, "sk-x", {
		fetchImpl: async () => {
			throw new Error("ECONNREFUSED");
		}
	});
	assert.equal(down.error, "unreachable");
	const garbage = await fetchAsset(BALANCE_ENDPOINT, "sk-x", {
		fetchImpl: async () => ({ ok: true, status: 200, text: async () => "<html>" })
	});
	assert.equal(garbage.error, "parse");
});

test("planEndpoint resolves regions and defaults to the China cluster", () => {
	assert.equal(planEndpoint("cn"), PLAN_ENDPOINTS.cn);
	assert.equal(planEndpoint("SGP"), PLAN_ENDPOINTS.sgp);
	assert.equal(planEndpoint("ams"), PLAN_ENDPOINTS.ams);
	assert.equal(planEndpoint(undefined), PLAN_ENDPOINTS.cn);
	assert.equal(planEndpoint("nope"), PLAN_ENDPOINTS.cn);
	assert.ok(planEndpoint("cn").startsWith("https://token-plan-cn."));
});

test("resolveMimoKey prefers the explicit config value then walks the refs", async () => {
	const store = { MIMO_API_KEY: "sk-stored", MIMO_TOKEN_PLAN_KEY: "tp-stored" };
	const credentials = {
		resolve: async (ref) => (store[ref] ? { value: store[ref] } : undefined)
	};
	// Explicit config wins over the store.
	assert.equal(await resolveMimoKey(credentials, " sk-explicit ", ["MIMO_API_KEY"]), "sk-explicit");
	// Blank config counts as absent.
	assert.equal(await resolveMimoKey(credentials, "   ", ["MIMO_API_KEY"]), "sk-stored");
	// First non-empty ref in order wins; misses and throws are skipped.
	assert.equal(
		await resolveMimoKey(credentials, undefined, ["MISSING", "MIMO_TOKEN_PLAN_KEY", "ALSO_MISSING"]),
		"tp-stored"
	);
	// No store at all → undefined (the route then reports `no-key`).
	assert.equal(await resolveMimoKey(undefined, undefined, ["MIMO_API_KEY"]), undefined);
	const broken = {
		resolve: async () => {
			throw new Error("denied");
		}
	};
	assert.equal(await resolveMimoKey(broken, "", ["MIMO_API_KEY"]), undefined);
});
