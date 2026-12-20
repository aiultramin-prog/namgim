/**
 * 쓰기 경로: 명령 → (탭 간 쓰기 잠금) → 한 트랜잭션 [레코드 변경 + 작업 로그] → 커밋 확인 → 성공 반환.
 * - 트랜잭션 안에서는 IndexedDB 외의 비동기 작업을 기다리지 않는다(자동 커밋 방지).
 * - 수정은 rev(낙관적 동시성)를 확인한다. 다른 탭이 먼저 고쳤으면 ConflictError.
 */
import type { DirtyRecord, LedgerDB } from './db';
import { SYNC_TABLES, TABLE_OF } from './db';

/** 다음 동기화 방식. replace: 원격도 이 기기 내용으로 교체(교체 복원) / pushAll: 이 기기 기록 중 원격과 다른 것을 모두 올림(처음 연결) */
export type SyncFlag = 'replace' | 'pushAll';
import type { EntityKind, ISOTime, OpRecord } from '../domain/types';
import { HybridClock, ulid } from '../domain/ids';

export class ConflictError extends Error {
  constructor(message = '다른 탭이나 기기에서 먼저 바뀐 기록이에요. 최신 내용으로 다시 열어 주세요.') {
    super(message);
    this.name = 'ConflictError';
  }
}
export class NotFoundError extends Error {
  constructor(message = '기록을 찾을 수 없어요.') {
    super(message);
    this.name = 'NotFoundError';
  }
}
export class ValidationError extends Error {
  constructor(message: string, public details: string[] = []) {
    super(message);
    this.name = 'ValidationError';
  }
}
export class LockedError extends Error {
  constructor(message = '첫 판매 이후 원가 배분이 잠겨 있어요.') {
    super(message);
    this.name = 'LockedError';
  }
}
export class InjectedFailure extends Error {
  constructor() {
    super('테스트용 저장 실패(오류 주입)');
    this.name = 'InjectedFailure';
  }
}

/** 탭 간 쓰기 직렬화. Web Locks가 없으면 탭 내부 큐로 대체 */
const localQueues = new Map<string, Promise<unknown>>();
export async function withWriteLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks;
  if (locks?.request) {
    return locks.request(name, { mode: 'exclusive' }, () => fn()) as Promise<T>;
  }
  const prev = localQueues.get(name) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  localQueues.set(name, prev.then(() => gate));
  await prev.catch(() => undefined);
  try {
    return await fn();
  } finally {
    release();
  }
}

type Rec = { id?: string; key?: string; legacyId?: string; rev?: number; updatedAt?: string; deletedAt?: string };

function pk(entity: EntityKind, rec: Rec): string {
  if (entity === 'capture' || entity === 'meta') return rec.key!;
  if (entity === 'tombstone') return rec.legacyId!;
  return rec.id!;
}

function strip(entity: EntityKind, rec: unknown): unknown {
  if (rec && entity === 'photo') {
    const { blob: _b, thumb: _t, ...rest } = rec as Record<string, unknown>;
    return rest;
  }
  return rec;
}

function changedKeys(a: Record<string, unknown> | null, b: Record<string, unknown> | null): string[] {
  const keys = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})]);
  const out: string[] = [];
  for (const k of keys) {
    if (k === 'rev' || k === 'updatedAt') continue;
    if (JSON.stringify(a?.[k]) !== JSON.stringify(b?.[k])) out.push(k);
  }
  return out;
}

export class Tx {
  readonly ops: OpRecord[] = [];
  constructor(
    public readonly db: LedgerDB,
    public readonly batchId: string,
    public readonly label: string,
    private readonly clock: HybridClock,
    public readonly now: ISOTime,
  ) {}

  table<T>(entity: EntityKind) {
    return (this.db as unknown as Record<string, import('dexie').Table<T, string>>)[TABLE_OF[entity]];
  }

  log(entity: EntityKind, id: string, kind: OpRecord['kind'], before: unknown, after: unknown) {
    const b = strip(entity, before) as Record<string, unknown> | null;
    const a = strip(entity, after) as Record<string, unknown> | null;
    this.ops.push({
      id: ulid(),
      batchId: this.batchId,
      label: this.label,
      deviceId: this.clock.deviceId,
      hlc: this.clock.tick(),
      at: this.now,
      entity,
      entityId: id,
      kind,
      changed: changedKeys(b, a),
      before: b ? structuredClone(b) : null,
      after: a ? structuredClone(a) : null,
    });
  }

  async get<T>(entity: EntityKind, id: string): Promise<T | undefined> {
    return this.table<T>(entity).get(id);
  }

  async insert<T extends Rec>(entity: EntityKind, rec: T): Promise<T> {
    const id = pk(entity, rec);
    const existing = await this.table<T>(entity).get(id);
    if (existing) throw new ValidationError('이미 같은 id의 기록이 있어요.');
    const next = { ...rec } as T;
    if ('rev' in next || entity !== 'capture') (next as Rec).rev = (next as Rec).rev ?? 1;
    await this.table<T>(entity).add(next);
    this.log(entity, id, 'create', null, next);
    return next;
  }

  /** baseRev가 null이면 rev 확인 없이(시스템 작업) 수정 */
  async update<T extends Rec>(
    entity: EntityKind,
    id: string,
    baseRev: number | null,
    mutate: (cur: T) => T | void,
    kind: OpRecord['kind'] = 'update',
  ): Promise<T> {
    const cur = await this.table<T>(entity).get(id);
    if (!cur) throw new NotFoundError();
    if (baseRev !== null && (cur.rev ?? 0) !== baseRev) throw new ConflictError();
    const draft = structuredClone(cur);
    const next = (mutate(draft) ?? draft) as T;
    (next as Rec).rev = (cur.rev ?? 0) + 1;
    (next as Rec).updatedAt = this.now;
    await this.table<T>(entity).put(next);
    this.log(entity, id, kind, cur, next);
    return next;
  }

  async softDelete<T extends Rec>(entity: EntityKind, id: string, baseRev: number | null): Promise<T> {
    return this.update<T>(entity, id, baseRev, (r) => {
      r.deletedAt = this.now;
    }, 'delete');
  }

  async restore<T extends Rec>(entity: EntityKind, id: string): Promise<T> {
    return this.update<T>(entity, id, null, (r) => {
      delete r.deletedAt;
    }, 'restore');
  }

  async put<T extends Rec>(entity: EntityKind, rec: T): Promise<T> {
    const id = pk(entity, rec);
    const cur = await this.table<T>(entity).get(id);
    await this.table<T>(entity).put(rec);
    this.log(entity, id, cur ? 'update' : 'create', cur ?? null, rec);
    return rec;
  }

  async purge(entity: EntityKind, id: string) {
    const cur = await this.table<unknown>(entity).get(id);
    if (!cur) return;
    await this.table<unknown>(entity).delete(id);
    this.log(entity, id, 'purge', cur, null);
  }

  async metaGet<T>(key: string): Promise<T | undefined> {
    return ((await this.db.meta.get(key))?.value as T) ?? undefined;
  }

  async metaSet(key: string, value: unknown) {
    const cur = await this.db.meta.get(key);
    await this.db.meta.put({ key, value });
    this.log('meta', key, cur ? 'update' : 'create', cur ?? null, { key, value });
  }

  /** 재고번호(N-0001)·묶음번호(L-001) 발급. 같은 트랜잭션에서 증가 */
  async nextCode(kind: 'item' | 'lot'): Promise<string> {
    const key = `seq:${kind}`;
    const n = ((await this.metaGet<number>(key)) ?? 0) + 1;
    await this.db.meta.put({ key, value: n });
    return kind === 'item' ? `N-${String(n).padStart(4, '0')}` : `L-${String(n).padStart(3, '0')}`;
  }

  async flush() {
    if (!this.ops.length) return;
    await this.db.ops.bulkAdd(this.ops);
    // 동기화용 변경 표시(같은 트랜잭션 — 저장과 표시가 함께 커밋되거나 함께 취소된다)
    const dirty = new Map<string, DirtyRecord>();
    let flag: SyncFlag | null = null;
    for (const op of this.ops) {
      if (op.entity === 'meta') {
        // 교체 복원은 장부 전체가 바뀌므로 다음 동기화에서 원격도 이 기기 내용으로 맞춘다.
        // (병합 복원은 바뀐 기록마다 작업 로그를 남겨 평소처럼 올라간다)
        if (op.entityId === 'snapshot-restore') flag = 'replace';
        else if (op.entityId === 'restore' && (op.after as { mode?: string } | null)?.mode === 'replace') flag = 'replace';
        continue;
      }
      const table = TABLE_OF[op.entity];
      if (!(table in SYNC_TABLES)) continue;
      const key = `${table}:${op.entityId}`;
      dirty.set(key, { key, table, id: op.entityId, hlc: op.hlc });
    }
    if (dirty.size) await this.db.dirty.bulkPut([...dirty.values()]);
    if (flag) {
      const cur = (await this.db.sync.get('flags'))?.value as { mode: SyncFlag } | undefined;
      const mode = cur?.mode === 'replace' ? 'replace' : flag;
      await this.db.sync.put({ key: 'flags', value: { mode, id: this.batchId } });
    }
  }
}
