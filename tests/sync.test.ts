/**
 * 기기 간 동기화: 기기 두세 대가 메모리 원격(= GitHub 저장소 역할)을 함께 쓰는 상황을 재현한다.
 */
import { describe, expect, it } from 'vitest';
import { LedgerDB } from '../src/data/db';
import { Repo } from '../src/data/repo';
import {
  MemoryStore,
  SyncNeedsChoice,
  SyncRemoteError,
  downloadMissingPhotos,
  parseDoc,
  serializeDoc,
  syncOnce,
  emptyDoc,
} from '../src/data/sync';
import { exportBackup, parseBackup, restoreBackup } from '../src/data/backup';
import { todayISO } from '../src/domain/dates';
import type { Item } from '../src/domain/types';

let seq = 0;
async function device(name: string) {
  const db = new LedgerDB(`sync-${name}-${++seq}-${Date.now()}`);
  await db.open();
  const repo = new Repo(db, { kind: 'main', deviceId: name });
  await repo.ensureInitialized();
  return repo;
}

const T = todayISO();
const buy = (name: string, price: number) => ({ name, categoryId: 'phone', usage: 'resale' as const, buy: { date: T, price } });

async function live(repo: Repo) {
  return (await repo.db.items.toArray()).filter((i) => !i.deletedAt).sort((a, b) => a.code.localeCompare(b.code));
}

describe('동기화 — 처음 연결', () => {
  it('첫 기기가 장부를 만들고, 빈 새 기기는 그대로 받는다(기본 분류 중복 없음)', async () => {
    const store = new MemoryStore();
    const a = await device('PHONE1');
    await a.createItem(buy('아이폰 15', 800_000));
    await a.createExpense({ date: T, name: '박스', amount: 3_000 });
    const r1 = await syncOnce(a, store);
    expect(r1.mode).toBe('push');
    expect(store.writes).toBe(1);
    expect(await a.db.dirty.count()).toBe(0);

    const b = await device('PHONE2');
    const r2 = await syncOnce(b, store);
    expect(r2.mode).toBe('adopt');
    expect((await live(b)).map((i) => i.name)).toEqual(['아이폰 15']);
    expect(await b.db.categories.count()).toBe(await a.db.categories.count());
    expect(await b.db.channels.count()).toBe(await a.db.channels.count());
    expect(await b.db.expenses.count()).toBe(1);
    // 다음 재고번호가 이어진다
    const { result } = await b.createItem(buy('갤럭시', 500_000));
    expect(result[0].code).toBe('N-0002');
  });

  it('양쪽에 서로 다른 기록이 있으면 고르기 전에는 아무것도 바꾸지 않는다 → 합치기', async () => {
    const store = new MemoryStore();
    const a = await device('A');
    await a.createItem(buy('A의 물건', 100_000));
    await syncOnce(a, store);
    const textBefore = store.text;

    const b = await device('B');
    await b.saveCategory({ name: '카메라', icon: 'other' });
    const cam = (await b.db.categories.toArray()).find((c) => c.name === '카메라')!;
    await b.createItem({ ...buy('B의 물건', 200_000), categoryId: cam.id });
    await expect(syncOnce(b, store)).rejects.toBeInstanceOf(SyncNeedsChoice);
    expect(store.text).toBe(textBefore);
    expect((await live(b)).map((i) => i.name)).toEqual(['B의 물건']);

    const r = await syncOnce(b, store, { choice: 'merge' });
    expect(r.mode).toBe('merge');
    const names = (await live(b)).map((i) => i.name).sort();
    expect(names).toEqual(['A의 물건', 'B의 물건']);
    // 같은 번호(N-0001)가 겹쳐 나중 것에 새 번호
    const codes = (await live(b)).map((i) => i.code);
    expect(new Set(codes).size).toBe(2);
    expect(r.renumbered.length).toBe(1);
    // 합치기 직전 스냅샷
    expect((await b.db.snapshots.toArray()).some((s) => s.reason === 'before-sync')).toBe(true);

    await syncOnce(a, store);
    expect((await live(a)).map((i) => i.name).sort()).toEqual(['A의 물건', 'B의 물건']);
    expect((await live(a)).map((i) => i.code).sort()).toEqual((await live(b)).map((i) => i.code).sort());
    // 사용자 분류도 함께 온다
    expect((await a.db.categories.toArray()).some((c) => c.name === '카메라')).toBe(true);
  });

  it('GitHub 장부로 바꾸기: 이 기기 기록은 스냅샷으로 남기고 원격을 받는다', async () => {
    const store = new MemoryStore();
    const a = await device('A');
    await a.createItem(buy('원격 물건', 100_000));
    await syncOnce(a, store);
    const b = await device('B');
    await b.createItem(buy('버릴 물건', 1));
    const r = await syncOnce(b, store, { choice: 'adopt' });
    expect(r.mode).toBe('adopt');
    expect((await live(b)).map((i) => i.name)).toEqual(['원격 물건']);
    expect((await b.db.snapshots.toArray()).some((s) => s.reason === 'before-sync' && s.json.includes('버릴 물건'))).toBe(true);
  });
});

describe('동기화 — 평소', () => {
  async function pair() {
    const store = new MemoryStore();
    const a = await device('A');
    await syncOnce(a, store);
    const b = await device('B');
    await syncOnce(b, store);
    return { store, a, b };
  }

  it('한쪽의 매입·판매·삭제가 다른 쪽에 그대로 반영되고, 금액 합계가 같다(승인 사례)', async () => {
    const { store, a, b } = await pair();
    const { result } = await a.createLot({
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
    const [lap] = result.items;
    await a.sell(lap.id, lap.rev, { date: T, price: 700_000, costs: [{ kind: 'shipping', amount: 5_000 }] });
    const extra = (await a.createItem(buy('지울 물건', 10_000))).result[0];
    await a.deleteItem(extra.id, extra.rev);
    await syncOnce(a, store);
    const r = await syncOnce(b, store);
    expect(r.pulled).toBeGreaterThan(0);

    const ca = await a.computeNow();
    const cb = await b.computeNow();
    expect(cb.totals).toEqual(ca.totals);
    expect(cb.byId.get(lap.id)!.totalCost).toBe(606_000);
    expect(cb.byId.get(lap.id)!.profit).toBe(89_000);
    expect(cb.lots.get(result.lot.id)!.unrecovered).toBe(315_000);
    expect((await b.db.items.get(extra.id))?.deletedAt).toBeTruthy();
    // 받은 기록은 다시 올리지 않는다
    expect(await b.db.dirty.count()).toBe(0);
    const writes = store.writes;
    await syncOnce(b, store);
    expect(store.writes).toBe(writes);
  });

  it('서로 다른 기록을 동시에 고치면 둘 다 남는다', async () => {
    const { store, a, b } = await pair();
    const x = (await a.createItem(buy('X', 1_000))).result[0];
    const y = (await a.createItem(buy('Y', 2_000))).result[0];
    await syncOnce(a, store);
    await syncOnce(b, store);
    await a.updateItem(x.id, (await a.db.items.get(x.id))!.rev, { memo: 'A가 고침' });
    await b.updateItem(y.id, (await b.db.items.get(y.id))!.rev, { memo: 'B가 고침' });
    await syncOnce(a, store);
    await syncOnce(b, store);
    await syncOnce(a, store);
    for (const r of [a, b]) {
      expect((await r.db.items.get(x.id))?.memo).toBe('A가 고침');
      expect((await r.db.items.get(y.id))?.memo).toBe('B가 고침');
    }
  });

  it('같은 기록을 동시에 고치면 나중에 고친 쪽이 이기고 두 기기가 같아진다', async () => {
    const { store, a, b } = await pair();
    const x = (await a.createItem(buy('X', 1_000))).result[0];
    await syncOnce(a, store);
    await syncOnce(b, store);
    await a.updateItem(x.id, (await a.db.items.get(x.id))!.rev, { memo: '먼저' });
    await new Promise((r) => setTimeout(r, 5));
    await b.updateItem(x.id, (await b.db.items.get(x.id))!.rev, { memo: '나중' });
    await syncOnce(a, store);
    await syncOnce(b, store);
    await syncOnce(a, store);
    expect((await a.db.items.get(x.id))?.memo).toBe('나중');
    expect((await b.db.items.get(x.id))?.memo).toBe('나중');
  });

  it('다른 기기의 변경을 받은 뒤 고치면, 그 기기 시계가 앞서 있어도 내 수정이 이긴다', async () => {
    const { store, a, b } = await pair();
    const x = (await a.createItem(buy('X', 1_000))).result[0];
    // A의 시계를 1시간 앞으로(잘못된 기기 시계)
    a.clock.observe(`${(Date.now() + 3600_000).toString(36).padStart(9, '0')}:0000:A`);
    await a.updateItem(x.id, (await a.db.items.get(x.id))!.rev, { memo: 'A(시계 빠름)' });
    await syncOnce(a, store);
    await syncOnce(b, store);
    await b.updateItem(x.id, (await b.db.items.get(x.id))!.rev, { memo: 'B가 그 뒤에 고침' });
    await syncOnce(b, store);
    await syncOnce(a, store);
    expect((await a.db.items.get(x.id))?.memo).toBe('B가 그 뒤에 고침');
  });

  it('올리는 사이 다른 기기가 먼저 저장하면 다시 받아 합친 뒤 저장한다(덮어쓰기 없음)', async () => {
    const { store, a, b } = await pair();
    await a.createItem(buy('A 물건', 1_000));
    await b.createItem(buy('B 물건', 2_000));
    store.beforeWrite = async () => {
      await syncOnce(b, store); // A가 쓰기 직전에 B가 먼저 씀
    };
    const r = await syncOnce(a, store);
    expect(r.wrote).toBe(true);
    await syncOnce(b, store);
    const remote = parseDoc(store.text!);
    const names = Object.values(remote.tables.items).map((e) => e.d?.name);
    expect(names).toEqual(expect.arrayContaining(['A 물건', 'B 물건']));
    expect((await live(a)).length).toBe(2);
    expect((await live(b)).length).toBe(2);
    expect(new Set((await live(a)).map((i) => i.code)).size).toBe(2);
  });

  it('올리는 도중 이 기기에서 새로 저장한 기록은 잃지 않는다', async () => {
    const { store, a } = await pair();
    await a.createItem(buy('먼저', 1));
    store.beforeWrite = async () => {
      await a.createItem(buy('올리는 중에 저장', 2));
    };
    await syncOnce(a, store);
    expect(await a.db.dirty.count()).toBeGreaterThan(0);
    await syncOnce(a, store);
    expect(await a.db.dirty.count()).toBe(0);
    const names = Object.values(parseDoc(store.text!).tables.items).map((e) => e.d?.name);
    expect(names).toEqual(expect.arrayContaining(['먼저', '올리는 중에 저장']));
  });

  it('오프라인에서 두 기기가 같은 재고번호를 쓰면 나중 것에 새 번호를 준다', async () => {
    const { store, a, b } = await pair();
    await a.createItem(buy('A 오프라인', 1));
    await new Promise((r) => setTimeout(r, 5));
    await b.createItem(buy('B 오프라인', 2));
    expect((await live(a))[0].code).toBe('N-0001');
    expect((await live(b))[0].code).toBe('N-0001');
    await syncOnce(a, store);
    const r = await syncOnce(b, store);
    expect(r.renumbered).toEqual(['N-0001 → N-0002']);
    await syncOnce(a, store);
    const codesA = Object.fromEntries((await live(a)).map((i) => [i.name, i.code]));
    expect(codesA).toEqual({ 'A 오프라인': 'N-0001', 'B 오프라인': 'N-0002' });
    const { result } = await a.createItem(buy('다음', 3));
    expect(result[0].code).toBe('N-0003');
  });

  it('GitHub 파일이 깨졌거나 형식이 다르면 아무것도 덮어쓰지 않는다', async () => {
    const { store, a } = await pair();
    await a.createItem(buy('지켜야 할 물건', 1));
    store.text = '{"oops":';
    await expect(syncOnce(a, store)).rejects.toBeInstanceOf(SyncRemoteError);
    expect(store.text).toBe('{"oops":');
    expect(await a.db.dirty.count()).toBeGreaterThan(0);
    store.text = JSON.stringify({ format: 'something-else' });
    await expect(syncOnce(a, store)).rejects.toBeInstanceOf(SyncRemoteError);
    expect((await live(a)).length).toBe(1);
  });

  it('더 새 버전 형식이면 덮어쓰지 않고 업데이트를 안내한다', () => {
    const doc = { ...emptyDoc('X'), version: 99 };
    expect(() => parseDoc(serializeDoc(doc))).toThrow(/새 버전/);
  });

  it('직렬화는 다시 읽어도 같다', async () => {
    const { store } = await pair();
    const doc = parseDoc(store.text!);
    expect(parseDoc(serializeDoc(doc))).toEqual(doc);
  });
});

describe('동기화 — 사진·복원', () => {
  it('사진은 문서보다 먼저 올라가고, 다른 기기는 나중에 받아 채운다', async () => {
    const store = new MemoryStore();
    const a = await device('A');
    const it0 = (await a.createItem(buy('사진 물건', 1))).result[0];
    const full = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/webp' });
    const thumb = new Blob([new Uint8Array([9])], { type: 'image/webp' });
    await a.setPhoto(it0.id, it0.rev, { blob: full, thumb, bytes: 5, width: 10, height: 10 });
    await syncOnce(a, store);
    expect(store.photos.size).toBe(2);

    const b = await device('B');
    await syncOnce(b, store);
    const item = (await b.db.items.get(it0.id)) as Item;
    const meta = await b.db.photos.get(item.photoId!);
    expect(meta).toBeTruthy();
    expect(meta!.blob).toBeFalsy();
    const n = await downloadMissingPhotos(b, store);
    expect(n).toBe(1);
    const got = await b.db.photos.get(item.photoId!);
    expect(new Uint8Array(await got!.blob.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]));

    // 사진 삭제는 다른 기기에도 반영
    await a.removePhoto(it0.id, (await a.db.items.get(it0.id))!.rev);
    await syncOnce(a, store);
    await syncOnce(b, store);
    expect(await b.db.photos.get(item.photoId!)).toBeUndefined();
    expect((await b.db.items.get(it0.id))?.photoId).toBeUndefined();
  });

  it('백업 교체 복원은 다른 기기에도 교체로 반영된다(백업에 없는 기록은 지워짐)', async () => {
    const store = new MemoryStore();
    const a = await device('A');
    await a.createItem(buy('백업 전부터', 1));
    const backup = await parseBackup(new Uint8Array(await (await exportBackup(a, 'json')).blob.arrayBuffer()));
    await a.createItem(buy('백업 뒤 추가', 2));
    await syncOnce(a, store);
    const b = await device('B');
    await syncOnce(b, store);
    expect((await live(b)).length).toBe(2);

    await restoreBackup(a, backup, 'replace');
    await syncOnce(a, store);
    await syncOnce(b, store);
    expect((await live(b)).map((i) => i.name)).toEqual(['백업 전부터']);
    expect((await live(a)).map((i) => i.name)).toEqual(['백업 전부터']);
  });

  it('병합 복원은 다른 기기의 최신 수정을 덮어쓰지 않는다', async () => {
    const store = new MemoryStore();
    const a = await device('A');
    const x = (await a.createItem(buy('X', 1))).result[0];
    const backup = await parseBackup(new Uint8Array(await (await exportBackup(a, 'json')).blob.arrayBuffer()));
    await syncOnce(a, store);
    const b = await device('B');
    await syncOnce(b, store);
    await b.updateItem(x.id, (await b.db.items.get(x.id))!.rev, { memo: 'B 최신' });
    await syncOnce(b, store);

    await restoreBackup(a, backup, 'merge'); // 같은 내용의 옛 기록 → 바뀐 것 없음
    await syncOnce(a, store);
    await syncOnce(b, store);
    expect((await a.db.items.get(x.id))?.memo).toBe('B 최신');
    expect((await b.db.items.get(x.id))?.memo).toBe('B 최신');
  });
});
