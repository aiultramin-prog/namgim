/**
 * v1(기존 앱) 백업 JSON 해석, v1 공식 계산, v2 레코드로 매핑.
 * v1 루트: { app, version: 2, items, expenses, deleted, settings }
 * v1 공식: 총원가 = buyPrice + buyExtra / 확정수익 = sellPrice − sellExtra − 총원가(판매완료만)
 *          체감가 = 보유 재고 원가 − 누적 확정수익 / 순수익 = 확정수익 − 기타 지출
 */
import { z } from 'zod';
import type { Expense, Item, ISOTime } from './types';
import { parseAmount } from './money';
import { isISODate, parseDate, todayISO } from './dates';
import { resolveCategory } from './defaults';

const num = z.union([z.number(), z.string()]).optional().nullable();

export const V1ItemSchema = z
  .object({
    id: z.union([z.string(), z.number()]).transform(String),
    category: z.string().optional().nullable(),
    status: z.string().optional().nullable(),
    name: z.string().optional().nullable(),
    spec: z.string().optional().nullable(),
    personal: z.union([z.boolean(), z.number(), z.string()]).optional().nullable(),
    buyDate: z.string().optional().nullable(),
    buyPrice: num,
    buyFrom: z.string().optional().nullable(),
    buyExtra: num,
    sellDate: z.string().optional().nullable(),
    sellPrice: num,
    sellTo: z.string().optional().nullable(),
    sellExtra: num,
    memo: z.string().optional().nullable(),
    createdAt: z.union([z.string(), z.number()]).optional().nullable(),
    updatedAt: z.union([z.string(), z.number()]).optional().nullable(),
  })
  .loose();

export const V1ExpenseSchema = z
  .object({
    id: z.union([z.string(), z.number()]).transform(String),
    date: z.string().optional().nullable(),
    name: z.string().optional().nullable(),
    amount: num,
    memo: z.string().optional().nullable(),
    createdAt: z.union([z.string(), z.number()]).optional().nullable(),
    updatedAt: z.union([z.string(), z.number()]).optional().nullable(),
  })
  .loose();

export const V1DeletedSchema = z
  .object({
    id: z.union([z.string(), z.number()]).transform(String),
    kind: z.string().optional().nullable(),
    at: z.union([z.string(), z.number()]).optional().nullable(),
  })
  .loose();

export const V1BackupSchema = z
  .object({
    app: z.string().optional(),
    version: z.number().optional(),
    items: z.array(V1ItemSchema),
    expenses: z.array(V1ExpenseSchema).optional().default([]),
    deleted: z.array(V1DeletedSchema).optional().default([]),
    settings: z.unknown().optional(),
  })
  .loose();

export type V1Item = z.infer<typeof V1ItemSchema>;
export type V1Expense = z.infer<typeof V1ExpenseSchema>;
export type V1Backup = z.infer<typeof V1BackupSchema>;

export function v1Num(v: unknown): number {
  if (v === null || v === undefined || v === '') return 0;
  const n = typeof v === 'number' ? v : parseAmount(String(v));
  return n === null || !Number.isFinite(n) ? 0 : Math.round(n);
}

export function v1IsSold(it: V1Item): boolean {
  return it.status === 'sold';
}

export function v1Cost(it: V1Item): number {
  return v1Num(it.buyPrice) + v1Num(it.buyExtra);
}

export function v1Profit(it: V1Item): number {
  if (!v1IsSold(it)) return 0;
  return v1Num(it.sellPrice) - v1Num(it.sellExtra) - v1Cost(it);
}

export interface V1Totals {
  itemCount: number;
  stockCount: number;
  soldCount: number;
  expenseCount: number;
  deletedCount: number;
  realizedProfit: number;
  stockCost: number;
  felt: number;
  expenses: number;
  net: number;
}

export function v1Totals(b: V1Backup): V1Totals {
  const sold = b.items.filter(v1IsSold);
  const stock = b.items.filter((i) => !v1IsSold(i));
  const realizedProfit = sold.reduce((a, i) => a + v1Profit(i), 0);
  const stockCost = stock.reduce((a, i) => a + v1Cost(i), 0);
  const expenses = (b.expenses ?? []).reduce((a, e) => a + v1Num(e.amount), 0);
  return {
    itemCount: b.items.length,
    stockCount: stock.length,
    soldCount: sold.length,
    expenseCount: (b.expenses ?? []).length,
    deletedCount: (b.deleted ?? []).length,
    realizedProfit,
    stockCost,
    felt: stockCost - realizedProfit,
    expenses,
    net: realizedProfit - expenses,
  };
}

const V1_CAT: Record<string, string> = {
  phone: 'phone',
  laptop: 'laptop',
  accessory: 'accessory',
  other: 'other',
};

function toTime(v: unknown, fallback: ISOTime): ISOTime {
  if (typeof v === 'number' && Number.isFinite(v)) return new Date(v).toISOString();
  if (typeof v === 'string' && !Number.isNaN(Date.parse(v))) return new Date(v).toISOString();
  return fallback;
}

function toDate(v: unknown, fallback: string): string {
  if (isISODate(v)) return v as string;
  if (typeof v === 'string') return parseDate(v) ?? fallback;
  return fallback;
}

/** 이름이 태블릿인데 v1에서 노트북으로 분류된 경우(P19) — 자동 변경하지 않고 제안만 */
export function v1CategorySuggestion(it: V1Item): string | null {
  const mapped = V1_CAT[it.category ?? ''] ?? 'other';
  const guessed = resolveCategory(undefined, `${it.name ?? ''} ${it.spec ?? ''}`);
  if (guessed !== mapped && (guessed === 'tablet' || guessed === 'monitor')) return guessed;
  return null;
}

export function mapV1Item(
  it: V1Item,
  ids: { id: string; code: string; costId: () => string },
  now: ISOTime,
): Item {
  const today = todayISO();
  const sold = v1IsSold(it);
  const buyDate = toDate(it.buyDate, today);
  const createdAt = toTime(it.createdAt, now);
  const updatedAt = toTime(it.updatedAt, createdAt);
  const buyExtra = v1Num(it.buyExtra);
  const sellExtra = v1Num(it.sellExtra);
  const known = new Set([
    'id', 'category', 'status', 'name', 'spec', 'personal', 'buyDate', 'buyPrice', 'buyFrom', 'buyExtra',
    'sellDate', 'sellPrice', 'sellTo', 'sellExtra', 'memo', 'createdAt', 'updatedAt',
  ]);
  const extras: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(it)) if (!known.has(k)) extras[k] = v;
  const item: Item = {
    id: ids.id,
    code: ids.code,
    legacyId: it.id,
    name: (it.name ?? '').trim() || '(이름 없음)',
    spec: it.spec?.trim() || undefined,
    categoryId: V1_CAT[it.category ?? ''] ?? 'other',
    usage: it.personal === true || it.personal === 1 || it.personal === 'true' ? 'personal' : 'resale',
    status: sold ? 'sold' : 'stock',
    buy: { date: buyDate, price: v1Num(it.buyPrice), source: it.buyFrom?.trim() || undefined },
    costs: buyExtra ? [{ id: ids.costId(), kind: 'v1', amount: buyExtra, date: buyDate }] : [],
    prices: {},
    saleHistory: [],
    memo: it.memo?.trim() || undefined,
    createdAt,
    updatedAt,
    rev: 1,
  };
  if (Object.keys(extras).length) item.v1Extra = extras;
  if (sold) {
    const sellDate = toDate(it.sellDate, buyDate);
    item.sale = {
      date: sellDate,
      price: v1Num(it.sellPrice),
      channel: it.sellTo?.trim() || undefined,
      costs: sellExtra ? [{ id: ids.costId(), kind: 'v1', amount: sellExtra, date: sellDate }] : [],
      adjustments: [],
    };
  }
  return item;
}

export function mapV1Expense(e: V1Expense, id: string, now: ISOTime): Expense {
  const createdAt = toTime(e.createdAt, now);
  return {
    id,
    legacyId: e.id,
    date: toDate(e.date, todayISO()),
    name: (e.name ?? '').trim() || '기타 지출',
    amount: v1Num(e.amount),
    memo: e.memo?.trim() || undefined,
    createdAt,
    updatedAt: toTime(e.updatedAt, createdAt),
    rev: 1,
  };
}

/** v1 항목의 내용이 같은지(재가져오기 비교용) */
export function v1Signature(it: V1Item): string {
  return JSON.stringify([
    it.category, it.status, it.name, it.spec, !!it.personal, it.buyDate, v1Num(it.buyPrice), it.buyFrom,
    v1Num(it.buyExtra), it.sellDate, v1Num(it.sellPrice), it.sellTo, v1Num(it.sellExtra), it.memo,
  ]);
}
