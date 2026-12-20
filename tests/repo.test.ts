import { beforeEach, describe, expect, it } from 'vitest';
import Dexie from 'dexie';
import { LedgerDB, type LedgerKind } from '../src/data/db';
import { Repo } from '../src/data/repo';
import { ConflictError, LockedError, ValidationError } from '../src/data/tx';
import { exportBackup, parseBackup, restoreBackup, createSnapshot, restoreSnapshot } from '../src/data/backup';
import { applyV1Import, parseV1, planV1Import } from '../src/data/importV1';
import { addCaptures, commitDrafts, duplicateOf, sellCandidates } from '../src/data/inbox';
import { seedDemo } from '../src/data/demo';
import { extractCaptures } from '../src/domain/capture';
import { todayISO } from '../src/domain/dates';

let seq = 0;
async function freshRepo(kind: LedgerKind = 'main') {
  const db = new LedgerDB(`test-${kind}-${++seq}-${Date.now()}`);
  await db.open();
  const repo = new Repo(db, { kind, deviceId: 'TESTDEV' });
  await repo.ensureInitialized();
  return repo;
}

const T = todayISO();

describe('저장 안전성', () => {
  let repo: Repo;
  beforeEach(async () => {
    repo = await freshRepo();
  });

  it('저장 완료 후에만 결과를 돌려주고, 작업 로그를 같은 트랜잭션에 남긴다', async () => {
    const { result, batchId } = await repo.createItem({ name: '아이폰 15', categoryId: 'phone', usage: 'resale', buy: { date: T, price: 800_000 } });
    expect(result[0].code).toBe('N-0001');
    const stored = await repo.db.items.get(result[0].id);
    expect(stored?.name).toBe('아이폰 15');
    const ops = await repo.db.ops.where('batchId').equals(batchId).toArray();
    expect(ops.length).toBe(1);
    expect(ops[0].kind).toBe('create');
  });

  it('저장 중 오류를 주입하면 0건 저장(전부 또는 전무)', async () => {
    repo.failNext = true;
    await expect(
      repo.createLot({
        name: '묶음',
        buyDate: T,
        totalPrice: 100_000,
        method: 'main',
        members: [
          { name: 'A', categoryId: 'other', role: 'main' },
          { name: 'B', categoryId: 'other', role: 'gift' },
        ],
      }),
    ).rejects.toThrow('오류 주입');
    expect(await repo.db.items.count()).toBe(0);
    expect(await repo.db.lots.count()).toBe(0);
    expect((await repo.db.ops.toArray()).filter((o) => o.label === '묶음 매입').length).toBe(0);
  });

  it('다른 탭이 먼저 고친 기록은 덮어쓰지 않는다(rev 충돌)', async () => {
    const { result } = await repo.createItem({ name: 'X', categoryId: 'other', usage: 'resale', buy: { date: T, price: 1 } });
    const it0 = result[0];
    await repo.updateItem(it0.id, it0.rev, { name: '탭 A에서 수정' });
    await expect(repo.updateItem(it0.id, it0.rev, { name: '탭 B에서 수정' })).rejects.toBeInstanceOf(ConflictError);
    expect((await repo.db.items.get(it0.id))?.name).toBe('탭 A에서 수정');
  });

  it('동시에 들어온 쓰기는 잠금으로 직렬화되어 재고번호가 겹치지 않는다', async () => {
    const tasks = Array.from({ length: 12 }, (_, i) =>
      repo.createItem({ name: `동시 ${i}`, categoryId: 'other', usage: 'resale', buy: { date: T, price: 1000 } }),
    );
    const results = await Promise.all(tasks);
    const codes = new Set(results.map((r) => r.result[0].code));
    expect(codes.size).toBe(12);
  });

  it('판매 → 되돌리기, 삭제 → 복원 후 합계 동일', async () => {
    const { result } = await repo.createItem({ name: 'Y', categoryId: 'other', usage: 'resale', buy: { date: T, price: 100_000 } });
    const before = (await repo.computeNow()).totals;
    const sold = await repo.sell(result[0].id, 1, { date: T, price: 150_000 });
    expect((await repo.computeNow()).totals.realizedProfit).toBe(50_000);
    await repo.undo(sold.batchId);
    expect((await repo.computeNow()).totals).toEqual(before);
    const cur = (await repo.db.items.get(result[0].id))!;
    await repo.deleteItem(cur.id, cur.rev);
    expect((await repo.computeNow()).totals.inventoryCost).toBe(0);
    await repo.restoreItem(cur.id);
    expect((await repo.computeNow()).totals).toEqual(before);
  });

  it('판매 취소와 반품을 구분한다', async () => {
    const { result } = await repo.createItem({ name: 'Z', categoryId: 'other', usage: 'resale', buy: { date: T, price: 100_000 } });
    const id = result[0].id;
    await repo.sell(id, 1, { date: T, price: 130_000, costs: [{ kind: 'shipping', amount: 4_000 }] });
    let cur = (await repo.db.items.get(id))!;
    await repo.cancelSale(id, cur.rev, '거래 불발');
    let r = await repo.computeNow();
    expect(r.byId.get(id)!.totalCost).toBe(100_000);
    cur = (await repo.db.items.get(id))!;
    expect(cur.saleHistory[0].endKind).toBe('cancelled');

    await repo.sell(id, cur.rev, { date: T, price: 130_000, costs: [{ kind: 'shipping', amount: 4_000 }, { kind: 'fee', amount: 2_000 }] });
    cur = (await repo.db.items.get(id))!;
    const feeId = cur.sale!.costs.find((c) => c.kind === 'fee')!.id;
    await repo.returnSale(id, cur.rev, { date: T, refundedCostIds: [feeId], extraCosts: [{ kind: 'shipping', amount: 3_000 }] });
    r = await repo.computeNow();
    // 수수료는 돌려받음, 판매 택배비 4,000 + 반품 택배비 3,000 은 원가로 유지
    expect(r.byId.get(id)!.totalCost).toBe(107_000);
    expect(r.totals.realizedProfit).toBe(0);
    cur = (await repo.db.items.get(id))!;
    expect(cur.saleHistory[1].endKind).toBe('returned');
  });

  it('묶음: 첫 판매 이후 원가 배분 잠금, 확인(force) 시에만 변경', async () => {
    const { result } = await repo.createLot({
      name: '책상',
      buyDate: T,
      totalPrice: 1_000_000,
      sharedCosts: [{ kind: 'shipping', amount: 10_000 }],
      method: 'ratio',
      members: [
        { name: '노트북', categoryId: 'laptop', role: 'main', ratio: 60 },
        { name: '모니터', categoryId: 'monitor', role: 'part', ratio: 40 },
      ],
    });
    const [lap, mon] = result.items;
    await repo.sell(lap.id, lap.rev, { date: T, price: 700_000, costs: [{ kind: 'shipping', amount: 5_000 }] });
    let r = await repo.computeNow();
    expect(r.byId.get(lap.id)!.totalCost).toBe(606_000);
    expect(r.byId.get(mon.id)!.totalCost).toBe(404_000);
    expect(r.byId.get(lap.id)!.profit).toBe(89_000);
    expect(r.lots.get(result.lot.id)!.unrecovered).toBe(315_000);

    await expect(
      repo.reallocateLot(result.lot.id, result.lot.rev, 'ratio', [
        { id: lap.id, ratio: 50 },
        { id: mon.id, ratio: 50 },
      ]),
    ).rejects.toBeInstanceOf(LockedError);
    await repo.reallocateLot(result.lot.id, result.lot.rev, 'ratio', [{ id: lap.id, ratio: 50 }, { id: mon.id, ratio: 50 }], { force: true });
    r = await repo.computeNow();
    expect(r.byId.get(lap.id)!.totalCost).toBe(505_000);
    const ops = (await repo.db.ops.toArray()).filter((o) => o.label === '원가 배분 변경');
    expect(ops.length).toBe(1);
  });

  it('비율 합이 100%가 아니면 거부', async () => {
    await expect(
      repo.createLot({
        name: 'x', buyDate: T, totalPrice: 100, method: 'ratio',
        members: [{ name: 'a', categoryId: 'other', role: 'main', ratio: 70 }, { name: 'b', categoryId: 'other', role: 'part', ratio: 20 }],
      }),
    ).rejects.toBeInstanceOf(ValidationError);
  });
});

describe('백업·복원', () => {
  it('JSON 백업 → 새 장부에 교체 복원 → 내용·합계 일치', async () => {
    const a = await freshRepo();
    await a.createItem({ name: '맥북', categoryId: 'laptop', usage: 'personal', buy: { date: T, price: 1_000_000 }, gifts: [{ name: '마우스' }] });
    await a.createExpense({ date: T, name: '박스', amount: 3_000 });
    const before = await a.computeNow();
    const opsBefore = await a.db.ops.count();
    const out = await exportBackup(a, 'json');
    // 내보내기는 거래 데이터와 작업 로그를 바꾸지 않는다
    expect(await a.db.ops.count()).toBe(opsBefore);
    const parsed = await parseBackup(new Uint8Array(await out.blob.arrayBuffer()));
    expect(parsed.checksumOk).toBe(true);
    const b = await freshRepo();
    await restoreBackup(b, parsed, 'replace');
    const after = await b.computeNow();
    expect(after.totals).toEqual(before.totals);
    expect(await b.db.items.count()).toBe(await a.db.items.count());
    // 다음 재고번호가 이어진다
    const { result } = await b.createItem({ name: '다음', categoryId: 'other', usage: 'resale', buy: { date: T, price: 1 } });
    expect(result[0].code).toBe('N-0003');
  });

  it('ZIP 백업 왕복', async () => {
    const a = await freshRepo();
    await a.createItem({ name: 'A', categoryId: 'other', usage: 'resale', buy: { date: T, price: 5 } });
    const out = await exportBackup(a, 'zip');
    const parsed = await parseBackup(new Uint8Array(await out.blob.arrayBuffer()));
    expect(parsed.file.data.items.length).toBe(1);
  });

  it('손상된 파일은 복원하지 않는다', async () => {
    const a = await freshRepo();
    await a.createItem({ name: 'A', categoryId: 'other', usage: 'resale', buy: { date: T, price: 5 } });
    const out = await exportBackup(a, 'json');
    const text = (await out.blob.text()).replace('"price":5', '"price":6');
    const parsed = await parseBackup(new TextEncoder().encode(text));
    expect(parsed.checksumOk).toBe(false);
    const b = await freshRepo();
    await expect(restoreBackup(b, parsed, 'replace')).rejects.toThrow('체크섬');
    expect(await b.db.items.count()).toBe(0);
    await expect(parseBackup(new TextEncoder().encode('{"hello":1}'))).rejects.toBeInstanceOf(ValidationError);
  });

  it('스냅샷으로 되돌리기', async () => {
    const a = await freshRepo();
    await a.createItem({ name: 'A', categoryId: 'other', usage: 'resale', buy: { date: T, price: 5 } });
    const snap = await createSnapshot(a, 'manual');
    await a.createItem({ name: 'B', categoryId: 'other', usage: 'resale', buy: { date: T, price: 5 } });
    expect(await a.db.items.count()).toBe(2);
    await restoreSnapshot(a, snap.id);
    expect(await a.db.items.count()).toBe(1);
  });
});

const V1_SAMPLE = {
  app: 'resale-ledger',
  version: 2,
  items: [
    { id: 'v1a', category: 'laptop', status: 'stock', name: '노트북', personal: true, buyDate: '2026-11-01', buyPrice: 500000, buyExtra: 10000, memo: '' },
    { id: 'v1b', category: 'accessory', status: 'sold', name: '마우스', buyDate: '2026-11-01', buyPrice: 0, buyExtra: 0, sellDate: '2026-11-20', sellPrice: 30000, sellExtra: 4000, memo: '노트북 사은품' },
    { id: 'v1c', category: 'laptop', status: 'stock', name: '아이패드 에어', buyDate: '2026-11-03', buyPrice: 420000, buyExtra: 0, customField: 'keep-me' },
  ],
  expenses: [{ id: 'e1', date: '2026-11-21', name: '박스', amount: 2000 }],
  deleted: [{ id: 'gone1', kind: 'item', at: '2026-10-01T00:00:00Z' }],
  settings: {},
};

describe('v1 가져오기', () => {
  it('합계 검증 사례 + 재가져오기 중복 0건 + 삭제 기록 보존', async () => {
    const repo = await freshRepo('main');
    const backup = parseV1(JSON.stringify(V1_SAMPLE));
    const plan = await planV1Import(repo, backup);
    expect(plan.totals.stockCost).toBe(930_000);
    expect(plan.totals.realizedProfit).toBe(26_000);
    expect(plan.create.length).toBe(3);
    expect(plan.categorySuggestions[0].suggest).toBe('tablet');
    const res = await applyV1Import(repo, plan);
    expect(res.created).toBe(3);
    expect(res.verified.realizedProfit).toBe(26_000);
    expect(res.verified.stockCost).toBe(930_000);
    expect(res.verified.expenses).toBe(2_000);
    const r = await repo.computeNow();
    expect(r.totals.netProfit).toBe(24_000);
    expect(await repo.db.legacyTombstones.count()).toBe(1);
    // 모르는 필드 보존
    const ipad = (await repo.db.items.toArray()).find((i) => i.legacyId === 'v1c')!;
    expect((ipad.v1Extra as Record<string, unknown>).customField).toBe('keep-me');

    // 같은 파일 다시 가져오기 → 중복 없음
    const plan2 = await planV1Import(repo, backup);
    expect(plan2.create.length).toBe(0);
    expect(plan2.same).toBe(3);
    await applyV1Import(repo, plan2);
    expect(await repo.db.items.count()).toBe(3);
    expect(await repo.db.expenses.count()).toBe(1);

    // v1에서 삭제된 항목은 휴지통으로 (삭제 기록 반영), v2에서 삭제한 항목은 되살리지 않음
    const v1b = (await repo.db.items.toArray()).find((i) => i.legacyId === 'v1b')!;
    await repo.deleteItem(v1b.id, v1b.rev);
    const next = { ...V1_SAMPLE, deleted: [...V1_SAMPLE.deleted, { id: 'v1a', kind: 'item', at: '2026-12-01T00:00:00Z' }] };
    const plan3 = await planV1Import(repo, parseV1(JSON.stringify(next)));
    expect(plan3.deletedInV2).toBe(1);
    expect(plan3.tombstoneHits.length).toBe(1);
    const res3 = await applyV1Import(repo, plan3);
    expect(res3.trashed).toBe(1);
    expect((await repo.db.items.toArray()).filter((i) => !i.deletedAt).length).toBe(1);
  });

  it('샘플 장부로는 가져오지 않는다', async () => {
    const repo = await freshRepo('sample');
    const plan = await planV1Import(repo, parseV1(JSON.stringify(V1_SAMPLE)));
    await expect(applyV1Import(repo, plan)).rejects.toThrow('내 장부');
  });
});

describe('받은함', () => {
  it('같은 링크 두 번 → 두 번째는 이미 등록됨, 기본 선택 제외', async () => {
    const repo = await freshRepo();
    const link = '#/quick?mode=add&name=갤럭시 S24&buyPrice=72만&buyFrom=당근&rid=r-001';
    const { result } = await addCaptures(repo, extractCaptures(link));
    await commitDrafts(repo, result.added.map((d) => d.id));
    expect(await repo.db.items.count()).toBe(1);
    const again = await addCaptures(repo, extractCaptures(link));
    const d2 = again.result.added[0];
    expect(await duplicateOf(repo, d2)).toMatchObject({ kind: 'rid' });
    await expect(commitDrafts(repo, [d2.id])).rejects.toThrow('이미 등록된');
    expect(await repo.db.items.count()).toBe(1);
    // 그래도 등록(같은 날 두 대)
    await commitDrafts(repo, [d2.id], new Set([d2.id]));
    expect(await repo.db.items.count()).toBe(2);
  });

  it('동일 모델 여러 대 → 자동 매칭 없음, 재고번호 지정 시 정확히 그 물건', async () => {
    const repo = await freshRepo();
    const a = (await repo.createItem({ name: '아이폰 15 프로', storage: '256GB', categoryId: 'phone', usage: 'resale', buy: { date: T, price: 1 } })).result[0];
    const b = (await repo.createItem({ name: '아이폰 15 프로', storage: '256GB', categoryId: 'phone', usage: 'resale', buy: { date: T, price: 1 } })).result[0];
    const held = await repo.db.items.toArray();
    const amb = extractCaptures('#/quick?mode=sell&name=아이폰15프로 256&sellPrice=110만')[0].drafts[0].data;
    expect(sellCandidates(amb, held).auto).toBeNull();
    const { result } = await addCaptures(repo, extractCaptures('#/quick?mode=sell&name=아이폰15프로 256&sellPrice=110만'));
    await expect(commitDrafts(repo, [result.added[0].id])).rejects.toThrow('골라 주세요');
    const exact = extractCaptures(`#/quick?mode=sell&target=${b.code}&sellPrice=111만`)[0].drafts[0].data;
    expect(sellCandidates(exact, held).auto?.item.id).toBe(b.id);
    expect(a.id).not.toBe(b.id);
  });

  it('여러 건 일괄 등록 중 오류 → 0건 저장', async () => {
    const repo = await freshRepo();
    const text = '#/quick?mode=add&name=A&buyPrice=1만 #/quick?mode=add&name=B&buyPrice=2만 #/quick?mode=expense&name=박스&amount=3천';
    const { result } = await addCaptures(repo, extractCaptures(text));
    expect(result.added.length).toBe(3);
    repo.failNext = true;
    await expect(commitDrafts(repo, result.added.map((d) => d.id))).rejects.toThrow();
    expect(await repo.db.items.count()).toBe(0);
    expect(await repo.db.expenses.count()).toBe(0);
    await commitDrafts(repo, result.added.map((d) => d.id));
    expect(await repo.db.items.count()).toBe(2);
  });

  it('묶음 링크 → 묶음 + 구성원, 배분 합 = 총액', async () => {
    const repo = await freshRepo();
    const { result } = await addCaptures(repo, extractCaptures('#/quick?mode=add&n=2&lot=정리&lotPrice=100만&1.name=노트북&1.buyPrice=60만&2.name=모니터&2.buyPrice=40만'));
    await commitDrafts(repo, result.added.map((d) => d.id));
    const r = await repo.computeNow();
    expect(r.lots.size).toBe(1);
    expect(r.totals.inventoryCost).toBe(1_000_000);
  });
});

describe('샘플 장부', () => {
  it('샘플 데이터는 샘플 DB에만, 승인 검증 수치 포함', async () => {
    const main = await freshRepo('main');
    await expect(seedDemo(main)).rejects.toThrow();
    const s = await freshRepo('sample');
    await seedDemo(s);
    const r = await s.computeNow();
    expect(r.totals.heldCount).toBeGreaterThan(8);
    expect(r.totals.soldCount).toBeGreaterThan(15);
    const lot = [...r.lots.values()].find((l) => l.lot.name === '사무실 정리 묶음')!;
    expect(lot.unrecovered).toBe(315_000);
    expect(lot.remainingStockCost).toBe(404_000);
    expect(lot.members[0].profit).toBe(89_000);
    expect(await s.db.inbox.where('state').equals('pending').count()).toBe(4);
    expect(await main.db.items.count()).toBe(0);
    await Dexie.delete(s.db.name);
  });
});
