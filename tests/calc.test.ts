import { describe, expect, it } from 'vitest';
import {
  allocateLot,
  buildWeights,
  computeLedger,
  simulateSale,
  splitByWeights,
} from '../src/domain/calc';
import { CATS, cost, mkExpense, mkItem, mkLot, sale } from './helpers';

const TODAY = '2026-12-19';
const run = (items: any[], lots: any[] = [], expenses: any[] = []) =>
  computeLedger({ items, lots, expenses, categories: CATS, today: TODAY });

describe('최종 검수 추가 검증 — 묶음 공통비용 배분 (6번)', () => {
  // 묶음 1,000,000 + 공통 배송비 10,000, 노트북 60% 모니터 40%, 노트북 700,000 판매 + 판매 배송비 5,000
  const laptop = mkItem({ id: 'lap', name: '노트북', lotId: 'L', lotRole: 'main', price: 0 });
  const monitor = mkItem({ id: 'mon', name: '모니터', lotId: 'L', lotRole: 'part', price: 0 });
  const lot = mkLot({
    id: 'L',
    totalPrice: 1_000_000,
    sharedCosts: [cost(10_000)],
    weights: buildWeights('ratio', [
      { id: 'lap', role: 'main', ratio: 60 },
      { id: 'mon', role: 'part', ratio: 40 },
    ]),
  });
  const soldLaptop = { ...laptop, status: 'sold' as const, sale: sale(700_000, '2026-12-10', [cost(5_000)]) };
  const r = run([soldLaptop, monitor], [lot]);

  it('노트북 원가 606,000원 / 모니터 원가 404,000원', () => {
    expect(r.byId.get('lap')!.totalCost).toBe(606_000);
    expect(r.byId.get('mon')!.totalCost).toBe(404_000);
  });
  it('노트북 확정수익 89,000원', () => {
    expect(r.byId.get('lap')!.profit).toBe(89_000);
    expect(r.totals.realizedProfit).toBe(89_000);
  });
  it('남은 재고 원가 404,000원', () => {
    expect(r.totals.inventoryCost).toBe(404_000);
    expect(r.lots.get('L')!.remainingStockCost).toBe(404_000);
  });
  it('미회수 원금 315,000원', () => {
    expect(r.lots.get('L')!.totalCost).toBe(1_010_000);
    expect(r.lots.get('L')!.recovered).toBe(695_000);
    expect(r.lots.get('L')!.unrecovered).toBe(315_000);
  });
  it('첫 판매 이후 배분 잠금', () => {
    expect(r.lots.get('L')!.locked).toBe(true);
    const r2 = run([laptop, monitor], [lot]);
    expect(r2.lots.get('L')!.locked).toBe(false);
  });
});

describe('설계서 호환 검증 사례 (20절)', () => {
  // 노트북 500,000 + 부대 10,000 실사용, 마우스 사은품 0원 → 30,000 판매(부대 4,000), 기타 지출 2,000
  const laptop = mkItem({ id: 'nb', usage: 'personal', price: 500_000, costs: [cost(10_000, 'v1')] });
  const mouse = mkItem({ id: 'ms', price: 0, status: 'sold', sale: sale(30_000, '2026-12-10', [cost(4_000, 'v1')]) });
  const r = run([laptop, mouse], [], [mkExpense(2_000)]);

  it('보유 재고 원가 510,000 / 확정수익 26,000 / 체감 보유금액 484,000 / 순수익 24,000', () => {
    expect(r.totals.inventoryCost).toBe(510_000);
    expect(r.totals.realizedProfit).toBe(26_000);
    expect(r.totals.feltHolding).toBe(484_000);
    expect(r.totals.netProfit).toBe(24_000);
  });
  it('실사용 체감가 = 실사용 원가 − 누적 순수익 = 486,000', () => {
    expect(r.totals.personalFelt).toBe(486_000);
  });
  it('사은품 0원 판매: 수익률 —, 평균 수익률에서 제외, 확정수익에는 포함', () => {
    expect(r.byId.get('ms')!.roi).toBeNull();
    expect(r.totals.avgRoi).toBeNull();
    expect(r.totals.zeroCostSold).toBe(1);
  });

  it('묶음으로 연결하면 본체 체감가 484,000 (표시 전용, 합계 불변)', () => {
    const lot = mkLot({ id: 'G', totalPrice: 500_000, weights: { nb: 1, ms: 0 }, allocation: { method: 'main', weights: {} } });
    const a = { ...laptop, buy: { ...laptop.buy, price: 0 }, lotId: 'G', lotRole: 'main' as const };
    const b = { ...mouse, lotId: 'G', lotRole: 'gift' as const };
    const r2 = run([a, b], [lot], [mkExpense(2_000)]);
    expect(r2.byId.get('nb')!.totalCost).toBe(510_000);
    expect(r2.byId.get('nb')!.bodyFelt).toBe(484_000);
    // 중복 집계 방지: 합계는 묶음 연결 전과 같다
    expect(r2.totals.inventoryCost).toBe(r.totals.inventoryCost);
    expect(r2.totals.realizedProfit).toBe(r.totals.realizedProfit);
    expect(r2.totals.personalFelt).toBe(r.totals.personalFelt);
    expect(r2.totals.feltHolding).toBe(r.totals.feltHolding);
  });
});

describe('예시 A — 묶음 후 부분 판매', () => {
  it('합계 280,000, 본체 체감가 1,070,000', () => {
    const lot = mkLot({ id: 'A', totalPrice: 1_200_000, weights: { mb: 1, mo: 0, kb: 0 } });
    const mb = mkItem({ id: 'mb', lotId: 'A', lotRole: 'main', status: 'sold', sale: sale(1_350_000) });
    const mo = mkItem({ id: 'mo', lotId: 'A', lotRole: 'gift', status: 'sold', sale: sale(50_000) });
    const kb = mkItem({ id: 'kb', lotId: 'A', lotRole: 'gift', status: 'sold', sale: sale(80_000) });
    const r = run([mb, mo, kb], [lot]);
    expect(r.byId.get('mb')!.profit).toBe(150_000);
    expect(r.totals.realizedProfit).toBe(280_000);
    expect(r.byId.get('mb')!.bodyFelt).toBe(1_200_000 - 130_000);
  });
});

describe('배분 — 나머지 원과 공통비용', () => {
  it('배분 합은 항상 총액과 같고 나머지는 본체에 붙는다', () => {
    const m = splitByWeights(100_000, [['a', 1], ['b', 1], ['c', 1]], 'a');
    expect(m.get('a')).toBe(33_334);
    expect(m.get('b')).toBe(33_333);
    expect(m.get('c')).toBe(33_333);
    expect([...m.values()].reduce((x, y) => x + y)).toBe(100_000);
  });
  it('큰 금액·큰 가중치에서도 정확(BigInt)', () => {
    const m = splitByWeights(9_999_999_999, [['a', 3_333_333_333], ['b', 6_666_666_667]], 'a');
    expect((m.get('a') ?? 0) + (m.get('b') ?? 0)).toBe(9_999_999_999);
  });
  it('공통비용도 같은 가중치로 정확히 배분', () => {
    const lot = mkLot({ id: 'X', totalPrice: 1_000, sharedCosts: [cost(7), cost(3)], weights: { a: 1, b: 2 } });
    const a = mkItem({ id: 'a', lotId: 'X', lotRole: 'main' });
    const b = mkItem({ id: 'b', lotId: 'X', lotRole: 'part' });
    const al = allocateLot(lot, [a, b]);
    expect(al.get('a')!.price + al.get('b')!.price).toBe(1_000);
    expect(al.get('a')!.shared + al.get('b')!.shared).toBe(10);
  });
  it('예상가 비율·균등·본체 전액 가중치', () => {
    const ms = [
      { id: 'm', role: 'main' as const, expected: 900_000 },
      { id: 'p', role: 'part' as const, expected: 100_000 },
      { id: 'g', role: 'gift' as const, expected: 30_000 },
    ];
    expect(buildWeights('expected', ms)).toEqual({ m: 900_000, p: 100_000, g: 0 });
    expect(buildWeights('equal', ms)).toEqual({ m: 1, p: 1, g: 0 });
    expect(buildWeights('main', ms)).toEqual({ m: 1, p: 0, g: 0 });
  });
});

describe('손실·0원·판매 취소·반품', () => {
  it('손실 거래는 음수 수익과 음수 수익률', () => {
    const it1 = mkItem({ id: 'l', price: 100_000, status: 'sold', sale: sale(80_000, '2026-12-01', [cost(3_000)]) });
    const r = run([it1]);
    expect(r.byId.get('l')!.profit).toBe(-23_000);
    expect(r.byId.get('l')!.roi).toBeCloseTo(-0.23);
    expect(r.totals.lossCount).toBe(1);
  });

  it('판매 취소: 기록을 옮기면 모든 통계가 판매 전과 같다', () => {
    const before = run([mkItem({ id: 'x', price: 100_000, prices: { expected: 130_000 } })]);
    const sold = mkItem({ id: 'x', price: 100_000, prices: { expected: 130_000 }, status: 'sold', sale: sale(150_000) });
    const cancelled = mkItem({
      id: 'x',
      price: 100_000,
      prices: { expected: 130_000 },
      status: 'stock',
      saleHistory: [{ ...sale(150_000), endedAt: '2026-12-12T00:00:00Z', endKind: 'cancelled' }],
    });
    expect(run([sold]).totals.realizedProfit).toBe(50_000);
    const after = run([cancelled]);
    expect(after.totals).toEqual(before.totals);
    expect([...after.months.values()].map((m) => m.profit)).toEqual([...before.months.values()].map((m) => m.profit));
  });

  it('실제 반품: 환불되지 않은 비용은 물건 원가로 남는다', () => {
    // 100,000 매입 → 150,000 판매(택배 4,000) → 반품, 택배비 미환불 + 반품 택배 3,000
    const returned = mkItem({
      id: 'r',
      price: 100_000,
      costs: [cost(4_000, 'return'), cost(3_000, 'return')],
      status: 'stock',
      saleHistory: [{ ...sale(150_000, '2026-12-10', [cost(4_000)]), endedAt: '2026-12-12T00:00:00Z', endKind: 'returned' }],
    });
    const r = run([returned]);
    expect(r.byId.get('r')!.totalCost).toBe(107_000);
    expect(r.totals.realizedProfit).toBe(0);
    expect(r.totals.inventoryCost).toBe(107_000);
  });

  it('판매 후 조정(부분 환불)은 실수령에서 빠진다', () => {
    const it1 = mkItem({
      id: 'a',
      price: 100_000,
      status: 'sold',
      sale: { ...sale(150_000), adjustments: [{ id: 'adj', date: '2026-12-12', amount: 10_000 }] },
    });
    expect(run([it1]).byId.get('a')!.profit).toBe(40_000);
  });
});

describe('예상이익·예상 회수금액·장기재고', () => {
  const a = mkItem({ id: 'a', price: 500_000, prices: { expected: 600_000 }, expectedSellCost: 10_000, buyDate: '2026-10-01' });
  const b = mkItem({ id: 'b', price: 200_000, buyDate: '2026-12-15' });
  const c = mkItem({ id: 'c', price: 100_000, usage: 'personal', buyDate: '2026-01-01', prices: { expected: 90_000 } });
  const r = run([a, b, c], [], [mkExpense(1_000)]);
  it('재고 예상이익 = 추가 예상수익 합, 예상 회수금액 = 예상 실수령 합', () => {
    expect(r.byId.get('a')!.expectedProfit).toBe(90_000);
    expect(r.totals.expectedProfit).toBe(90_000 + -10_000);
    expect(r.totals.expectedRecovery).toBe(590_000 + 90_000);
    expect(r.totals.expectedMissing).toBe(1);
  });
  it('장기재고: 재판매용만, 분류 기준일 이상', () => {
    expect(r.byId.get('a')!.stale).toBe(true);
    expect(r.byId.get('b')!.stale).toBe(false);
    expect(r.byId.get('c')!.stale).toBe(false);
  });
  it('가격 시뮬레이션', () => {
    const s = simulateSale(r.byId.get('a')!, 560_000, 5_000);
    expect(s.profit).toBe(55_000);
    expect(s.roi).toBeCloseTo(0.11);
  });
  it('삭제된 물건은 모든 합계에서 빠진다', () => {
    const r2 = run([{ ...a, deletedAt: '2026-12-18T00:00:00Z' }, b, c]);
    expect(r2.totals.inventoryCost).toBe(300_000);
  });
});
