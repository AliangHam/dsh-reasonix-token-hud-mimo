/**
 * reasonix-token-hud — host half.
 *
 * Registers one client-visible session projection, `usageMeter`, next to the
 * token-meter units the shell already folds. `usageMeter` keeps the same
 * replacement semantics as `tokenUsage` but splits the totals by
 * provider/model and by DeepSeek peak/off-peak tier, so the browser can price
 * a session that crossed the peak boundary exactly instead of pricing every
 * token at "now". The fold lives in ./fold.js.
 *
 * It also owns the official Xiaomi MiMo asset route `/api/mimo-hud` (./mimo.js):
 * the browser cannot call `api.xiaomimimo.com` / `token-plan-*.xiaomimimo.com`
 * directly (no CORS headers), so the host fetches pay-as-you-go balance and
 * Token Plan occupancy here and serves them same-origin to the client.
 *
 * The projection is optional composition: without `sessionProjections` the
 * plugin simply contributes nothing and the client falls back to the built-in
 * `tokenUsage` totals. The asset route is optional too: without `webServer`
 * (headless hosts) only the balance/plan cards are unavailable.
 */
import { applyEvent, createView, initialState } from "./fold.js";
import {
	BALANCE_ENDPOINT,
	BALANCE_KEY_REFS,
	PLAN_KEY_REFS,
	fetchAsset,
	parseBalance,
	parseTokenPlan,
	planEndpoint,
	resolveMimoKey
} from "./mimo.js";

/** Cordis plugin name. */
export const name = "reasonix-token-hud";

/** The projection key the client reads through `useProjection`. */
const KEY = "usageMeter";

/** Bump together with any change to the serialized state shape. */
const STATE_VERSION = 1;

/** The same-origin asset route the browser half polls. */
export const MIMO_ROUTE = "/api/mimo-hud";

/** Asset results stay fresh for five minutes; `?refresh=1` bypasses the cache. */
const ASSET_TTL_MS = 5 * 60 * 1000;

/**
 * The projection registry only ever calls `.parse`, on cached state and on the
 * view. The fold is already total and JSON-shaped, so a pass-through schema is
 * enough and keeps this package dependency-free.
 */
const passThrough = { parse: (value) => value };

/**
 * Register the projection whenever the projection registry is composed, and
 * the same-origin MiMo asset route whenever a web server is composed.
 * @param ctx - Host root context.
 * @param config - row config: `mimoApiKey` (sk-), `mimoTokenPlanKey` (tp-),
 *   `mimoPlanRegion` (`cn` | `sgp` | `ams`, default `cn`). All optional; the
 *   credential store (`MIMO_API_KEY`, `MIMO_TOKEN_PLAN_KEY`, …) is the fallback.
 */
export function apply(ctx, config) {
  ctx.inject(["sessionProjections"], (scoped) => {
    scoped.effect(
      () =>
        scoped.sessionProjections.register({
          key: KEY,
          stateVersion: STATE_VERSION,
          stateSchema: passThrough,
          init: (header) => initialState(header),
          apply: (state, event) => applyEvent(state, event),
          wire: {
            viewSchema: passThrough,
            view: createView(),
          },
        }),
      "reasonix-token-hud: usageMeter projection",
    );
  });

  ctx.inject(["webServer"], (web) => {
    web.effect(
      () => registerAssetRoute(web, config, ctx),
      "reasonix-token-hud: /api/mimo-hud route",
    );
  });
}

/**
 * Build the asset route handler with a five-minute result cache.
 * `web` is the scope carrying `webServer`; `config` is the row config above.
 * Exported for the Node tests, which drive it with a stub web server.
 * @param web - scope exposing `webServer.register`.
 * @param config - plugin row config (may be undefined).
 * @param hostCtx - host root context, used to read the credential store.
 * @returns the disposer returned by `webServer.register`.
 */
export function registerAssetRoute(web, config, hostCtx) {
  const row = config !== null && typeof config === "object" ? config : {};
  let cached = { at: 0, value: null };
  let inflight = null;

  const credentials = () => {
    try {
      return typeof hostCtx?.get === "function" ? hostCtx.get("credentials") : undefined;
    } catch {
      return undefined;
    }
  };

  /**
   * Load both assets once, cache the combined payload for five minutes.
   * @param force - `?refresh=1` bypasses the cache.
   * @returns `{ balance, plan, errors, fetchedAt }`.
   */
  const load = (force) => {
    const now = Date.now();
    if (!force && cached.value !== null && now - cached.at < ASSET_TTL_MS) {
      return Promise.resolve(cached.value);
    }
    if (inflight !== null) return inflight;
    inflight = (async () => {
      const errors = {};
      let balance = null;
      let plan = null;

      const balanceKey = await resolveMimoKey(credentials(), row.mimoApiKey, BALANCE_KEY_REFS);
      if (balanceKey === undefined) {
        errors.balance = "no-key";
      } else {
        const outcome = await fetchAsset(BALANCE_ENDPOINT, balanceKey);
        if (outcome.error !== undefined) errors.balance = outcome.error;
        else {
          balance = parseBalance(outcome.data);
          if (balance === null) errors.balance = "parse";
        }
      }

      const planKey = await resolveMimoKey(credentials(), row.mimoTokenPlanKey, PLAN_KEY_REFS);
      if (planKey === undefined) {
        errors.plan = "no-key";
      } else {
        const outcome = await fetchAsset(planEndpoint(row.mimoPlanRegion), planKey);
        if (outcome.error !== undefined) errors.plan = outcome.error;
        else {
          plan = parseTokenPlan(outcome.data);
          if (plan === null) errors.plan = "parse";
        }
      }

      const value = { balance, plan, errors, fetchedAt: Date.now() };
      cached = { at: Date.now(), value };
      return value;
    })().finally(() => {
      inflight = null;
    });
    return inflight;
  };

  return web.webServer.register({
    kind: "exact",
    path: MIMO_ROUTE,
    handler: async (req, res) => {
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "method" }));
        return;
      }
      const force = new URL(req.url ?? MIMO_ROUTE, "http://localhost").searchParams.get("refresh") === "1";
      try {
        const value = await load(force);
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(value));
      } catch {
        res.writeHead(502, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ balance: null, plan: null, errors: { balance: "unreachable", plan: "unreachable" } }));
      }
    },
  });
}
