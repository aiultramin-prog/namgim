/**
 * IndexedDB 스키마(Dexie). 장부마다 독립된 데이터베이스를 쓴다.
 *   - 내 장부:   namgim-ledger
 *   - 샘플 장부: namgim-sample
 * 두 장부는 어떤 테이블도 공유하지 않는다. 기존 v1 앱의 localStorage·캐시에는 접근하지 않는다.
 */
import Dexie, { type Table } from 'dexie';
import type {
  CaptureRecord,
  Category,
  Channel,
  EntityKind,
  Expense,
  InboxDraft,
  Item,
  LegacyTombstone,
  Lot,
  MetaRecord,
  OpRecord,
  PhotoRecord,
  SnapshotRecord,
} from '../domain/types';

export type LedgerKind = 'main' | 'sample';

export const DB_NAMES: Record<LedgerKind, string> = {
  main: 'namgim-ledger',
  sample: 'namgim-sample',
};

export const SCHEMA_VERSION = 1;

/** 동기화할 변경 표시. 쓰기 트랜잭션이 기록하고, 동기화가 올린 뒤 지운다 */
export interface DirtyRecord {
  /** '<table>:<id>' */
  key: string;
  table: string;
  id: string;
  hlc: string;
}

/** 기기 전용 동기화 상태(백업·동기화 대상 아님) */
export interface SyncKV {
  key: string;
  value: unknown;
}

export class LedgerDB extends Dexie {
  items!: Table<Item, string>;
  lots!: Table<Lot, string>;
  expenses!: Table<Expense, string>;
  photos!: Table<PhotoRecord, string>;
  channels!: Table<Channel, string>;
  categories!: Table<Category, string>;
  inbox!: Table<InboxDraft, string>;
  captures!: Table<CaptureRecord, string>;
  ops!: Table<OpRecord, string>;
  snapshots!: Table<SnapshotRecord, string>;
  meta!: Table<MetaRecord, string>;
  legacyTombstones!: Table<LegacyTombstone, string>;
  dirty!: Table<DirtyRecord, string>;
  sync!: Table<SyncKV, string>;

  constructor(name: string) {
    super(name);
    this.version(SCHEMA_VERSION).stores({
      items: 'id, code, legacyId, status, lotId, categoryId, updatedAt',
      lots: 'id, code',
      expenses: 'id, legacyId, date',
      photos: 'id, itemId',
      channels: 'id, order',
      categories: 'id, order',
      inbox: 'id, state, fp, rid, createdAt',
      captures: 'key, committedAt',
      ops: 'id, batchId, entityId, hlc, at',
      snapshots: 'id, at, reason',
      meta: 'key',
      legacyTombstones: 'legacyId',
    });
    // v2: 기기 간 동기화(변경 표시·동기화 상태). 기존 테이블은 그대로 둔다.
    this.version(2).stores({
      dirty: 'key',
      sync: 'key',
    });
  }
}

export const TABLE_OF: Record<EntityKind, keyof LedgerDB & string> = {
  item: 'items',
  lot: 'lots',
  expense: 'expenses',
  channel: 'channels',
  category: 'categories',
  inbox: 'inbox',
  photo: 'photos',
  capture: 'captures',
  meta: 'meta',
  tombstone: 'legacyTombstones',
};

export const ENTITY_OF: Record<string, EntityKind> = Object.fromEntries(
  Object.entries(TABLE_OF).map(([entity, table]) => [table, entity as EntityKind]),
);

/** 데이터 테이블(스냅샷·백업 대상). photos·ops·snapshots는 따로 다룬다 */
export const DATA_TABLES = [
  'items',
  'lots',
  'expenses',
  'channels',
  'categories',
  'inbox',
  'captures',
  'legacyTombstones',
  'meta',
] as const;
export type DataTable = (typeof DATA_TABLES)[number];

/** 기기 간에 맞추는 테이블과 기본 키. meta는 재고번호 순번만 따로 맞춘다 */
export const SYNC_TABLES = {
  items: 'id',
  lots: 'id',
  expenses: 'id',
  channels: 'id',
  categories: 'id',
  inbox: 'id',
  captures: 'key',
  legacyTombstones: 'legacyId',
  photos: 'id',
} as const;
export type SyncTable = keyof typeof SYNC_TABLES;
export const SYNC_TABLE_NAMES = Object.keys(SYNC_TABLES) as SyncTable[];
