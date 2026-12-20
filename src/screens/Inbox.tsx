/** AI 받은함: 초안 확인 → 고른 것만 한 번에 등록(전부 성공 또는 0건) */
import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useLedger } from '../app/ledger';
import { SheetFrame, useUI } from '../app/ui';
import { go } from '../app/router';
import { Icon } from '../ui/Icon';
import { AsyncButton, Check, Empty, Field, Money, MoneyInput, Switch, Thumb, errorMessage } from '../ui/kit';
import { draftAmount, draftDate, draftIssues } from '../domain/capture';
import { fmtDate, fmtRelative } from '../domain/dates';
import { itemLabel } from '../domain/match';
import { fmtNum } from '../domain/money';
import type { DraftData, InboxDraft } from '../domain/types';
import { COST_LABEL } from '../domain/types';
import { commitDrafts, dismissDrafts, duplicateOf, sellCandidates, updateDraft, type DuplicateInfo } from '../data/inbox';
import { openPaste } from '../sheets/record';
import { undoToast } from '../sheets/item';

const MODE: Record<DraftData['mode'], { label: string; icon: string; tone: string }> = {
  add: { label: '매입', icon: 'cart', tone: 'accent' },
  sell: { label: '판매', icon: 'tag', tone: 'gain' },
  expense: { label: '지출', icon: 'receipt', tone: 'warn' },
};

export function Inbox() {
  const { data, repo, calc, kind } = useLedger();
  const ui = useUI();
  const drafts = data.pending;
  const held = useMemo(() => calc.held.map((c) => c.item), [calc]);
  const dups = useLiveQuery(async () => {
    const out: Record<string, DuplicateInfo | null> = {};
    for (const d of drafts) out[d.id] = await duplicateOf(repo, d);
    return out;
  }, [drafts, repo]);
  const [on, setOn] = useState<Record<string, boolean>>({});
  const [allowDup, setAllowDup] = useState<Set<string>>(new Set());

  const info = useMemo(
    () =>
      drafts.map((d) => {
        const issues = draftIssues(d.data);
        const cands = d.data.mode === 'sell' ? sellCandidates(d.data, held) : null;
        const target = d.targetItemId ?? cands?.auto?.item.id ?? null;
        const needsTarget = d.data.mode === 'sell' && !target;
        const dup = dups?.[d.id] ?? null;
        const blocked = issues.length > 0 || needsTarget || (!!dup && !allowDup.has(d.id));
        const defaultOn = !blocked;
        const selected = on[d.id] ?? defaultOn;
        return { d, issues, cands, target, needsTarget, dup, blocked, selected: selected && !blocked };
      }),
    [drafts, held, dups, on, allowDup],
  );
  const chosen = info.filter((x) => x.selected);

  const commit = async () => {
    const ids = chosen.map((x) => x.d.id);
    const r = await commitDrafts(repo, ids, allowDup);
    setOn({});
    ui.toast(`${r.committed}건을 장부에 등록했어요`, { action: { label: '재고 보기', run: () => go('/stock') } });
  };

  const dismiss = async (ids: string[]) => {
    try {
      const { batchId } = await dismissDrafts(repo, ids);
      undoToast(ui, repo, `${ids.length}건을 버렸어요`, batchId);
    } catch (e) {
      ui.toast(errorMessage(e), { kind: 'error' });
    }
  };

  return (
    <div className="screen narrow">
      <header className="topbar">
        <div>
          <div className="title">받은함</div>
          <div className="sub">AI가 정리한 거래를 확인하고 등록해요</div>
        </div>
        <button className="btn soft sm" onClick={() => openPaste(ui)}>
          <Icon name="clipboard" size={18} /> 붙여넣기
        </button>
      </header>

      {kind === 'sample' ? (
        <div className="banner neutral">
          <Icon name="info" size={18} />
          <span className="grow">샘플 받은함이에요. 실제 AI 링크는 내 장부 받은함으로 들어가요.</span>
        </div>
      ) : null}

      {drafts.length === 0 ? (
        <Empty icon="inbox" title="받은함이 비어 있어요" body="AI 링크를 누르거나 답변을 붙여넣으면 여기로 와요. 확인하기 전에는 장부에 저장되지 않아요.">
          <div className="row" style={{ gap: 8 }}>
            <button className="btn primary sm" onClick={() => openPaste(ui)}>
              AI 답변 붙여넣기
            </button>
            <button className="btn soft sm" onClick={() => go('/more/ai')}>
              AI 연결 안내
            </button>
          </div>
        </Empty>
      ) : (
        <>
          <div className="between" style={{ marginBottom: 10 }}>
            <span className="faint" style={{ fontSize: 12.5, fontWeight: 600 }}>
              {drafts.length}건 · {chosen.length}건 선택
            </span>
            <button className="link-btn" onClick={() => dismiss(drafts.map((d) => d.id))}>
              모두 버리기
            </button>
          </div>
          {info.map((x, i) => (
            <DraftCard
              key={x.d.id}
              x={x}
              index={i}
              allow={allowDup.has(x.d.id)}
              onToggle={(v) => setOn({ ...on, [x.d.id]: v })}
              onAllow={(v) => {
                const n = new Set(allowDup);
                if (v) n.add(x.d.id);
                else n.delete(x.d.id);
                setAllowDup(n);
                setOn({ ...on, [x.d.id]: v });
              }}
              onDismiss={() => dismiss([x.d.id])}
            />
          ))}
          <div className="sticky-foot">
            <AsyncButton onClick={commit} disabled={!chosen.length} className="btn primary block lg-shadow">
              {chosen.length ? `선택한 ${chosen.length}건 등록` : '등록할 거래를 골라 주세요'}
            </AsyncButton>
          </div>
        </>
      )}
    </div>
  );
}

type Info = {
  d: InboxDraft;
  issues: string[];
  cands: ReturnType<typeof sellCandidates> | null;
  target: string | null;
  needsTarget: boolean;
  dup: DuplicateInfo | null;
  blocked: boolean;
  selected: boolean;
};

function DraftCard({ x, index, allow, onToggle, onAllow, onDismiss }: { x: Info; index: number; allow: boolean; onToggle: (v: boolean) => void; onAllow: (v: boolean) => void; onDismiss: () => void }) {
  const { repo, calc } = useLedger();
  const ui = useUI();
  const { d } = x;
  const m = MODE[d.data.mode];
  const amount = draftAmount(d.data);
  const date = draftDate(d.data);
  const [showAll, setShowAll] = useState(false);
  const pick = async (itemId: string | null) => {
    try {
      await updateDraft(repo, d.id, d.rev, d.data, itemId);
    } catch (e) {
      ui.toast(errorMessage(e), { kind: 'error' });
    }
  };
  const sub: string[] = [];
  if (d.data.mode === 'add') {
    if (d.data.buyFrom) sub.push(d.data.buyFrom);
    if (d.data.usage === 'personal') sub.push('실사용');
    if (d.data.gifts.length) sub.push(`사은품 ${d.data.gifts.length}`);
    if (d.data.soldNow) sub.push('바로 판매완료');
  } else if (d.data.mode === 'sell') {
    if (d.data.sellTo) sub.push(d.data.sellTo);
    if (d.data.target) sub.push(d.data.target);
  }
  if (date) sub.push(fmtDate(date));
  const costs = d.data.mode === 'expense' ? [] : d.data.costs;
  const ranked = x.cands?.ranked ?? [];
  return (
    <div className={`draft ${x.selected ? '' : 'off'}`} style={{ animationDelay: `${index * 40}ms` }}>
      <div className="head">
        <Check on={x.selected} onChange={onToggle} label="선택" />
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="row" style={{ gap: 6 }}>
            <span className={`pill ${m.tone === 'warn' ? 'warn' : 'accent'}`}>
              <Icon name={m.icon} size={12} stroke={2.2} /> {m.label}
            </span>
            {d.group ? <span className="pill outline">묶음</span> : null}
            <span className="faint" style={{ fontSize: 11.5 }}>
              {d.source === 'link' ? '링크' : d.source === 'json' ? '등록코드' : d.source === 'demo' ? '예시' : '붙여넣기'} · {fmtRelative(d.createdAt.slice(0, 10))}
            </span>
          </div>
          <div className="title ellipsis" style={{ marginTop: 6 }}>
            {d.data.name || (d.data.mode === 'sell' ? d.data.target : '') || '이름 없음'}
            {d.data.mode !== 'expense' && d.data.spec ? <span className="muted"> {d.data.spec}</span> : null}
          </div>
          <div className="meta">{sub.join(' · ')}</div>
        </div>
        <div className="amt num">{amount !== undefined ? <Money value={amount} unit /> : <span className="loss">금액?</span>}</div>
      </div>

      {costs.length ? (
        <div className="draft-costs">
          {costs.map((c, i) => (
            <span key={i} className="pill outline">
              {COST_LABEL[c.kind]} {fmtNum(c.amount)}
            </span>
          ))}
        </div>
      ) : null}

      {x.issues.length ? (
        <div className="draft-note loss">
          <Icon name="alert" size={16} /> {x.issues.join(' · ')} — 고친 뒤 등록할 수 있어요
        </div>
      ) : null}

      {x.dup ? (
        <div className="draft-note warn">
          <Icon name="copy" size={16} />
          <span className="grow">
            이미 등록된 거래예요{x.dup.committedAt ? ` (${fmtDate(x.dup.committedAt.slice(0, 10))})` : ''}
            {x.dup.kind === 'rid' ? ' · 같은 링크' : ' · 같은 내용'}
          </span>
          <span className="row" style={{ gap: 6, fontSize: 12.5 }}>
            그래도 등록 <Switch on={allow} onChange={onAllow} label="그래도 등록" />
          </span>
        </div>
      ) : null}

      {d.data.mode === 'sell' ? (
        <div style={{ marginTop: 10 }}>
          {x.cands?.codeMissing ? (
            <div className="draft-note warn">
              <Icon name="alert" size={16} /> 재고번호 {d.data.target}를 보유 재고에서 찾지 못했어요. 아래에서 골라 주세요.
            </div>
          ) : null}
          {x.needsTarget && !x.cands?.codeMissing ? (
            <div className="draft-note warn">
              <Icon name="search" size={16} />
              {ranked.length ? '비슷한 물건이 여럿이거나 조건이 달라 자동으로 고르지 않았어요. 판매한 물건을 골라 주세요.' : '맞는 보유 물건이 없어요. 먼저 매입을 등록해 주세요.'}
            </div>
          ) : null}
          {(showAll ? ranked : ranked.slice(0, 3)).map((r) => {
            const c = calc.byId.get(r.item.id);
            const on = x.target === r.item.id;
            return (
              <button key={r.item.id} className={`cand ${on ? 'on' : ''}`} onClick={() => pick(on && d.targetItemId ? null : r.item.id)}>
                <Thumb item={r.item} size={36} />
                <span className="grow" style={{ minWidth: 0 }}>
                  <b className="ellipsis" style={{ display: 'block', fontSize: 14 }}>
                    {itemLabel(r.item)}
                  </b>
                  <span className="faint" style={{ fontSize: 12 }}>
                    <span className="code">{r.item.code}</span> · 원가 <Money value={c?.totalCost ?? 0} /> · {c?.heldDays ?? 0}일째
                    {r.conflicts.length ? <span className="loss"> · {r.conflicts.join('·')} 다름</span> : null}
                  </span>
                </span>
                <span className="score">{on ? (d.targetItemId ? '선택됨' : '자동') : `${Math.round(r.score * 100)}%`}</span>
              </button>
            );
          })}
          {ranked.length > 3 ? (
            <button className="link-btn" style={{ marginTop: 6 }} onClick={() => setShowAll(!showAll)}>
              {showAll ? '접기' : `후보 ${ranked.length - 3}개 더`}
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="draft-actions">
        <button className="btn xs ghost" onClick={() => ui.openSheet(({ close }) => <EditDraft close={close} d={d} />)}>
          <Icon name="edit" size={15} /> 고치기
        </button>
        <button className="btn xs ghost" onClick={onDismiss}>
          <Icon name="trash" size={15} /> 버리기
        </button>
        {d.raw ? (
          <details className="raw">
            <summary>원문</summary>
            <pre>{d.raw}</pre>
          </details>
        ) : null}
      </div>
    </div>
  );
}

function EditDraft({ close, d }: { close: () => void; d: InboxDraft }) {
  const { repo, data } = useLedger();
  const ui = useUI();
  const [v, setV] = useState<DraftData>(structuredClone(d.data));
  const [err, setErr] = useState<string | null>(null);
  const set = (p: Partial<DraftData>) => setV((x) => ({ ...x, ...p }) as DraftData);
  const save = async () => {
    try {
      await updateDraft(repo, d.id, d.rev, v);
      close();
      ui.toast('초안을 고쳤어요');
    } catch (e) {
      setErr(errorMessage(e));
    }
  };
  return (
    <SheetFrame title={`${MODE[v.mode].label} 초안 고치기`}>
      <div className="sheet-body">
        <Field label="이름">
          <input className="input" value={v.name} onChange={(e) => set({ name: e.target.value })} />
        </Field>
        {v.mode === 'add' ? (
          <>
            <Field label="매입가">
              <MoneyInput value={v.buyPrice ?? null} onChange={(n) => set({ buyPrice: n ?? undefined })} units={false} />
            </Field>
            <div className="grid2">
              <Field label="매입일">
                <input type="date" className="input" value={v.buyDate ?? ''} onChange={(e) => set({ buyDate: e.target.value || undefined })} />
              </Field>
              <Field label="매입처">
                <input className="input" value={v.buyFrom ?? ''} onChange={(e) => set({ buyFrom: e.target.value || undefined })} />
              </Field>
            </div>
            <Field label="분류">
              <select className="select" value={v.categoryId ?? ''} onChange={(e) => set({ categoryId: e.target.value || undefined })}>
                <option value="">자동</option>
                {data.categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </Field>
            <div className="switch-row">
              <span style={{ fontWeight: 650 }}>실사용</span>
              <Switch on={v.usage === 'personal'} onChange={(p) => set({ usage: p ? 'personal' : 'resale' })} label="실사용" />
            </div>
          </>
        ) : v.mode === 'sell' ? (
          <>
            <Field label="판매가">
              <MoneyInput value={v.sellPrice ?? null} onChange={(n) => set({ sellPrice: n ?? undefined })} units={false} />
            </Field>
            <div className="grid2">
              <Field label="판매일">
                <input type="date" className="input" value={v.sellDate ?? ''} onChange={(e) => set({ sellDate: e.target.value || undefined })} />
              </Field>
              <Field label="거래처">
                <input className="input" value={v.sellTo ?? ''} onChange={(e) => set({ sellTo: e.target.value || undefined })} />
              </Field>
            </div>
            <Field label="재고번호(있으면)">
              <input className="input mono" value={v.target ?? ''} onChange={(e) => set({ target: e.target.value.trim() || undefined })} placeholder="N-0012" />
            </Field>
          </>
        ) : (
          <>
            <Field label="금액">
              <MoneyInput value={v.amount ?? null} onChange={(n) => set({ amount: n ?? undefined })} units={false} />
            </Field>
            <Field label="날짜">
              <input type="date" className="input" value={v.date ?? ''} onChange={(e) => set({ date: e.target.value || undefined })} />
            </Field>
          </>
        )}
        <Field label="메모">
          <input className="input" value={v.memo ?? ''} onChange={(e) => set({ memo: e.target.value || undefined })} />
        </Field>
        {err ? <div className="field-error">{err}</div> : null}
      </div>
      <div className="sheet-foot">
        <AsyncButton onClick={save}>초안 저장</AsyncButton>
      </div>
    </SheetFrame>
  );
}
