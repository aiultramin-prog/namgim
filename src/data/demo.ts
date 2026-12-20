/**
 * 샘플 장부 — 가상의 거래 데이터. "namgim-sample" 데이터베이스에만 쓴다.
 * 날짜는 오늘 기준 상대값이라 처음 열 때 항상 최근 6개월 장부처럼 보인다.
 * 실제 인물·거래와 무관하다.
 */
import type { CaptureRecord, InboxDraft, Item } from '../domain/types';
import { addDays, todayISO } from '../domain/dates';
import { ulid } from '../domain/ids';
import { captureFromHash, fingerprint } from '../domain/capture';
import type { Repo, NewItemInput } from './repo';
import { withWriteLock, type Tx } from './tx';

type Sold = { at: number; price: number; ch: string; ship?: number; fee?: number; inspection?: number };
interface Row {
  name: string;
  cat: string;
  at: number; // 오늘로부터 며칠 전 매입
  price: number;
  from?: string;
  spec?: string;
  color?: string;
  storage?: string;
  cond?: string;
  personal?: boolean;
  ship?: number;
  repair?: number;
  expected?: number;
  ask?: number;
  floor?: number;
  status?: 'listed' | 'reserved';
  sold?: Sold;
  memo?: string;
}

const SOLD_ROWS: Row[] = [
  { name: '아이폰 13 미니', cat: 'phone', storage: '128GB', color: '미드나이트', at: 160, price: 410_000, from: '당근', sold: { at: 148, price: 485_000, ch: '번개장터', ship: 4_000 } },
  { name: '갤럭시 버즈2 프로', cat: 'accessory', at: 158, price: 85_000, from: '번개장터', sold: { at: 150, price: 118_000, ch: '당근' } },
  { name: '아이패드 에어 5', cat: 'tablet', storage: '64GB', color: '스페이스 그레이', at: 155, price: 520_000, from: '중고나라', sold: { at: 140, price: 590_000, ch: '당근' } },
  { name: '맥북 프로 14 M1 Pro', cat: 'laptop', spec: '16GB · 512GB', at: 135, price: 1_650_000, from: '중고나라', ship: 6_000, sold: { at: 118, price: 1_840_000, ch: '당근' } },
  { name: '에어팟 맥스', cat: 'accessory', color: '실버', at: 130, price: 380_000, from: '당근', sold: { at: 120, price: 455_000, ch: '번개장터', ship: 5_000 } },
  { name: '닌텐도 스위치 OLED', cat: 'appliance', at: 128, price: 260_000, from: '당근', sold: { at: 110, price: 300_000, ch: '당근' } },
  { name: '아이폰 14 프로', cat: 'phone', storage: '256GB', color: '딥퍼플', at: 105, price: 880_000, from: '번개장터', sold: { at: 95, price: 965_000, ch: '번개장터', ship: 4_000 } },
  { name: 'LG 그램 16 2023', cat: 'laptop', spec: 'i7 · 16GB', at: 100, price: 980_000, from: '중고나라', repair: 35_000, sold: { at: 80, price: 930_000, ch: '당근' }, memo: '키보드 교체 후 판매' },
  { name: '소니 WH-1000XM5', cat: 'accessory', color: '블랙', at: 98, price: 230_000, from: '당근', sold: { at: 90, price: 285_000, ch: '번개장터', ship: 4_000 } },
  { name: '갤럭시 S23 울트라', cat: 'phone', storage: '512GB', color: '팬텀 블랙', at: 75, price: 690_000, from: '번개장터', sold: { at: 66, price: 775_000, ch: '당근' } },
  { name: '애플워치 울트라 2', cat: 'accessory', at: 72, price: 610_000, from: '당근', sold: { at: 60, price: 690_000, ch: '크림', fee: 21_000, inspection: 3_000 } },
  { name: '아이패드 프로 11 4세대', cat: 'tablet', storage: '128GB', at: 45, price: 780_000, from: '중고나라', sold: { at: 35, price: 860_000, ch: '당근' } },
  { name: '다이슨 V12', cat: 'appliance', at: 40, price: 420_000, from: '당근', sold: { at: 30, price: 470_000, ch: '당근' } },
  { name: '로지텍 MX 마스터 3S', cat: 'accessory', at: 38, price: 60_000, from: '번개장터', sold: { at: 28, price: 52_000, ch: '번개장터', ship: 3_500 } },
  { name: '갤럭시 탭 S8', cat: 'tablet', storage: '128GB', at: 42, price: 450_000, from: '당근', sold: { at: 33, price: 515_000, ch: '당근' } },
  { name: '아이폰 15', cat: 'phone', storage: '128GB', color: '핑크', at: 20, price: 760_000, from: '당근', sold: { at: 12, price: 845_000, ch: '번개장터', ship: 4_000 } },
  { name: '에어팟 프로 2', cat: 'accessory', at: 15, price: 170_000, from: '번개장터', sold: { at: 6, price: 215_000, ch: '당근' } },
  { name: '갤럭시 Z 플립5', cat: 'phone', storage: '256GB', color: '민트', at: 18, price: 520_000, from: '중고나라', sold: { at: 4, price: 590_000, ch: '당근' } },
];

const HELD_ROWS: Row[] = [
  { name: '아이폰 15 프로', cat: 'phone', storage: '256GB', color: '블루 티타늄', cond: 'A급 · 배터리 92%', at: 34, price: 1_050_000, from: '번개장터', expected: 1_120_000, ask: 1_180_000, floor: 1_090_000, status: 'listed' },
  { name: '아이폰 15 프로', cat: 'phone', storage: '256GB', color: '블루 티타늄', cond: 'S급 · 배터리 98%', at: 9, price: 1_080_000, from: '당근', expected: 1_140_000, ask: 1_190_000 },
  { name: '갤럭시 탭 S9', cat: 'tablet', storage: '128GB', color: '그라파이트', at: 5, price: 520_000, from: '당근', expected: 580_000 },
  { name: 'LG 27UL850 모니터', cat: 'monitor', spec: '27인치 4K', at: 62, price: 210_000, from: '당근', expected: 240_000, ask: 260_000, floor: 220_000, status: 'listed' },
  { name: '아이패드 프로 12.9 5세대', cat: 'tablet', storage: '256GB', at: 200, price: 1_100_000, from: '중고나라', personal: true, expected: 800_000, memo: '그림 작업용' },
  { name: '소니 A7C', cat: 'other', spec: '바디 · 컷수 4천', at: 41, price: 1_320_000, from: '중고나라', expected: 1_450_000, ask: 1_520_000, floor: 1_400_000, status: 'listed' },
  { name: '닌텐도 스위치 OLED', cat: 'appliance', color: '화이트', at: 14, price: 255_000, from: '당근', expected: 300_000, status: 'reserved', memo: '토요일 오후 직거래 예약' },
  { name: '에어팟 4', cat: 'accessory', at: 3, price: 140_000, from: '번개장터' },
  { name: '보스 QC 울트라', cat: 'accessory', color: '블랙', at: 22, price: 280_000, from: '당근', expected: 330_000, status: 'listed' },
];

const EXPENSES: Array<[number, string, number, string?]> = [
  [170, '포장 박스·뽁뽁이', 18_000],
  [140, '액정 보호필름 10매', 12_000],
  [125, '직거래 주유비', 15_000],
  [96, '포장 박스·뽁뽁이', 16_500],
  [88, '클리닝 키트', 9_800],
  [64, '직거래 주차비', 6_000],
  [58, '택배 박스 대량', 22_000],
  [37, '직거래 주유비', 14_000],
  [26, '포장재', 11_000],
  [16, '액정 보호필름 10매', 12_000],
  [8, '직거래 주차비', 4_000],
  [2, '포장 박스', 7_500],
];

function costsOf(r: Row): NewItemInput['costs'] {
  const c: NonNullable<NewItemInput['costs']> = [];
  if (r.ship) c.push({ kind: 'shipping', amount: r.ship });
  if (r.repair) c.push({ kind: 'repair', amount: r.repair, memo: '수리' });
  return c;
}

function saleOf(s: Sold, today: string) {
  const costs: NonNullable<NewItemInput['costs']> = [];
  if (s.ship) costs.push({ kind: 'shipping', amount: s.ship });
  if (s.fee) costs.push({ kind: 'fee', amount: s.fee });
  if (s.inspection) costs.push({ kind: 'inspection', amount: s.inspection });
  return { date: addDays(today, -s.at), price: s.price, channel: s.ch, costs };
}

function input(r: Row, today: string): NewItemInput {
  return {
    name: r.name,
    spec: r.spec,
    color: r.color,
    storage: r.storage,
    condition: r.cond,
    categoryId: r.cat,
    usage: r.personal ? 'personal' : 'resale',
    status: r.status,
    buy: { date: addDays(today, -r.at), price: r.price, source: r.from },
    costs: costsOf(r),
    prices: { expected: r.expected, ask: r.ask, floor: r.floor },
    memo: r.memo,
    sale: r.sold ? saleOf(r.sold, today) : undefined,
  };
}

async function backdate(tx: Tx, it: Item, daysAgo: number, today: string) {
  await tx.update<Item>('item', it.id, null, (x) => {
    x.createdAt = `${addDays(today, -daysAgo)}T10:00:00.000Z`;
  });
}

export async function seedDemo(repo: Repo, today = todayISO()) {
  if (repo.opts.kind !== 'sample') throw new Error('샘플 데이터는 샘플 장부에만 만들 수 있어요.');
  await repo.run('샘플 장부 만들기', async (tx) => {
    if (await tx.metaGet('sample')) return; // 이미 채워짐(중복 실행 방지)
    await tx.metaSet('sample', true);
    // 시간 순서대로 넣어 재고번호가 매입 순서를 따르도록 한다
    const rows = [...SOLD_ROWS.map((r) => ({ r, kind: 'sold' as const })), ...HELD_ROWS.map((r) => ({ r, kind: 'held' as const }))];
    const plan: Array<{ at: number; run: () => Promise<void> }> = rows.map(({ r }) => ({
      at: r.at,
      run: async () => {
        const [it] = await repo.createItemIn(tx, input(r, today));
        await backdate(tx, it, r.at, today);
      },
    }));

    // 실사용 맥북 + 사은품 매직 키보드(판매) → 본체 체감가
    plan.push({
      at: 120,
      run: async () => {
        const items = await repo.createItemIn(tx, {
          name: '맥북 에어 M2 13',
          spec: '16GB · 512GB',
          color: '미드나이트',
          categoryId: 'laptop',
          usage: 'personal',
          buy: { date: addDays(today, -120), price: 1_150_000, source: '당근' },
          costs: [{ kind: 'shipping', amount: 5_000 }],
          prices: { expected: 950_000 },
          memo: '업무용으로 사용 중',
          gifts: [{ name: '매직 키보드', categoryId: 'accessory' }],
        });
        for (const it of items) await backdate(tx, it, 120, today);
        await repo.sellIn(tx, items[1].id, null, { date: addDays(today, -8), price: 85_000, channel: '당근' });
      },
    });

    // 묶음 매입 (승인 검증 사례): 1,000,000 + 공통 배송비 10,000, 노트북 60% / 모니터 40%
    plan.push({
      at: 70,
      run: async () => {
        const { items } = await repo.createLotIn(tx, {
          name: '사무실 정리 묶음',
          buyDate: addDays(today, -70),
          source: '중고나라',
          totalPrice: 1_000_000,
          sharedCosts: [{ kind: 'shipping', amount: 10_000, memo: '용달' }],
          method: 'ratio',
          members: [
            { name: '맥북 에어 M1', spec: '8GB · 256GB', categoryId: 'laptop', role: 'main', ratio: 60 },
            { name: '삼성 오디세이 G5 27', categoryId: 'monitor', role: 'part', ratio: 40, expected: 380_000 },
          ],
        });
        for (const it of items) await backdate(tx, it, 70, today);
        await repo.sellIn(tx, items[0].id, null, {
          date: addDays(today, -50),
          price: 700_000,
          channel: '당근',
          costs: [{ kind: 'shipping', amount: 5_000 }],
        });
        await tx.update<Item>('item', items[1].id, null, (x) => {
          x.status = 'listed';
          x.prices = { expected: 380_000, ask: 420_000, floor: 360_000 };
        });
      },
    });

    // 실제 반품 사례: 판매 후 반품, 택배비 미환불 + 반품 택배비
    plan.push({
      at: 30,
      run: async () => {
        const [it] = await repo.createItemIn(tx, {
          name: '아이패드 미니 6',
          storage: '64GB',
          color: '퍼플',
          categoryId: 'tablet',
          usage: 'resale',
          buy: { date: addDays(today, -30), price: 450_000, source: '당근' },
          prices: { expected: 500_000 },
          sale: { date: addDays(today, -10), price: 520_000, channel: '번개장터', costs: [{ kind: 'shipping', amount: 4_000 }] },
        });
        await backdate(tx, it, 30, today);
        await tx.update<Item>('item', it.id, null, (x) => {
          const s = x.sale!;
          x.saleHistory = [
            { ...s, costs: s.costs.map((c) => ({ ...c, refunded: false })), endedAt: `${addDays(today, -7)}T09:00:00.000Z`, endKind: 'returned', returnDate: addDays(today, -7), keptCostIds: s.costs.map((c) => c.id), reason: '구매자 단순 변심' },
          ];
          x.costs = [
            { id: 'ret1', kind: 'return', amount: 4_000, date: addDays(today, -7), memo: '반품 · 배송비 미환불' },
            { id: 'ret2', kind: 'return', amount: 4_000, date: addDays(today, -7), memo: '반품 택배비' },
          ];
          delete x.sale;
          x.status = 'listed';
        });
      },
    });

    // 판매 취소 사례: 예약 후 거래 불발
    plan.push({
      at: 25,
      run: async () => {
        const [it] = await repo.createItemIn(tx, {
          name: '갤럭시 워치6 클래식',
          categoryId: 'accessory',
          usage: 'resale',
          buy: { date: addDays(today, -25), price: 180_000, source: '번개장터' },
          prices: { expected: 210_000 },
        });
        await backdate(tx, it, 25, today);
        await tx.update<Item>('item', it.id, null, (x) => {
          x.saleHistory = [
            { date: addDays(today, -11), price: 215_000, channel: '당근', costs: [], adjustments: [], endedAt: `${addDays(today, -10)}T12:00:00.000Z`, endKind: 'cancelled', reason: '구매자 연락 두절' },
          ];
        });
      },
    });

    plan.sort((a, b) => b.at - a.at);
    for (const p of plan) await p.run();

    for (const [at, name, amount, memo] of EXPENSES) {
      await repo.createExpenseIn(tx, { date: addDays(today, -at), name, amount, memo });
    }

    // 휴지통 예시
    const [trash] = await repo.createItemIn(tx, {
      name: '테스트로 넣은 물건',
      categoryId: 'other',
      usage: 'resale',
      buy: { date: addDays(today, -3), price: 10_000 },
    });
    await tx.softDelete<Item>('item', trash.id, null);

    // 받은함 초안: 동일 모델 2대 판매(직접 선택 필요), 새 매입(rid), 지출, 이미 등록된 링크
    const links = [
      '#/quick?mode=sell&name=아이폰 15 프로 256 블루&sellPrice=112만&sellTo=번개장터&sellExtra=4천&rid=demo-sell-01',
      '#/quick?mode=add&cat=phone&name=갤럭시 S24&storage=256GB&buyPrice=72만&buyFrom=당근&buyShip=4천&expect=80만&rid=demo-add-02',
      '#/quick?mode=expense&name=포장재&amount=8천5백&rid=demo-exp-03',
      '#/quick?mode=add&name=에어팟 프로 2&buyPrice=17만&buyFrom=번개장터&buyDate=' + addDays(today, -15) + '&rid=demo-dup-04',
    ];
    for (const [i, l] of links.entries()) {
      const cap = captureFromHash(l, today)!;
      for (const d of cap.drafts) {
        const rec: InboxDraft = {
          id: ulid(),
          source: 'link',
          raw: l,
          data: d.data,
          rid: d.rid,
          fp: fingerprint(d.data),
          state: 'pending',
          createdAt: new Date(Date.now() - (links.length - i) * 60_000).toISOString(),
          updatedAt: tx.now,
          rev: 1,
        };
        await tx.insert('inbox', rec);
      }
    }
    // demo-dup-04는 이미 등록된 거래로 표시
    const airpods = (await tx.db.items.toArray()).find((x) => x.name === '에어팟 프로 2');
    const dup: CaptureRecord = { key: 'rid:demo-dup-04', committedAt: `${addDays(today, -15)}T11:00:00.000Z`, entityIds: airpods ? [airpods.id] : [], label: '매입 · 에어팟 프로 2' };
    await tx.put('capture', dup);

    await tx.metaSet('lastBackupAt', `${addDays(today, -9)}T21:00:00.000Z`);
  });
}

/** 샘플 장부 다시 만들기: 샘플 DB만 비우고 다시 채운다 */
export async function resetDemo(repo: Repo) {
  if (repo.opts.kind !== 'sample') throw new Error('샘플 장부만 초기화할 수 있어요.');
  await withWriteLock(repo.lockName, () =>
    repo.db.transaction('rw', repo.db.tables, async () => {
      for (const t of repo.db.tables) await t.clear();
    }),
  );
  await repo.ensureInitialized();
  await seedDemo(repo);
}
