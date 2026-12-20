/**
 * 명령 계층. 모든 변경은 Repo.run() 한 길로만 지나간다.
 * 성공 반환 = IndexedDB 트랜잭션 커밋 완료. 실패 시 아무것도 저장되지 않는다.
 */
import type {
  AllocMethod,
  Category,
  Channel,
  Cost,
  CostKind,
  Expense,
  ISODate,
  Item,
  ItemStatus,
  Lot,
  LotRole,
  OpRecord,
  PhotoRecord,
  Sale,
  Usage,
} from '../domain/types';
import { COST_LABEL } from '../domain/types';
import { buildWeights, computeLedger, type WeightInput } from '../domain/calc';
import { HybridClock, shortId, ulid } from '../domain/ids';
import { DEFAULT_CATEGORIES, DEFAULT_CHANNELS } from '../domain/defaults';
import { todayISO } from '../domain/dates';
import { DB_NAMES, type LedgerDB, type LedgerKind } from './db';
import { ConflictError, InjectedFailure, LockedError, NotFoundError, Tx, ValidationError, withWriteLock } from './tx';

export type CostInput = { kind: CostKind; amount: number; date?: ISODate; memo?: string };

export interface NewItemInput {
  name: string;
  spec?: string;
  color?: string;
  storage?: string;
  categoryId: string;
  condition?: string;
  serial?: string;
  usage: Usage;
  personalSince?: ISODate;
  status?: Exclude<ItemStatus, 'sold'>;
  buy: { date: ISODate; price: number; source?: string };
  costs?: CostInput[];
  prices?: Item['prices'];
  expectedSellCost?: number;
  memo?: string;
  url?: string;
  capture?: Item['capture'];
  sale?: { date: ISODate; price: number; channel?: string; costs?: CostInput[] };
  gifts?: Array<{ name: string; categoryId?: string; expected?: number }>;
}

export interface LotMemberInput {
  name: string;
  spec?: string;
  categoryId: string;
  role: LotRole;
  usage?: Usage;
  expected?: number;
  ratio?: number;
  manual?: number;
  condition?: string;
  memo?: string;
}

export interface NewLotInput {
  name: string;
  buyDate: ISODate;
  source?: string;
  totalPrice: number;
  sharedCosts?: CostInput[];
  method: AllocMethod;
  members: LotMemberInput[];
  memo?: string;
  capture?: Item['capture'];
}

export type ItemPatch = Partial<
  Pick<
    Item,
    | 'name' | 'spec' | 'color' | 'storage' | 'categoryId' | 'condition' | 'serial' | 'usage' | 'personalSince'
    | 'prices' | 'expectedSellCost' | 'memo' | 'url' | 'costs'
  >
> & { buy?: Partial<Item['buy']> };

function mkCosts(list: CostInput[] | undefined, fallbackDate?: ISODate): Cost[] {
  return (list ?? [])
    .filter((c) => Number.isFinite(c.amount) && c.amount !== 0)
    .map((c) => ({ id: shortId(10), kind: c.kind, amount: Math.round(c.amount), date: c.date ?? fallbackDate, memo: c.memo }));
}

function assertWon(n: unknown, label: string, allowNegative = false) {
  if (typeof n !== 'number' || !Number.isFinite(n) || !Number.isInteger(n)) throw new ValidationError(`${label}을(를) 숫자로 입력해 주세요.`);
  if (!allowNegative && n < 0) throw new ValidationError(`${label}은(는) 0원 이상이어야 해요.`);
  // 한 건 100억 원 미만(입력 실수로 합계가 깨지는 것 방지 — UI 입력 상한과 같음)
  if (Math.abs(n) > 9_999_999_999) throw new ValidationError(`${label}이(가) 너무 커요. 한 건에 100억 원 미만까지 넣을 수 있어요.`);
}

function assertDate(d: unknown, label: string) {
  if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new ValidationError(`${label}이(가) 올바르지 않아요.`);
}

export interface RepoOptions {
  kind: LedgerKind;
  deviceId: string;
}

export class Repo {
  readonly clock: HybridClock;
  /** 오류 주입(테스트·진단용): 다음 쓰기를 커밋 직전에 실패시킨다 */
  failNext = false;

  constructor(public readonly db: LedgerDB, public readonly opts: RepoOptions) {
    this.clock = new HybridClock(opts.deviceId);
  }

  get lockName() {
    return `namgim:${DB_NAMES[this.opts.kind]}:write`;
  }

  /** 모든 쓰기의 단일 진입점 */
  async run<T>(label: string, fn: (tx: Tx) => Promise<T>): Promise<{ result: T; batchId: string }> {
    const batchId = ulid();
    return withWriteLock(this.lockName, async () => {
      const result = await this.db.transaction('rw', this.db.tables, async () => {
        // 다른 기기에서 받은 가장 늦은 시각보다 뒤로 기록되게 한다(기기 시계가 달라도 순서 보장)
        const seen = (await this.db.sync.get('clock'))?.value;
        if (typeof seen === 'string') this.clock.observe(seen);
        const tx = new Tx(this.db, batchId, label, this.clock, new Date().toISOString());
        const r = await fn(tx);
        await tx.flush();
        if (this.failNext) {
          this.failNext = false;
          throw new InjectedFailure();
        }
        return r;
      });
      return { result, batchId };
    });
  }

  // ───────────── 초기화 ─────────────

  /** 새 장부일 때만 기본 분류·거래처를 만든다. 읽기에 실패하면 예외(덮어쓰지 않음). */
  async ensureInitialized(): Promise<boolean> {
    const kind = await this.db.meta.get('ledgerKind');
    if (kind && kind.value !== this.opts.kind) {
      throw new Error(`장부 종류가 맞지 않아요(${String(kind.value)}). 데이터를 보호하기 위해 열지 않았어요.`);
    }
    if (kind) return false;
    const counts = await Promise.all([this.db.items.count(), this.db.expenses.count(), this.db.lots.count()]);
    if (counts.some((c) => c > 0)) {
      // 메타가 없는데 데이터가 있으면 손대지 않고 표시만 복구한다
      await this.run('장부 정보 복구', async (tx) => {
        await tx.metaSet('ledgerKind', this.opts.kind);
      });
      return false;
    }
    await this.run('장부 만들기', async (tx) => {
      await tx.metaSet('ledgerKind', this.opts.kind);
      await tx.metaSet('createdAt', tx.now);
      await tx.metaSet('schemaVersion', 1);
      for (const [i, c] of DEFAULT_CATEGORIES.entries()) {
        await tx.insert<Category>('category', { ...c, order: i, rev: 1, updatedAt: tx.now });
      }
      for (const [i, c] of DEFAULT_CHANNELS.entries()) {
        await tx.insert<Channel>('channel', { ...c, order: i, rev: 1, updatedAt: tx.now });
      }
    });
    return true;
  }

  // ───────────── 물건 ─────────────

  async buildItem(tx: Tx, input: NewItemInput, extra?: Partial<Item>): Promise<Item> {
    if (!input.name?.trim()) throw new ValidationError('물건 이름을 입력해 주세요.');
    assertWon(input.buy.price, '매입가');
    assertDate(input.buy.date, '매입일');
    const item: Item = {
      id: ulid(),
      code: await tx.nextCode('item'),
      name: input.name.trim(),
      spec: input.spec?.trim() || undefined,
      color: input.color?.trim() || undefined,
      storage: input.storage?.trim() || undefined,
      categoryId: input.categoryId || 'other',
      condition: input.condition?.trim() || undefined,
      serial: input.serial?.trim() || undefined,
      usage: input.usage,
      personalSince: input.usage === 'personal' ? input.personalSince ?? input.buy.date : undefined,
      status: input.status ?? 'stock',
      buy: { date: input.buy.date, price: Math.round(input.buy.price), source: input.buy.source?.trim() || undefined },
      costs: mkCosts(input.costs, input.buy.date),
      prices: cleanPrices(input.prices),
      expectedSellCost: input.expectedSellCost || undefined,
      saleHistory: [],
      memo: input.memo?.trim() || undefined,
      url: input.url?.trim() || undefined,
      capture: input.capture,
      createdAt: tx.now,
      updatedAt: tx.now,
      rev: 1,
      ...extra,
    };
    if (input.sale) {
      assertWon(input.sale.price, '판매가');
      assertDate(input.sale.date, '판매일');
      item.status = 'sold';
      item.sale = {
        date: input.sale.date,
        price: Math.round(input.sale.price),
        channel: input.sale.channel?.trim() || undefined,
        costs: mkCosts(input.sale.costs, input.sale.date),
        adjustments: [],
      };
    }
    return item;
  }

  /** 물건 하나(+사은품이면 묶음으로 연결) */
  async createItemIn(tx: Tx, input: NewItemInput): Promise<Item[]> {
    const gifts = (input.gifts ?? []).filter((g) => g.name.trim());
    if (!gifts.length) {
      const item = await this.buildItem(tx, input);
      await tx.insert('item', item);
      return [item];
    }
    const lotId = ulid();
    const main = await this.buildItem(tx, input, { lotId, lotRole: 'main' });
    const members: Item[] = [main];
    for (const g of gifts) {
      members.push(
        await this.buildItem(
          tx,
          {
            name: g.name,
            categoryId: g.categoryId || 'accessory',
            usage: 'resale',
            buy: { date: input.buy.date, price: 0, source: input.buy.source },
            prices: g.expected ? { expected: g.expected } : undefined,
            capture: input.capture,
          },
          { lotId, lotRole: 'gift' },
        ),
      );
    }
    const lot: Lot = {
      id: lotId,
      code: await tx.nextCode('lot'),
      name: `${main.name} 구성`,
      buyDate: input.buy.date,
      source: main.buy.source,
      totalPrice: main.buy.price,
      sharedCosts: [],
      allocation: { method: 'main', weights: Object.fromEntries(members.map((m) => [m.id, m === main ? 1 : 0])) },
      createdAt: tx.now,
      updatedAt: tx.now,
      rev: 1,
    };
    await tx.insert('lot', lot);
    for (const m of members) await tx.insert('item', m);
    return members;
  }

  async createItem(input: NewItemInput) {
    return this.run('매입 등록', (tx) => this.createItemIn(tx, input));
  }

  async updateItem(id: string, baseRev: number, patch: ItemPatch) {
    return this.run('물건 수정', (tx) =>
      tx.update<Item>('item', id, baseRev, (it) => {
        if (patch.name !== undefined && !patch.name.trim()) throw new ValidationError('물건 이름을 입력해 주세요.');
        if (patch.buy?.price !== undefined) assertWon(patch.buy.price, '매입가');
        if (patch.buy?.date !== undefined) assertDate(patch.buy.date, '매입일');
        const { buy, ...rest } = patch;
        Object.assign(it, rest);
        if (buy) it.buy = { ...it.buy, ...buy };
        if (patch.prices) it.prices = cleanPrices(patch.prices);
        if (patch.usage === 'personal' && !it.personalSince) it.personalSince = todayISO();
        for (const k of ['spec', 'color', 'storage', 'condition', 'serial', 'memo', 'url'] as const) {
          if (typeof it[k] === 'string' && !(it[k] as string).trim()) delete it[k];
        }
      }),
    );
  }

  async addCost(id: string, baseRev: number, cost: CostInput) {
    assertWon(cost.amount, '비용');
    return this.run('비용 추가', (tx) =>
      tx.update<Item>('item', id, baseRev, (it) => {
        it.costs = [...it.costs, ...mkCosts([cost], cost.date ?? todayISO())];
      }),
    );
  }

  async removeCost(id: string, baseRev: number, costId: string) {
    return this.run('비용 삭제', (tx) =>
      tx.update<Item>('item', id, baseRev, (it) => {
        it.costs = it.costs.filter((c) => c.id !== costId);
      }),
    );
  }

  async setStatus(id: string, baseRev: number, status: Exclude<ItemStatus, 'sold'>) {
    return this.run('상태 변경', (tx) =>
      tx.update<Item>('item', id, baseRev, (it) => {
        if (it.status === 'sold') throw new ValidationError('판매완료 물건은 판매 취소나 반품으로 되돌려 주세요.');
        it.status = status;
      }),
    );
  }

  async sellIn(tx: Tx, id: string, baseRev: number | null, sale: { date: ISODate; price: number; channel?: string; costs?: CostInput[] }) {
    assertWon(sale.price, '판매가');
    assertDate(sale.date, '판매일');
    return tx.update<Item>('item', id, baseRev, (it) => {
      if (it.deletedAt) throw new ValidationError('휴지통에 있는 물건이에요.');
      if (it.status === 'sold') throw new ValidationError('이미 판매완료된 물건이에요.');
      it.status = 'sold';
      it.sale = {
        date: sale.date,
        price: Math.round(sale.price),
        channel: sale.channel?.trim() || undefined,
        costs: mkCosts(sale.costs, sale.date),
        adjustments: [],
      };
    });
  }

  async sell(id: string, baseRev: number, sale: { date: ISODate; price: number; channel?: string; costs?: CostInput[] }) {
    return this.run('판매 처리', (tx) => this.sellIn(tx, id, baseRev, sale));
  }

  async updateSale(id: string, baseRev: number, sale: { date: ISODate; price: number; channel?: string; costs?: CostInput[] }) {
    assertWon(sale.price, '판매가');
    assertDate(sale.date, '판매일');
    return this.run('판매 수정', (tx) =>
      tx.update<Item>('item', id, baseRev, (it) => {
        if (!it.sale) throw new ValidationError('판매 기록이 없어요.');
        it.sale = {
          ...it.sale,
          date: sale.date,
          price: Math.round(sale.price),
          channel: sale.channel?.trim() || undefined,
          costs: mkCosts(sale.costs, sale.date),
        };
      }),
    );
  }

  async addAdjustment(id: string, baseRev: number, adj: { date: ISODate; amount: number; memo?: string }) {
    assertWon(adj.amount, '조정 금액');
    return this.run('판매 후 조정', (tx) =>
      tx.update<Item>('item', id, baseRev, (it) => {
        if (!it.sale) throw new ValidationError('판매 기록이 없어요.');
        it.sale.adjustments = [...it.sale.adjustments, { id: shortId(10), date: adj.date, amount: adj.amount, memo: adj.memo }];
      }),
    );
  }

  /** 판매 취소: 판매 자체가 없던 일. 모든 통계가 판매 전으로 돌아간다. */
  async cancelSale(id: string, baseRev: number, reason?: string) {
    return this.run('판매 취소', (tx) =>
      tx.update<Item>('item', id, baseRev, (it) => {
        if (!it.sale) throw new ValidationError('판매 기록이 없어요.');
        it.saleHistory = [...it.saleHistory, { ...it.sale, endedAt: tx.now, endKind: 'cancelled', reason }];
        delete it.sale;
        it.status = 'stock';
      }),
    );
  }

  /**
   * 실제 반품: 판매는 있었고 물건이 돌아왔다. 환불되지 않은 판매 비용과 반품 비용은
   * 물건 원가(kind 'return')로 남겨 이후 재판매 손익에 반영한다.
   */
  async returnSale(
    id: string,
    baseRev: number,
    input: { date: ISODate; refundedCostIds: string[]; extraCosts?: CostInput[]; reason?: string },
  ) {
    assertDate(input.date, '반품일');
    return this.run('반품 처리', (tx) =>
      tx.update<Item>('item', id, baseRev, (it) => {
        if (!it.sale) throw new ValidationError('판매 기록이 없어요.');
        const refunded = new Set(input.refundedCostIds);
        const kept = it.sale.costs.filter((c) => !refunded.has(c.id));
        const ended = {
          ...it.sale,
          costs: it.sale.costs.map((c) => ({ ...c, refunded: refunded.has(c.id) })),
          endedAt: tx.now,
          endKind: 'returned' as const,
          returnDate: input.date,
          keptCostIds: kept.map((c) => c.id),
          reason: input.reason,
        };
        const carried: Cost[] = kept.map((c) => ({
          id: shortId(10),
          kind: 'return',
          amount: c.amount,
          date: input.date,
          memo: `반품 · ${COST_LABEL[c.kind]} 미환불`,
        }));
        const extra = mkCosts(
          (input.extraCosts ?? []).map((c) => ({ ...c, kind: 'return' as const, memo: c.memo ?? '반품 비용' })),
          input.date,
        );
        it.costs = [...it.costs, ...carried, ...extra];
        it.saleHistory = [...it.saleHistory, ended];
        delete it.sale;
        it.status = 'stock';
      }),
    );
  }

  async deleteItem(id: string, baseRev: number) {
    return this.run('물건 삭제', (tx) => tx.softDelete<Item>('item', id, baseRev));
  }

  async restoreItem(id: string) {
    return this.run('물건 복원', async (tx) => {
      const it = await tx.get<Item>('item', id);
      if (!it) throw new NotFoundError();
      if (it.lotId) {
        const lot = await tx.get<Lot>('lot', it.lotId);
        if (lot?.deletedAt) await tx.restore<Lot>('lot', lot.id);
      }
      return tx.restore<Item>('item', id);
    });
  }

  /** 복제: 새 재고번호, 판매·사진·묶음 없이 보유 상태로 */
  async duplicateItem(id: string, opts: { buyPrice?: number } = {}) {
    return this.run('물건 복제', async (tx) => {
      const src = await tx.get<Item>('item', id);
      if (!src) throw new NotFoundError();
      const copy: Item = {
        ...structuredClone(src),
        id: ulid(),
        code: await tx.nextCode('item'),
        status: 'stock',
        buy: { ...src.buy, price: opts.buyPrice ?? src.buy.price },
        costs: src.costs.filter((c) => c.kind !== 'return').map((c) => ({ ...c, id: shortId(10) })),
        saleHistory: [],
        createdAt: tx.now,
        updatedAt: tx.now,
        rev: 1,
      };
      delete copy.sale;
      delete copy.photoId;
      delete copy.lotId;
      delete copy.lotRole;
      delete copy.legacyId;
      delete copy.capture;
      delete copy.deletedAt;
      await tx.insert('item', copy);
      return copy;
    });
  }

  // ───────────── 사진 ─────────────

  async setPhoto(itemId: string, baseRev: number, photo: Omit<PhotoRecord, 'id' | 'itemId' | 'createdAt'>) {
    return this.run('사진 등록', async (tx) => {
      const it = await tx.get<Item>('item', itemId);
      if (!it) throw new NotFoundError();
      if (it.photoId) await tx.purge('photo', it.photoId);
      const rec: PhotoRecord = { ...photo, id: ulid(), itemId, createdAt: tx.now };
      await tx.db.photos.add(rec);
      tx.log('photo', rec.id, 'create', null, rec);
      await tx.update<Item>('item', itemId, baseRev, (x) => {
        x.photoId = rec.id;
      });
      return rec.id;
    });
  }

  async removePhoto(itemId: string, baseRev: number) {
    return this.run('사진 삭제', async (tx) => {
      const it = await tx.get<Item>('item', itemId);
      if (!it?.photoId) return;
      await tx.purge('photo', it.photoId);
      await tx.update<Item>('item', itemId, baseRev, (x) => {
        delete x.photoId;
      });
    });
  }

  // ───────────── 묶음 ─────────────

  async createLotIn(tx: Tx, input: NewLotInput): Promise<{ lot: Lot; items: Item[] }> {
    if (!input.members.length) throw new ValidationError('묶음에 물건을 하나 이상 넣어 주세요.');
    assertWon(input.totalPrice, '묶음 총액');
    assertDate(input.buyDate, '매입일');
    const lotId = ulid();
    const items: Item[] = [];
    let hasMain = input.members.some((m) => m.role === 'main');
    for (const m of input.members) {
      if (!m.name.trim()) throw new ValidationError('묶음 물건 이름을 모두 입력해 주세요.');
      const role: LotRole = !hasMain && m.role !== 'gift' ? 'main' : m.role;
      if (role === 'main') hasMain = true;
      items.push(
        await this.buildItem(
          tx,
          {
            name: m.name,
            spec: m.spec,
            categoryId: m.categoryId,
            usage: m.usage ?? 'resale',
            buy: { date: input.buyDate, price: 0, source: input.source },
            prices: m.expected ? { expected: m.expected } : undefined,
            condition: m.condition,
            memo: m.memo,
            capture: input.capture,
          },
          { lotId, lotRole: role },
        ),
      );
    }
    const winputs: WeightInput[] = items.map((it, i) => ({
      id: it.id,
      role: it.lotRole!,
      expected: input.members[i].expected,
      ratio: input.members[i].ratio,
      manual: input.members[i].manual,
    }));
    const weights = buildWeights(input.method, winputs);
    validateWeights(input.method, weights, input.totalPrice);
    const lot: Lot = {
      id: lotId,
      code: await tx.nextCode('lot'),
      name: input.name.trim() || `${items[0].name} 외 ${items.length - 1}`,
      buyDate: input.buyDate,
      source: input.source?.trim() || undefined,
      totalPrice: Math.round(input.totalPrice),
      sharedCosts: mkCosts(input.sharedCosts, input.buyDate),
      allocation: { method: input.method, weights },
      memo: input.memo?.trim() || undefined,
      createdAt: tx.now,
      updatedAt: tx.now,
      rev: 1,
    };
    await tx.insert('lot', lot);
    for (const it of items) await tx.insert('item', it);
    return { lot, items };
  }

  async createLot(input: NewLotInput) {
    return this.run('묶음 매입', (tx) => this.createLotIn(tx, input));
  }

  private async lotLocked(tx: Tx, lotId: string): Promise<boolean> {
    const members = await tx.db.items.where('lotId').equals(lotId).toArray();
    return members.some((m) => !m.deletedAt && !!m.sale);
  }

  /** 배분 변경. 첫 판매 이후에는 force(사용자 확인) 없이는 거부한다. */
  async reallocateLot(
    lotId: string,
    baseRev: number,
    method: AllocMethod,
    inputs: Array<Pick<WeightInput, 'id' | 'expected' | 'ratio' | 'manual'>>,
    opts: { force?: boolean } = {},
  ) {
    return this.run('원가 배분 변경', async (tx) => {
      if (!opts.force && (await this.lotLocked(tx, lotId))) throw new LockedError();
      const members = await tx.db.items.where('lotId').equals(lotId).toArray();
      const byId = new Map(inputs.map((x) => [x.id, x]));
      const weights = buildWeights(
        method,
        members.map((m) => ({ id: m.id, role: m.lotRole ?? 'part', ...byId.get(m.id), expected: byId.get(m.id)?.expected ?? m.prices.expected })),
      );
      const lot = await tx.get<Lot>('lot', lotId);
      if (!lot) throw new NotFoundError();
      validateWeights(method, weights, lot.totalPrice);
      return tx.update<Lot>('lot', lotId, baseRev, (l) => {
        l.allocation = { method, weights };
      });
    });
  }

  async updateLot(
    lotId: string,
    baseRev: number,
    patch: { name?: string; buyDate?: ISODate; source?: string; totalPrice?: number; sharedCosts?: CostInput[]; memo?: string },
    opts: { force?: boolean } = {},
  ) {
    return this.run('묶음 수정', async (tx) => {
      const moneyChange = patch.totalPrice !== undefined || patch.sharedCosts !== undefined;
      if (moneyChange && !opts.force && (await this.lotLocked(tx, lotId))) throw new LockedError();
      if (patch.totalPrice !== undefined) assertWon(patch.totalPrice, '묶음 총액');
      const updated = await tx.update<Lot>('lot', lotId, baseRev, (l) => {
        if (patch.name !== undefined) l.name = patch.name.trim() || l.name;
        if (patch.buyDate !== undefined) l.buyDate = patch.buyDate;
        if (patch.source !== undefined) l.source = patch.source.trim() || undefined;
        if (patch.memo !== undefined) l.memo = patch.memo.trim() || undefined;
        if (patch.totalPrice !== undefined) l.totalPrice = Math.round(patch.totalPrice);
        if (patch.sharedCosts !== undefined) l.sharedCosts = mkCosts(patch.sharedCosts, l.buyDate);
      });
      if (updated.allocation.method === 'manual') validateWeights('manual', updated.allocation.weights, updated.totalPrice);
      return updated;
    });
  }

  /** 기존 물건에 사은품·구성품 연결. 묶음이 없으면 그 물건을 본체로 묶음을 만든다(원가 불변). */
  async addLotMember(itemId: string, member: { name: string; categoryId?: string; role?: LotRole; expected?: number }) {
    return this.run('구성품 연결', async (tx) => {
      const host = await tx.get<Item>('item', itemId);
      if (!host) throw new NotFoundError();
      let lotId = host.lotId;
      if (!lotId) {
        lotId = ulid();
        const lot: Lot = {
          id: lotId,
          code: await tx.nextCode('lot'),
          name: `${host.name} 구성`,
          buyDate: host.buy.date,
          source: host.buy.source,
          totalPrice: host.buy.price,
          sharedCosts: [],
          allocation: { method: 'main', weights: { [host.id]: 1 } },
          createdAt: tx.now,
          updatedAt: tx.now,
          rev: 1,
        };
        await tx.insert('lot', lot);
        await tx.update<Item>('item', host.id, null, (x) => {
          x.lotId = lotId;
          x.lotRole = 'main';
        });
      }
      const lot = (await tx.get<Lot>('lot', lotId))!;
      const it = await this.buildItem(
        tx,
        {
          name: member.name,
          categoryId: member.categoryId || 'accessory',
          usage: 'resale',
          buy: { date: lot.buyDate, price: 0, source: lot.source },
          prices: member.expected ? { expected: member.expected } : undefined,
        },
        { lotId, lotRole: member.role ?? 'gift' },
      );
      await tx.insert('item', it);
      // 새 구성원 가중치 0 → 기존 구성원 원가 불변
      await tx.update<Lot>('lot', lotId, null, (l) => {
        l.allocation.weights = { ...l.allocation.weights, [it.id]: 0 };
      });
      return it;
    });
  }

  async deleteLot(lotId: string, baseRev: number) {
    return this.run('묶음 삭제', async (tx) => {
      const members = await tx.db.items.where('lotId').equals(lotId).toArray();
      for (const m of members) if (!m.deletedAt) await tx.softDelete<Item>('item', m.id, null);
      return tx.softDelete<Lot>('lot', lotId, baseRev);
    });
  }

  async restoreLot(lotId: string) {
    return this.run('묶음 복원', async (tx) => {
      const lot = await tx.get<Lot>('lot', lotId);
      if (!lot) throw new NotFoundError();
      const members = await tx.db.items.where('lotId').equals(lotId).toArray();
      for (const m of members) if (m.deletedAt && m.deletedAt === lot.deletedAt) await tx.restore<Item>('item', m.id);
      return tx.restore<Lot>('lot', lotId);
    });
  }

  // ───────────── 지출 ─────────────

  async createExpenseIn(tx: Tx, e: { date: ISODate; name: string; amount: number; memo?: string; categoryId?: string }) {
    assertWon(e.amount, '지출 금액');
    assertDate(e.date, '지출일');
    const rec: Expense = {
      id: ulid(),
      date: e.date,
      name: e.name.trim() || '기타 지출',
      amount: Math.round(e.amount),
      memo: e.memo?.trim() || undefined,
      categoryId: e.categoryId,
      createdAt: tx.now,
      updatedAt: tx.now,
      rev: 1,
    };
    return tx.insert('expense', rec);
  }

  async createExpense(e: { date: ISODate; name: string; amount: number; memo?: string }) {
    return this.run('지출 기록', (tx) => this.createExpenseIn(tx, e));
  }

  async updateExpense(id: string, baseRev: number, e: { date: ISODate; name: string; amount: number; memo?: string }) {
    assertWon(e.amount, '지출 금액');
    assertDate(e.date, '지출일');
    return this.run('지출 수정', (tx) =>
      tx.update<Expense>('expense', id, baseRev, (x) => {
        x.date = e.date;
        x.name = e.name.trim() || '기타 지출';
        x.amount = Math.round(e.amount);
        x.memo = e.memo?.trim() || undefined;
      }),
    );
  }

  async deleteExpense(id: string, baseRev: number) {
    return this.run('지출 삭제', (tx) => tx.softDelete<Expense>('expense', id, baseRev));
  }

  async restoreExpense(id: string) {
    return this.run('지출 복원', (tx) => tx.restore<Expense>('expense', id));
  }

  // ───────────── 거래처·분류 ─────────────

  async saveChannel(ch: Partial<Channel> & { name: string }, baseRev?: number) {
    return this.run('거래처 저장', async (tx) => {
      if (!ch.name.trim()) throw new ValidationError('거래처 이름을 입력해 주세요.');
      if (ch.id && (await tx.get<Channel>('channel', ch.id))) {
        return tx.update<Channel>('channel', ch.id, baseRev ?? null, (c) => {
          Object.assign(c, { ...ch, name: ch.name.trim() });
        });
      }
      const count = await tx.db.channels.count();
      return tx.insert<Channel>('channel', {
        id: ch.id ?? ulid(),
        name: ch.name.trim(),
        feeRate: ch.feeRate ?? 0,
        feeFixed: ch.feeFixed ?? 0,
        defaultShipping: ch.defaultShipping ?? 0,
        order: count,
        rev: 1,
        updatedAt: tx.now,
      });
    });
  }

  async deleteChannel(id: string) {
    return this.run('거래처 삭제', (tx) => tx.purge('channel', id));
  }

  async saveCategory(c: Partial<Category> & { name: string }, baseRev?: number) {
    return this.run('분류 저장', async (tx) => {
      if (!c.name.trim()) throw new ValidationError('분류 이름을 입력해 주세요.');
      if (c.staleDays !== undefined && (!Number.isInteger(c.staleDays) || c.staleDays < 1)) {
        throw new ValidationError('장기재고 기준은 1일 이상이어야 해요.');
      }
      if (c.id && (await tx.get<Category>('category', c.id))) {
        return tx.update<Category>('category', c.id, baseRev ?? null, (x) => {
          Object.assign(x, { ...c, name: c.name.trim() });
        });
      }
      const count = await tx.db.categories.count();
      return tx.insert<Category>('category', {
        id: c.id ?? ulid(),
        name: c.name.trim(),
        staleDays: c.staleDays ?? 30,
        icon: c.icon ?? 'other',
        order: count,
        rev: 1,
        updatedAt: tx.now,
      });
    });
  }

  // ───────────── 메타 ─────────────

  async setMeta(key: string, value: unknown) {
    return this.run('설정 저장', (tx) => tx.metaSet(key, value));
  }

  async getMeta<T>(key: string): Promise<T | undefined> {
    return (await this.db.meta.get(key))?.value as T | undefined;
  }

  // ───────────── 되돌리기 ─────────────

  /** 한 묶음의 변경을 되돌린다. 이후 다른 변경이 있으면 거부(덮어쓰지 않음). */
  async undo(batchId: string) {
    return this.run('되돌리기', async (tx) => {
      const ops = (await tx.db.ops.where('batchId').equals(batchId).toArray()).sort((a, b) => b.hlc.localeCompare(a.hlc));
      if (!ops.length) throw new NotFoundError('되돌릴 기록이 없어요.');
      const seen = new Set<string>();
      for (const op of ops) {
        if (op.entity === 'photo' || op.entity === 'meta' || op.entity === 'capture') {
          if (op.entity === 'capture' && op.kind === 'create') await tx.purge('capture', op.entityId);
          continue;
        }
        const key = `${op.entity}:${op.entityId}`;
        const table = tx.table<Record<string, unknown>>(op.entity);
        const cur = await table.get(op.entityId);
        const afterRev = (op.after as { rev?: number } | null)?.rev;
        if (!seen.has(key) && afterRev !== undefined && cur && (cur.rev as number) !== afterRev) {
          throw new ConflictError('이후에 바뀐 기록이 있어 되돌릴 수 없어요.');
        }
        seen.add(key);
        if (op.before === null) {
          await tx.purge(op.entity, op.entityId);
        } else {
          const restored = { ...(op.before as Record<string, unknown>), rev: ((cur?.rev as number) ?? 0) + 1, updatedAt: tx.now };
          await tx.put(op.entity, restored as never);
        }
      }
    });
  }

  async opsFor(entityId: string): Promise<OpRecord[]> {
    return (await this.db.ops.where('entityId').equals(entityId).toArray()).sort((a, b) => b.hlc.localeCompare(a.hlc));
  }

  /** 진단: 전체 계산(테스트·검증용) */
  async computeNow(today = todayISO()) {
    const [items, lots, expenses, categories] = await Promise.all([
      this.db.items.toArray(),
      this.db.lots.toArray(),
      this.db.expenses.toArray(),
      this.db.categories.toArray(),
    ]);
    return computeLedger({ items, lots, expenses, categories, today });
  }
}

function cleanPrices(p: Item['prices'] | undefined): Item['prices'] {
  const out: Item['prices'] = {};
  for (const k of ['ask', 'expected', 'floor'] as const) {
    const v = p?.[k];
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) out[k] = Math.round(v);
  }
  return out;
}

export function validateWeights(method: AllocMethod, weights: Record<string, number>, totalPrice: number) {
  const vals = Object.values(weights);
  if (vals.some((w) => !Number.isFinite(w) || w < 0)) throw new ValidationError('배분 값이 올바르지 않아요.');
  if (method === 'manual') {
    const s = vals.reduce((a, b) => a + b, 0);
    if (s !== Math.round(totalPrice)) {
      throw new ValidationError(`직접 입력한 금액 합(${s.toLocaleString('ko-KR')}원)이 묶음 총액과 달라요.`);
    }
  }
  if (method === 'ratio') {
    const s = vals.reduce((a, b) => a + b, 0);
    if (s !== 10000) throw new ValidationError(`비율 합이 100%가 되어야 해요(지금 ${(s / 100).toFixed(1)}%).`);
  }
}

export type { Sale };
