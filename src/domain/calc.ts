/**
 * 금융 계산 엔진 — 순수 함수. 화면은 계산하지 않고 이 결과만 읽는다.
 *
 * 정의 (최종 승인본)
 *   총원가            = (묶음이면 배분 매입가 + 배분 공통비용, 아니면 매입가) + 매입 쪽 비용
 *   판매 실수령        = 판매가 − 판매 비용 − 판매 후 조정(환불)
 *   확정수익           = 실수령 − 총원가 (판매완료만, 판매일 기준)
 *   순수익             = 확정수익 합 − 기타 지출 합 (지출일 기준)
 *   기존 체감 보유금액  = 전체 재고 원가 − 누적 확정수익           (v1 정의)
 *   실사용 체감가       = 실사용 기기 원가 합계 − 누적 순수익
 *   개별 본체 체감가    = 본체 총원가 − 연결된 구성품 확정수익     (표시 전용, 어떤 합계에도 더하지 않음)
 *   재고 예상이익       = 현재 재고를 예상가에 팔 때 추가로 생기는 수익 합
 *   예상 회수금액       = 현재 재고의 예상 판매 실수령액 합
 *
 * 중복 집계 방지
 *   - 확정수익은 물건 단위로만 계산해 더한다. 묶음 손익 = 구성원 확정수익 합.
 *   - 본체 체감가·회수율·미회수 원금은 파생 표시값이며 합계에 쓰지 않는다.
 *   - 묶음 배분 합 = 묶음 총액(매입가·공통비용 각각). 나머지 원은 본체에 붙인다.
 */
import type {
  AllocMethod,
  Category,
  Expense,
  ISODate,
  Item,
  Lot,
  LotRole,
  Won,
} from './types';
import { daysBetween, monthKey } from './dates';

export const DEFAULT_STALE_DAYS = 30;

// ───────────────────────── 묶음 배분 ─────────────────────────

/** 정수 가중치로 total을 나눈다. 버림 후 남은 원은 remainderTo에 붙인다. */
export function splitByWeights(
  total: Won,
  weights: Array<[string, number]>,
  remainderTo: string,
): Map<string, Won> {
  const out = new Map<string, Won>();
  const W = weights.reduce((a, [, w]) => a + Math.max(0, Math.round(w)), 0);
  for (const [id] of weights) out.set(id, 0);
  if (weights.length === 0) return out;
  if (W === 0) {
    out.set(remainderTo, total);
    return out;
  }
  const bt = BigInt(Math.round(total));
  const bW = BigInt(W);
  let assigned = 0;
  for (const [id, w] of weights) {
    const share = Number((bt * BigInt(Math.max(0, Math.round(w)))) / bW);
    out.set(id, share);
    assigned += share;
  }
  out.set(remainderTo, (out.get(remainderTo) ?? 0) + (total - assigned));
  return out;
}

/** 묶음 구성원 정렬: 본체 → 구성품 → 사은품, 같은 역할은 생성 순 */
export function orderMembers<T extends Pick<Item, 'id' | 'lotRole' | 'createdAt'>>(members: T[]): T[] {
  const rank = (r?: LotRole) => (r === 'main' ? 0 : r === 'part' ? 1 : r === 'gift' ? 2 : 1);
  return [...members].sort(
    (a, b) =>
      rank(a.lotRole) - rank(b.lotRole) ||
      a.createdAt.localeCompare(b.createdAt) ||
      a.id.localeCompare(b.id),
  );
}

export function remainderTarget(lot: Pick<Lot, 'allocation'>, ordered: Pick<Item, 'id' | 'lotRole'>[]): string {
  const main = ordered.find((m) => m.lotRole === 'main');
  if (main) return main.id;
  let best = ordered[0]?.id ?? '';
  let bw = -1;
  for (const m of ordered) {
    const w = lot.allocation.weights[m.id] ?? 0;
    if (w > bw) {
      bw = w;
      best = m.id;
    }
  }
  return best;
}

export interface AllocShare {
  price: Won;
  shared: Won;
}

/** 묶음 매입가와 공통비용을 같은 가중치로 배분한다. 삭제된 구성원도 가중치에 포함(다른 물건 원가가 흔들리지 않도록). */
export function allocateLot(lot: Lot, members: Item[]): Map<string, AllocShare> {
  const ordered = orderMembers(members);
  const weights: Array<[string, number]> = ordered.map((m) => [m.id, lot.allocation.weights[m.id] ?? 0]);
  const target = remainderTarget(lot, ordered);
  const sharedTotal = lot.sharedCosts.reduce((a, c) => a + c.amount, 0);
  const price = splitByWeights(lot.totalPrice, weights, target);
  const shared = splitByWeights(sharedTotal, weights, target);
  const out = new Map<string, AllocShare>();
  for (const m of ordered) out.set(m.id, { price: price.get(m.id) ?? 0, shared: shared.get(m.id) ?? 0 });
  return out;
}

export interface WeightInput {
  id: string;
  role: LotRole;
  expected?: Won;
  /** 비율 직접(%) */
  ratio?: number;
  /** 금액 직접 */
  manual?: Won;
}

/** 배분 방식 → 저장할 정수 가중치. 저장 시점에 고정한다(예상가가 바뀌어도 원가가 흔들리지 않게). */
export function buildWeights(method: AllocMethod, members: WeightInput[]): Record<string, number> {
  const w: Record<string, number> = {};
  const nonGift = members.filter((m) => m.role !== 'gift');
  const main = members.find((m) => m.role === 'main') ?? nonGift[0] ?? members[0];
  for (const m of members) w[m.id] = 0;
  switch (method) {
    case 'main':
      if (main) w[main.id] = 1;
      break;
    case 'equal':
      for (const m of nonGift) w[m.id] = 1;
      if (!nonGift.length && main) w[main.id] = 1;
      break;
    case 'expected': {
      let any = false;
      for (const m of nonGift) {
        const v = Math.max(0, Math.round(m.expected ?? 0));
        w[m.id] = v;
        if (v > 0) any = true;
      }
      if (!any) for (const m of nonGift) w[m.id] = 1;
      break;
    }
    case 'ratio':
      for (const m of members) w[m.id] = Math.max(0, Math.round((m.ratio ?? 0) * 100));
      break;
    case 'manual':
      for (const m of members) w[m.id] = Math.max(0, Math.round(m.manual ?? 0));
      break;
  }
  return w;
}

// ───────────────────────── 물건 단위 계산 ─────────────────────────

export interface ItemCalc {
  item: Item;
  allocPrice: Won;
  allocShared: Won;
  ownCosts: Won;
  totalCost: Won;
  sold: boolean;
  saleGross: Won;
  saleCosts: Won;
  adjustments: Won;
  proceeds: Won;
  profit: Won;
  roi: number | null;
  margin: number | null;
  heldDays: number;
  expectedNet: Won | null;
  expectedProfit: Won | null;
  stale: boolean;
  staleDays: number;
  /** 묶음 구성원일 때 다른 구성원 확정수익 합 (표시 전용) */
  linkedProfit: Won;
  /** 개별 본체 체감가 = 총원가 − 연결 구성품 확정수익 (표시 전용) */
  bodyFelt: Won | null;
}

export function costSum(costs: { amount: Won }[] | undefined): Won {
  let t = 0;
  for (const c of costs ?? []) t += c.amount;
  return t;
}

export function ratio(numer: number, denom: number): number | null {
  if (!denom) return null;
  return numer / denom;
}

export interface LotCalc {
  lot: Lot;
  members: ItemCalc[];
  /** 묶음 총 투입액 = 총액 + 공통비용 + 구성원 개별 비용 */
  totalCost: Won;
  recovered: Won;
  unrecovered: Won;
  surplus: Won;
  realizedProfit: Won;
  remainingStockCost: Won;
  progress: number;
  locked: boolean;
  soldCount: number;
}

export interface MonthAgg {
  key: string;
  profit: Won;
  expenses: Won;
  net: Won;
  salesCount: number;
  salesGross: Won;
  proceeds: Won;
  purchases: Won;
  buysCount: number;
  cashFlow: Won;
}

export interface Totals {
  realizedProfit: Won;
  expensesTotal: Won;
  netProfit: Won;
  inventoryCost: Won;
  inventoryCostResale: Won;
  personalCost: Won;
  feltHolding: Won;
  personalFelt: Won;
  expectedProfit: Won;
  expectedRecovery: Won;
  expectedMissing: number;
  afterAllSold: Won;
  avgRecoveryDays: number | null;
  avgRoi: number | null;
  investedRoi: number | null;
  soldCount: number;
  heldCount: number;
  personalCount: number;
  staleCount: number;
  staleCost: Won;
  zeroCostSold: number;
  lossCount: number;
}

export interface LedgerCalc {
  today: ISODate;
  byId: Map<string, ItemCalc>;
  active: ItemCalc[];
  held: ItemCalc[];
  sold: ItemCalc[];
  lots: Map<string, LotCalc>;
  totals: Totals;
  months: Map<string, MonthAgg>;
  quarantined: string[];
}

export interface LedgerInput {
  items: Item[];
  lots: Lot[];
  expenses: Expense[];
  categories: Category[];
  today: ISODate;
}

function isUsableItem(it: Item): boolean {
  return (
    !!it &&
    typeof it.id === 'string' &&
    !!it.buy &&
    Number.isFinite(it.buy.price) &&
    typeof it.buy.date === 'string' &&
    Array.isArray(it.costs)
  );
}

function emptyMonth(key: string): MonthAgg {
  return {
    key,
    profit: 0,
    expenses: 0,
    net: 0,
    salesCount: 0,
    salesGross: 0,
    proceeds: 0,
    purchases: 0,
    buysCount: 0,
    cashFlow: 0,
  };
}

export function computeLedger(input: LedgerInput): LedgerCalc {
  const { today } = input;
  const quarantined: string[] = [];
  const items = input.items.filter((it) => {
    const ok = isUsableItem(it);
    if (!ok) quarantined.push(String((it as Item)?.id ?? '?'));
    return ok;
  });
  const staleOf = new Map<string, number>();
  for (const c of input.categories) staleOf.set(c.id, c.staleDays || DEFAULT_STALE_DAYS);

  const lotsById = new Map<string, Lot>();
  for (const l of input.lots) lotsById.set(l.id, l);

  // 묶음별 구성원(삭제 포함) → 배분
  const membersByLot = new Map<string, Item[]>();
  for (const it of items) {
    if (it.lotId && lotsById.has(it.lotId)) {
      const arr = membersByLot.get(it.lotId) ?? [];
      arr.push(it);
      membersByLot.set(it.lotId, arr);
    }
  }
  const alloc = new Map<string, AllocShare>();
  for (const [lotId, members] of membersByLot) {
    for (const [id, share] of allocateLot(lotsById.get(lotId)!, members)) alloc.set(id, share);
  }

  const byId = new Map<string, ItemCalc>();
  for (const it of items) {
    const share = alloc.get(it.id);
    const allocPrice = share ? share.price : it.buy.price;
    const allocShared = share ? share.shared : 0;
    const ownCosts = costSum(it.costs);
    const totalCost = allocPrice + allocShared + ownCosts;
    const sold = it.status === 'sold' && !!it.sale;
    const saleGross = sold ? it.sale!.price : 0;
    const saleCosts = sold ? costSum(it.sale!.costs) : 0;
    const adjustments = sold ? costSum(it.sale!.adjustments) : 0;
    const proceeds = sold ? saleGross - saleCosts - adjustments : 0;
    const profit = sold ? proceeds - totalCost : 0;
    const endDate = sold ? it.sale!.date : today;
    const heldDays = Math.max(0, daysBetween(it.buy.date, endDate));
    const staleDays = staleOf.get(it.categoryId) ?? DEFAULT_STALE_DAYS;
    const expected = it.prices?.expected;
    const hasExpected = !sold && typeof expected === 'number' && expected > 0;
    const expectedNet = hasExpected ? expected! - (it.expectedSellCost ?? 0) : null;
    const expectedProfit = expectedNet !== null ? expectedNet - totalCost : null;
    const forSale = it.usage === 'resale' || it.status === 'listed' || it.status === 'reserved';
    const stale = !sold && forSale && heldDays >= staleDays;
    byId.set(it.id, {
      item: it,
      allocPrice,
      allocShared,
      ownCosts,
      totalCost,
      sold,
      saleGross,
      saleCosts,
      adjustments,
      proceeds,
      profit,
      roi: sold ? ratio(profit, totalCost) : null,
      margin: sold ? ratio(profit, saleGross) : null,
      heldDays,
      expectedNet,
      expectedProfit,
      stale,
      staleDays,
      linkedProfit: 0,
      bodyFelt: null,
    });
  }

  const isDeleted = (it: Item) => !!it.deletedAt || (!!it.lotId && !!lotsById.get(it.lotId)?.deletedAt);
  const active = [...byId.values()].filter((c) => !isDeleted(c.item));
  const held = active.filter((c) => !c.sold);
  const sold = active.filter((c) => c.sold);

  // 묶음 요약 + 본체 체감가(표시 전용)
  const lots = new Map<string, LotCalc>();
  for (const lot of input.lots) {
    if (lot.deletedAt) continue;
    const all = membersByLot.get(lot.id) ?? [];
    const members = orderMembers(all.filter((m) => !m.deletedAt)).map((m) => byId.get(m.id)!);
    const sharedTotal = costSum(lot.sharedCosts);
    // 묶음 투입액은 총액 기준(삭제된 구성원의 배분 몫도 포함) + 남아 있는 구성원의 개별 비용
    const totalCost = lot.totalPrice + sharedTotal + members.reduce((a, m) => a + m.ownCosts, 0);
    const soldMembers = members.filter((m) => m.sold);
    const recovered = soldMembers.reduce((a, m) => a + m.proceeds, 0);
    const realizedProfit = soldMembers.reduce((a, m) => a + m.profit, 0);
    const remainingStockCost = members.filter((m) => !m.sold).reduce((a, m) => a + m.totalCost, 0);
    for (const m of members) {
      m.linkedProfit = soldMembers.filter((o) => o !== m).reduce((a, o) => a + o.profit, 0);
      m.bodyFelt = m.item.lotRole === 'main' ? m.totalCost - m.linkedProfit : null;
    }
    lots.set(lot.id, {
      lot,
      members,
      totalCost,
      recovered,
      unrecovered: Math.max(0, totalCost - recovered),
      surplus: Math.max(0, recovered - totalCost),
      realizedProfit,
      remainingStockCost,
      progress: totalCost > 0 ? Math.min(1, recovered / totalCost) : 1,
      locked: soldMembers.length > 0,
      soldCount: soldMembers.length,
    });
  }

  // 합계
  const expenses = input.expenses.filter((e) => !e.deletedAt && Number.isFinite(e.amount));
  const realizedProfit = sold.reduce((a, c) => a + c.profit, 0);
  const expensesTotal = expenses.reduce((a, e) => a + e.amount, 0);
  const netProfit = realizedProfit - expensesTotal;
  const inventoryCost = held.reduce((a, c) => a + c.totalCost, 0);
  const personalHeld = held.filter((c) => c.item.usage === 'personal');
  const personalCost = personalHeld.reduce((a, c) => a + c.totalCost, 0);
  const withExpected = held.filter((c) => c.expectedProfit !== null);
  const expectedProfit = withExpected.reduce((a, c) => a + (c.expectedProfit ?? 0), 0);
  const expectedRecovery = withExpected.reduce((a, c) => a + (c.expectedNet ?? 0), 0);
  const rois = sold.map((c) => c.roi).filter((r): r is number => r !== null);
  const soldCost = sold.reduce((a, c) => a + c.totalCost, 0);
  const staleItems = held.filter((c) => c.stale);

  const totals: Totals = {
    realizedProfit,
    expensesTotal,
    netProfit,
    inventoryCost,
    inventoryCostResale: inventoryCost - personalCost,
    personalCost,
    feltHolding: inventoryCost - realizedProfit,
    personalFelt: personalCost - netProfit,
    expectedProfit,
    expectedRecovery,
    expectedMissing: held.length - withExpected.length,
    afterAllSold: netProfit + expectedProfit,
    avgRecoveryDays: sold.length ? sold.reduce((a, c) => a + c.heldDays, 0) / sold.length : null,
    avgRoi: rois.length ? rois.reduce((a, r) => a + r, 0) / rois.length : null,
    investedRoi: soldCost > 0 ? realizedProfit / soldCost : null,
    soldCount: sold.length,
    heldCount: held.length,
    personalCount: personalHeld.length,
    staleCount: staleItems.length,
    staleCost: staleItems.reduce((a, c) => a + c.totalCost, 0),
    zeroCostSold: sold.filter((c) => c.totalCost === 0).length,
    lossCount: sold.filter((c) => c.profit < 0).length,
  };

  // 월별
  const months = new Map<string, MonthAgg>();
  const M = (date: ISODate) => {
    const k = monthKey(date);
    let m = months.get(k);
    if (!m) {
      m = emptyMonth(k);
      months.set(k, m);
    }
    return m;
  };
  for (const c of sold) {
    const m = M(c.item.sale!.date);
    m.profit += c.profit;
    m.salesCount++;
    m.salesGross += c.saleGross;
    m.proceeds += c.proceeds;
  }
  for (const e of expenses) M(e.date).expenses += e.amount;
  for (const c of active) {
    const it = c.item;
    if (!it.lotId || !lotsById.has(it.lotId)) {
      const m = M(it.buy.date);
      m.purchases += it.buy.price;
      m.buysCount++;
    }
    for (const cost of it.costs) M(cost.date ?? it.buy.date).purchases += cost.amount;
  }
  for (const lc of lots.values()) {
    const m = M(lc.lot.buyDate);
    m.purchases += lc.lot.totalPrice + costSum(lc.lot.sharedCosts);
    m.buysCount++;
  }
  for (const m of months.values()) {
    m.net = m.profit - m.expenses;
    m.cashFlow = m.proceeds - m.purchases - m.expenses;
  }

  return { today, byId, active, held, sold, lots, totals, months, quarantined };
}

// ───────────────────────── 가격 시뮬레이션 ─────────────────────────

export interface SaleSim {
  price: Won;
  proceeds: Won;
  profit: Won;
  roi: number | null;
  margin: number | null;
  /** 묶음 구성원이면 이 가격에 판 뒤 묶음 미회수 원금 */
  lotUnrecoveredAfter: Won | null;
}

export function simulateSale(c: ItemCalc, price: Won, saleCosts: Won, lot?: LotCalc | null): SaleSim {
  const proceeds = price - saleCosts;
  const profit = proceeds - c.totalCost;
  return {
    price,
    proceeds,
    profit,
    roi: ratio(profit, c.totalCost),
    margin: ratio(profit, price),
    lotUnrecoveredAfter: lot ? Math.max(0, lot.totalCost - lot.recovered - (c.sold ? 0 : proceeds)) : null,
  };
}

/** 거래처 수수료·택배비 자동 계산 */
export function channelCosts(
  ch: { feeRate: number; feeFixed: Won; defaultShipping: Won } | undefined,
  price: Won,
): { fee: Won; shipping: Won } {
  if (!ch) return { fee: 0, shipping: 0 };
  const fee = Math.round((price * (ch.feeRate || 0)) / 100) + (ch.feeFixed || 0);
  return { fee: price > 0 ? fee : 0, shipping: ch.defaultShipping || 0 };
}

/** 처분 우선순위: 묶인 금액 × 보유일 */
export function disposalPriority(held: ItemCalc[], limit = 3): Array<ItemCalc & { score: number; reason: string }> {
  return held
    .filter((c) => c.item.usage === 'resale' || c.item.status !== 'stock')
    .filter((c) => c.item.status !== 'reserved')
    .map((c) => ({ ...c, score: Math.max(c.totalCost, 10000) * c.heldDays }))
    .filter((c) => c.heldDays >= Math.min(14, c.staleDays))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((c) => ({
      ...c,
      reason: `${c.heldDays}일째 · ${Math.round(c.totalCost / 10000).toLocaleString('ko-KR')}만원 묶임`,
    }));
}
