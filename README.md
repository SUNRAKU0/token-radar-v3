# Token Radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/SUNRAKU0/token-radar-v3/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/SUNRAKU0/token-radar-v3/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Every protocol in the sealed DefiLlama snapshot — all **758 accounted for**, none dropped — ranked by the
implied value of a launch that has not happened yet, each with a farm plan priced in dollars. Built for
make.fun's "Build the best token launch radar" bounty ($1,325 in USDC).

## What the board claims, and how

**Full accounting.** 416 protocols record a token, 342 record none. Of those, 40 are on the house watchlist,
210 sit below the $50M floor, and 92 are set aside by the house rule (wrapped, staked, bridged, versioned or
exchange products of tokens that already trade). Set-aside rows carry zero launch expected value, so the board
never prices a WBTC airdrop. "Records no token" is DefiLlama's record, never proof a protocol has none.

**Launch odds, fitted and cross-validated.** A logistic regression (gradient descent, implemented in
`lib/model.ts`) is fitted on which protocols in the snapshot have issued a token, from log TVL, age, chain
count, 7-day TVL change and category. Five-fold cross-validation with slug-hash folds: **AUC 0.763**,
**Brier 0.198** against 0.248 for always guessing the 55% base rate. It is a propensity model — protocols
that look like past issuers — not a promise that any token will launch.

**Implied value from category comps.** TVL × the category's median market-cap/TVL multiple (128 token
protocols with a recorded market cap; global median 0.21×), small categories shrunk toward the global
median, adjusted mildly for 7-day growth and age. Live rows carry the same model value so the ranking stays
comparable; recorded market cap is shown in the detail view.

**Farm plans priced in dollars.** Every row states capital, duration, gas by chain, and an all-in cost
including 5%/yr opportunity cost of locked capital. Expected value = launch odds × implied value × 10%
community allocation, shown per farmer at a 1-in-10,000 share of that pool.

## Run it

Node 22, standard library only:

```sh
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input /path/to/snapshot.json
```

Writes `board.json` (758 ranked rows), `data.js`, `dashboard/`, `screenshots/` and `dossier.json` to the
output directory. The dashboard is a static page with no network: open `out/dashboard/index.html`.
Output is deterministic — two runs over the same snapshot produce identical bytes.

## Layout

- `main.ts` — entry point: snapshot in, board + dashboard + dossier out
- `lib/model.ts` — accounting, launch-odds model, comps valuation, farm plans, gate self-check
- `dashboard/` — `index.html`, `app.css`, `app.js` (search, segment/category filters, sortable, detail drawer)
- `screenshots/` — board, detail and filtered views
- `vendor/makefun-board.ts` — make.fun's dossier library

<sub>Entered on [make.fun](https://make.fun/?ref=h4qpnq0g&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
