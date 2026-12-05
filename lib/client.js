// reasonix-token-hud — client half (browser bundle).
//
// Adds one right-sidebar tab ("用量与费用") plus a compact live cost pill in the
// Conversation header. Every number is read from Session projections, so the
// HUD re-renders as the Host folds new events and needs no polling:
//
//   · usageMeter       — this plugin's Host unit: totals split by provider/model
//                        and by peak/off-peak tier (needed for exact pricing).
//   · tokenUsage       — dsh-token-meter totals; the fallback when the Host half
//                        is not composed.
//   · contextPressure  — prompt size and context window of the latest request.
//   · contextBreakdown — heuristic system/tools/message composition.
//
// Bundle format: the shell's __ModuleLoader__ CommonJS-style wrapper; only
// 'react' is required. No build step — this file is served raw.
window.__ModuleLoader__.load({
	id: "reasonix-token-hud",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		const React = require("react");
		const h = React.createElement;
		const { useEffect, useMemo, useState } = React;

		const ID = "reasonix-token-hud";
		const KIND = "reasonix-token-hud";
		const RATES_KEY = "reasonix-token-hud/rates/v1";
		const RATES_EVENT = "reasonix-token-hud:rates";
		const MIMO_ROUTE = "/api/mimo-hud";

		// Account balance rides the first-party account controller
		// (ctx.remote.account.getBalance) — the same numbers Settings → Account
		// shows. Signed-out or API-key-only compositions return no balance and the
		// dock chip simply stays hidden.
		const BALANCE_POLL_MS = 300000;
		// Official asset polling (the host route caches for the same interval).
		const ASSET_POLL_MS = 300000;

		/**
		 * Official Xiaomi MiMo pay-as-you-go list prices, per million tokens
		 * (<https://mimo.mi.com/docs/zh-CN/pricing>, real-time inference).
		 * Cache write is limited-time free; MiMo has no peak/off-peak tiers, so
		 * official buckets are never halved. `null` model keys mean "no match".
		 */
		const MIMO_PRICES = {
			CNY: {
				"mimo-v2.6-flash": { input: 1, cacheRead: 0.02, cacheWrite: 0, output: 2 },
				"mimo-v2.6-pro": { input: 3, cacheRead: 0.025, cacheWrite: 0, output: 6 },
				"mimo-v2.6-pro-ultraspeed": { input: 30, cacheRead: 0.25, cacheWrite: 0, output: 60 }
			},
			USD: {
				"mimo-v2.6-flash": { input: 0.14, cacheRead: 0.0028, cacheWrite: 0, output: 0.28 },
				"mimo-v2.6-pro": { input: 0.435, cacheRead: 0.0036, cacheWrite: 0, output: 0.87 },
				"mimo-v2.6-pro-ultraspeed": { input: 4.35, cacheRead: 0.036, cacheWrite: 0, output: 8.7 }
			}
		};

		const CURRENCY_SYMBOL = { CNY: "¥", USD: "$" };

		/**
		 * Fallback rates for models outside the official table (relays, older
		 * ids), one set per currency; mirrors the official flash price so an
		 * unknown MiMo-family model still lands close to reality.
		 */
		const DEFAULT_FALLBACK = {
			CNY: { input: 1, cacheRead: 0.02, cacheWrite: 0, output: 2, offPeakHalf: false },
			USD: { input: 0.14, cacheRead: 0.0028, cacheWrite: 0, output: 0.28, offPeakHalf: false }
		};

		/** Display currency of every money figure; switched from the settings card. */
		let displayCurrency = "CNY";

		/** Kept for tests and the "reset" button: official flash price in CNY. */
		const DEFAULT_RATES = { ...DEFAULT_FALLBACK.CNY };

		const COLORS = {
			input: "#4c8cff",
			cacheRead: "#2fb673",
			cacheWrite: "#a06bff",
			output: "#f59e42"
		};

		// ── styles ───────────────────────────────────────────────────────────
		const CSS_TAG = "reasonix-token-hud/panel";
		if (typeof document !== "undefined") {
			const existing = document.querySelector("style[data-plugin-css=" + JSON.stringify(CSS_TAG) + "]");
			const tag = existing === null ? document.createElement("style") : existing;
			tag.dataset.pluginCss = CSS_TAG;
			tag.textContent = [
				".uh-root{display:flex;flex-direction:column;gap:12px;height:100%;box-sizing:border-box;overflow:auto;padding:16px 14px 28px;color:var(--dsw-alias-label-primary,#e6e6e6);font-size:13px;line-height:1.45;scrollbar-width:thin}",
				".uh-head{display:flex;align-items:center;justify-content:space-between;gap:10px}",
				".uh-eyebrow{display:flex;align-items:center;gap:7px;color:var(--dsw-alias-label-secondary,#9aa0a8);font-size:11.5px;letter-spacing:.03em}",
				".uh-dot{width:6px;height:6px;border-radius:50%;background:#2fb673;box-shadow:0 0 0 3px rgba(47,182,115,.16);flex:none}",
				".uh-dot.uh-idle{background:var(--dsw-alias-label-tertiary,#8a8f98);box-shadow:none;opacity:.7}",
				".uh-title{max-width:62%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-tertiary,#8a8f98);font-size:11.5px}",
				".uh-hero{display:flex;flex-direction:column;gap:1px;padding:2px 0 4px}",
				".uh-cost{font-size:32px;font-weight:650;line-height:1.08;letter-spacing:-.02em;font-variant-numeric:tabular-nums}",
				".uh-cost.uh-zero{color:var(--dsw-alias-label-tertiary,#8a8f98);font-weight:550}",
				".uh-sub{color:var(--dsw-alias-label-tertiary,#8a8f98);font-size:11.5px}",
				".uh-card{background:var(--dsw-alias-bg-layer-1,rgba(127,127,127,.06));border:.5px solid var(--dsw-alias-border-l3,rgba(127,127,127,.18));border-radius:10px;padding:11px 12px;display:flex;flex-direction:column;gap:9px}",
				".uh-card-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px}",
				".uh-card-title{font-size:11.5px;font-weight:600;color:var(--dsw-alias-label-secondary,#9aa0a8);letter-spacing:.02em}",
				".uh-card-aside{font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8f98);font-variant-numeric:tabular-nums}",
				".uh-bar{height:6px;border-radius:3px;background:rgba(127,127,127,.16);overflow:hidden;display:flex}",
				".uh-bar>i{display:block;height:100%;min-width:0;transition:width .25s ease}",
				".uh-bar.uh-warn>i{background:#f0a33a!important}",
				".uh-bar.uh-danger>i{background:#e5484d!important}",
				".uh-context-nums{display:flex;align-items:baseline;justify-content:space-between;font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8a8f98);font-variant-numeric:tabular-nums}",
				".uh-context-nums b{color:var(--dsw-alias-label-primary,#e6e6e6);font-weight:600;font-size:12px}",
				".uh-grid{display:grid;grid-template-columns:1fr 1fr;gap:7px}",
				".uh-cell{border:.5px solid var(--dsw-alias-border-l3,rgba(127,127,127,.18));border-radius:8px;padding:7px 9px;display:flex;flex-direction:column;gap:1px;min-width:0}",
				".uh-cell b{font-size:14px;font-weight:600;font-variant-numeric:tabular-nums;line-height:1.25}",
				".uh-cell span{font-size:10.5px;color:var(--dsw-alias-label-tertiary,#8a8f98);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
				".uh-row{display:flex;align-items:center;gap:8px;font-size:11.5px;min-height:20px}",
				".uh-row .uh-name{flex:1;display:flex;align-items:center;gap:6px;min-width:0;color:var(--dsw-alias-label-secondary,#9aa0a8)}",
				".uh-row .uh-name span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
				".uh-swatch{width:7px;height:7px;border-radius:2px;flex:none}",
				".uh-row .uh-num{color:var(--dsw-alias-label-tertiary,#8a8f98);font-variant-numeric:tabular-nums;min-width:54px;text-align:right}",
				".uh-row .uh-amt{font-variant-numeric:tabular-nums;min-width:64px;text-align:right;color:var(--dsw-alias-label-primary,#e6e6e6)}",
				".uh-tag{display:inline-flex;align-items:center;height:16px;padding:0 5px;border-radius:4px;font-size:10px;line-height:1;background:rgba(127,127,127,.14);color:var(--dsw-alias-label-tertiary,#8a8f98);flex:none}",
				".uh-tag.uh-peak{background:rgba(245,158,66,.14);color:#e08a2e}",
				".uh-tag.uh-off{background:rgba(47,182,115,.14);color:#2a9d67}",
				".uh-saving{display:flex;align-items:center;gap:6px;font-size:11px;color:#2a9d67}",
				".uh-models{display:flex;flex-direction:column;gap:6px}",
				".uh-model{display:flex;flex-direction:column;gap:3px;padding:6px 0;border-top:.5px solid var(--dsw-alias-border-l3,rgba(127,127,127,.14))}",
				".uh-model:first-child{border-top:none;padding-top:0}",
				".uh-model-head{display:flex;align-items:center;gap:6px;font-size:11.5px}",
				".uh-model-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary,#e6e6e6)}",
				".uh-model-cost{font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary,#9aa0a8)}",
				".uh-model-sub{display:flex;align-items:center;gap:8px;font-size:10.5px;color:var(--dsw-alias-label-tertiary,#8a8f98);font-variant-numeric:tabular-nums}",
				".uh-settings{border-top:.5px solid var(--dsw-alias-border-l3,rgba(127,127,127,.14));padding-top:10px}",
				".uh-settings>summary{cursor:pointer;list-style:none;display:flex;align-items:center;gap:6px;color:var(--dsw-alias-label-secondary,#9aa0a8);font-size:11.5px;user-select:none}",
				".uh-settings>summary::-webkit-details-marker{display:none}",
				".uh-settings>summary::before{content:\"\\2699\";font-size:11px;opacity:.8}",
				".uh-settings>summary::after{content:\"\\2304\";margin-left:auto;font-size:10px;opacity:.6;transition:transform .2s ease}",
				".uh-settings[open]>summary::after{transform:rotate(180deg)}",
				".uh-fields{display:grid;grid-template-columns:1fr 1fr 1fr;gap:7px;margin-top:10px}",
				".uh-field label{display:block;font-size:10px;color:var(--dsw-alias-label-tertiary,#8a8f98);margin-bottom:3px;white-space:nowrap}",
				".uh-field input{width:100%;box-sizing:border-box;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.08));border:.5px solid var(--dsw-alias-border-l3,rgba(127,127,127,.2));border-radius:6px;color:inherit;font:inherit;font-size:12px;padding:4px 6px;font-variant-numeric:tabular-nums}",
				".uh-check{display:flex;align-items:center;gap:7px;margin-top:9px;font-size:11px;color:var(--dsw-alias-label-secondary,#9aa0a8)}",
				".uh-check input{accent-color:#4c8cff;margin:0}",
				".uh-reset{align-self:flex-start;border:none;background:none;color:var(--dsw-alias-label-tertiary,#8a8f98);font:inherit;font-size:10.5px;padding:0;cursor:pointer;text-decoration:underline;text-underline-offset:2px}",
				".uh-reset:hover{color:var(--dsw-alias-label-primary,#e6e6e6)}",
				".uh-note{font-size:10.5px;line-height:1.55;color:var(--dsw-alias-label-tertiary,#8a8f98)}",
				".uh-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;height:100%;min-height:220px;padding:24px;text-align:center;color:var(--dsw-alias-label-tertiary,#8a8f98)}",
				".uh-empty b{color:var(--dsw-alias-label-secondary,#9aa0a8);font-size:13px;font-weight:600}",
				".uh-empty span{font-size:11.5px;line-height:1.6;max-width:260px}",
				".uh-empty svg{width:30px;height:30px;opacity:.55;margin-bottom:2px}",
				".uh-pill{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 8px;border-radius:7px;border:.5px solid var(--dsw-alias-border-l3,rgba(127,127,127,.2));background:transparent;color:var(--dsw-alias-label-secondary,#9aa0a8);font:inherit;font-size:11.5px;font-variant-numeric:tabular-nums;cursor:pointer;white-space:nowrap}",
				".uh-pill:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.1));color:var(--dsw-alias-label-primary,#e6e6e6)}",
				".uh-pill:focus-visible{outline:2px solid #4c8cff;outline-offset:1px}",
				".uh-pill.uh-pill-on{background:rgba(76,140,255,.16);border-color:rgba(76,140,255,.5);color:var(--dsw-alias-label-primary,#e6e6e6)}",
				".uh-pill svg{width:12px;height:12px;flex:none;opacity:.85}",
				// Composer-dock balance chip: mirrors ui-chat's StatsPills metrics so the
				// chip sits on the same 20px line as 「缓存命中」 rather than inventing a
				// second row style.
				".uhq-anchor{min-width:0;font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);line-height:calc(20px + var(--dsh-content-font-delta-secondary,0px));display:inline-flex}",
				".uhq-pill{box-sizing:border-box;border-radius:var(--dsw-radius-sm);max-width:100%;color:var(--dsw-alias-label-tertiary);font:inherit;font-variant-numeric:tabular-nums;line-height:inherit;white-space:nowrap;background:0 0;border:none;align-items:center;gap:6px;padding:1px 8px;display:inline-flex;cursor:pointer}",
				".uhq-pill:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}",
				".uhq-pill.uhq-low{color:#e08a2e}",
				".uhq-pill.uhq-critical{color:#e5484d}",
				".uhq-pill svg{flex:none;width:14px;height:14px}",
				".uhq-label{text-overflow:ellipsis;min-width:0;overflow:hidden}",
				"@media (max-width:520px){.uh-root{padding:12px 10px 24px}.uh-cost{font-size:28px}}"
			].join("");
			if (existing === null) document.head.appendChild(tag);
		}

		// ── formatting ───────────────────────────────────────────────────────
		/** Compact token count: 1,234 · 12.3K · 1.25M · 2.4B. */
		function fmtTokens(value) {
			const n = Number(value) || 0;
			const abs = Math.abs(n);
			if (abs >= 1e9) return trim(n / 1e9, 2) + "B";
			if (abs >= 1e6) return trim(n / 1e6, 2) + "M";
			if (abs >= 1e4) return trim(n / 1e3, 1) + "K";
			return Math.round(n).toLocaleString("en-US");
		}

		function trim(value, digits) {
			return value.toFixed(digits).replace(/\.0+$/, "").replace(/(\.\d*?)0+$/, "$1");
		}

		/** Money amount in the active display currency (CNY by default). */
		function fmtCost(value) {
			const n = Number(value) || 0;
			const symbol = CURRENCY_SYMBOL[displayCurrency] ?? "¥";
			if (n === 0) return symbol + "0.00";
			if (Math.abs(n) < 0.0001) return symbol + n.toFixed(6);
			if (Math.abs(n) < 0.01) return symbol + n.toFixed(4);
			if (Math.abs(n) < 1) return symbol + n.toFixed(3);
			return symbol + n.toFixed(2);
		}

		function fmtPct(value) {
			const n = Number(value) || 0;
			return (n >= 10 ? n.toFixed(0) : n.toFixed(1)) + "%";
		}

		function totalTokensOf(totals) {
			if (!totals) return 0;
			return (
				(Number(totals.uncachedInput) || 0) +
				(Number(totals.cacheRead) || 0) +
				(Number(totals.cacheWrite) || 0) +
				(Number(totals.output) || 0)
			);
		}

		// ── account balance (dsh-key-usage integration) ──────────────────────
		function numberOrNull(value) {
			if (value === null || value === undefined || value === "") return null;
			const n = Number(value);
			return Number.isFinite(n) ? n : null;
		}

		/** CNY/USD amount with the symbol in front; two decimals is the billing precision. */
		function fmtMoney(amount, currency) {
			const n = Number(amount);
			if (!Number.isFinite(n)) return "—";
			const code = typeof currency === "string" ? currency.toUpperCase() : "";
			const symbol = code === "USD" ? "$" : code === "" || code === "CNY" ? "¥" : code + " ";
			const text = Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
			return (n < 0 ? "-" : "") + symbol + text;
		}

		/**
		 * Fold the account controller's balance value into one display number.
		 * `value` holds topped-up wallets, `bonusWallets` the granted ones; the
		 * account page treats either as spendable, so the chip shows their sum and
		 * keeps the split for the tooltip. CNY wins when both currencies exist.
		 * @param state - `{ status: "ready", value, bonusWallets }` or a failure value.
		 * @returns a normalized balance, or null when nothing is spendable.
		 */
		function pickBalance(state) {
			if (!state || state.status !== "ready" || !Array.isArray(state.value)) return null;
			const wallets = state.value
				.map((wallet) => ({ currency: wallet?.currency, amount: numberOrNull(wallet?.balance) }))
				.filter((wallet) => wallet.amount !== null);
			if (wallets.length === 0) return null;
			const chosen = wallets.find((wallet) => wallet.currency === "CNY") ?? wallets[0];
			const gift = (Array.isArray(state.bonusWallets) ? state.bonusWallets : [])
				.filter((wallet) => wallet?.currency === chosen.currency)
				.reduce((sum, wallet) => sum + (numberOrNull(wallet.balance) ?? 0), 0);
			return {
				provider: null,
				currency: chosen.currency,
				topUp: chosen.amount,
				gift: gift > 0 ? gift : null,
				amount: chosen.amount + gift,
				fetchedAt: Date.now()
			};
		}

		// ── tier + pricing ───────────────────────────────────────────────────
		/** Same rule as the Host fold: Beijing weekdays 09–12 and 14–18 are peak. */
		function tierAt(time) {
			const t = typeof time === "number" && Number.isFinite(time) ? time : Date.now();
			const d = new Date(t + 8 * 60 * 60 * 1000);
			const day = d.getUTCDay();
			if (day === 0 || day === 6) return "off";
			const minutes = d.getUTCHours() * 60 + d.getUTCMinutes();
			const peak = (minutes >= 9 * 60 && minutes < 12 * 60) || (minutes >= 14 * 60 && minutes < 18 * 60);
			return peak ? "peak" : "off";
		}

		/**
		 * Normalize the persisted settings: `{ currency, sets: { CNY, USD } }`.
		 * Each currency keeps its own editable fallback rates, so switching the
		 * display currency never discards the numbers typed for the other one.
		 * Legacy flat shapes (just `input`/`cacheRead`/…) load into the CNY set.
		 */
		function normalizeRates(raw) {
			const source = raw && typeof raw === "object" ? raw : {};
			const currency = source.currency === "USD" ? "USD" : "CNY";
			const number = (value, fallback) => {
				const n = Number(value);
				return Number.isFinite(n) && n >= 0 ? n : fallback;
			};
			const oneSet = (code) => {
				// Legacy storage kept the rates at the top level; they belong to CNY.
				const bag = code === "CNY" && source.sets === undefined ? source : (source.sets?.[code] ?? {});
				const base = DEFAULT_FALLBACK[code];
				return {
					input: number(bag.input, base.input),
					cacheRead: number(bag.cacheRead, base.cacheRead),
					cacheWrite: number(bag.cacheWrite, base.cacheWrite),
					output: number(bag.output, base.output),
					offPeakHalf: bag.offPeakHalf === undefined ? base.offPeakHalf : bag.offPeakHalf === true
				};
			};
			return { currency, sets: { CNY: oneSet("CNY"), USD: oneSet("USD") } };
		}

		/** The flat rate bag priced against when the model has no official price. */
		function activeRates(settings) {
			return settings.sets?.[settings.currency] ?? DEFAULT_FALLBACK[settings.currency] ?? DEFAULT_RATES;
		}

		function loadRates() {
			try {
				const parsed = JSON.parse(localStorage.getItem(RATES_KEY) || "null");
				return normalizeRates(parsed);
			} catch {
				return normalizeRates(null);
			}
		}

		function persistRates(settings) {
			try {
				localStorage.setItem(RATES_KEY, JSON.stringify(settings));
			} catch {
				// A locked-down storage area only costs us persistence.
			}
		}

		/**
		 * Settings shared by the panel, the header pill and the dock chip; panel
		 * edits pulse the other surfaces. Also pins `displayCurrency`, which
		 * `fmtCost` reads — set synchronously so the first render already uses the
		 * persisted currency.
		 */
		function useRates() {
			const [settings, setSettings] = useState(loadRates);
			displayCurrency = settings.currency === "USD" ? "USD" : "CNY";
			useEffect(() => {
				const onChange = () => setSettings(loadRates());
				window.addEventListener(RATES_EVENT, onChange);
				return () => window.removeEventListener(RATES_EVENT, onChange);
			}, []);
			const update = (next) => {
				const normalized = normalizeRates(next);
				setSettings(normalized);
				persistRates(normalized);
				window.dispatchEvent(new Event(RATES_EVENT));
			};
			return [settings, update];
		}

		/**
		 * One shared balance source for the dock chip. The first subscriber starts
		 * a five-minute poll; the last one stops it. `configure` supplies the
		 * account query — the account Remote namespace is optional composition, so
		 * a signed-out or API-key-only deployment simply never yields a balance.
		 */
		function createBalanceStore() {
			let snapshot = {
				status: "idle",
				amount: null,
				currency: "CNY",
				topUp: null,
				gift: null,
				fetchedAt: null,
				provider: null,
				refreshing: false
			};
			const listeners = new Set();
			let timer = null;
			let inflight = null;
			let refs = 0;
			let source = null;
			const emit = (next) => {
				snapshot = next;
				for (const listener of listeners) listener(snapshot);
			};
			const load = (force) => {
				if (inflight !== null) return inflight;
				if (typeof source !== "function") {
					emit({ ...snapshot, status: "unavailable", refreshing: false });
					return Promise.resolve();
				}
				if (force) emit({ ...snapshot, refreshing: true });
				inflight = (async () => {
					try {
						const outcome = await source();
						const value = outcome && outcome.ok === true ? outcome.value : null;
						if (value === null) {
							// Signed out, or the account controller refused the read.
							emit({ ...snapshot, status: snapshot.amount === null ? "unavailable" : snapshot.status, refreshing: false });
							return;
						}
						const picked = pickBalance(value);
						if (picked === null) {
							const next =
								snapshot.amount !== null ? snapshot.status : value.status === "ready" ? "empty" : "unavailable";
							emit({ ...snapshot, status: next, refreshing: false });
							return;
						}
						emit({ ...picked, status: "ready", refreshing: false });
					} catch {
						emit({ ...snapshot, status: snapshot.amount === null ? "unavailable" : snapshot.status, refreshing: false });
					} finally {
						inflight = null;
					}
				})();
				return inflight;
			};
			return {
				configure(loader) {
					source = typeof loader === "function" ? loader : null;
					if (source !== null && refs > 0 && snapshot.status === "unavailable") void load(false);
				},
				get: () => snapshot,
				subscribe(listener) {
					listeners.add(listener);
					return () => listeners.delete(listener);
				},
				start() {
					refs += 1;
					if (refs !== 1) return;
					void load(false);
					timer = setInterval(() => {
						void load(false);
					}, BALANCE_POLL_MS);
				},
				stop() {
					refs = Math.max(0, refs - 1);
					if (refs === 0 && timer !== null) {
						clearInterval(timer);
						timer = null;
					}
				},
				refresh(force) {
					return load(force === true);
				}
			};
		}

		const balanceStore = createBalanceStore();

		function useBalance() {
			const [snapshot, setSnapshot] = useState(() => balanceStore.get());
			useEffect(() => {
				const unsubscribe = balanceStore.subscribe(setSnapshot);
				balanceStore.start();
				return () => {
					unsubscribe();
					balanceStore.stop();
				};
			}, []);
			return [snapshot, (force) => balanceStore.refresh(force)];
		}

		/**
		 * Official MiMo assets (pay-as-you-go balance + Token Plan occupancy)
		 * from the host's `/api/mimo-hud` route. Same shared-store pattern as
		 * `balanceStore`: first subscriber starts a five-minute poll, last one
		 * stops it; `refresh(true)` bypasses the host cache via `?refresh=1`.
		 * A host without the route (older build, headless) reports `unavailable`
		 * and both cards stay hidden.
		 */
		function createAssetStore() {
			let snapshot = {
				status: "idle", // idle | ready | unavailable
				balance: null, // { amount, cash, gift, credit, currency, available }
				plan: null, // { planCode, total, used, remaining, percent, startAt, endAt }
				errors: {},
				fetchedAt: null,
				refreshing: false
			};
			const listeners = new Set();
			let timer = null;
			let inflight = null;
			let refs = 0;
			const emit = (next) => {
				snapshot = next;
				for (const listener of listeners) listener(snapshot);
			};
			const load = (force) => {
				if (inflight !== null) return inflight;
				if (force) emit({ ...snapshot, refreshing: true });
				inflight = (async () => {
					try {
						const url = MIMO_ROUTE + (force === true ? "?refresh=1" : "");
						const response = await fetch(url, { headers: { accept: "application/json" } });
						if (!response.ok) throw new Error("http " + response.status);
						const value = await response.json();
						emit({
							status: "ready",
							balance: value.balance ?? null,
							plan: value.plan ?? null,
							errors: value.errors ?? {},
							fetchedAt: value.fetchedAt ?? Date.now(),
							refreshing: false
						});
					} catch {
						emit({ ...snapshot, status: snapshot.status === "ready" ? "ready" : "unavailable", refreshing: false });
					} finally {
						inflight = null;
					}
				})();
				return inflight;
			};
			return {
				get: () => snapshot,
				subscribe(listener) {
					listeners.add(listener);
					return () => listeners.delete(listener);
				},
				start() {
					refs += 1;
					if (refs !== 1) return;
					void load(false);
					timer = setInterval(() => {
						void load(false);
					}, ASSET_POLL_MS);
				},
				stop() {
					refs = Math.max(0, refs - 1);
					if (refs === 0 && timer !== null) {
						clearInterval(timer);
						timer = null;
					}
				},
				refresh(force) {
					return load(force === true);
				}
			};
		}

		const assetStore = createAssetStore();

		function useAssets() {
			const [snapshot, setSnapshot] = useState(() => assetStore.get());
			useEffect(() => {
				const unsubscribe = assetStore.subscribe(setSnapshot);
				assetStore.start();
				return () => {
					unsubscribe();
					assetStore.stop();
				};
			}, []);
			return [snapshot, (force) => assetStore.refresh(force)];
		}

		/**
		 * Official MiMo list price for a model id, or null when the model is not
		 * in the table (relays, other vendors) — callers then fall back to the
		 * user's editable rates. Matched longest-first so `…-pro-ultraspeed`
		 * never lands on the plain pro price. Official prices carry no
		 * peak/off-peak tier, so `offPeakHalf` is forced off for them.
		 */
		function officialPriceFor(model, currency) {
			if (typeof model !== "string" || model === "") return null;
			const id = model.toLowerCase();
			const table = MIMO_PRICES[currency] ?? MIMO_PRICES.CNY;
			const key = id.includes("ultraspeed")
				? "mimo-v2.6-pro-ultraspeed"
				: id.includes("mimo-v2.6-pro")
					? "mimo-v2.6-pro"
					: id.includes("mimo-v2.6-flash")
						? "mimo-v2.6-flash"
						: null;
			if (key === null || table[key] === undefined) return null;
			return { ...table[key], offPeakHalf: false };
		}

		/** Resolve the rate bag one bucket is priced with: official first, else the user's fallback set. */
		function ratesForBucket(bucket, settings) {
			const currency = settings?.currency === "USD" ? "USD" : "CNY";
			return officialPriceFor(bucket?.model, currency) ?? activeRates(settings);
		}

		/** Price one (model, tier) bucket. Cache writes bill at their own rate (free on the MiMo list). */
		function bucketCost(bucket, rates) {
			const factor = bucket.tier === "off" && rates.offPeakHalf !== false ? 0.5 : 1;
			const cacheWriteRate = rates.cacheWrite !== undefined ? rates.cacheWrite : rates.input;
			const input = (Number(bucket.uncachedInput) || 0) * rates.input;
			const cacheRead = (Number(bucket.cacheRead) || 0) * rates.cacheRead;
			const cacheWrite = (Number(bucket.cacheWrite) || 0) * cacheWriteRate;
			const output = (Number(bucket.output) || 0) * rates.output;
			const scale = factor / 1e6;
			return {
				input: input * scale,
				cacheRead: cacheRead * scale,
				cacheWrite: cacheWrite * scale,
				output: output * scale,
				total: (input + cacheRead + cacheWrite + output) * scale,
				saved: Math.max(0, (Number(bucket.cacheRead) || 0) * (rates.input - rates.cacheRead)) * scale
			};
		}

		/**
		 * Price every bucket — each with its own model's official rate when there
		 * is one — and aggregate by category and model.
		 * @param buckets - usage buckets from the projection.
		 * @param settings - normalized settings (`{ currency, sets }`).
		 * @returns totals plus a `models` array sorted by token volume.
		 */
		function priceBuckets(buckets, settings) {
			const summary = {
				total: 0,
				saved: 0,
				cat: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
				peakTokens: 0,
				offTokens: 0,
				models: []
			};
			const byModel = new Map();
			for (const bucket of buckets) {
				const cost = bucketCost(bucket, ratesForBucket(bucket, settings));
				const tokens =
					(Number(bucket.uncachedInput) || 0) +
					(Number(bucket.cacheRead) || 0) +
					(Number(bucket.cacheWrite) || 0) +
					(Number(bucket.output) || 0);
				summary.total += cost.total;
				summary.saved += cost.saved;
				summary.cat.input += cost.input;
				summary.cat.cacheRead += cost.cacheRead;
				summary.cat.cacheWrite += cost.cacheWrite;
				summary.cat.output += cost.output;
				if (bucket.tier === "off") summary.offTokens += tokens;
				else summary.peakTokens += tokens;

				const name = typeof bucket.model === "string" && bucket.model !== "" ? bucket.model : "未知模型";
				let model = byModel.get(name);
				if (model === undefined) {
					model = { name, tokens: 0, cost: 0, peakTokens: 0, offTokens: 0 };
					byModel.set(name, model);
				}
				model.tokens += tokens;
				model.cost += cost.total;
				if (bucket.tier === "off") model.offTokens += tokens;
				else model.peakTokens += tokens;
			}
			summary.models = [...byModel.values()].sort((a, b) => b.tokens - a.tokens);
			return summary;
		}

		/**
		 * When the Host half is absent, reconstruct one bucket from the built-in
		 * `tokenUsage` totals, priced at the tier in force right now.
		 */
		function fallbackBuckets(usage) {
			if (!usage) return [];
			const bucket = {
				provider: null,
				model: null,
				tier: tierAt(Date.now()),
				uncachedInput: Number(usage.uncachedInputTokens) || 0,
				cacheRead: Number(usage.cacheReadTokens) || 0,
				cacheWrite: Number(usage.cacheWriteTokens) || 0,
				output: Number(usage.outputTokens) || 0
			};
			return totalTokensOf({
				uncachedInput: bucket.uncachedInput,
				cacheRead: bucket.cacheRead,
				cacheWrite: bucket.cacheWrite,
				output: bucket.output
			}) > 0
				? [bucket]
				: [];
		}

		function fallbackTotals(usage) {
			return {
				uncachedInput: Number(usage?.uncachedInputTokens) || 0,
				cacheRead: Number(usage?.cacheReadTokens) || 0,
				cacheWrite: Number(usage?.cacheWriteTokens) || 0,
				output: Number(usage?.outputTokens) || 0,
				requests: 0
			};
		}

		// ── small visuals ────────────────────────────────────────────────────
		function UsageGlyph() {
			return h(
				"svg",
				{ viewBox: "0 0 16 16", fill: "none", "aria-hidden": true },
				h("rect", { x: 1.5, y: 8.5, width: 3, height: 6, rx: 1, fill: "currentColor" }),
				h("rect", { x: 6.5, y: 4.5, width: 3, height: 10, rx: 1, fill: "currentColor", opacity: 0.7 }),
				h("rect", { x: 11.5, y: 1.5, width: 3, height: 13, rx: 1, fill: "currentColor", opacity: 0.45 })
			);
		}

		function WalletGlyph() {
			return h(
				"svg",
				{ viewBox: "0 0 16 16", fill: "none", "aria-hidden": true },
				h("rect", { x: 1.75, y: 3.75, width: 12.5, height: 8.5, rx: 2, stroke: "currentColor", strokeWidth: 1.2 }),
				h("path", { d: "M10.8 8h2.2", stroke: "currentColor", strokeWidth: 1.2, strokeLinecap: "round" }),
				h("circle", { cx: 11.7, cy: 8, r: 0.65, fill: "currentColor" })
			);
		}

		function Card(props) {
			return h(
				"div",
				{ className: "uh-card" },
				props.title === undefined
					? null
					: h(
							"div",
							{ className: "uh-card-head" },
							h("span", { className: "uh-card-title" }, props.title),
							props.aside === undefined ? null : h("span", { className: "uh-card-aside" }, props.aside)
						),
				props.children
			);
		}

		function TokenCell(props) {
			return h(
				"div",
				{ className: "uh-cell", title: props.exact },
				h("b", null, fmtTokens(props.value)),
				h("span", null, props.label)
			);
		}

		function CategoryRow(props) {
			return h(
				"div",
				{ className: "uh-row" },
				h(
					"span",
					{ className: "uh-name" },
					h("i", { className: "uh-swatch", style: { background: props.color } }),
					h("span", null, props.label)
				),
				h("span", { className: "uh-num" }, fmtTokens(props.tokens)),
				h("span", { className: "uh-amt" }, fmtCost(props.cost))
			);
		}

		// ── panel sections ───────────────────────────────────────────────────
		function ContextCard(props) {
			const { pressure, breakdown } = props;
			const used =
				pressure && typeof pressure.projectedTokens === "number"
					? pressure.projectedTokens
					: pressure && typeof pressure.pressureTokens === "number"
						? pressure.pressureTokens
						: null;
			const windowSize = pressure && typeof pressure.contextWindow === "number" ? pressure.contextWindow : null;
			const pct = used !== null && windowSize !== null && windowSize > 0 ? Math.min(100, (used / windowSize) * 100) : null;
			const parts = breakdown
				? [
						{ key: "system", label: "系统", value: Number(breakdown.systemTokens) || 0, color: "#8a8f98" },
						{ key: "tools", label: "工具", value: Number(breakdown.toolsTokens) || 0, color: "#4c8cff" },
						{ key: "message", label: "消息", value: Number(breakdown.messageTokens) || 0, color: "#2fb673" }
					]
				: [];
			const partTotal = parts.reduce((sum, part) => sum + part.value, 0);

			return h(
				Card,
				{ title: "上下文占用", aside: pct === null ? "无采样" : fmtPct(pct) },
				pct === null
					? h(
							"div",
							{ className: "uh-context-nums" },
							h("span", null, "等待下一次请求的用量采样")
						)
					: h(
							"div",
							{ className: "uh-bar", "aria-hidden": true },
							h("i", {
								style: {
									width: Math.max(1.5, pct) + "%",
									background: pct >= 85 ? "#e5484d" : pct >= 60 ? "#f0a33a" : "#4c8cff"
								}
							})
						),
				pct === null
					? null
					: h(
							"div",
							{ className: "uh-context-nums" },
							h("b", null, fmtTokens(used), " / ", fmtTokens(windowSize)),
							h("span", null, pressure?.projectedTokens !== undefined ? "下次请求预计" : "最近请求")
						),
				partTotal > 0
					? h(
							"div",
							null,
							h(
								"div",
								{ className: "uh-bar", "aria-hidden": true, style: { height: "4px" } },
								parts.map((part) =>
									part.value <= 0
										? null
										: h("i", {
												key: part.key,
												style: { width: (part.value / partTotal) * 100 + "%", background: part.color }
											})
								)
							),
							h(
								"div",
								{ className: "uh-model-sub", style: { marginTop: "6px" } },
								parts.map((part) =>
									h(
										"span",
										{ key: part.key, style: { display: "inline-flex", alignItems: "center", gap: "4px" } },
										h("i", { className: "uh-swatch", style: { background: part.color } }),
										part.label,
										" ",
										fmtTokens(part.value)
									)
								)
							)
						)
					: null
			);
		}

		function CostCard(props) {
			const { buckets, price, totals } = props;
			const categories = [
				{ key: "input", label: "未缓存输入", color: COLORS.input, tokens: totals.uncachedInput, cost: price.cat.input },
				{ key: "cacheRead", label: "缓存读取", color: COLORS.cacheRead, tokens: totals.cacheRead, cost: price.cat.cacheRead },
				{ key: "cacheWrite", label: "缓存写入", color: COLORS.cacheWrite, tokens: totals.cacheWrite, cost: price.cat.cacheWrite },
				{ key: "output", label: "输出", color: COLORS.output, tokens: totals.output, cost: price.cat.output }
			].filter((category) => category.tokens > 0 || category.cost > 0);
			const sum = categories.reduce((total, category) => total + category.cost, 0);

			return h(
				Card,
				{ title: "费用构成", aside: fmtCost(price.total) },
				sum > 0
					? h(
							"div",
							{ className: "uh-bar", "aria-hidden": true },
							categories.map((category) =>
								category.cost <= 0
									? null
									: h("i", {
											key: category.key,
											style: { width: Math.max(1, (category.cost / sum) * 100) + "%", background: category.color }
										})
							)
						)
					: null,
				h(
					"div",
					{ style: { display: "flex", flexDirection: "column", gap: "2px" } },
					categories.map((category) =>
						h(CategoryRow, {
							key: category.key,
							label: category.label,
							color: category.color,
							tokens: category.tokens,
							cost: category.cost
						})
					)
				),
				price.saved > 0 ? h("div", { className: "uh-saving" }, "缓存命中已省 " + fmtCost(price.saved)) : null,
				price.peakTokens + price.offTokens > 0
					? h(
							"div",
							{ className: "uh-model-sub" },
							h("span", null, "高峰 " + fmtTokens(price.peakTokens)),
							h("span", null, "空闲 " + fmtTokens(price.offTokens))
						)
					: null,
				buckets.length === 0 ? h("div", { className: "uh-sub" }, "暂无计费用量") : null
			);
		}

		function ModelsCard(props) {
			const { models, totals } = props;
			if (models.length === 0) return null;
			return h(
				Card,
				{ title: "按模型", aside: totals.requests > 0 ? totals.requests + " 次请求" : undefined },
				h(
					"div",
					{ className: "uh-models" },
					models.slice(0, 6).map((model) =>
						h(
							"div",
							{ className: "uh-model", key: model.name },
							h(
								"div",
								{ className: "uh-model-head" },
								h("span", { className: "uh-model-name", title: model.name }, model.name),
								h("span", { className: "uh-model-cost" }, fmtCost(model.cost))
							),
							h(
								"div",
								{ className: "uh-model-sub" },
								h("span", null, fmtTokens(model.tokens) + " tokens"),
								model.peakTokens > 0 ? h("span", { className: "uh-tag uh-peak" }, "峰 " + fmtTokens(model.peakTokens)) : null,
								model.offTokens > 0 ? h("span", { className: "uh-tag uh-off" }, "闲 " + fmtTokens(model.offTokens)) : null
							)
						)
					)
				)
			);
		}

		/**
		 * Official MiMo asset cards: Token Plan occupancy (used / total credits
		 * as a percentage bar) and pay-as-you-go API balance. Hidden entirely
		 * when the host has no `/api/mimo-hud` route; when the route answers
		 * but a key is missing, a compact hint names the missing key instead.
		 */
		function MimoAssets(props) {
			const { assets, onRefresh } = props;
			if (!assets || assets.status === "idle") return null;
			if (assets.status === "unavailable") return null;
			const { plan, balance, errors } = assets;
			const noPlan = plan === null && errors.plan === "no-key";
			const noBalance = balance === null && errors.balance === "no-key";
			if (plan === null && balance === null && noPlan && noBalance) {
				return h(
					Card,
					{ title: "小米 MiMo 账户" },
					h(
						"div",
						{ className: "uh-note" },
						"未配置 Key：套餐用量需要 Token Plan Key（tp-），余额需要 API Key（sk-）。在插件配置里填写 mimoTokenPlanKey / mimoApiKey，或存入凭据 MIMO_TOKEN_PLAN_KEY / MIMO_API_KEY。"
					)
				);
			}
			const failText = (value) =>
				value === "auth"
					? "Key 无效或已失效"
					: value === "unreachable"
						? "网络不可达"
						: value === "parse"
							? "响应结构无法解析"
							: value === "http"
								? "上游返回错误"
								: null;
			const rows = [];
			if (plan !== null) {
				const pct = plan.percent;
				rows.push(
					h(
						"div",
						{ key: "plan", style: { display: "flex", flexDirection: "column", gap: "6px" } },
						h(
							"div",
							{ className: "uh-context-nums" },
							h("span", null, "Token Plan 额度占用" + (plan.planCode ? " · " + plan.planCode : "")),
							h("b", null, fmtPct(pct))
						),
						h(
							"div",
							{ className: "uh-bar", "aria-hidden": true },
							h("i", {
								style: {
									width: Math.max(1.5, Math.min(100, pct)) + "%",
									background: pct >= 90 ? "#e5484d" : pct >= 70 ? "#f0a33a" : "#4c8cff"
								}
							})
						),
						h(
							"div",
							{ className: "uh-context-nums" },
							h("b", null, fmtTokens(plan.used) + " / " + fmtTokens(plan.total) + " credits"),
							h("span", null, plan.endAt ? "至 " + String(plan.endAt).slice(0, 10) : "剩余 " + fmtTokens(plan.remaining))
						)
					)
				);
			} else if (!noPlan) {
				const text = failText(errors.plan);
				if (text !== null) rows.push(h("div", { key: "plan-err", className: "uh-note" }, "Token Plan 查询失败：" + text));
			}
			if (balance !== null) {
				const currency = balance.currency || "CNY";
				rows.push(
					h(
						"div",
						{ key: "balance", className: "uh-context-nums" },
						h("span", null, "API 余额" + (balance.available === false ? " · 已冻结" : "")),
						h("b", null, fmtMoney(balance.amount, currency))
					)
				);
				const split = [
					balance.cash === null ? null : "现金 " + fmtMoney(balance.cash, currency),
					balance.gift === null ? null : "赠送 " + fmtMoney(balance.gift, currency),
					balance.credit === null ? null : "授信 " + fmtMoney(balance.credit, currency)
				].filter(Boolean);
				if (split.length > 0) {
					rows.push(h("div", { key: "balance-split", className: "uh-model-sub" }, split.map((text) => h("span", { key: text }, text))));
				}
			} else if (!noBalance) {
				const text = failText(errors.balance);
				if (text !== null) rows.push(h("div", { key: "balance-err", className: "uh-note" }, "API 余额查询失败：" + text));
			}
			if (rows.length === 0) return null;
			return h(
				Card,
				{
					title: "小米 MiMo 账户",
					aside:
						assets.fetchedAt === null
							? undefined
							: h(
									"button",
									{
										type: "button",
										className: "uh-reset",
										style: { textDecoration: "none" },
										onClick: () => {
											void onRefresh(true);
										}
									},
									assets.refreshing ? "刷新中…" : "刷新"
								)
				},
				...rows
			);
		}

		function Settings(props) {
			const { settings, onChange } = props;
			const currency = settings.currency === "USD" ? "USD" : "CNY";
			const rates = activeRates(settings);
			// Merge one edited field into the active currency's fallback set.
			const patch = (field, value) =>
				onChange({
					...settings,
					sets: { ...settings.sets, [currency]: { ...rates, [field]: value } }
				});
			const field = (key, label) =>
				h(
					"div",
					{ className: "uh-field" },
					h("label", { htmlFor: "uh-rate-" + key }, label),
					h("input", {
						id: "uh-rate-" + key,
						type: "number",
						min: 0,
						step: key === "cacheRead" || key === "input" ? 0.001 : 0.01,
						value: rates[key],
						onChange: (event) => {
							const value = Number(event.target.value);
							patch(key, Number.isFinite(value) && value >= 0 ? value : 0);
						}
					})
				);
			const switchCurrency = (next) =>
				onChange({ ...settings, currency: next });
			return h(
				"details",
				{ className: "uh-settings" },
				h("summary", null, "计价设置 · " + currency + " / 百万 tokens"),
				h(
					"div",
					{ className: "uh-check", style: { marginTop: "8px" } },
					h("span", { style: { marginRight: "8px" } }, "计价货币"),
					h(
						"button",
						{
							type: "button",
							className: "uh-pill" + (currency === "CNY" ? " uh-pill-on" : ""),
							style: { height: "22px" },
							onClick: () => switchCurrency("CNY")
						},
						"人民币 CNY"
					),
					h(
						"button",
						{
							type: "button",
							className: "uh-pill" + (currency === "USD" ? " uh-pill-on" : ""),
							style: { height: "22px", marginLeft: "6px" },
							onClick: () => switchCurrency("USD")
						},
						"美元 USD"
					)
				),
				h(
					"div",
					{ className: "uh-note", style: { marginTop: "6px" } },
					"mimo-v2.6 系列按官方价自动计价；以下单价只用于表外模型。"
				),
				h("div", { className: "uh-fields" }, field("input", "输入（未命中）"), field("cacheRead", "缓存读取"), field("output", "输出")),
				h(
					"label",
					{ className: "uh-check" },
					h("input", {
						type: "checkbox",
						checked: rates.offPeakHalf !== false,
						onChange: (event) => patch("offPeakHalf", event.target.checked)
					}),
					"表外模型空闲时段按 50% 计"
				),
				h(
					"button",
					{
						type: "button",
						className: "uh-reset",
						onClick: () =>
							onChange({
								...settings,
								sets: { ...settings.sets, [currency]: { ...DEFAULT_FALLBACK[currency] } }
							})
					},
					"恢复官方默认价（mimo-v2.6-flash）"
				)
			);
		}

		function Empty() {
			return h(
				"div",
				{ className: "uh-empty" },
				h(UsageGlyph),
				h("b", null, "还没有计费用量"),
				h("span", null, "发送一条消息后，这里会实时显示 token 用量、上下文占用和本次会话费用。")
			);
		}

		function Panel(props) {
			const { useProjection, useSession } = props;
			const meter = useProjection("usageMeter");
			const usage = useProjection("tokenUsage");
			const pressure = useProjection("contextPressure");
			const breakdown = useProjection("contextBreakdown");
			const title = useProjection("title");
			const running = useSession((snapshot) => Boolean(snapshot && snapshot.running));
			const [settings, updateSettings] = useRates();
			const [assets, refreshAssets] = useAssets();

			const model = useMemo(() => {
				const bucketList = meter && Array.isArray(meter.buckets) && meter.buckets.length > 0 ? meter.buckets : fallbackBuckets(usage);
				const totals = meter && meter.totals ? meter.totals : fallbackTotals(usage);
				return {
					buckets: bucketList,
					totals,
					price: priceBuckets(bucketList, settings)
				};
			}, [meter, usage, settings]);

			const tokens = totalTokensOf(model.totals);
			if (tokens === 0) {
				return h("div", { className: "uh-root" }, h(Empty));
			}

			const cacheHitBase = (Number(model.totals.uncachedInput) || 0) + (Number(model.totals.cacheRead) || 0) + (Number(model.totals.cacheWrite) || 0);
			const cacheHit = cacheHitBase > 0 ? ((Number(model.totals.cacheRead) || 0) / cacheHitBase) * 100 : null;
			const fallback = !(meter && Array.isArray(meter.buckets) && meter.buckets.length > 0);
			const sessionName = typeof title === "string" && title.length > 0 ? title : "当前会话";

			return h(
				"div",
				{ className: "uh-root", "data-reasonix-token-hud": true },
				h(
					"div",
					{ className: "uh-head" },
					h(
						"span",
						{ className: "uh-eyebrow" },
						h("i", { className: "uh-dot" + (running ? "" : " uh-idle") }),
						running ? "运行中" : "空闲"
					),
					h("span", { className: "uh-title", title: sessionName }, sessionName)
				),
				h(
					"div",
					{ className: "uh-hero" },
					h("div", { className: "uh-cost" }, fmtCost(model.price.total)),
					h(
						"div",
						{ className: "uh-sub" },
						"本会话估算 · " + settings.currency,
						model.totals.requests > 0 ? " · " + model.totals.requests + " 次请求" : "",
						model.price.saved > 0 ? " · 已省 " + fmtCost(model.price.saved) : ""
					)
				),
				h(MimoAssets, { assets, onRefresh: refreshAssets }),
				h(ContextCard, { pressure, breakdown }),
				h(
					Card,
					{ title: "Token 用量", aside: cacheHit === null ? undefined : "缓存命中 " + fmtPct(cacheHit) },
					h(
						"div",
						{ className: "uh-grid" },
						h(TokenCell, { label: "未缓存输入", value: model.totals.uncachedInput }),
						h(TokenCell, { label: "缓存读取", value: model.totals.cacheRead }),
						h(TokenCell, { label: "缓存写入", value: model.totals.cacheWrite }),
						h(TokenCell, { label: "输出", value: model.totals.output })
					),
					h(
						"div",
						{ className: "uh-context-nums" },
						h("span", null, "本次会话合计"),
						h("b", null, fmtTokens(tokens) + " tokens")
					)
				),
				h(CostCard, { buckets: model.buckets, price: model.price, totals: model.totals }),
				h(ModelsCard, { models: model.price.models, totals: model.totals }),
				fallback
					? h(
							"div",
							{ className: "uh-note" },
							"Host 投影未启用：费用按当前时段单价整体估算，跨高峰边界的会话可能有偏差。"
						)
					: null,
				h(Settings, { settings, onChange: updateSettings }),
				h(
					"div",
					{ className: "uh-note" },
					"数据来自本次会话的用量投影，随事件实时更新；mimo-v2.6 系列按小米官方牌价计价，估算值，以官方账单为准。"
				)
			);
		}

		/** Compact header monitor: live cost, hidden until the session has usage. */
		function HeaderPill(props) {
			const { useProjection, open } = props;
			const meter = useProjection("usageMeter");
			const usage = useProjection("tokenUsage");
			const [settings] = useRates();

			const totals = meter && meter.totals ? meter.totals : fallbackTotals(usage);
			const buckets = meter && Array.isArray(meter.buckets) && meter.buckets.length > 0 ? meter.buckets : fallbackBuckets(usage);
			const tokens = totalTokensOf(totals);
			if (tokens === 0) return null;
			const price = priceBuckets(buckets, settings);
			return h(
				"button",
				{
					type: "button",
					className: "uh-pill",
					title: "用量与费用：约 " + fmtCost(price.total) + " · " + fmtTokens(tokens) + " tokens",
					"aria-label": "查看用量与费用",
					onClick: open
				},
				h(UsageGlyph),
				h("span", null, fmtCost(price.total))
			);
		}

		/**
		 * Composer-dock chip: account balance on the same line as 「缓存命中」.
		 * Hidden before the first answer and when the key-usage route is absent;
		 * clicking asks key-usage for a live re-query.
		 */
		function BalancePill() {
			const [balance, refresh] = useBalance();
			if (balance.status === "idle" || balance.status === "unavailable") return null;
			const ready = balance.status === "ready";
			const currency = balance.currency || "CNY";
			const label = ready
				? "余额 " + fmtMoney(balance.amount, currency)
				: balance.refreshing
					? "余额 …"
					: "余额 —";
			const details = ready
				? [
						"账户余额 " + fmtMoney(balance.amount, currency),
						balance.topUp === null ? null : "充值 " + fmtMoney(balance.topUp, currency),
						balance.gift === null ? null : "赠送 " + fmtMoney(balance.gift, currency),
						balance.fetchedAt === null ? null : "更新于 " + clockText(balance.fetchedAt)
					].filter(Boolean)
				: ["尚未查询到余额"];
			details.push("点击刷新");
			const tone = ready ? (balance.amount < 1 ? " uhq-critical" : balance.amount < 5 ? " uhq-low" : "") : "";
			return h(
				"span",
				{ className: "uhq-anchor", "data-composer-stat": "balance" },
				h(
					"button",
					{
						type: "button",
						className: "uhq-pill" + tone,
						title: details.join(" · "),
						"aria-label": "账户余额",
						onClick: () => {
							void refresh(true);
						}
					},
					h(WalletGlyph),
					h("span", { className: "uhq-label" }, label)
				)
			);
		}

		function clockText(time) {
			try {
				return new Date(time).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
			} catch {
				return "";
			}
		}

		// ── plugin entry ─────────────────────────────────────────────────────
		const inject = ["slots", "sidebarRightTabs", "sidebarRight"];

		/**
		 * Register the right-sidebar tab (type + body + guide entry) and the
		 * header monitor. Both surfaces are additive: the tab uses a fresh kind,
		 * the pill joins the utilities list.
		 * @param ctx - client root context.
		 */
		function apply(ctx) {
			ctx.inject(inject, (inner) => {
				inner.effect(
					() =>
						inner.sidebarRightTabs.register({
							id: ID,
							kind: KIND,
							title: () => "用量与费用",
							guide: [
								{
									id: KIND,
									order: 40,
									title: () => "用量与费用",
									description: () => "实时 token 用量、上下文占用与会话费用"
								}
							]
						}),
					"reasonix-token-hud: tab type"
				);

				inner.slots.inject("sidebar.right.pane.tab", () =>
					inner.slots.register({ name: "sidebar.right.pane.tab", key: ID }, Panel)
				);

				inner.slots.inject("conversation.session.header.utilities", () =>
					inner.slots.register(
						{
							name: "conversation.session.header.utilities",
							id: ID,
							order: 40,
							inject: () => ({
								open: () => {
									try {
										inner.sidebarRight.openTab(KIND);
									} catch (error) {
										console.warn("[reasonix-token-hud] openTab failed", error);
									}
								}
							})
						},
						HeaderPill
					)
				);

				// The composer dock is the line carrying 「缓存命中」; order 2 puts the
				// balance chip right after that usage pill, before the context meter.
				inner.slots.inject("conversation.composer.dock", () =>
					inner.slots.register({ name: "conversation.composer.dock", id: "balance", order: 2 }, BalancePill)
				);
			});

			// The account namespace is optional composition: when it is absent (or
			// nobody is signed in) the balance store reports no value and the chip
			// stays hidden without affecting the rest of the HUD.
			ctx.inject(["remote", "remote.account", "locale"], (accountCtx) => {
				balanceStore.configure(async () => {
					const release = globalThis.__DSH_BOOT__ && globalThis.__DSH_BOOT__.release;
					const version =
						release && typeof release.version === "string" && release.version !== "" ? release.version : "0.2.1";
					const active = accountCtx.locale.getSnapshot().active;
					return accountCtx.remote.account.getBalance({
						version,
						locale: typeof active === "string" && active !== "" ? active : "zh-CN",
						timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60
					});
				});
			});
		}

		exports.apply = apply;
		exports.inject = inject;
		exports.__internal = {
			tierAt,
			fmtTokens,
			fmtCost,
			fmtMoney,
			pickBalance,
			numberOrNull,
			normalizeRates,
			activeRates,
			officialPriceFor,
			ratesForBucket,
			bucketCost,
			priceBuckets,
			fallbackBuckets,
			MIMO_PRICES,
			DEFAULT_FALLBACK,
			DEFAULT_RATES
		};
		return module.exports;
	}
});
