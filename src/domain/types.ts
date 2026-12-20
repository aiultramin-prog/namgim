/**
 * 남김 데이터 모델.
 * - 금액은 모두 원 단위 정수(Won).
 * - 판매 상태(status)와 용도(usage)는 서로 독립된 축이다.
 * - 모든 레코드는 rev(낙관적 동시성), createdAt/updatedAt, deletedAt(휴지통)을 가진다.
 * - 앱이 모르는 필드는 지우지 않는다(스키마는 loose). 인덱스 시그니처로 표현한다.
 */
export type Won = number;
export type ISODate = string; // YYYY-MM-DD
export type ISOTime = string; // ISO 8601

export type ItemStatus = 'stock' | 'listed' | 'reserved' | 'sold';
export type Usage = 'resale' | 'personal';
export type CostKind =
  | 'shipping'
  | 'fee'
  | 'repair'
  | 'inspection'
  | 'parts'
  | 'return'
  | 'v1'
  | 'other';
export type LotRole = 'main' | 'part' | 'gift';
export type AllocMethod = 'main' | 'ratio' | 'expected' | 'equal' | 'manual';

export interface Cost {
  id: string;
  kind: CostKind;
  amount: Won;
  date?: ISODate;
  memo?: string;
  /** 반품 시 사용자가 '돌려받았다'고 표시한 판매 비용 */
  refunded?: boolean;
}

export interface Adjustment {
  id: string;
  date: ISODate;
  /** 판매 후 돌려준 금액(부분 환불, 사후 네고). 실수령에서 뺀다. */
  amount: Won;
  memo?: string;
}

export interface Sale {
  date: ISODate;
  price: Won;
  channel?: string;
  costs: Cost[];
  adjustments: Adjustment[];
}

export interface EndedSale extends Sale {
  endedAt: ISOTime;
  /** cancelled: 판매 자체가 없던 일. returned: 실제 판매 후 반품 */
  endKind: 'cancelled' | 'returned';
  returnDate?: ISODate;
  /** 반품 시 환불되지 않아 물건 비용으로 남긴 판매 비용 id */
  keptCostIds?: string[];
  reason?: string;
}

export interface Item {
  id: string;
  code: string;
  legacyId?: string;
  name: string;
  spec?: string;
  color?: string;
  storage?: string;
  categoryId: string;
  condition?: string;
  serial?: string;
  usage: Usage;
  personalSince?: ISODate;
  status: ItemStatus;
  buy: { date: ISODate; price: Won; source?: string };
  /** 매입 쪽 비용(배송비, 수리비, 검수비, 반품 미환불 비용 등) */
  costs: Cost[];
  lotId?: string;
  lotRole?: LotRole;
  prices: { ask?: Won; expected?: Won; floor?: Won };
  /** 예상 판매 비용(수수료·택배비 등). 없으면 0 */
  expectedSellCost?: Won;
  sale?: Sale;
  saleHistory: EndedSale[];
  photoId?: string;
  memo?: string;
  url?: string;
  capture?: { rid?: string; fp?: string; source?: string };
  createdAt: ISOTime;
  updatedAt: ISOTime;
  deletedAt?: ISOTime;
  rev: number;
  [extra: string]: unknown;
}

export interface Lot {
  id: string;
  code: string;
  name: string;
  buyDate: ISODate;
  source?: string;
  /** 묶음 총 매입가 */
  totalPrice: Won;
  /** 묶음 공통 비용(배송비 등). 구성원에게 같은 비율로 배분한다 */
  sharedCosts: Cost[];
  allocation: { method: AllocMethod; weights: Record<string, number> };
  memo?: string;
  createdAt: ISOTime;
  updatedAt: ISOTime;
  deletedAt?: ISOTime;
  rev: number;
  [extra: string]: unknown;
}

export interface Expense {
  id: string;
  legacyId?: string;
  date: ISODate;
  name: string;
  amount: Won;
  categoryId?: string;
  memo?: string;
  createdAt: ISOTime;
  updatedAt: ISOTime;
  deletedAt?: ISOTime;
  rev: number;
  [extra: string]: unknown;
}

export interface Channel {
  id: string;
  name: string;
  /** 수수료율(%) */
  feeRate: number;
  feeFixed: Won;
  defaultShipping: Won;
  order: number;
  rev: number;
  updatedAt: ISOTime;
  [extra: string]: unknown;
}

export interface Category {
  id: string;
  name: string;
  order: number;
  staleDays: number;
  icon: string;
  rev: number;
  updatedAt: ISOTime;
  [extra: string]: unknown;
}

export type DraftMode = 'add' | 'sell' | 'expense';

export interface DraftCost {
  kind: CostKind;
  amount: Won;
}

export interface DraftAdd {
  mode: 'add';
  name: string;
  spec?: string;
  categoryId?: string;
  catRaw?: string;
  buyDate?: ISODate;
  buyPrice?: Won;
  buyFrom?: string;
  costs: DraftCost[];
  usage: Usage;
  memo?: string;
  gifts: string[];
  prices: { ask?: Won; expected?: Won; floor?: Won };
  color?: string;
  storage?: string;
  condition?: string;
  url?: string;
  lot?: string;
  lotPrice?: Won;
  /** v1 링크의 status=sold: 매입과 동시에 판매 완료 */
  soldNow?: { sellDate?: ISODate; sellPrice?: Won; sellTo?: string; costs: DraftCost[] };
}

export interface DraftSell {
  mode: 'sell';
  name: string;
  spec?: string;
  target?: string;
  sellDate?: ISODate;
  sellPrice?: Won;
  sellTo?: string;
  costs: DraftCost[];
  memo?: string;
}

export interface DraftExpense {
  mode: 'expense';
  name: string;
  date?: ISODate;
  amount?: Won;
  memo?: string;
}

export type DraftData = DraftAdd | DraftSell | DraftExpense;

export interface InboxDraft {
  id: string;
  source: 'link' | 'paste' | 'json' | 'text' | 'demo';
  raw: string;
  data: DraftData;
  rid?: string;
  fp: string;
  /** 같은 묶음(lot)으로 등록할 초안끼리 공유하는 그룹 키 */
  group?: string;
  /** 판매 초안에서 사용자가 고른 물건 */
  targetItemId?: string;
  state: 'pending' | 'committed' | 'dismissed';
  committedIds?: string[];
  committedAt?: ISOTime;
  createdAt: ISOTime;
  updatedAt: ISOTime;
  rev: number;
}

export interface CaptureRecord {
  /** 'rid:<rid>' 또는 'fp:<fingerprint>' */
  key: string;
  committedAt: ISOTime;
  entityIds: string[];
  label?: string;
}

export interface PhotoRecord {
  id: string;
  itemId: string;
  blob: Blob;
  thumb: Blob;
  bytes: number;
  width: number;
  height: number;
  createdAt: ISOTime;
}

export type EntityKind =
  | 'item'
  | 'lot'
  | 'expense'
  | 'channel'
  | 'category'
  | 'inbox'
  | 'photo'
  | 'capture'
  | 'meta'
  | 'tombstone';

export interface OpRecord {
  id: string;
  batchId: string;
  label: string;
  deviceId: string;
  hlc: string;
  at: ISOTime;
  entity: EntityKind;
  entityId: string;
  kind: 'create' | 'update' | 'delete' | 'restore' | 'purge';
  changed: string[];
  before: unknown | null;
  after: unknown | null;
}

export interface LegacyTombstone {
  legacyId: string;
  kind: string;
  at: string;
  importedAt: ISOTime;
}

export interface SnapshotRecord {
  id: string;
  at: ISOTime;
  reason: 'auto' | 'before-import' | 'before-restore' | 'before-migration' | 'manual' | 'before-reset' | 'before-sync';
  counts: Record<string, number>;
  json: string;
}

export interface MetaRecord {
  key: string;
  value: unknown;
}

export const STATUS_LABEL: Record<ItemStatus, string> = {
  stock: '보유',
  listed: '판매중',
  reserved: '예약중',
  sold: '판매완료',
};

export const COST_LABEL: Record<CostKind, string> = {
  shipping: '배송비',
  fee: '수수료',
  repair: '수리비',
  inspection: '검수비',
  parts: '부품·소모품',
  return: '반품 미환불',
  v1: '부대비용',
  other: '기타',
};

export const ALLOC_LABEL: Record<AllocMethod, string> = {
  main: '본체 전액',
  ratio: '비율 직접',
  expected: '예상가 비율',
  equal: '균등',
  manual: '금액 직접',
};
