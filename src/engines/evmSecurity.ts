import type { SecurityResult } from './security.js';
import type { GoPlusToken, HoneypotIs } from '../providers/evm.js';

/** Extra facts for Base / BNB Chain reports that have no Solana equivalent. */
export interface EvmSecurityExtra {
  owner: 'renounced' | 'active' | 'UNKNOWN';
  ownerAddress: string | null;
  buyTaxPct: number | null;
  sellTaxPct: number | null;
  /** 'ok' = a buy+sell simulation succeeded and found no trap; 'honeypot' = a simulation could not sell; 'unknown' = no simulation result. */
  sellSim: 'ok' | 'honeypot' | 'unknown';
  sellSimSources: string[];
  openSource: boolean | null;
  proxy: boolean | null;
  holderCount: number | null;
  creator: string | null;
  unidentifiedContractPct: number | null;
}

export interface EvmSecurityInput {
  goplus: GoPlusToken | null;       // null = GoPlus unavailable or no data yet
  honeypot: HoneypotIs | null;      // null = honeypot.is had no data
  liquidityUsd: number | null;
  buys24h: number | null;
  sells24h: number | null;
  vol1h: number | null;
  poolAddresses: string[];          // known pool/pair addresses (lowercase), excluded from holder concentration
}

const ZERO = /^0x0{40}$/i;
const DEAD = /^0x0{24,}dead$/i;
const burnLike = (a: string) => ZERO.test(a) || DEAD.test(a);
const flag = (v: string | undefined) => (v === '1' ? true : v === '0' ? false : null);
const frac = (v: string | undefined) => (v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const POOL_TAG = /(uniswap|pancake|aerodrome|sushi|baseswap|biswap|apeswap|thena|velodrome|alien|lp|pool|pair)/i;

/**
 * Security gate for Base and BNB Chain tokens, built only from GoPlus and honeypot.is results.
 * Same rules as Solana: any critical finding → REJECT; any warning or anything UNKNOWN → WARNING; PASS only when every check
 * returned data and found nothing. UNKNOWN never counts as PASS.
 */
export function evaluateEvmSecurity(input: EvmSecurityInput): { result: SecurityResult; extra: EvmSecurityExtra } {
  const g = input.goplus;
  const hp = input.honeypot;
  const critical: string[] = [];
  const warnings: string[] = [];
  const unknowns: string[] = [];
  const checks: SecurityResult['checks'] = {};

  // ---- Owner powers ----
  let owner: EvmSecurityExtra['owner'] = 'UNKNOWN';
  let ownerAddress: string | null = null;
  if (g) {
    // GoPlus leaves owner_address out (or empty) when the contract has no owner function — but it also leaves it out of
    // partial results. Only count "no owner" when GoPlus reported owner data (owner_address or owner_percent) at all.
    const o = (g.owner_address ?? '').trim();
    if (g.owner_address === undefined && g.owner_percent === undefined) owner = 'UNKNOWN';
    else if (!o || burnLike(o)) owner = 'renounced';
    else { owner = 'active'; ownerAddress = o.toLowerCase(); }
  }
  const ownerLive = owner === 'active';
  const ownerPower = (v: string | undefined, liveMsg: string, renouncedMsg: string) => {
    const f = flag(v);
    if (f === true) (ownerLive ? critical : warnings).push(ownerLive ? liveMsg : renouncedMsg);
    return f;
  };

  if (!g) {
    unknowns.push('Contract security check (GoPlus) unavailable — owner powers, taxes and holders not verified');
    checks.contract = 'unknown';
  } else {
    checks.contract = 'ok';
    const os = flag(g.is_open_source);
    if (os === false) { critical.push('Contract source code is NOT verified — hidden functions cannot be ruled out'); checks.contract = 'issue'; }
    else if (os === null) { unknowns.push('Whether the contract source is verified is unknown'); checks.contract = 'unknown'; }
    const crit = (v: string | undefined, msg: string) => { if (flag(v) === true) { critical.push(msg); checks.contract = 'issue'; } };
    crit(g.owner_change_balance, 'Owner can change wallet balances');
    crit(g.hidden_owner, 'Contract has a hidden owner');
    crit(g.can_take_back_ownership, 'Ownership can be taken back after "renouncing"');
    crit(g.selfdestruct, 'Contract can self-destruct');
    crit(g.honeypot_with_same_creator, 'The creator has made honeypot tokens before');
    const before = critical.length + warnings.length;
    ownerPower(g.is_mintable, 'Owner can mint new tokens (supply can be inflated)', 'Contract has a mint function (owner renounced)');
    ownerPower(g.slippage_modifiable, 'Owner can change the buy/sell tax at any time', 'Tax-change function exists (owner renounced)');
    ownerPower(g.personal_slippage_modifiable, 'Owner can set a special tax for individual wallets', 'Per-wallet tax function exists (owner renounced)');
    ownerPower(g.transfer_pausable, 'Owner can pause all trading', 'Pause function exists (owner renounced)');
    ownerPower(g.is_blacklisted, 'Owner can blacklist wallets (block them from selling)', 'Blacklist function exists (owner renounced)');
    if (flag(g.is_proxy) === true) warnings.push('Upgradeable (proxy) contract — its code can be changed later');
    if (flag(g.external_call) === true) warnings.push('Contract calls other contracts during transfers');
    if (flag(g.trading_cooldown) === true) warnings.push('Trading cooldown — sells can be delayed');
    if (flag(g.anti_whale_modifiable) === true) warnings.push('Max-transaction limit can be changed by the owner');
    if (flag(g.cannot_buy) === true) warnings.push('GoPlus reports the token cannot be bought right now');
    if (owner === 'UNKNOWN') unknowns.push('Contract owner status unknown (GoPlus returned partial data)');
    const REQUIRED: [keyof GoPlusToken, string][] = [['is_mintable', 'mint'], ['owner_change_balance', 'balance change'], ['hidden_owner', 'hidden owner'],
      ['can_take_back_ownership', 'take back ownership'], ['selfdestruct', 'self-destruct'], ['slippage_modifiable', 'tax change'],
      ['transfer_pausable', 'pause'], ['is_blacklisted', 'blacklist'], ['is_proxy', 'proxy']];
    const missing = REQUIRED.filter(([k]) => flag(g[k] as string | undefined) === null).map(([, label]) => label);
    if (missing.length) { unknowns.push(`GoPlus returned partial data — not checked: ${missing.join(', ')}`); if (checks.contract === 'ok') checks.contract = 'unknown'; }
    if (ownerLive) warnings.push(`Contract owner is NOT renounced (${ownerAddress!.slice(0, 10)}…) — the owner keeps admin powers`);
    if (critical.length + warnings.length > before) checks.contract = 'issue';
  }
  checks.developer = !g ? 'unknown' : flag(g.honeypot_with_same_creator) === true ? 'issue' : flag(g.honeypot_with_same_creator) === false ? 'ok' : 'unknown';
  if (g && checks.developer === 'unknown') unknowns.push('Creator honeypot history unknown');

  // ---- Sell simulation (GoPlus and honeypot.is each buy and sell in a simulation; nothing is traded) ----
  const gpHoney = flag(g?.is_honeypot);
  const gpSellAll = flag(g?.cannot_sell_all);
  const gpBuyTax = frac(g?.buy_tax), gpSellTax = frac(g?.sell_tax);
  const hpRan = !!hp && (hp.simulationSuccess === true || hp.honeypotResult?.isHoneypot === true);
  const hpHoney = hp?.honeypotResult?.isHoneypot === true;
  const sources: string[] = [];
  if (gpSellTax !== null) sources.push('GoPlus');
  if (hpRan) sources.push('honeypot.is');
  let sellSim: EvmSecurityExtra['sellSim'] = 'unknown';
  if (gpHoney === true || hpHoney) {
    sellSim = 'honeypot';
    critical.push(`Honeypot: a simulated sell FAILED (${[gpHoney ? 'GoPlus' : '', hpHoney ? 'honeypot.is' : ''].filter(Boolean).join(' + ')})${hp?.honeypotResult?.honeypotReason ? ` — ${hp.honeypotResult.honeypotReason}` : ''}`);
  } else if (gpSellAll === true) {
    sellSim = 'honeypot';
    critical.push('Holders cannot sell all of their tokens (GoPlus)');
  } else if (sources.length) sellSim = 'ok';
  checks.sellTest = sellSim === 'ok' ? 'ok' : sellSim === 'honeypot' ? 'issue' : 'unknown';
  if (sellSim === 'unknown') unknowns.push('Sell simulation not available yet (GoPlus and honeypot.is gave no result — common for very new pools)');

  const pct = (x: number | null) => (x === null ? null : x * 100);
  const taxes = (a: number | null, b: number | null) => (a === null && b === null ? null : Math.max(a ?? 0, b ?? 0));
  const buyTaxPct = taxes(pct(gpBuyTax), hpRan ? hp?.simulationResult?.buyTax ?? null : null);
  const sellTaxPct = taxes(pct(gpSellTax), hpRan ? hp?.simulationResult?.sellTax ?? null : null);
  for (const [side, t] of [['Sell', sellTaxPct], ['Buy', buyTaxPct]] as const) {
    if (t === null) continue;
    if (t >= 30) { critical.push(`${side} tax ${t.toFixed(0)}% — most of your money would be taken`); checks.sellTest = 'issue'; }
    else if (t >= 10) { warnings.push(`${side} tax ${t.toFixed(0)}%`); if (checks.sellTest === 'ok') checks.sellTest = 'issue'; }
  }

  // ---- Holder distribution (pools, burn addresses and locked tokens excluded) ----
  // Pools: DexScreener pair addresses, GoPlus's dex list, and Uniswap/Pancake v4 pool managers (one contract holds every v4 pool's tokens).
  const pools = new Set([...input.poolAddresses.map((a) => a.toLowerCase()),
    ...((g?.dex ?? []).flatMap((d) => [(d.pair ?? '').toLowerCase(), (d.pool_manager ?? '').toLowerCase()]).filter(Boolean))]);
  const holderCount = g?.holder_count !== undefined && g.holder_count !== '' ? Number(g.holder_count) : null;
  let top10Pct: number | null = null, topHolderPct: number | null = null, unidentifiedContractPct: number | null = null;
  const holders = (g?.holders ?? []).filter((h) => h.address);
  if (!holders.length || !holderCount) {
    unknowns.push('Holder distribution unavailable (GoPlus has no holder list yet)');
    checks.holders = 'unknown';
  } else {
    const real: { address: string; pct: number }[] = [];
    let unidentified = 0;
    for (const h of holders) {
      const a = h.address.toLowerCase();
      const p = (frac(h.percent) ?? 0) * 100;
      if (pools.has(a) || burnLike(a) || h.is_locked === 1 || (h.is_contract === 1 && POOL_TAG.test(h.tag ?? ''))) continue;
      // A contract holding a big share may be a launchpad curve, lock or vesting contract — or not: it cannot be verified.
      // Smaller contracts (e.g. smart-contract wallets, common on Base) count as ordinary holders.
      if (h.is_contract === 1 && p > 10) { unidentified += p; continue; }
      real.push({ address: a, pct: p });
    }
    real.sort((a, b) => b.pct - a.pct);
    top10Pct = real.slice(0, 10).reduce((s, h) => s + h.pct, 0);
    topHolderPct = real[0]?.pct ?? 0;
    unidentifiedContractPct = unidentified;
    checks.holders = 'ok';
    if (topHolderPct > 50) { critical.push(`A single wallet holds ${topHolderPct.toFixed(1)}% of supply`); checks.holders = 'issue'; }
    else if (topHolderPct > 15) { warnings.push(`Largest wallet holds ${topHolderPct.toFixed(1)}%`); checks.holders = 'issue'; }
    if (top10Pct > 60) { critical.push(`Top 10 wallets hold ${top10Pct.toFixed(1)}% — extreme concentration`); checks.holders = 'issue'; }
    else if (top10Pct > 30) { warnings.push(`Top 10 wallets hold ${top10Pct.toFixed(1)}%`); checks.holders = 'issue'; }
    if (unidentified > 20) { unknowns.push(`${unidentified.toFixed(0)}% of supply sits in unidentified contracts (launchpad curve, lock, or something else) — cannot verify`); checks.holders = 'unknown'; }
  }
  const devPct = pct(frac(g?.creator_percent));

  // ---- Liquidity and LP lock ----
  let lpLockedPct: number | null = null;
  const lp = (g?.lp_holders ?? []).filter((h) => h.address);
  if (lp.length) {
    lpLockedPct = lp.reduce((s, h) => s + ((h.is_locked === 1 || burnLike(h.address)) ? (frac(h.percent) ?? 0) * 100 : 0), 0);
    const topLp = [...lp].sort((a, b) => (frac(b.percent) ?? 0) - (frac(a.percent) ?? 0))[0];
    const topLpPct = (frac(topLp.percent) ?? 0) * 100;
    if (lpLockedPct < 5 && topLp.is_contract !== 1 && topLp.is_locked !== 1 && !burnLike(topLp.address) && topLpPct > 50) {
      critical.push(`A wallet holds ${topLpPct.toFixed(0)}% of the liquidity tokens unlocked — it can pull the liquidity at any time`);
      checks.liquidity = 'issue';
    } else if (lpLockedPct < 50) { warnings.push(`Only ${lpLockedPct.toFixed(0)}% of liquidity is locked/burned — liquidity can be pulled`); checks.liquidity = 'issue'; }
    else checks.liquidity = 'ok';
  } else { unknowns.push('Liquidity lock unverifiable (no LP tokens found — e.g. Uniswap v4 or launchpad pool)'); checks.liquidity = 'unknown'; }
  const liq = input.liquidityUsd;
  if (liq === null) { unknowns.push('Liquidity data unavailable'); checks.liquidity = 'unknown'; }
  else if (liq < 5_000) { critical.push(`Liquidity only ${Math.round(liq)} USD — exits are not realistically executable`); checks.liquidity = 'issue'; }

  // ---- Trading pattern ----
  if (input.buys24h !== null && input.sells24h !== null) {
    checks.trading = 'ok';
    if (input.buys24h > 50 && input.sells24h === 0) { critical.push('Many buys but zero sells in 24h — honeypot pattern'); checks.trading = 'issue'; }
    if (liq && input.vol1h && input.vol1h / liq > 25) { warnings.push(`1h volume is ${(input.vol1h / liq).toFixed(0)}x liquidity — likely wash/bot volume`); checks.trading = 'issue'; }
  } else { unknowns.push('Buy/sell counts unavailable'); checks.trading = 'unknown'; }

  const classification = critical.length ? 'REJECT' : warnings.length || unknowns.length ? 'WARNING' : 'PASS';
  const mintable = flag(g?.is_mintable);
  return {
    result: {
      classification,
      mintAuthority: mintable === false ? 'revoked' : mintable === null ? 'UNKNOWN' : ownerLive ? (ownerAddress ?? 'owner') : 'revoked',
      freezeAuthority: 'n/a',
      tokenProgram: null, extensions: [], transferFeePct: taxes(buyTaxPct, sellTaxPct),
      lpLockedPct, top10Pct, top20Pct: null, topHolderPct, devPct, insiderPct: null, insiderNetworks: null, rugcheckScore: null,
      critical, warnings, unknowns, checks, holders: [],
    },
    extra: {
      owner, ownerAddress, buyTaxPct, sellTaxPct, sellSim, sellSimSources: sources,
      openSource: flag(g?.is_open_source), proxy: flag(g?.is_proxy), holderCount, creator: g?.creator_address?.toLowerCase() ?? null,
      unidentifiedContractPct,
    },
  };
}
