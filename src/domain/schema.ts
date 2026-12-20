/**
 * 경계 검증(Zod). 가져오기·복원·AI 입력에서 사용한다.
 * 모르는 필드는 지우지 않는다(.loose()).
 */
import { z } from 'zod';

const won = z.number().int().finite();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const time = z.string().min(10);

export const CostSchema = z
  .object({
    id: z.string(),
    kind: z.enum(['shipping', 'fee', 'repair', 'inspection', 'parts', 'return', 'v1', 'other']),
    amount: won,
    date: date.optional(),
    memo: z.string().optional(),
    refunded: z.boolean().optional(),
  })
  .loose();

const AdjustmentSchema = z.object({ id: z.string(), date, amount: won, memo: z.string().optional() }).loose();

export const SaleSchema = z
  .object({
    date,
    price: won,
    channel: z.string().optional(),
    costs: z.array(CostSchema),
    adjustments: z.array(AdjustmentSchema),
  })
  .loose();

export const ItemSchema = z
  .object({
    id: z.string().min(1),
    code: z.string().min(1),
    legacyId: z.string().optional(),
    name: z.string(),
    categoryId: z.string(),
    usage: z.enum(['resale', 'personal']),
    status: z.enum(['stock', 'listed', 'reserved', 'sold']),
    buy: z.object({ date, price: won, source: z.string().optional() }).loose(),
    costs: z.array(CostSchema),
    lotId: z.string().optional(),
    lotRole: z.enum(['main', 'part', 'gift']).optional(),
    prices: z.object({ ask: won.optional(), expected: won.optional(), floor: won.optional() }).loose(),
    sale: SaleSchema.optional(),
    saleHistory: z.array(SaleSchema.extend({ endedAt: time, endKind: z.enum(['cancelled', 'returned']) }).loose()),
    createdAt: time,
    updatedAt: time,
    deletedAt: time.optional(),
    rev: z.number().int().nonnegative(),
  })
  .loose()
  .refine((it) => it.status !== 'sold' || !!it.sale, { message: '판매완료인데 판매 기록이 없음' });

export const LotSchema = z
  .object({
    id: z.string().min(1),
    code: z.string().min(1),
    name: z.string(),
    buyDate: date,
    totalPrice: won.nonnegative(),
    sharedCosts: z.array(CostSchema),
    allocation: z.object({
      method: z.enum(['main', 'ratio', 'expected', 'equal', 'manual']),
      weights: z.record(z.string(), z.number().nonnegative()),
    }),
    createdAt: time,
    updatedAt: time,
    deletedAt: time.optional(),
    rev: z.number().int().nonnegative(),
  })
  .loose();

export const ExpenseSchema = z
  .object({
    id: z.string().min(1),
    legacyId: z.string().optional(),
    date,
    name: z.string(),
    amount: won,
    createdAt: time,
    updatedAt: time,
    deletedAt: time.optional(),
    rev: z.number().int().nonnegative(),
  })
  .loose();

export const ChannelSchema = z
  .object({ id: z.string(), name: z.string(), feeRate: z.number(), feeFixed: won, defaultShipping: won, order: z.number() })
  .loose();

export const CategorySchema = z
  .object({ id: z.string(), name: z.string(), order: z.number(), staleDays: z.number().int().positive(), icon: z.string() })
  .loose();

export const BackupDataSchema = z
  .object({
    items: z.array(ItemSchema),
    lots: z.array(LotSchema).default([]),
    expenses: z.array(ExpenseSchema).default([]),
    channels: z.array(ChannelSchema).default([]),
    categories: z.array(CategorySchema).default([]),
    inbox: z.array(z.object({ id: z.string() }).loose()).default([]),
    captures: z.array(z.object({ key: z.string() }).loose()).default([]),
    legacyTombstones: z.array(z.object({ legacyId: z.string() }).loose()).default([]),
    photos: z.array(z.object({ id: z.string(), itemId: z.string() }).loose()).default([]),
    ops: z.array(z.object({ id: z.string() }).loose()).default([]),
    meta: z.array(z.object({ key: z.string() }).loose()).default([]),
  })
  .loose();

export const BackupSchema = z
  .object({
    format: z.literal('namgim-backup'),
    formatVersion: z.number().int().positive(),
    ledger: z.enum(['main', 'sample']),
    exportedAt: time,
    counts: z.record(z.string(), z.number()),
    checksum: z.string(),
    data: BackupDataSchema,
  })
  .loose();

export type BackupFile = z.infer<typeof BackupSchema>;

export function formatIssues(err: z.ZodError, limit = 6): string[] {
  return err.issues.slice(0, limit).map((i) => `${i.path.join('.') || '(루트)'}: ${i.message}`);
}
