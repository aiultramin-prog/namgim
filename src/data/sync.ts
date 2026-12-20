/**
 * 기기 간 동기화 엔진.
 *
 * 원격(내 GitHub 비공개 저장소)
 *   ledger.json  — 모든 기록을 담은 한 파일. 레코드마다 { v: 수정 시각(HLC), d: 내용 | null(지워짐) }
 *   photos/      — 대표 사진 파일(한 번 올리면 바뀌지 않음)
 *
 * 규칙
 *   1. 레코드 단위로 더 늦게 고친 쪽이 이긴다(HLC — 기기 시계가 틀려도 순서가 꼬이지 않음).
 *   2. 원격 쓰기는 sha 비교. 그 사이 다른 기기가 먼저 올렸으면 다시 받아 합친 뒤 재시도한다.
 *   3. 원격 파일을 읽지 못하거나 형식이 다르면 아무것도 덮어쓰지 않는다.
 *   4. 이 기기에서 바뀐 기록(dirty)만 올린다. 받은 기록은 작업 로그 없이 반영해 되올리지 않는다.
 *   5. 재고번호 순번은 큰 값으로 맞추고, 오프라인에서 같은 번호가 겹치면 나중 것에 새 번호를 준다.
 */
import { z } from 'zod';
import type { Repo } from './repo';
import { SYNC_TABLES, SYNC_TABLE_NAMES, type DirtyRecord, type LedgerDB, type SyncTable } from './db';
import { withWriteLock, type SyncFlag } from './tx';
import { createSnapshot } from './backup';
import type { Category, Channel, Item, Lot, PhotoRecord } from '../domain/types';

export const SYNC_FORMAT = 'namgim-sync';
export const SYNC_VERSION = 1;

export interface SyncEntry {
  v: string;
  d: Record<string, unknown> | null;
}
export type SyncTables = Record<SyncTable, Record<string, SyncEntry>>;
export interface SyncDoc {
  format: typeof SYNC_FORMAT;
  version: number;
  savedAt: string;
  by: string;
  seq: { item: number; lot: number };
  tables: SyncTables;
}
export interface RemoteSnapshot {
  doc: SyncDoc;
  sha: string;
}

/** 원격 저장소 추상화(GitHub 구현 + 테스트용 메모리 구현) */
export interface RemoteStore {
  read(): Promise<RemoteSnapshot | null>;
  /** sha가 다르면 RemoteConflictError. 성공하면 새 sha */
  write(doc: SyncDoc, sha: string | null, message: string): Promise<string>;
  putPhoto(id: string, kind: PhotoKind, blob: Blob): Promise<void>;
  getPhoto(id: string, kind: PhotoKind): Promise<Blob | null>;
}
export type PhotoKind = 'full' | 'thumb';

export class RemoteConflictError extends Error {
  constructor() {
    super('다른 기기가 먼저 저장했어요.');
    this.name = 'RemoteConflictError';
  }
}
export class SyncAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SyncAuthError';
  }
}
export class SyncOfflineError extends Error {
  constructor() {
    super('인터넷에 연결되지 않았어요. 연결되면 자동으로 맞춰요.');
    this.name = 'SyncOfflineError';
  }
}
export class SyncRemoteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SyncRemoteError';
  }
}
export interface LedgerCounts {
  items: number;
  lots: number;
  expenses: number;
}
/** 이 기기와 GitHub 양쪽에 서로 다른 기록이 있을 때(처음 연결) — 사용자가 고른다 */
export class SyncNeedsChoice extends Error {
  constructor(public local: LedgerCounts, public remote: LedgerCounts) {
    super('이 기기와 GitHub 장부에 각각 기록이 있어요. 어떻게 합칠지 골라 주세요.');
    this.name = 'SyncNeedsChoice';
  }
}

export interface SyncState {
  /** 처음 맞추기를 끝냈는지 */
  joined: boolean;
  /** 마지막으로 맞춘 원격 버전(레코드별 v) */
  vmap: Partial<Record<SyncTable, Record<string, string>>>;
  sha: string | null;
  at: string | null;
  remoteBy?: string;
}

export interface SyncResult {
  mode: 'normal' | 'push' | 'adopt' | 'merge';
  pulled: number;
  pushed: number;
  uploaded: number;
  renumbered: string[];
  wrote: boolean;
}

export type InitialChoice = 'merge' | 'adopt';

// ───────────── 문서 형식 ─────────────

export function emptyTables(): SyncTables {
  return Object.fromEntries(SYNC_TABLE_NAMES.map((t) => [t, {}])) as SyncTables;
}

export function emptyDoc(by: string): SyncDoc {
  return { format: SYNC_FORMAT, version: SYNC_VERSION, savedAt: new Date().toISOString(), by, seq: { item: 0, lot: 0 }, tables: emptyTables() };
}

const EntrySchema = z.object({ v: z.string().min(1), d: z.record(z.string(), z.unknown()).nullable() });
const DocSchema = z.object({
  format: z.literal(SYNC_FORMAT),
  version: z.number().int().positive(),
  savedAt: z.string(),
  by: z.string(),
  seq: z.object({ item: z.number().int().nonnegative(), lot: z.number().int().nonnegative() }),
  tables: z.record(z.string(), z.record(z.string(), EntrySchema)),
});

/** 원격 파일 해석. 형식이 다르면 예외(덮어쓰지 않기 위해) */
export function parseDoc(text: string): SyncDoc {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SyncRemoteError('GitHub의 장부 파일을 읽을 수 없어요(JSON 아님). 아무것도 덮어쓰지 않았어요.');
  }
  const r = DocSchema.safeParse(raw);
  if (!r.success) throw new SyncRemoteError('GitHub의 장부 파일 형식이 맞지 않아요. 아무것도 덮어쓰지 않았어요.');
  if (r.data.version > SYNC_VERSION) throw new SyncRemoteError('더 새 버전의 남김이 저장한 장부예요. 앱을 새로고침해 업데이트해 주세요.');
  const tables = emptyTables();
  for (const t of SYNC_TABLE_NAMES) {
    const src = r.data.tables[t];
    if (src) tables[t] = src as Record<string, SyncEntry>;
  }
  return { ...(r.data as Omit<SyncDoc, 'tables'>), format: SYNC_FORMAT, tables };
}

/** 사람이 읽기 쉽고 git 차이가 작게: 레코드 한 줄씩, id 순 */
export function serializeDoc(doc: SyncDoc): string {
  const head = JSON.stringify({ format: doc.format, version: doc.version, savedAt: doc.savedAt, by: doc.by, seq: doc.seq });
  const parts: string[] = [];
  for (const t of SYNC_TABLE_NAMES) {
    const rows = Object.keys(doc.tables[t])
      .sort()
      .map((id) => `${JSON.stringify(id)}:${JSON.stringify(doc.tables[t][id])}`);
    parts.push(`${JSON.stringify(t)}:{${rows.length ? '\n' + rows.join(',\n') + '\n' : ''}}`);
  }
  return `${head.slice(0, -1)},"tables":{\n${parts.join(',\n')}\n}}\n`;
}

function liveCount(rows: Record<string, SyncEntry>): number {
  let n = 0;
  for (const e of Object.values(rows)) if (e.d) n++;
  return n;
}

export function docCounts(doc: SyncDoc | null): LedgerCounts {
  if (!doc) return { items: 0, lots: 0, expenses: 0 };
  return { items: liveCount(doc.tables.items), lots: liveCount(doc.tables.lots), expenses: liveCount(doc.tables.expenses) };
}

function hasData(c: LedgerCounts & { inbox?: number }) {
  return c.items + c.lots + c.expenses + (c.inbox ?? 0) > 0;
}

/** 사진은 내용(Blob)을 빼고 메타만 문서에 넣는다 */
function toWire(t: SyncTable, rec: Record<string, unknown>): Record<string, unknown> {
  if (t === 'photos') {
    const { blob: _b, thumb: _t, ...rest } = rec;
    return rest;
  }
  return rec;
}

/** 키 순서와 무관한 JSON(내용 비교용) */
function stable(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stable(o[k])}`)
    .join(',')}}`;
}

/** rev(기기마다 다를 수 있는 편집 번호)를 빼고 같은 내용인지 */
function sameContent(t: SyncTable, local: Record<string, unknown>, remote: Record<string, unknown>): boolean {
  const a = { ...toWire(t, local) };
  const b = { ...remote };
  delete a.rev;
  delete b.rev;
  return stable(a) === stable(b);
}

function pkOf(t: SyncTable, rec: Record<string, unknown>): string {
  return String(rec[SYNC_TABLES[t]]);
}

function splitKey(key: string): [SyncTable, string] | null {
  const i = key.indexOf(':');
  if (i < 0) return null;
  const t = key.slice(0, i) as SyncTable;
  return t in SYNC_TABLES ? [t, key.slice(i + 1)] : null;
}

// ───────────── 로컬 상태 ─────────────

export async function getSyncState(db: LedgerDB): Promise<SyncState> {
  const v = (await db.sync.get('state'))?.value as SyncState | undefined;
  return v ?? { joined: false, vmap: {}, sha: null, at: null };
}

export async function pendingCount(db: LedgerDB): Promise<number> {
  return db.dirty.count();
}

/** 연결을 끊을 때: 동기화 기록만 지운다(장부는 그대로) */
export async function resetSyncState(repo: Repo) {
  await withWriteLock(repo.lockName, () =>
    repo.db.transaction('rw', repo.db.sync, async () => {
      await repo.db.sync.delete('state');
      await repo.db.sync.delete('flags');
    }),
  );
}

// ───────────── 한 번 맞추기 ─────────────

interface MergePlan {
  mode: SyncResult['mode'];
  doc: SyncDoc;
  write: boolean;
  /** 이번에 처리한 dirty 표시(성공 후 그대로면 지운다) */
  resolved: Map<string, string>;
  flagId: string | null;
  pulled: number;
  pushed: number;
  renumbered: string[];
}

export interface SyncOptions {
  choice?: InitialChoice;
  maxAttempts?: number;
  deviceLabel?: string;
}

export async function syncOnce(repo: Repo, store: RemoteStore, opts: SyncOptions = {}): Promise<SyncResult> {
  const db = repo.db;
  const max = opts.maxAttempts ?? 4;
  let uploaded = 0;
  for (let attempt = 0; attempt < max; attempt++) {
    uploaded += await uploadPendingPhotos(db, store);
    const remote = await store.read();

    // 처음 연결에서 양쪽 모두 기록이 있으면: 사용자가 고르기 전에는 아무것도 바꾸지 않는다
    const state0 = await getSyncState(db);
    if (!state0.joined && remote && hasData(docCounts(remote.doc))) {
      const local = await localCounts(db);
      if (hasData(local)) {
        if (!opts.choice) throw new SyncNeedsChoice(local, docCounts(remote.doc));
        if (attempt === 0) await createSnapshot(repo, 'before-sync');
      }
    }

    const plan = await withWriteLock(repo.lockName, () =>
      db.transaction('rw', [...SYNC_TABLE_NAMES.map((t) => db.table(t)), db.dirty, db.sync, db.meta], () =>
        mergeIntoLocal(repo, remote, opts.choice),
      ),
    );

    let sha = remote?.sha ?? null;
    if (plan.write) {
      try {
        const n = plan.pushed;
        sha = await store.write(plan.doc, remote?.sha ?? null, `${opts.deviceLabel ?? '기기'}: ${n ? `${n}건 저장` : '맞춤'}`);
      } catch (e) {
        if (e instanceof RemoteConflictError) continue; // 다시 받아 합친다
        throw e;
      }
    }

    await withWriteLock(repo.lockName, () =>
      db.transaction('rw', db.dirty, db.sync, async () => {
        for (const [key, hlc] of plan.resolved) {
          const row = await db.dirty.get(key);
          if (row && row.hlc === hlc) await db.dirty.delete(key);
        }
        if (plan.flagId) {
          const f = (await db.sync.get('flags'))?.value as { id: string } | undefined;
          if (f?.id === plan.flagId) await db.sync.delete('flags');
        }
        const st = await getSyncState(db);
        await db.sync.put({ key: 'state', value: { ...st, sha, at: new Date().toISOString(), remoteBy: plan.doc.by } satisfies SyncState });
      }),
    );
    return { mode: plan.mode, pulled: plan.pulled, pushed: plan.pushed, uploaded, renumbered: plan.renumbered, wrote: plan.write };
  }
  throw new SyncRemoteError('다른 기기와 저장이 계속 겹쳐요. 잠시 후 다시 맞출게요.');
}

async function localCounts(db: LedgerDB) {
  const [items, lots, expenses, inbox] = await Promise.all([db.items.count(), db.lots.count(), db.expenses.count(), db.inbox.count()]);
  return { items, lots, expenses, inbox };
}

/** 쓰기 잠금 + 한 트랜잭션 안에서 실행된다(IndexedDB 외의 비동기 작업 없음) */
async function mergeIntoLocal(repo: Repo, remote: RemoteSnapshot | null, choice: InitialChoice | undefined): Promise<MergePlan> {
  const db = repo.db;
  const clock = repo.clock;
  const state = await getSyncState(db);
  const rdoc = remote?.doc ?? null;
  const flags = (await db.sync.get('flags'))?.value as { mode: SyncFlag; id: string } | undefined;

  // 모드 결정
  let mode: MergePlan['mode'] = 'normal';
  let allLocal = false;
  let replaceRemote = false;
  let flagId: string | null = flags?.id ?? null;
  if (!state.joined) {
    const local = await localCounts(db);
    const remoteHas = rdoc ? hasData(docCounts(rdoc)) : false;
    if (!rdoc) mode = 'push';
    else if (!remoteHas && !hasData(local)) mode = 'adopt';
    else if (!remoteHas) mode = 'merge';
    else if (!hasData(local)) mode = 'adopt';
    else if (choice === 'adopt') mode = 'adopt';
    else if (choice === 'merge') mode = 'merge';
    else throw new SyncNeedsChoice(local, docCounts(rdoc));
    if (mode === 'push' || mode === 'merge') {
      // 성공할 때까지 매 시도에서 이 기기 기록을 모두 올린다
      flagId = `initial-${clock.deviceId}`;
      await db.sync.put({ key: 'flags', value: { mode: 'pushAll', id: flagId } });
      allLocal = true;
    }
  } else if (flags) {
    allLocal = true;
    replaceRemote = flags.mode === 'replace';
  }

  // 원격 시각을 관찰해 이후 로컬 기록이 더 늦게 찍히게
  let maxV = '';
  if (rdoc) for (const t of SYNC_TABLE_NAMES) for (const e of Object.values(rdoc.tables[t])) if (e.v > maxV) maxV = e.v;
  if (maxV) clock.observe(maxV);

  const doc: SyncDoc = rdoc
    ? { ...rdoc, tables: Object.fromEntries(SYNC_TABLE_NAMES.map((t) => [t, { ...rdoc.tables[t] }])) as SyncTables }
    : emptyDoc(clock.deviceId);
  let write = !rdoc;
  let pushed = 0;
  let pulled = 0;
  const renumbered: string[] = [];
  const resolved = new Map<string, string>();

  // 받아들이기: 이 기기의 기본 분류·거래처를 버리고 GitHub 장부를 그대로 쓴다
  if (mode === 'adopt') {
    for (const t of SYNC_TABLE_NAMES) await db.table(t).clear();
    await db.dirty.clear();
    state.vmap = {};
  }

  // 합치기: 이름이 같은 기본 분류·거래처는 GitHub 쪽 id로 맞춘다(중복 방지)
  if (mode === 'merge' && rdoc) await dedupeDefaults(db, rdoc);

  // 이 기기에서 바뀐 기록
  const dirtyRows: DirtyRecord[] = await db.dirty.toArray();
  const D = new Map<string, string>();
  for (const r of dirtyRows) {
    D.set(r.key, r.hlc);
    resolved.set(r.key, r.hlc);
  }
  if (allLocal) {
    // 백업 복원·처음 연결: 원격과 내용이 다른 기록만 이 기기 것으로 올린다(같은 기록은 다른 기기의 최신 수정을 지킨다)
    for (const t of SYNC_TABLE_NAMES) {
      const rows = (await db.table(t).toArray()) as Record<string, unknown>[];
      const seen = new Set<string>();
      for (const r of rows) {
        const id = pkOf(t, r);
        seen.add(id);
        const re = rdoc?.tables[t][id];
        if (re?.d && sameContent(t, r, re.d)) continue;
        D.set(`${t}:${id}`, clock.tick());
      }
      if (replaceRemote && rdoc) {
        for (const [id, e] of Object.entries(rdoc.tables[t])) if (e.d && !seen.has(id)) D.set(`${t}:${id}`, clock.tick());
      }
    }
  }

  // 올리기: 이 기기 쪽이 더 늦게 고친 기록
  for (const [key, lv] of D) {
    const k = splitKey(key);
    if (!k) continue;
    const [t, id] = k;
    const rv = doc.tables[t][id]?.v;
    if (!rv || lv > rv) {
      const rec = (await db.table(t).get(id)) as Record<string, unknown> | undefined;
      if (!rec && !doc.tables[t][id]) continue; // 만들고 바로 지운 기록: 원격에 알릴 필요 없음
      doc.tables[t][id] = { v: lv, d: rec ? toWire(t, rec) : null };
      write = true;
      pushed++;
    }
  }

  // 받기: 원격 쪽이 더 늦게 고친 기록을 이 기기에 반영
  if (rdoc) {
    for (const t of SYNC_TABLE_NAMES) {
      const known = state.vmap[t] ?? {};
      for (const [id, e] of Object.entries(rdoc.tables[t])) {
        const lv = D.get(`${t}:${id}`);
        if (lv && lv >= e.v) continue;
        if (known[id] === e.v) continue;
        await applyLocal(db, t, id, e.d);
        pulled++;
      }
    }
  }

  // 재고번호 순번: 큰 값
  const lseq = {
    item: Number((await db.meta.get('seq:item'))?.value ?? 0),
    lot: Number((await db.meta.get('seq:lot'))?.value ?? 0),
  };
  const seq = { item: Math.max(lseq.item, doc.seq.item), lot: Math.max(lseq.lot, doc.seq.lot) };

  // 오프라인에서 같은 번호가 겹치면 나중에 만든 쪽에 새 번호
  for (const kind of ['item', 'lot'] as const) {
    const t: SyncTable = kind === 'item' ? 'items' : 'lots';
    const rows = (await db.table(t).toArray()) as Array<Item | Lot>;
    const byCode = new Map<string, Array<Item | Lot>>();
    for (const r of rows) {
      const list = byCode.get(r.code) ?? [];
      list.push(r);
      byCode.set(r.code, list);
    }
    for (const [code, list] of byCode) {
      if (list.length < 2) continue;
      list.sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? '') || a.id.localeCompare(b.id));
      for (const r of list.slice(1)) {
        seq[kind]++;
        const next = kind === 'item' ? `N-${String(seq[kind]).padStart(4, '0')}` : `L-${String(seq[kind]).padStart(3, '0')}`;
        const upd = { ...r, code: next, rev: (r.rev ?? 0) + 1, updatedAt: new Date().toISOString() };
        await db.table(t).put(upd);
        const v = clock.tick();
        doc.tables[t][r.id] = { v, d: upd as unknown as Record<string, unknown> };
        await db.dirty.put({ key: `${t}:${r.id}`, table: t, id: r.id, hlc: v });
        resolved.set(`${t}:${r.id}`, v);
        renumbered.push(`${code} → ${next}`);
        write = true;
        pushed++;
      }
    }
  }
  if (seq.item !== lseq.item) await db.meta.put({ key: 'seq:item', value: seq.item });
  if (seq.lot !== lseq.lot) await db.meta.put({ key: 'seq:lot', value: seq.lot });
  if (seq.item !== doc.seq.item || seq.lot !== doc.seq.lot) {
    doc.seq = seq;
    write = true;
  }

  if (write) {
    doc.savedAt = new Date().toISOString();
    doc.by = clock.deviceId;
  }

  // 이번에 맞춘 버전 기억(다음엔 바뀐 것만 반영)
  const vmap: SyncState['vmap'] = {};
  let newest = maxV;
  for (const t of SYNC_TABLE_NAMES) {
    const m: Record<string, string> = {};
    for (const [id, e] of Object.entries(doc.tables[t])) {
      m[id] = e.v;
      if (e.v > newest) newest = e.v;
    }
    vmap[t] = m;
  }
  await db.sync.put({ key: 'state', value: { ...state, joined: true, vmap } satisfies SyncState });
  if (newest) {
    const prev = (await db.sync.get('clock'))?.value as string | undefined;
    if (!prev || newest > prev) await db.sync.put({ key: 'clock', value: newest });
  }

  return { mode, doc, write, resolved, flagId: allLocal ? flagId : null, pulled, pushed, renumbered };
}

/** 원격 기록을 이 기기에 그대로 반영(작업 로그·dirty 없음) */
async function applyLocal(db: LedgerDB, t: SyncTable, id: string, d: Record<string, unknown> | null) {
  const table = db.table(t);
  const cur = (await table.get(id)) as Record<string, unknown> | undefined;
  if (!d) {
    if (cur) await table.delete(id);
    return;
  }
  const rec: Record<string, unknown> = { ...d };
  // 이 기기에서 열려 있던 편집 화면이 낡은 내용으로 덮어쓰지 않게 rev를 올린다
  if ('rev' in d || cur?.rev !== undefined) rec.rev = Math.max(Number(cur?.rev ?? 0), Number(d.rev ?? 0)) + (cur ? 1 : 0);
  if (t === 'photos') {
    if (cur?.blob) {
      rec.blob = cur.blob;
      rec.thumb = cur.thumb;
    } else {
      delete rec.blob;
      delete rec.thumb;
    }
  }
  await table.put(rec);
}

/** 처음 합칠 때: 같은 이름의 분류·거래처는 원격 것을 쓰고 이 기기 것은 정리 */
async function dedupeDefaults(db: LedgerDB, rdoc: SyncDoc) {
  const remoteCats = new Map<string, string>();
  for (const [id, e] of Object.entries(rdoc.tables.categories)) if (e.d) remoteCats.set(String(e.d.name), id);
  const remoteChannels = new Set<string>();
  for (const e of Object.values(rdoc.tables.channels)) if (e.d) remoteChannels.add(String(e.d.name));

  const cats = await db.categories.toArray();
  const remap = new Map<string, string>();
  for (const c of cats as Category[]) {
    const rid = remoteCats.get(c.name);
    if (rid && rid !== c.id) {
      remap.set(c.id, rid);
      await db.categories.delete(c.id);
      await db.dirty.delete(`categories:${c.id}`);
    }
  }
  if (remap.size) {
    const items = await db.items.toArray();
    for (const it of items) {
      const to = remap.get(it.categoryId);
      if (to) await db.items.put({ ...it, categoryId: to });
    }
  }
  for (const ch of (await db.channels.toArray()) as Channel[]) {
    if (remoteChannels.has(ch.name) && !rdoc.tables.channels[ch.id]) {
      await db.channels.delete(ch.id);
      await db.dirty.delete(`channels:${ch.id}`);
    }
  }
}

// ───────────── 사진 ─────────────

/** 아직 GitHub에 없는 사진(새로 찍었거나 동기화 전부터 있던 사진)을 문서보다 먼저 올린다 */
async function uploadPendingPhotos(db: LedgerDB, store: RemoteStore): Promise<number> {
  const known = (await getSyncState(db)).vmap.photos ?? {};
  const dirty = new Set((await db.dirty.where('key').startsWith('photos:').primaryKeys()).map((k) => String(k).slice(7)));
  const ids = ((await db.photos.toCollection().primaryKeys()) as string[]).filter((id) => dirty.has(id) || !known[id]);
  let n = 0;
  for (const id of ids) {
    const p = await db.photos.get(id);
    if (!p?.blob || !p.thumb) continue;
    await store.putPhoto(p.id, 'full', p.blob);
    await store.putPhoto(p.id, 'thumb', p.thumb);
    n++;
  }
  return n;
}

/** 다른 기기에서 올린 사진 받기(동기화 뒤 백그라운드). 받은 개수 */
export async function downloadMissingPhotos(repo: Repo, store: RemoteStore, limit = 24): Promise<number> {
  const db = repo.db;
  const missing = (await db.photos.toArray()).filter((p) => !p.blob).slice(0, limit);
  let n = 0;
  for (const p of missing) {
    const [full, thumb] = await Promise.all([store.getPhoto(p.id, 'full'), store.getPhoto(p.id, 'thumb')]);
    if (!full || !thumb) continue;
    await withWriteLock(repo.lockName, () =>
      db.transaction('rw', db.photos, async () => {
        const cur = await db.photos.get(p.id);
        if (cur && !cur.blob) await db.photos.put({ ...cur, blob: full, thumb } as PhotoRecord);
      }),
    );
    n++;
    globalThis.dispatchEvent?.(new CustomEvent('namgim:photo', { detail: p.id }));
  }
  return n;
}

// ───────────── 테스트·진단용 메모리 저장소 ─────────────

export class MemoryStore implements RemoteStore {
  text: string | null = null;
  sha: string | null = null;
  photos = new Map<string, Blob>();
  writes = 0;
  /** 다음 write 직전에 실행(다른 기기가 끼어드는 상황 재현) */
  beforeWrite: (() => Promise<void> | void) | null = null;
  private n = 0;

  async read(): Promise<RemoteSnapshot | null> {
    if (this.text === null || this.sha === null) return null;
    return { doc: parseDoc(this.text), sha: this.sha };
  }

  async write(doc: SyncDoc, sha: string | null): Promise<string> {
    const hook = this.beforeWrite;
    this.beforeWrite = null;
    if (hook) await hook();
    if (sha !== this.sha) throw new RemoteConflictError();
    this.text = serializeDoc(doc);
    this.sha = `sha-${++this.n}`;
    this.writes++;
    return this.sha;
  }

  async putPhoto(id: string, kind: PhotoKind, blob: Blob) {
    this.photos.set(`${id}:${kind}`, blob);
  }

  async getPhoto(id: string, kind: PhotoKind) {
    return this.photos.get(`${id}:${kind}`) ?? null;
  }
}
