import assert from "node:assert/strict";
import test from "node:test";

import { apply, name, registerAssetRoute } from "../lib/index.js";

/** Collect the registrations one `apply(ctx)` makes against a fake host. */
function boot(config) {
	const projections = [];
	const routes = [];
	const scope = {
		effect: (factory) => {
			const dispose = factory();
			assert.equal(typeof dispose, "function");
			return dispose;
		},
		sessionProjections: {
			register: (definition) => {
				projections.push(definition);
				return () => {};
			}
		},
		webServer: {
			register: (route) => {
				routes.push(route);
				return () => {};
			}
		}
	};
	apply(
		{
			inject: (deps, callback) => {
				assert.ok(
					deps.includes("sessionProjections") || deps.includes("webServer"),
					"only known services are injected: " + JSON.stringify(deps)
				);
				callback(scope);
			},
			get: () => undefined
		},
		config
	);
	return { projections, routes };
}

test("the host half registers exactly one client-visible projection", () => {
	const { projections } = boot();
	assert.equal(name, "reasonix-token-hud");
	assert.equal(projections.length, 1);
	const definition = projections[0];
	assert.equal(definition.key, "usageMeter");
	assert.equal(definition.stateVersion, 1);
	assert.equal(typeof definition.init, "function");
	assert.equal(typeof definition.apply, "function");
	assert.equal(typeof definition.wire.view, "function");
	assert.equal(definition.stateSchema.parse({ any: "thing" }).any, "thing");
});

test("the host half registers the same-origin MiMo asset route", () => {
	const { routes } = boot({ mimoApiKey: "", mimoTokenPlanKey: "", mimoPlanRegion: "cn" });
	assert.equal(routes.length, 1);
	assert.equal(routes[0].path, "/api/mimo-hud");
	assert.equal(routes[0].kind, "exact");
	assert.equal(typeof routes[0].handler, "function");
});

test("the asset route answers with both assets and classifies a missing key", async () => {
	const { routes } = boot({});
	const route = routes[0];
	const request = { method: "GET", url: "/api/mimo-hud" };
	const chunks = [];
	const response = {
		writeHead: (status) => {
			this.status = status;
		},
		end: (body) => chunks.push(body)
	};
	let status = null;
	response.writeHead = (value) => {
		status = value;
	};
	await route.handler(request, response);
	assert.equal(status, 200);
	const payload = JSON.parse(chunks.join(""));
	// No keys configured in this boot: both sides report `no-key`, zero requests.
	assert.equal(payload.balance, null);
	assert.equal(payload.plan, null);
	assert.equal(payload.errors.balance, "no-key");
	assert.equal(payload.errors.plan, "no-key");
	assert.equal(typeof payload.fetchedAt, "number");
});

test("the asset route rejects non-GET methods", async () => {
	const { routes } = boot({});
	let status = null;
	const response = {
		writeHead: (value) => {
			status = value;
		},
		end: () => {}
	};
	await routes[0].handler({ method: "POST", url: "/api/mimo-hud" }, response);
	assert.equal(status, 405);
});

test("registerAssetRoute works without a credential store", async () => {
	const registered = [];
	const disposer = registerAssetRoute(
		{ webServer: { register: (route) => (registered.push(route), () => {}) } },
		undefined,
		{}
	);
	assert.equal(typeof disposer, "function");
	assert.equal(registered.length, 1);
});

test("the registered fold produces a JSON-serializable wire value", () => {
	const { projections } = boot();
	const definition = projections[0];
	let state = definition.init({ createdAt: 1 });
	state = definition.apply(state, {
		type: "request/header",
		time: 2,
		data: { header: { config: { provider: "deepseek-account", model: "deepseek-flash" } } }
	});
	state = definition.apply(state, {
		type: "assistant/message",
		time: Date.parse("2026-11-02T02:00:00Z"),
		data: { turn: 1, step: 1, usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 90 } }
	});
	const value = definition.wire.view(state);
	assert.equal(value.totals.uncachedInput, 10);
	assert.equal(value.totals.cacheRead, 90);
	assert.equal(value.totals.requests, 1);
	assert.equal(value.buckets.length, 1);
	assert.equal(value.buckets[0].tier, "peak");
	assert.equal(JSON.parse(JSON.stringify(value)).buckets[0].model, "deepseek-flash");
});
