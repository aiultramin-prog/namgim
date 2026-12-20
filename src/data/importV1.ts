/**
 * v1 백업 JSON 가져오기.
 * 1) 해석·미리보기(v1 공식 합계) → 2) 직전 스냅샷 → 3) 한 트랜잭션으로 저장
 * 4) 같은 트랜잭션 안에서 v2 엔진으로 개별 거래와 전체 합계를 다시 계산해 v1 값과 대조
 *    → 하나라도 다르면 예외로 트랜잭션 전체를 되돌린다(아무것도 저장되지 않음).
 * - legacyId로 대조해 다시 가져와도 중복이 생기지 않는다.
 * - v1 삭제 기록(deleted)은 보존하고, 이미 가져온 물건이 v1에서 삭제됐으면 휴지통으로 옮긴다.
 * - v2에서 삭제한 물건은 되살리지 않는다.
 */
import type { Expense, Item, LegacyTombstone } from '../domain/types';
import {
  mapV1Expense,
  mapV1Item,
  v1CategorySuggestion,
  v1Cost,
  v1IsSold,
  v1Num,
  v1Profit,
  v1Signature,
  v1Totals,
  V1BackupSchema,
  type V1Backup,
  type V1Item,
  type V1Totals,
} from '../domain/v1';
import { computeLedger } from '../domain/calc';
import { formatIssues } from '../domain/schema';
import { shortId, ulid } from '../domain/ids';
import { todayISO } from '../domain/dates';
import type { Repo } from './repo';
import { createSnapshot } from './backup';
import { ValidationError } from './tx';

export interface V1Plan {
  backup: V1Backup;
  totals: V1Totals;
  create: V1Item[];
  update: Array<{ v1: V1Item; existing: Item }>;
  same: number;
  /** v2에서 고친 뒤 v1에서도 바뀐 항목 — 사용자가 고른다 */
  conflicts: Array<{ v1: V1Item; existing: Item }>;
  /** v2에서 삭제됨 — 되살리지 않는다 */
  deletedInV2: number;
  /** v1에서 삭제된 기록 중 이미 가져온 물건 */
  tombstoneHits: Item[];
  tombstones: number;
  expensesCreate: number;
  expensesSame: number;
  categorySuggestions: Array<{ v1: V1Item; suggest: string }>;
  invalid: string[];
}

export function parseV1(text: string): V1Backup {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ValidationError('JSON 형식이 아니에요.');
  }
  const r = V1BackupSchema.safeParse(raw);
  if (!r.success) throw new ValidationError('기존 앱(v1) 백업 형식이 아니에요.', formatIssues(r.error));
  if ((raw as { format?: string }).format === 'namgim-backup') {
    throw new ValidationError('남김(v2) 백업이에요. "백업에서 복원"을 사용해 주세요.');
  }
  return r.data;
}

export async function planV1Import(repo: Repo, backup: V1Backup): Promise<V1Plan> {
  const items = await repo.db.items.toArray();
  const byLegacy = new Map(items.filter((i) => i.legacyId).map((i) => [i.legacyId!, i]));
  const expenses = await repo.db.expenses.toArray();
  const expLegacy = new Set(expenses.filter((e) => e.legacyId).map((e) => e.legacyId!));
  const deletedIds = new Set((backup.deleted ?? []).map((d) => d.id));
  const plan: V1Plan = {
    backup,
    totals: v1Totals(backup),
    create: [],
    update: [],
    same: 0,
    conflicts: [],
    deletedInV2: 0,
    tombstoneHits: [],
    tombstones: deletedIds.size,
    expensesCreate: 0,
    expensesSame: 0,
    categorySuggestions: [],
    invalid: [],
  };
  const seen = new Set<string>();
  for (const it of backup.items) {
    if (seen.has(it.id)) {
      plan.invalid.push(`중복 id ${it.id}`);
      continue;
    }
    seen.add(it.id);
    const sug = v1CategorySuggestion(it);
    if (sug) plan.categorySuggestions.push({ v1: it, suggest: sug });
    const ex = byLegacy.get(it.id);
    if (!ex) {
      plan.create.push(it);
      continue;
    }
    if (ex.deletedAt) {
      plan.deletedInV2++;
      continue;
    }
    const sig = v1Signature(it);
    if (sig === ex.v1Sig) {
      plan.same++;
      continue;
    }
    const v2Changed = ex.rev !== ex.v1ImportedRev;
    if (v2Changed) plan.conflicts.push({ v1: it, existing: ex });
    else plan.update.push({ v1: it, existing: ex });
  }
  for (const id of deletedIds) {
    const ex = byLegacy.get(id);
    if (ex && !ex.deletedAt) plan.tombstoneHits.push(ex);
  }
  for (const e of backup.expenses ?? []) {
    if (expLegacy.has(e.id)) plan.expensesSame++;
    else plan.expensesCreate++;
  }
  return plan;
}

export interface V1ImportResult {
  created: number;
  updated: number;
  keptV2: number;
  trashed: number;
  expenses: number;
  verified: {
    items: number;
    realizedProfit: number;
    stockCost: number;
    felt: number;
    expenses: number;
  };
}

export class VerificationError extends ValidationError {}

/**
 * 가져오기 실행. conflictChoice: legacyId → 'v1'(v1 내용으로 바꿈) | 'v2'(유지, 기본)
 */
export async function applyV1Import(
  repo: Repo,
  plan: V1Plan,
  conflictChoice: Record<string, 'v1' | 'v2'> = {},
): Promise<V1ImportResult> {
  if (repo.opts.kind !== 'main') throw new ValidationError('기존 데이터는 "내 장부"로만 가져올 수 있어요. 샘플 장부와 섞이지 않게 막았어요.');
  await createSnapshot(repo, 'before-import');
  const { result } = await repo.run('v1 가져오기', async (tx) => {
    const now = tx.now;
    let created = 0;
    let updated = 0;
    let keptV2 = 0;
    let trashed = 0;
    const touched = new Set<string>();

    const writeFromV1 = async (v1: V1Item, existing?: Item) => {
      const id = existing?.id ?? ulid();
      const code = existing?.code ?? (await tx.nextCode('item'));
      const mapped = mapV1Item(v1, { id, code, costId: () => shortId(10) }, now);
      mapped.v1Sig = v1Signature(v1);
      if (existing) {
        // v2에서만 쓰는 정보(사진·가격·묶음 등)는 유지하고 v1 필드만 갱신
        const merged: Item = {
          ...existing,
          name: mapped.name,
          spec: mapped.spec,
          categoryId: existing.categoryId,
          usage: mapped.usage,
          status: mapped.status === 'sold' ? 'sold' : existing.status === 'sold' ? 'stock' : existing.status,
          buy: mapped.buy,
          costs: [...existing.costs.filter((c) => c.kind !== 'v1'), ...mapped.costs],
          sale: mapped.sale,
          memo: mapped.memo,
          v1Sig: mapped.v1Sig,
          v1ImportedRev: existing.rev + 1,
        };
        if (!mapped.sale) delete merged.sale;
        await tx.update<Item>('item', existing.id, existing.rev, () => merged);
        updated++;
      } else {
        mapped.v1ImportedRev = 1;
        await tx.insert('item', mapped);
        created++;
      }
      touched.add(v1.id);
    };

    for (const v1 of plan.create) await writeFromV1(v1);
    for (const u of plan.update) await writeFromV1(u.v1, (await tx.get<Item>('item', u.existing.id))!);
    for (const c of plan.conflicts) {
      if (conflictChoice[c.v1.id] === 'v1') await writeFromV1(c.v1, (await tx.get<Item>('item', c.existing.id))!);
      else keptV2++;
    }
    // 삭제 기록 보존 + 적용
    for (const d of plan.backup.deleted ?? []) {
      const rec: LegacyTombstone = { legacyId: d.id, kind: String(d.kind ?? 'item'), at: String(d.at ?? ''), importedAt: now };
      await tx.put('tombstone', rec);
    }
    for (const hit of plan.tombstoneHits) {
      const cur = await tx.get<Item>('item', hit.id);
      if (cur && !cur.deletedAt) {
        await tx.softDelete<Item>('item', hit.id, null);
        trashed++;
      }
    }
    // 지출
    const expLegacy = new Set((await tx.db.expenses.toArray()).filter((e) => e.legacyId).map((e) => e.legacyId!));
    let expCount = 0;
    for (const e of plan.backup.expenses ?? []) {
      if (expLegacy.has(e.id)) continue;
      await tx.insert<Expense>('expense', mapV1Expense(e, ulid(), now));
      expCount++;
    }

    // ── 검증: 같은 트랜잭션 안에서 v2 엔진으로 다시 계산 ──
    const [items, lots, expenses, categories] = await Promise.all([
      tx.db.items.toArray(),
      tx.db.lots.toArray(),
      tx.db.expenses.toArray(),
      tx.db.categories.toArray(),
    ]);
    const calc = computeLedger({ items, lots, expenses, categories, today: todayISO() });
    const byLegacy = new Map(items.filter((i) => i.legacyId && !i.deletedAt).map((i) => [i.legacyId!, i]));
    const diffs: string[] = [];
    let vProfit = 0;
    let vStock = 0;
    let vItems = 0;
    let v1Profit_ = 0;
    let v1Stock_ = 0;
    const deletedIds = new Set((plan.backup.deleted ?? []).map((d) => d.id));
    for (const v1 of plan.backup.items) {
      if (deletedIds.has(v1.id)) continue;
      const it = byLegacy.get(v1.id);
      if (!it) continue; // v2에서 삭제한 항목
      // v2에서 고친 항목(묶음 연결 등)은 v1 값과 다를 수 있어 개별 대조에서 제외
      if (it.rev !== it.v1ImportedRev) continue;
      const c = calc.byId.get(it.id)!;
      vItems++;
      const expCost = v1Cost(v1);
      if (c.totalCost !== expCost) diffs.push(`${v1.name}: 원가 v1 ${expCost} ≠ v2 ${c.totalCost}`);
      if (v1IsSold(v1)) {
        const ep = v1Profit(v1);
        if (c.profit !== ep) diffs.push(`${v1.name}: 수익 v1 ${ep} ≠ v2 ${c.profit}`);
        vProfit += c.profit;
        v1Profit_ += ep;
      } else {
        vStock += c.totalCost;
        v1Stock_ += expCost;
      }
    }
    const expByLegacy = new Map(expenses.filter((e) => e.legacyId && !e.deletedAt).map((e) => [e.legacyId!, e]));
    let vExp = 0;
    let v1Exp = 0;
    for (const e of plan.backup.expenses ?? []) {
      const x = expByLegacy.get(e.id);
      if (!x) continue;
      vExp += x.amount;
      v1Exp += v1Num(e.amount);
    }
    if (vProfit !== v1Profit_) diffs.push(`누적 확정수익 v1 ${v1Profit_} ≠ v2 ${vProfit}`);
    if (vStock !== v1Stock_) diffs.push(`보유 재고 원가 v1 ${v1Stock_} ≠ v2 ${vStock}`);
    if (vStock - vProfit !== v1Stock_ - v1Profit_) diffs.push('체감 보유금액 불일치');
    if (vExp !== v1Exp) diffs.push(`기타 지출 합계 v1 ${v1Exp} ≠ v2 ${vExp}`);
    if (diffs.length) throw new VerificationError('가져온 뒤 다시 계산한 값이 v1과 달라 저장하지 않았어요.', diffs.slice(0, 20));

    await tx.metaSet('lastV1Import', { at: now, file: { items: plan.backup.items.length, expenses: (plan.backup.expenses ?? []).length } });
    return {
      created,
      updated,
      keptV2,
      trashed,
      expenses: expCount,
      verified: { items: vItems, realizedProfit: vProfit, stockCost: vStock, felt: vStock - vProfit, expenses: vExp },
    };
  });
  return result;
}
