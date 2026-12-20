import type { Category, Cost, Expense, Item, Lot } from '../src/domain/types';
import { DEFAULT_CATEGORIES } from '../src/domain/defaults';

let n = 0;
const T = '2026-12-01T00:00:00.000Z';

export function cost(amount: number, kind: Cost['kind'] = 'shipping'): Cost {
  return { id: `c${++n}`, kind, amount };
}

export function mkItem(p: Partial<Item> & { price?: number; buyDate?: string }): Item {
  const id = p.id ?? `i${++n}`;
  return {
    id,
    code: p.code ?? `N-${String(n).padStart(4, '0')}`,
    name: p.name ?? '물건',
    categoryId: p.categoryId ?? 'other',
    usage: p.usage ?? 'resale',
    status: p.status ?? (p.sale ? 'sold' : 'stock'),
    buy: p.buy ?? { date: p.buyDate ?? '2026-11-01', price: p.price ?? 0 },
    costs: p.costs ?? [],
    prices: p.prices ?? {},
    saleHistory: p.saleHistory ?? [],
    createdAt: p.createdAt ?? T,
    updatedAt: T,
    rev: 1,
    ...p,
  } as Item;
}

export function sale(price: number, date = '2026-12-10', costs: Cost[] = []): NonNullable<Item['sale']> {
  return { date, price, costs, adjustments: [] };
}

export function mkLot(p: Partial<Lot> & { weights: Record<string, number> }): Lot {
  return {
    id: p.id ?? `l${++n}`,
    code: p.code ?? 'L-001',
    name: p.name ?? '묶음',
    buyDate: p.buyDate ?? '2026-11-01',
    totalPrice: p.totalPrice ?? 0,
    sharedCosts: p.sharedCosts ?? [],
    allocation: { method: p.allocation?.method ?? 'ratio', weights: p.weights },
    createdAt: T,
    updatedAt: T,
    rev: 1,
  };
}

export function mkExpense(amount: number, date = '2026-12-05'): Expense {
  return { id: `e${++n}`, date, name: '지출', amount, createdAt: T, updatedAt: T, rev: 1 };
}

export const CATS: Category[] = DEFAULT_CATEGORIES.map((c, i) => ({ ...c, order: i, rev: 1, updatedAt: T }));
