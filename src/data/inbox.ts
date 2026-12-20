/**
 * 받은함: 모든 AI 입력은 초안으로 쌓이고, 사용자가 확인한 것만 한 트랜잭션으로 등록된다.
 * 중복 방지: rid가 이미 등록됐거나 같은 지문(모드·이름·날짜·금액·거래처)이면 "이미 등록됨"으로
 * 표시하고 기본 선택에서 뺀다. 사용자가 "그래도 등록"을 고르면 등록한다(같은 날 같은 물건 두 대 허용).
 */
import type { DraftAdd, DraftData, InboxDraft, Item, Lot } from '../domain/types';
import type { Capture } from '../domain/capture';
import { draftIssues, fingerprint } from '../domain/capture';
import { autoPick, findByCode, itemLabel, rankCandidates, type Candidate } from '../domain/match';
import { ulid } from '../domain/ids';
import { todayISO } from '../domain/dates';
import { resolveCategory } from '../domain/defaults';
import type { Repo } from './repo';
import { ValidationError } from './tx';

export interface DuplicateInfo {
  kind: 'rid' | 'fp' | 'pending';
  committedAt?: string;
  entityIds: string[];
}

export async function addCaptures(repo: Repo, captures: Capture[], source?: InboxDraft['source']) {
  return repo.run('받은함에 추가', async (tx) => {
    const pending = await tx.db.inbox.where('state').equals('pending').toArray();
    const pendingKeys = new Set(pending.map((p) => `${p.rid ?? ''}|${p.fp}`));
    const added: InboxDraft[] = [];
    let skipped = 0;
    for (const cap of captures) {
      for (const d of cap.drafts) {
        const fp = fingerprint(d.data);
        const key = `${d.rid ?? ''}|${fp}`;
        if (pendingKeys.has(key)) {
          skipped++;
          continue;
        }
        pendingKeys.add(key);
        const rec: InboxDraft = {
          id: ulid(),
          source: source ?? cap.source,
          raw: cap.raw.slice(0, 4000),
          data: d.data,
          rid: d.rid,
          fp,
          group: d.group,
          state: 'pending',
          createdAt: tx.now,
          updatedAt: tx.now,
          rev: 1,
        };
        await tx.insert('inbox', rec);
        added.push(rec);
      }
    }
    return { added, skipped };
  });
}

export async function updateDraft(repo: Repo, id: string, baseRev: number, data: DraftData, targetItemId?: string | null) {
  return repo.run('초안 수정', (tx) =>
    tx.update<InboxDraft>('inbox', id, baseRev, (d) => {
      d.data = data;
      d.fp = fingerprint(data);
      if (targetItemId === null) delete d.targetItemId;
      else if (targetItemId !== undefined) d.targetItemId = targetItemId;
    }),
  );
}

export async function dismissDrafts(repo: Repo, ids: string[]) {
  return repo.run('초안 버리기', async (tx) => {
    for (const id of ids) {
      await tx.update<InboxDraft>('inbox', id, null, (d) => {
        d.state = 'dismissed';
      });
    }
  });
}

/** 중복 여부(등록 기록 대조) */
export async function duplicateOf(repo: Repo, d: Pick<InboxDraft, 'rid' | 'fp'>): Promise<DuplicateInfo | null> {
  if (d.rid) {
    const r = await repo.db.captures.get(`rid:${d.rid}`);
    if (r) return { kind: 'rid', committedAt: r.committedAt, entityIds: r.entityIds };
  }
  const f = await repo.db.captures.get(`fp:${d.fp}`);
  if (f) return { kind: 'fp', committedAt: f.committedAt, entityIds: f.entityIds };
  return null;
}

/** 판매 초안의 대상 후보와 자동 선택 */
export function sellCandidates(d: DraftData, held: Item[]): { ranked: Candidate[]; auto: Candidate | null; byCode?: Item; codeMissing?: boolean } {
  if (d.mode !== 'sell') return { ranked: [], auto: null };
  if (d.target) {
    const byCode = findByCode(d.target, held);
    if (byCode) return { ranked: [{ item: byCode, score: 1, conflicts: [] }], auto: { item: byCode, score: 1, conflicts: [] }, byCode };
    const ranked = rankCandidates([d.name, d.spec].filter(Boolean).join(' '), held);
    return { ranked, auto: null, codeMissing: true };
  }
  const ranked = rankCandidates([d.name, d.spec].filter(Boolean).join(' '), held);
  return { ranked, auto: autoPick(ranked) };
}

export interface CommitResult {
  committed: number;
  entityIds: string[];
}

/**
 * 선택한 초안을 한 트랜잭션으로 등록. 하나라도 실패하면 0건 저장.
 * allowDuplicate: 사용자가 "그래도 등록"을 고른 초안 id
 */
export async function commitDrafts(repo: Repo, ids: string[], allowDuplicate: Set<string> = new Set()): Promise<CommitResult> {
  const { result } = await repo.run('받은함 등록', async (tx) => {
    const drafts = (await Promise.all(ids.map((id) => tx.get<InboxDraft>('inbox', id)))).filter(Boolean) as InboxDraft[];
    if (drafts.length !== ids.length) throw new ValidationError('초안 일부를 찾을 수 없어요. 받은함을 새로 열어 주세요.');
    const entityIds: string[] = [];
    const today = todayISO();
    // 묶음 그룹 먼저 모은다
    const groups = new Map<string, InboxDraft[]>();
    const singles: InboxDraft[] = [];
    for (const d of drafts) {
      if (d.state !== 'pending') throw new ValidationError('이미 처리된 초안이 섞여 있어요.');
      const issues = draftIssues(d.data);
      if (issues.length) throw new ValidationError(`고칠 점이 있는 초안이 있어요: ${issues[0]}`, issues);
      if (!allowDuplicate.has(d.id)) {
        const rid = d.rid ? await tx.db.captures.get(`rid:${d.rid}`) : undefined;
        const fp = await tx.db.captures.get(`fp:${d.fp}`);
        if (rid || fp) throw new ValidationError('이미 등록된 거래가 선택되어 있어요.');
      }
      if (d.group && d.data.mode === 'add') {
        const arr = groups.get(d.group) ?? [];
        arr.push(d);
        groups.set(d.group, arr);
      } else singles.push(d);
    }

    const created = new Map<string, string[]>();

    for (const [, members] of groups) {
      const first = members[0].data as DraftAdd;
      const prices = members.map((m) => (m.data as DraftAdd).buyPrice ?? 0);
      const sumPrices = prices.reduce((a, b) => a + b, 0);
      const total = first.lotPrice ?? sumPrices;
      const method = sumPrices === total && sumPrices > 0 ? 'manual' : sumPrices > 0 ? 'expected' : 'main';
      const { lot, items } = await repo.createLotIn(tx, {
        name: first.lot ?? `${first.name} 외`,
        buyDate: first.buyDate ?? today,
        source: first.buyFrom,
        totalPrice: total,
        sharedCosts: members.flatMap((m) => (m.data as DraftAdd).costs.map((c) => ({ ...c }))),
        method,
        members: members.map((m, i) => {
          const a = m.data as DraftAdd;
          return {
            name: a.name,
            spec: a.spec,
            categoryId: a.categoryId ?? resolveCategory(a.catRaw, a.name),
            role: i === 0 ? 'main' : a.buyPrice === 0 ? 'gift' : 'part',
            usage: a.usage,
            expected: method === 'expected' ? a.buyPrice : a.prices.expected,
            manual: a.buyPrice,
            memo: a.memo,
          };
        }),
        capture: { rid: members[0].rid, fp: members[0].fp, source: members[0].source },
      });
      for (const [i, m] of members.entries()) created.set(m.id, i === 0 ? [lot.id, items[i].id] : [items[i].id]);
    }

    // 매입 → 판매 → 지출 순서 (같은 묶음에서 산 물건을 바로 파는 경우 대비)
    const order = { add: 0, sell: 1, expense: 2 } as const;
    singles.sort((a, b) => order[a.data.mode] - order[b.data.mode]);
    for (const d of singles) {
      const cap = { rid: d.rid, fp: d.fp, source: d.source };
      if (d.data.mode === 'add') {
        const a = d.data;
        const items = await repo.createItemIn(tx, {
          name: a.name,
          spec: a.spec,
          categoryId: a.categoryId ?? resolveCategory(a.catRaw, a.name),
          usage: a.usage,
          buy: { date: a.buyDate ?? today, price: a.buyPrice!, source: a.buyFrom },
          costs: a.costs,
          prices: a.prices,
          color: a.color,
          storage: a.storage,
          condition: a.condition,
          url: a.url,
          memo: a.memo,
          capture: cap,
          gifts: a.gifts.map((g) => ({ name: g })),
          sale: a.soldNow
            ? { date: a.soldNow.sellDate ?? today, price: a.soldNow.sellPrice!, channel: a.soldNow.sellTo, costs: a.soldNow.costs }
            : undefined,
        });
        const ids = items.map((x) => x.id);
        if (items[0].lotId) ids.push(items[0].lotId);
        created.set(d.id, ids);
      } else if (d.data.mode === 'sell') {
        const s = d.data;
        let targetId = d.targetItemId;
        if (!targetId) {
          const held = (await tx.db.items.toArray()).filter((x) => !x.deletedAt && x.status !== 'sold');
          const { auto } = sellCandidates(s, held);
          targetId = auto?.item.id;
        }
        if (!targetId) throw new ValidationError(`'${s.name || s.target}' 판매 대상 물건을 골라 주세요.`);
        await repo.sellIn(tx, targetId, null, {
          date: s.sellDate ?? today,
          price: s.sellPrice!,
          channel: s.sellTo,
          costs: s.costs,
        });
        await tx.update<Item>('item', targetId, null, (x) => {
          x.capture = { ...(x.capture ?? {}), ...cap };
          if (s.memo) x.memo = [x.memo, s.memo].filter(Boolean).join(' · ');
        });
        created.set(d.id, [targetId]);
      } else {
        const e = d.data;
        const rec = await repo.createExpenseIn(tx, { date: e.date ?? today, name: e.name, amount: e.amount!, memo: e.memo });
        created.set(d.id, [rec.id]);
      }
    }

    for (const d of drafts) {
      const ids = created.get(d.id) ?? [];
      entityIds.push(...ids);
      const label = draftLabel(d.data);
      if (d.rid) await tx.put('capture', { key: `rid:${d.rid}`, committedAt: tx.now, entityIds: ids, label });
      await tx.put('capture', { key: `fp:${d.fp}`, committedAt: tx.now, entityIds: ids, label });
      await tx.update<InboxDraft>('inbox', d.id, null, (x) => {
        x.state = 'committed';
        x.committedAt = tx.now;
        x.committedIds = ids;
      });
    }
    return { committed: drafts.length, entityIds };
  });
  return result;
}

export function draftLabel(d: DraftData): string {
  if (d.mode === 'add') return `매입 · ${d.name}`;
  if (d.mode === 'sell') return `판매 · ${d.target ? `${d.target} ` : ''}${d.name}`;
  return `지출 · ${d.name}`;
}

export { itemLabel };
export type { Lot };
