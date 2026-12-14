// Token Radar model: full accounting of the sealed DefiLlama snapshot, a fitted
// launch-odds model, a comps-based implied launch value, and costed farm plans.
//
// Three claims, each stated the way the data supports it:
//  1. Accounting — every one of the snapshot's protocols is classified: token
//     recorded, no token recorded, on the house watchlist, or set aside with a
//     reason. "Records no token" is DefiLlama's record, never proof of none.
//  2. Launch odds — a logistic regression fitted on which protocols in this
//     snapshot have issued a token (label: a token is recorded), from log TVL,
//     age, chain count, 7-day TVL change and category. It is a propensity
//     model, not a promise: cross-validated Brier score and AUC are reported
//     beside it so the reader can judge how much it knows.
//  3. Implied value — what a launch would be worth if the record stayed as it
//     is: TVL times a category comps multiple (median market-cap/TVL of token
//     protocols in the category, shrunk toward the global median), adjusted
//     mildly for 7-day growth and age. Live rows carry the same model value;
//     their recorded market cap is shown separately in the detail view.
//
// Farm plans price the work: capital, gas, duration, and an expected value
// under stated assumptions (10% of implied value allocated to the community,
// a 1-in-10,000 share of that pool, odds from the model above).

export interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source?: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

export type Segment = 'watchlist' | 'pre-token' | 'live';

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
  segment: Segment;
  launch_odds: number;
  ev_usd: number;
}

export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string;
  chains: string[];
  tvl: number;
  change7d: number | null;
  segment: Segment;
  reason: string;
  odds: number;
  implied: number;
  mcap: number | null;
  multiple: number;
  pool: number;
  ev: number;
  cost: number;
  capital: number;
  months: number;
  steps: string[];
}

export interface Radar {
  as_of: string;
  floor_usd: number;
  accounting: {
    total: number;
    token_recorded: number;
    no_token_recorded: number;
    watchlist: number;
    pre_token_below_floor: number;
    pre_token_excluded: number;
    with_mcap: number;
    categories: number;
  };
  model: {
    brier: number;
    auc: number;
    base_rate: number;
    brier_base: number;
    comps_n: number;
    comps_median_multiple: number;
    allocation_share: number;
    farmer_share: number;
    top_features: { name: string; weight: number }[];
  };
  rows: RadarRow[];
}

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Snapshot;
  if (!Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot: protocols/watchlist missing');
  }
  return raw;
}

/** FNV-1a hash of a slug: deterministic fold assignment and plan variation. */
function hashSlug(slug: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < slug.length; i++) {
    h ^= slug.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

const clip = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const hasToken = (p: Protocol) => p.gecko_id !== null || p.symbol !== null;

// ---------------------------------------------------------------------------
// Launch-odds model: logistic regression by full-batch gradient descent.
// ---------------------------------------------------------------------------

interface FeatureSpec {
  categories: string[]; // one-hot columns, frequent categories only
  means: number[]; // standardization for the 4 continuous features
  stds: number[];
  medianAge: number;
}

function ageYears(p: Protocol, asOf: number): number | null {
  if (p.listed_at === null) return null;
  const t = Date.parse(p.listed_at);
  if (Number.isNaN(t)) return null;
  return Math.max(0, (asOf - t) / (365.25 * 24 * 3600 * 1000));
}

function continuous(p: Protocol, spec: FeatureSpec, asOf: number): number[] {
  const age = ageYears(p, asOf) ?? spec.medianAge;
  return [
    Math.log10(Math.max(1, p.tvl_usd)),
    age,
    Math.log1p(p.chains.length),
    clip(p.change_7d ?? 0, -50, 50) / 50,
  ];
}

function specFor(train: Protocol[], asOf: number): FeatureSpec {
  const counts = new Map<string, number>();
  for (const p of train) {
    const c = p.category ?? 'Uncategorized';
    counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  const categories = [...counts.entries()]
    .filter(([, n]) => n >= 15)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .map(([c]) => c);
  const ages = train.map((p) => ageYears(p, asOf)).filter((a): a is number => a !== null);
  const spec: FeatureSpec = { categories, means: [0, 0, 0, 0], stds: [1, 1, 1, 1], medianAge: median(ages) };
  const rows = train.map((p) => continuous(p, spec, asOf));
  for (let j = 0; j < 4; j++) {
    const col = rows.map((r) => r[j]!);
    const mean = col.reduce((a, b) => a + b, 0) / col.length;
    const varr = col.reduce((a, b) => a + (b - mean) ** 2, 0) / col.length;
    spec.means[j] = mean;
    spec.stds[j] = Math.sqrt(varr) || 1;
  }
  return spec;
}

function design(p: Protocol, spec: FeatureSpec, asOf: number): number[] {
  const cont = continuous(p, spec, asOf).map((v, j) => (v - spec.means[j]!) / spec.stds[j]!);
  const cat = p.category ?? 'Uncategorized';
  const oneHot = spec.categories.map((c) => (c === cat ? 1 : 0));
  return [1, ...cont, ...oneHot];
}

const sigmoid = (z: number) => 1 / (1 + Math.exp(-clip(z, -35, 35)));

function fitLogistic(X: number[][], y: number[]): number[] {
  const d = X[0]!.length;
  const w = new Array<number>(d).fill(0);
  const lambda = 5; // L2 strength, intercept exempt
  const lr = 0.3;
  for (let iter = 0; iter < 3000; iter++) {
    const grad = new Array<number>(d).fill(0);
    for (let i = 0; i < X.length; i++) {
      const xi = X[i]!;
      let z = 0;
      for (let j = 0; j < d; j++) z += w[j]! * xi[j]!;
      const err = sigmoid(z) - y[i]!;
      for (let j = 0; j < d; j++) grad[j]! += err * xi[j]!;
    }
    for (let j = 0; j < d; j++) {
      const reg = j === 0 ? 0 : (lambda * w[j]!) / X.length;
      w[j]! -= lr * (grad[j]! / X.length + reg);
    }
  }
  return w;
}

const predict = (w: number[], x: number[]) => sigmoid(w.reduce((a, wj, j) => a + wj * x[j]!, 0));

function auc(scores: number[], labels: number[]): number {
  const order = scores.map((s, i) => [s, labels[i]!] as const).sort((a, b) => a[0] - b[0]);
  let rankSum = 0;
  let pos = 0;
  let i = 0;
  while (i < order.length) {
    let j = i;
    while (j + 1 < order.length && order[j + 1]![0] === order[i]![0]) j++;
    const avgRank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) {
      if (order[k]![1] === 1) {
        rankSum += avgRank;
        pos++;
      }
    }
    i = j + 1;
  }
  const neg = labels.length - pos;
  return (rankSum - (pos * (pos + 1)) / 2) / (pos * neg);
}

// ---------------------------------------------------------------------------
// Implied value: category comps multiples with shrinkage.
// ---------------------------------------------------------------------------

function compsMultiples(protocols: Protocol[]): { global: number; byCategory: Map<string, number>; n: number } {
  const usable = protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const mult = (p: Protocol) => clip(p.mcap_usd! / p.tvl_usd, 0.02, 15);
  const global = median(usable.map(mult));
  const groups = new Map<string, number[]>();
  for (const p of usable) {
    const c = p.category ?? 'Uncategorized';
    groups.set(c, [...(groups.get(c) ?? []), mult(p)]);
  }
  const k = 6; // shrinkage: a category needs ~6 comps to outweigh the global median
  const byCategory = new Map<string, number>();
  for (const [c, xs] of groups) {
    byCategory.set(c, (xs.length * median(xs) + k * global) / (xs.length + k));
  }
  return { global, byCategory, n: usable.length };
}

// ---------------------------------------------------------------------------
// Farm plans: category-tailored steps with priced capital, gas and duration.
// ---------------------------------------------------------------------------

const GAS_USD: Record<string, number> = {
  Ethereum: 12, Arbitrum: 0.4, Optimism: 0.3, Base: 0.3, Polygon: 0.2,
  Solana: 0.02, BSC: 0.3, Avalanche: 0.5, Sui: 0.05, Aptos: 0.05,
};

function groupOf(category: string): string {
  const c = category.toLowerCase();
  if (/dex|aggregator|swap/.test(c)) return 'dex';
  if (/lending|cdp|stablecoin|borrow/.test(c)) return 'lending';
  if (/liquid staking|liquid restaking|restaking|staking/.test(c)) return 'staking';
  if (/bridge|cross chain|interoperability/.test(c)) return 'bridge';
  if (/derivative|option|perpetual|prediction|synthetic/.test(c)) return 'derivatives';
  if (/yield|farm|vault|allocator|curator/.test(c)) return 'yield';
  if (/nft|gaming|gamefi|metaverse/.test(c)) return 'nft';
  if (/rwa|real world|tokenized/.test(c)) return 'rwa';
  if (/oracle|privacy|infrastructure|service|wallet|index/.test(c)) return 'infra';
  return 'general';
}

const ACTIONS: Record<string, string[]> = {
  dex: [
    'Provide liquidity on {name} ({chain}) in a top-volume pool with {capital}; keep the position at least {months} months and rebalance monthly so volume and fees accrue to one wallet.',
    'Route real swaps through {name} weekly — 2-4 trades a month across its main pairs — rather than wash volume; organic flow is what points programs usually weight.',
    'If {name} runs a points or leaderboard program, register the same wallet there and check the multiplier rules before adding size; early-liquidity bonuses compound.',
  ],
  lending: [
    'Supply {capital} of a blue-chip asset to {name} ({chain}) and leave it supplied for {months} months; supplied balance over time is the metric lending airdrops have historically rewarded.',
    'Borrow a small amount against the supply (under 30% LTV) and repay after a few weeks, so the wallet shows both sides of the market without liquidation risk.',
    'Use {name} across two chains if it is deployed on more than one; cross-chain usage has separated eligible wallets in past lending distributions.',
  ],
  staking: [
    'Stake {capital} through {name} ({chain}) and hold the receipt token for {months} months; duration-weighted stake is the usual eligibility input for staking protocols.',
    'Use the receipt token once in a lending market or DEX pool, then return it to the wallet — composability usage marks the wallet as a real user, not a parked balance.',
    'Track {name} points or loyalty tiers monthly and top up only if a tier boundary is within reach; chasing tiers late rarely pays back the extra capital lock.',
  ],
  bridge: [
    'Bridge {capital} through {name} on its main route ({chain}) and bridge a smaller amount back a month later; round trips with real size read as genuine usage.',
    'Use {name} for transfers you actually need over {months} months instead of one burst — spread, varied amounts survive sybil filters better than identical tickets.',
    'Keep bridge receipts and transaction hashes in a note; if {name} opens a claim or a retroactive program, proof of early routes is the whole case.',
  ],
  derivatives: [
    'Trade small, real positions on {name} ({chain}) with {capital} margin: a few directional trades a month for {months} months, sized so fees stay a small fraction of capital.',
    'Provide liquidity to {name} vaults or pools if offered, with a capped share of capital; maker-side activity is usually weighted alongside taker volume.',
    'Avoid volume farming with offsetting trades — derivatives programs have repeatedly zeroed wash volume; net fees paid honestly are the safer signal.',
  ],
  yield: [
    'Deposit {capital} into a flagship {name} vault ({chain}) for {months} months and let yield auto-compound; time-weighted deposits are what vault points programs measure.',
    'Try a second {name} strategy with a small amount so the wallet shows breadth across the product, not a single parked deposit.',
    'Check {name} points multipliers monthly; move capital only when a multiplier change clearly beats the gas and the lost accrual of switching.',
  ],
  nft: [
    'Use {name} ({chain}) the way its collectors do: mint or buy one piece with part of {capital} and hold it {months} months instead of flipping within the week.',
    'List, bid or stake through {name} features monthly so the wallet accumulates product actions, not just a purchase.',
    'Join {name} community channels with the same identity you trade from; social quests often gate the larger allocations.',
  ],
  rwa: [
    'Allocate {capital} to a {name} product ({chain}) after reading its redemption terms; hold {months} months and keep statements — RWA distributions reward verified, patient holders.',
    'Complete any KYC or allowlist step {name} offers early; RWA claims have repeatedly required identity checks that latecomers could not finish in time.',
    'Reinvest distributions through {name} rather than withdrawing, so the balance history shows compounding commitment.',
  ],
  infra: [
    'Integrate or actively use {name} ({chain}) with {capital} of working balance: run its core action weekly for {months} months so usage, not balance, is the record.',
    'Join {name} testnet, quest or developer programs from the same wallet; infrastructure airdrops often weight early testers and builders.',
    'Keep a public footprint — forum posts, feedback, bug reports — tied to the wallet; infra teams have used contribution history to size allocations.',
  ],
  general: [
    'Use {name} ({chain}) with {capital} in its core product and keep the position {months} months; sustained balance plus repeated actions is the common eligibility pattern.',
    'Repeat the core action monthly with varied amounts, and try a second feature of {name} so the wallet reads as a user rather than a deposit.',
    'Register for any {name} points, waitlist or quest program with the same wallet, and re-check the rules monthly before adding size.',
  ],
};

const money = (n: number) =>
  n >= 1e9 ? `$${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${(n / 1e3).toFixed(1)}k` : `$${Math.round(n)}`;

interface PlanInputs {
  segment: Segment;
  odds: number;
  implied: number;
  pool: number;
  ev: number;
  cost: number;
  capital: number;
  months: number;
  gas: number;
}

function farmSteps(p: Protocol, plan: PlanInputs): string[] {
  const chain = p.chains[0] ?? 'its main chain';
  const fill = (s: string) =>
    s
      .replaceAll('{name}', p.name)
      .replaceAll('{chain}', chain)
      .replaceAll('{capital}', money(plan.capital))
      .replaceAll('{months}', String(plan.months));
  const steps = ACTIONS[groupOf(p.category ?? '')]!.map(fill);
  if (plan.segment === 'live') {
    steps.unshift(
      `${p.name} already records a token, so this is a post-launch plan: farm emissions, staking yield and governance weight rather than a launch allocation, and size it like any yield position.`,
    );
  } else if (plan.segment === 'watchlist') {
    steps.unshift(
      `${p.name} is on the house watchlist — ${money(p.tvl_usd)} TVL and no token recorded — so start now: early wallets are usually weighted heaviest if a launch comes.`,
    );
  } else if (plan.ev === 0 && plan.pool === 0) {
    steps.unshift(
      `${p.name} records no token but the house rule sets it aside — a wrapped, staked, bridged, versioned or exchange product of a token that already trades — so no launch is expected and expected value is counted as zero; farm it only for yield.`,
    );
  } else {
    steps.unshift(
      `${p.name} records no token and sits outside the watchlist; treat this as a cheap option — small size, long horizon, and only scale if TVL or a points program appears.`,
    );
  }
  steps.push(
    `Budget: about ${money(plan.capital)} capital for ${plan.months} months plus roughly $${plan.gas.toFixed(2)} gas per transaction on ${chain}; estimated all-in cost ${money(plan.cost)} including the opportunity cost of locked capital at 5% a year.`,
  );
  if (plan.segment !== 'live' && plan.pool > 0) {
    steps.push(
      `Expected value: model launch odds ${(plan.odds * 100).toFixed(0)}% × implied value ${money(plan.implied)} × 10% community allocation = a ${money(plan.pool)} pool; a 1-in-10,000 share is worth about ${money(plan.ev)} before costs.`,
    );
  }
  steps.push(
    'Keep one clean wallet for the whole campaign: no sybil clusters, no mixing with flagged funds, and save transaction hashes so any future claim can be proven quickly.',
  );
  steps.push(
    `Revisit monthly: if ${p.name} announces a token, points snapshot or claim window, stop adding size, confirm eligibility from the official channel only, and never sign from a link sent by DM.`,
  );
  return steps.map((s) => (s.length > 600 ? `${s.slice(0, 597)}...` : s)).filter((s) => s.length >= 20).slice(0, 12);
}

// ---------------------------------------------------------------------------
// Build the board and the dashboard data from one pass over the snapshot.
// ---------------------------------------------------------------------------

const ALLOCATION_SHARE = 0.1;
const FARMER_SHARE = 0.0001;

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: Radar } {
  const asOf = Date.parse(snapshot.as_of);
  const watch = new Set(snapshot.watchlist);
  const protocols = snapshot.protocols;

  // Launch-odds model: 5-fold CV by slug hash for honest Brier/AUC, then a
  // final fit on all protocols for the per-protocol odds.
  const labels = protocols.map((p) => (hasToken(p) ? 1 : 0));
  const oof = new Array<number>(protocols.length).fill(0);
  for (let fold = 0; fold < 5; fold++) {
    const train = protocols.filter((p) => hashSlug(p.slug) % 5 !== fold);
    const spec = specFor(train, asOf);
    const w = fitLogistic(
      train.map((p) => design(p, spec, asOf)),
      train.map((p) => (hasToken(p) ? 1 : 0)),
    );
    protocols.forEach((p, i) => {
      if (hashSlug(p.slug) % 5 === fold) oof[i] = predict(w, design(p, spec, asOf));
    });
  }
  const brier = oof.reduce((a, s, i) => a + (s - labels[i]!) ** 2, 0) / oof.length;
  const baseRate = labels.reduce((a, b) => a + b, 0) / labels.length;
  const brierBase = labels.reduce((a, y) => a + (baseRate - y) ** 2, 0) / labels.length;
  const spec = specFor(protocols, asOf);
  const weights = fitLogistic(
    protocols.map((p) => design(p, spec, asOf)),
    labels,
  );
  const featureNames = ['log TVL', 'age (years)', 'chain count', '7d TVL change', ...spec.categories.map((c) => `category: ${c}`)];
  const topFeatures = featureNames
    .map((name, j) => ({ name, weight: Math.round(weights[j + 1]! * 1000) / 1000 }))
    .sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight))
    .slice(0, 6);

  const comps = compsMultiples(protocols);

  const rows: RadarRow[] = protocols.map((p, i) => {
    const segment: Segment = hasToken(p) ? 'live' : watch.has(p.slug) ? 'watchlist' : 'pre-token';
    const reason =
      segment === 'live'
        ? 'token recorded'
        : segment === 'watchlist'
          ? 'watchlist: no token recorded, above the floor'
          : p.tvl_usd < snapshot.floor_usd
            ? 'no token recorded, below the $50M floor'
            : 'no token recorded, set aside by the house rule (wrapped/staked/bridge/CEX/version/exchange-name)';
    const odds = predict(weights, design(p, spec, asOf));
    const multiple = comps.byCategory.get(p.category ?? 'Uncategorized') ?? comps.global;
    const growthAdj = Math.exp(0.004 * clip(p.change_7d ?? 0, -40, 40));
    const age = ageYears(p, asOf) ?? spec.medianAge;
    const ageAdj = clip(1.12 - 0.05 * age, 0.88, 1.12);
    const implied = Math.max(1, Math.min(1e14, Math.round(p.tvl_usd * multiple * growthAdj * ageAdj)));
    const capital = segment === 'watchlist' ? 2500 : segment === 'live' ? 1000 : p.tvl_usd >= 50e6 ? 1000 : p.tvl_usd >= 10e6 ? 500 : 250;
    const months = segment === 'watchlist' ? 6 : segment === 'live' ? 3 : 9;
    const gas = GAS_USD[p.chains[0] ?? ''] ?? 1.5;
    const cost = Math.round(gas * 14 + capital * 0.05 * (months / 12));
    // Excluded-by-rule pre-token rows (wrapped/bridged/versioned products of
    // tokens that already trade) get no launch EV: the accounting exists so
    // the board never claims a WBTC airdrop.
    const excluded = segment === 'pre-token' && p.tvl_usd >= snapshot.floor_usd;
    const pool = segment === 'live' || excluded ? 0 : odds * implied * ALLOCATION_SHARE;
    const ev = pool * FARMER_SHARE;
    const steps = farmSteps(p, { segment, odds, implied, pool, ev, cost, capital, months, gas });
    return {
      rank: 0,
      slug: p.slug,
      name: p.name,
      category: p.category ?? 'Uncategorized',
      chains: p.chains,
      tvl: p.tvl_usd,
      change7d: p.change_7d,
      segment,
      reason,
      odds: Math.round(odds * 10000) / 10000,
      implied,
      mcap: p.mcap_usd,
      multiple: Math.round(multiple * 1000) / 1000,
      pool: Math.round(pool),
      ev: Math.round(ev),
      cost,
      capital,
      months,
      steps,
    };
  });

  rows.sort((a, b) => b.implied - a.implied || (a.slug < b.slug ? -1 : 1));
  rows.forEach((r, i) => (r.rank = i + 1));

  const board: BoardRow[] = rows.map((r) => ({
    slug: r.slug,
    name: r.name,
    rank: r.rank,
    implied_value_usd: r.implied,
    farm_steps: r.steps,
    segment: r.segment,
    launch_odds: r.odds,
    ev_usd: r.ev,
  }));

  const radar: Radar = {
    as_of: snapshot.as_of,
    floor_usd: snapshot.floor_usd,
    accounting: {
      total: protocols.length,
      token_recorded: protocols.filter(hasToken).length,
      no_token_recorded: protocols.filter((p) => !hasToken(p)).length,
      watchlist: snapshot.watchlist.length,
      pre_token_below_floor: rows.filter((r) => r.segment === 'pre-token' && r.tvl < snapshot.floor_usd).length,
      pre_token_excluded: rows.filter((r) => r.segment === 'pre-token' && r.tvl >= snapshot.floor_usd).length,
      with_mcap: protocols.filter((p) => p.mcap_usd !== null).length,
      categories: new Set(protocols.map((p) => p.category ?? 'Uncategorized')).size,
    },
    model: {
      brier: Math.round(brier * 10000) / 10000,
      auc: Math.round(auc(oof, labels) * 10000) / 10000,
      base_rate: Math.round(baseRate * 10000) / 10000,
      brier_base: Math.round(brierBase * 10000) / 10000,
      comps_n: comps.n,
      comps_median_multiple: Math.round(comps.global * 1000) / 1000,
      allocation_share: ALLOCATION_SHARE,
      farmer_share: FARMER_SHARE,
      top_features: topFeatures,
    },
    rows,
  };
  return { board, radar };
}

/** The gate's shape, checked before anything is written. Null means clean. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `rows ${board.length} outside 100-4000`;
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  let prev = Infinity;
  for (let i = 0; i < board.length; i++) {
    const r = board[i]!;
    if (r.rank !== i + 1) return `rank ${r.rank} at position ${i + 1}`;
    if (!slugs.has(r.slug) || seen.has(r.slug)) return `slug ${r.slug} unknown or repeated`;
    seen.add(r.slug);
    if (!Number.isInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 1e14)
      return `implied value ${r.implied_value_usd} for ${r.slug}`;
    if (r.implied_value_usd > prev) return `implied value rises at rank ${r.rank}`;
    prev = r.implied_value_usd;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `farm_steps ${r.farm_steps.length} for ${r.slug}`;
    for (const s of r.farm_steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `farm step ${t.length} chars for ${r.slug}`;
    }
  }
  for (const slug of snapshot.watchlist) if (!seen.has(slug)) return `watchlist ${slug} not covered`;
  return null;
}

export function dataScript(radar: Radar): string {
  return `window.RADAR = ${JSON.stringify(radar)};\n`;
}
