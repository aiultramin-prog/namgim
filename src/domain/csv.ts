/** CSV 내보내기 (UTF-8 BOM, 엑셀 열람용 — 복원용 아님) */
import type { LedgerCalc } from './calc';
import type { Category, Expense } from './types';
import { COST_LABEL, STATUS_LABEL } from './types';

function cell(v: unknown): string {
  if (v === null || v === undefined) return '';
  const s = String(v);
  // 수식 주입 방지
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function toCsv(rows: unknown[][]): string {
  return '\uFEFF' + rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

export function itemsCsv(calc: LedgerCalc, categories: Category[]): string {
  const catName = new Map(categories.map((c) => [c.id, c.name]));
  const header = [
    '재고번호', '상태', '용도', '분류', '모델', '상세', '색상', '용량', '매입일', '매입가', '매입처', '매입비용',
    '묶음배분', '총원가', '판매일', '판매가', '판매처', '판매비용', '실수령', '확정수익', '수익률(%)', '보유일',
    '예상가', '예상수익', '메모',
  ];
  const rows: unknown[][] = [header];
  for (const c of [...calc.active].sort((a, b) => a.item.code.localeCompare(b.item.code))) {
    const it = c.item;
    rows.push([
      it.code,
      STATUS_LABEL[it.status],
      it.usage === 'personal' ? '실사용' : '재판매',
      catName.get(it.categoryId) ?? it.categoryId,
      it.name,
      it.spec ?? '',
      it.color ?? '',
      it.storage ?? '',
      it.buy.date,
      it.lotId ? c.allocPrice : it.buy.price,
      it.buy.source ?? '',
      it.costs.map((x) => `${COST_LABEL[x.kind]} ${x.amount}`).join(' / '),
      it.lotId ? c.allocShared : '',
      c.totalCost,
      it.sale?.date ?? '',
      c.sold ? c.saleGross : '',
      it.sale?.channel ?? '',
      c.sold ? c.saleCosts + c.adjustments : '',
      c.sold ? c.proceeds : '',
      c.sold ? c.profit : '',
      c.roi === null ? '' : (c.roi * 100).toFixed(1),
      c.heldDays,
      it.prices.expected ?? '',
      c.expectedProfit ?? '',
      it.memo ?? '',
    ]);
  }
  return toCsv(rows);
}

export function expensesCsv(expenses: Expense[]): string {
  const rows: unknown[][] = [['날짜', '항목', '금액', '메모']];
  for (const e of [...expenses].filter((e) => !e.deletedAt).sort((a, b) => a.date.localeCompare(b.date))) {
    rows.push([e.date, e.name, e.amount, e.memo ?? '']);
  }
  return toCsv(rows);
}
