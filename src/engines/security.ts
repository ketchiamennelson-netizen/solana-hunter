import type { RcReport } from '../providers/rugcheck.js';
import type { JupToken } from '../providers/jupiter.js';
import type { AggregatedMarket } from '../providers/dexscreener.js';
import type { SellTest } from './sellTest.js';

export type SecurityClass = 'PASS' | 'WARNING' | 'REJECT';

export interface SecurityInput {
  mint: string;
  rug: RcReport | null;          // null = RugCheck unavailable
  jup: JupToken | null;
  market: AggregatedMarket | null;
  prev?: { devPct: number | null; liquidityUsd: number | null; top10Pct: number | null } | null;
  devRugHistory?: boolean | null; // from developer engine
  devRisk?: { level: string; notes: string[] } | null; // from developer engine
  sellTest?: SellTest | null;     // undefined = not run yet; null = could not run (UNKNOWN)
}

export interface HolderView { address: string; owner: string; pct: number; insider: boolean }

export interface SecurityResult {
  classification: SecurityClass;
  mintAuthority: string;   // 'revoked' | <address> | 'UNKNOWN'
  freezeAuthority: string;
  tokenProgram: string | null;
  extensions: string[];
  transferFeePct: number | null;
  lpLockedPct: number | null;
  top10Pct: number | null;
  top20Pct: number | null;
  topHolderPct: number | null;
  devPct: number | null;
  insiderPct: number | null;
  insiderNetworks: number | null;
  rugcheckScore: number | null;
  critical: string[];
  warnings: string[];
  unknowns: string[];
  checks: Record<string, 'ok' | 'issue' | 'unknown'>;
  holders: HolderView[];   // non-pool top holders
  sellTest?: SellTest | null;
  bundleClusterPct?: number | null;
}

const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const isAddr = (v: unknown) => typeof v === 'string' && v.length >= 32 && v !== '11111111111111111111111111111111';

/**
 * RugCheck lists EVERY Token-2022 extension key, with null/false when the extension is not active.
 * Only extensions with a live value/authority are reported.
 */
export function parseExtensions(raw: unknown): { name: string; severity: 'critical' | 'warning'; message: string }[] {
  if (!raw || typeof raw !== 'object') return [];
  const e = raw as Record<string, any>;
  const out: { name: string; severity: 'critical' | 'warning'; message: string }[] = [];
  if (e.permanentDelegate && isAddr(e.permanentDelegate.delegate ?? e.permanentDelegate))
    out.push({ name: 'permanentDelegate', severity: 'critical', message: 'Permanent delegate set — a third party can move/burn anyone\'s tokens' });
  if (e.nonTransferable === true || (e.nonTransferable && typeof e.nonTransferable === 'object'))
    out.push({ name: 'nonTransferable', severity: 'critical', message: 'Token is non-transferable — cannot be sold' });
  if (e.pausableConfig && (isAddr(e.pausableConfig.authority) || e.pausableConfig.paused === true))
    out.push({ name: 'pausableConfig', severity: 'critical', message: 'Pausable extension with live authority — transfers can be halted' });
  const das = e.defaultAccountState?.state ?? e.defaultAccountState?.accountState;
  if (das && String(das).toLowerCase().includes('frozen'))
    out.push({ name: 'defaultAccountState', severity: 'critical', message: 'New token accounts are frozen by default' });
  if (e.transferHook && (isAddr(e.transferHook.programId) || isAddr(e.transferHook.program_id)))
    out.push({ name: 'transferHook', severity: 'warning', message: 'Transfer hook program attached — custom code runs on every transfer (can block sells)' });
  if (e.confidentialTransferMint && isAddr(e.confidentialTransferMint.authority))
    out.push({ name: 'confidentialTransfer', severity: 'warning', message: 'Confidential transfers enabled (balances can be hidden)' });
  if (isAddr(e.mintCloseAuthority?.closeAuthority ?? e.mintCloseAuthority))
    out.push({ name: 'mintCloseAuthority', severity: 'warning', message: 'Mint close authority set' });
  if (e.scaledUiAmountConfig && isAddr(e.scaledUiAmountConfig.authority))
    out.push({ name: 'scaledUiAmount', severity: 'warning', message: 'Scaled UI amount authority can change displayed balances' });
  if (e.interestBearingConfig && isAddr(e.interestBearingConfig.rateAuthority))
    out.push({ name: 'interestBearing', severity: 'warning', message: 'Interest-bearing config with live rate authority' });
  return out;
}

/** Pure evaluation: given raw provider data, produce a security classification with evidence. UNKNOWN never counts as PASS. */
export function evaluateSecurity(input: SecurityInput): SecurityResult {
  const { rug, jup, market } = input;
  const critical: string[] = [];
  const warnings: string[] = [];
  const unknowns: string[] = [];
  const checks: SecurityResult['checks'] = {};

  // ---------- Authorities ----------
  let mintAuthority = 'UNKNOWN';
  let freezeAuthority = 'UNKNOWN';
  if (rug) {
    mintAuthority = rug.mintAuthority ? rug.mintAuthority : 'revoked';
    freezeAuthority = rug.freezeAuthority ? rug.freezeAuthority : 'revoked';
  } else if (jup?.audit) {
    if (jup.audit.mintAuthorityDisabled !== undefined) mintAuthority = jup.audit.mintAuthorityDisabled ? 'revoked' : 'ENABLED';
    if (jup.audit.freezeAuthorityDisabled !== undefined) freezeAuthority = jup.audit.freezeAuthorityDisabled ? 'revoked' : 'ENABLED';
  }
  if (mintAuthority === 'UNKNOWN') { unknowns.push('Mint authority status could not be verified'); checks.mintAuthority = 'unknown'; }
  else if (mintAuthority !== 'revoked') { critical.push('Mint authority is ENABLED — supply can be inflated at will'); checks.mintAuthority = 'issue'; }
  else checks.mintAuthority = 'ok';
  if (freezeAuthority === 'UNKNOWN') { unknowns.push('Freeze authority status could not be verified'); checks.freezeAuthority = 'unknown'; }
  else if (freezeAuthority !== 'revoked') { critical.push('Freeze authority is ENABLED — holders can be frozen (honeypot risk)'); checks.freezeAuthority = 'issue'; }
  else checks.freezeAuthority = 'ok';

  // ---------- Token program / extensions / transfer fee ----------
  const tokenProgram = rug?.tokenProgram ?? jup?.tokenProgram ?? null;
  const ext = parseExtensions(rug?.token_extensions);
  const extensions = ext.map((e) => e.name);
  let transferFeePct: number | null = rug?.transferFee ? Number(rug.transferFee.pct ?? 0) : null;
  if (tokenProgram === TOKEN_2022) {
    if (!rug) { unknowns.push('Token-2022 extensions could not be inspected'); checks.extensions = 'unknown'; }
    else {
      for (const e of ext) (e.severity === 'critical' ? critical : warnings).push(e.message);
      checks.extensions = ext.length ? 'issue' : 'ok';
    }
  } else checks.extensions = tokenProgram ? 'ok' : 'unknown';
  if (transferFeePct !== null && transferFeePct > 0) {
    if (transferFeePct >= 10) critical.push(`Transfer fee of ${transferFeePct}% — effectively a sell tax trap`);
    else warnings.push(`Transfer fee of ${transferFeePct}% on every transfer`);
  }
  if (rug?.tokenMeta?.mutable) warnings.push('Token metadata is mutable (name/image can be changed)');

  // ---------- Rug flags from RugCheck ----------
  if (rug?.rugged) critical.push('RugCheck marks this token as RUGGED');
  const risks = rug?.risks ?? [];
  let creatorRugHistory = input.devRugHistory ?? null;
  for (const r of risks) {
    const n = r.name.toLowerCase();
    if (n.includes('creator history of rugged')) { creatorRugHistory = true; continue; }
    if (n.includes('mint authority') || n.includes('freeze authority')) continue; // handled above
    if (n.includes('single holder') || n.includes('holder concentration') || n.includes('top 10')) continue; // recomputed below excluding pools
    if (r.level === 'danger') warnings.push(`RugCheck danger: ${r.name}${r.value ? ` (${r.value})` : ''}`);
    else if (r.level === 'warn') warnings.push(`RugCheck warning: ${r.name}${r.value ? ` (${r.value})` : ''}`);
  }
  if (creatorRugHistory === true) { critical.push('Creator wallet has a history of rugged tokens'); checks.developer = 'issue'; }
  else if (creatorRugHistory === false) checks.developer = 'ok';
  else if (rug) checks.developer = 'ok'; // RugCheck checked and raised no creator-history risk
  else { unknowns.push('Developer rug history could not be checked'); checks.developer = 'unknown'; }

  // ---------- Holders (excluding liquidity pool accounts) ----------
  let holders: HolderView[] = [];
  let top10Pct: number | null = null, top20Pct: number | null = null, topHolderPct: number | null = null;
  let devPct: number | null = null, insiderPct: number | null = null;
  if (rug?.topHolders?.length) {
    const poolOwners = new Set<string>();
    for (const m of rug.markets ?? []) { poolOwners.add(m.pubkey); }
    for (const p of market?.pools ?? []) poolOwners.add(p.pairAddress);
    if (jup?.graduatedPool) poolOwners.add(jup.graduatedPool);
    if (jup?.firstPool?.id) poolOwners.add(jup.firstPool.id);
    holders = rug.topHolders
      .filter((h) => !poolOwners.has(h.owner) && !poolOwners.has(h.address))
      .map((h) => ({ address: h.address, owner: h.owner, pct: h.pct, insider: !!h.insider }));
    const sumTop = (n: number) => holders.slice(0, n).reduce((s, h) => s + h.pct, 0);
    top10Pct = sumTop(10); top20Pct = sumTop(20); topHolderPct = holders[0]?.pct ?? 0;
    insiderPct = holders.filter((h) => h.insider).reduce((s, h) => s + h.pct, 0);
    const creator = rug.creator;
    const devHolder = creator ? holders.find((h) => h.owner === creator) : undefined;
    devPct = devHolder ? devHolder.pct : rug.creatorBalance !== undefined && rug.token?.supply
      ? (rug.creatorBalance / rug.token.supply) * 100 : jup?.audit?.devBalancePercentage ?? null;
    checks.holders = 'ok';
    if (topHolderPct > 50) { critical.push(`A single non-pool wallet holds ${topHolderPct.toFixed(1)}% of supply`); checks.holders = 'issue'; }
    else if (topHolderPct > 15) { warnings.push(`Largest non-pool wallet holds ${topHolderPct.toFixed(1)}%`); checks.holders = 'issue'; }
    if (top10Pct > 60) { critical.push(`Top 10 non-pool wallets hold ${top10Pct.toFixed(1)}% — extreme concentration`); checks.holders = 'issue'; }
    else if (top10Pct > 30) { warnings.push(`Top 10 non-pool wallets hold ${top10Pct.toFixed(1)}%`); checks.holders = 'issue'; }
    if (devPct !== null && devPct > 10) warnings.push(`Developer holds ${devPct.toFixed(1)}% of supply`);
  } else {
    unknowns.push('Holder distribution unavailable');
    checks.holders = 'unknown';
    devPct = jup?.audit?.devBalancePercentage ?? null;
    top10Pct = jup?.audit?.topHoldersPercentage ?? null; // Jupiter's figure may include pools; used for display only
  }

  // Insider / bundle clusters
  const supply = rug?.token?.supply ?? null;
  const networks = rug?.insiderNetworks ?? null;
  let clusterPct: number | null = null;
  if (networks && supply) {
    clusterPct = networks.reduce((s, n) => s + (n.tokenAmount / supply) * 100, 0);
    insiderPct = Math.max(insiderPct ?? 0, clusterPct);
    if (clusterPct > 35) critical.push(`Linked wallet clusters (bundles/insiders) control ~${clusterPct.toFixed(1)}% of supply`);
    else if (clusterPct > 12) warnings.push(`Linked wallet clusters control ~${clusterPct.toFixed(1)}% of supply (${networks.length} networks)`);
  }

  // ---------- Liquidity ----------
  let lpLockedPct: number | null = null;
  if (rug?.markets?.length) {
    // liquidity-weighted LP locked % across markets
    let w = 0, s = 0;
    for (const m of rug.markets) {
      const usd = (m.lp?.quoteUSD ?? 0) + (m.lp?.baseUSD ?? 0);
      if (m.lp?.lpLockedPct !== undefined && usd > 0) { w += usd; s += usd * m.lp.lpLockedPct; }
    }
    lpLockedPct = w > 0 ? s / w : null;
  }
  const onCurve = market?.bondingCurve ?? false;
  const liq = market?.liquidityUsd ?? input.jup?.liquidity ?? null;
  if (lpLockedPct === null) { unknowns.push('LP lock/burn status unverifiable'); checks.liquidity = 'unknown'; }
  else if (lpLockedPct < 50) { warnings.push(`Only ${lpLockedPct.toFixed(0)}% of LP is locked/burned — liquidity can be pulled`); checks.liquidity = 'issue'; }
  else checks.liquidity = 'ok';
  if (liq === null) { unknowns.push('Liquidity data unavailable'); checks.liquidity = 'unknown'; }
  else if (onCurve) {
    // Bonding-curve tokens trade against the launchpad's curve contract (no LP to pull); depth is still thin.
    if (liq < 1_500) { critical.push(`Bonding-curve liquidity only ${Math.round(liq)} USD — exits are not realistically executable`); checks.liquidity = 'issue'; }
    else if (liq < 5_000) warnings.push(`Still on the launchpad bonding curve with ~$${Math.round(liq)} of depth — small orders move the price a lot`);
  }
  else if (liq < 5_000) { critical.push(`Liquidity only ${Math.round(liq)} USD — exits are not realistically executable`); checks.liquidity = 'issue'; }
  if (input.prev?.liquidityUsd && liq !== null) {
    const drop = (1 - liq / input.prev.liquidityUsd) * 100;
    if (drop >= 50) critical.push(`Liquidity fell ${drop.toFixed(0)}% since last check — possible liquidity pull`);
    else if (drop >= 25) warnings.push(`Liquidity fell ${drop.toFixed(0)}% since last check`);
  }
  if (input.prev?.devPct != null && devPct != null && input.prev.devPct - devPct >= 1) {
    warnings.push(`Developer reduced holdings from ${input.prev.devPct.toFixed(2)}% to ${devPct.toFixed(2)}% (selling)`);
  }

  // ---------- Trading manipulation ----------
  checks.trading = 'ok';
  if (market) {
    if (market.buys24h > 50 && market.sells24h === 0) { critical.push('Many buys but zero sells in 24h — honeypot pattern'); checks.trading = 'issue'; }
    if (liq && market.volume.h1 > 0 && market.volume.h1 / liq > 25) { warnings.push(`1h volume is ${(market.volume.h1 / liq).toFixed(0)}x liquidity — likely wash/bot volume`); checks.trading = 'issue'; }
  } else checks.trading = 'unknown';
  const s1 = jup?.stats1h;
  if (s1 && (s1.buyVolume ?? 0) + (s1.sellVolume ?? 0) > 10_000) {
    const total = (s1.buyVolume ?? 0) + (s1.sellVolume ?? 0);
    const organic = (s1.buyOrganicVolume ?? 0) + (s1.sellOrganicVolume ?? 0);
    const ratio = organic / total;
    if (ratio < 0.02) { warnings.push(`Only ${(ratio * 100).toFixed(1)}% of 1h volume is organic (Jupiter) — dominated by bots`); checks.trading = 'issue'; }
    const trades = (s1.numBuys ?? 0) + (s1.numSells ?? 0);
    if (s1.numTraders && trades / s1.numTraders > 15) { warnings.push(`High repeat-trading: ${(trades / s1.numTraders).toFixed(0)} trades per trader in 1h`); checks.trading = 'issue'; }
  }
  if (jup?.audit?.isSus) warnings.push('Jupiter flags this token as suspicious');

  // ---------- Sell test (Jupiter buy + sell QUOTES; nothing is traded) ----------
  if (input.sellTest !== undefined) {
    const t = input.sellTest;
    if (!t || t.status === 'unknown') { unknowns.push('Sell test could not run (Jupiter quote API unavailable)'); checks.sellTest = 'unknown'; }
    else if (t.status === 'not_tradable') { unknowns.push('Jupiter has no route for this token yet — sell test not possible'); checks.sellTest = 'unknown'; }
    else if (t.status === 'no_sell_route') { critical.push('Jupiter can quote a BUY but finds NO route to SELL — honeypot pattern'); checks.sellTest = 'issue'; }
    else {
      const loss = t.roundTripLossPct ?? 0;
      checks.sellTest = 'ok';
      if (loss >= 40) { critical.push(`Sell test: buying then selling ${t.testSol} SOL would lose ${loss.toFixed(0)}% — hidden tax or no real exit`); checks.sellTest = 'issue'; }
      else if (loss >= 15) { warnings.push(`Sell test: a ${t.testSol} SOL round trip loses ${loss.toFixed(0)}% to fees/tax/price impact`); checks.sellTest = 'issue'; }
    }
  }

  // ---------- Developer / deployer history ----------
  if (input.devRisk && (input.devRisk.level === 'high' || input.devRisk.level === 'critical'))
    for (const n of input.devRisk.notes) warnings.push(`Developer: ${n}`);

  // ---------- Classification ----------
  const required = ['mintAuthority', 'freezeAuthority', 'holders', 'liquidity', 'developer', ...(input.sellTest !== undefined ? ['sellTest'] : [])];
  const missingRequired = required.some((k) => checks[k] === 'unknown' || checks[k] === undefined);
  const classification: SecurityClass = critical.length ? 'REJECT' : warnings.length || unknowns.length || missingRequired ? 'WARNING' : 'PASS';

  return {
    classification, mintAuthority, freezeAuthority, tokenProgram, extensions, transferFeePct, lpLockedPct,
    top10Pct, top20Pct, topHolderPct, devPct, insiderPct, insiderNetworks: networks?.length ?? null,
    rugcheckScore: rug?.score_normalised ?? null, critical, warnings, unknowns, checks, holders,
    sellTest: input.sellTest, bundleClusterPct: clusterPct,
  };
}
