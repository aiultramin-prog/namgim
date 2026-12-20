/** 기록(+) 시트: 빠른 매입, 묶음 매입, 지출, AI 붙여넣기, 한 줄 입력 */
import { useEffect, useMemo, useState } from 'react';
import { SheetFrame, useUI } from '../app/ui';
import { useLedger } from '../app/ledger';
import { go } from '../app/router';
import { prefs } from '../app/prefs';
import { Icon } from '../ui/Icon';
import { AsyncButton, Chips, Field, MoneyInput, Seg, SmallMoney, Switch, errorMessage } from '../ui/kit';
import { todayISO } from '../domain/dates';
import { guessCategory } from '../domain/defaults';
import { extractCaptures, parseOneLine } from '../domain/capture';
import { buildWeights, splitByWeights } from '../domain/calc';
import { fmtNum } from '../domain/money';
import type { AllocMethod, CostKind, DraftData, Expense, LotRole } from '../domain/types';
import { ALLOC_LABEL, COST_LABEL } from '../domain/types';
import { addCaptures } from '../data/inbox';
import { openSell } from './item';

type UIApi = ReturnType<typeof useUI>;

export function openRecordMenu(ui: UIApi) {
  ui.openSheet(({ close }) => <RecordMenu close={close} ui={ui} />);
}

function RecordMenu({ close, ui }: { close: () => void; ui: UIApi }) {
  const { data, calc } = useLedger();
  const [line, setLine] = useState('');
  const parsed = useMemo(() => parseOneLine(line, data.channels.map((c) => c.name)), [line, data.channels]);
  const next = (fn: () => void) => {
    close();
    setTimeout(fn, 200);
  };
  const runLine = () => {
    if (!parsed) return;
    if (parsed.mode === 'add') next(() => openBuy(ui, { draft: parsed }));
    else if (parsed.mode === 'expense') next(() => openExpense(ui, { draft: parsed }));
    else next(() => openSell(ui, { query: parsed.name, price: parsed.sellPrice ?? null, channel: parsed.sellTo }));
  };
  return (
    <SheetFrame title="기록하기">
      <div className="sheet-body">
        <div className="oneline">
          <div className="input-wrap grow">
            <span className="prefix-icon">
              <Icon name="bolt" size={18} />
            </span>
            <input
              className="input with-icon"
              placeholder="맥북에어 M2 95 당근 택배4천"
              value={line}
              onChange={(e) => setLine(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && runLine()}
              enterKeyHint="go"
              aria-label="한 줄 입력"
            />
          </div>
          <button className="btn dark" style={{ height: 52, width: 56, padding: 0 }} disabled={!line.trim()} onClick={runLine} aria-label="한 줄 입력 해석">
            <Icon name="arrowRight" />
          </button>
        </div>
        {line.trim() && parsed ? (
          <div className="field-hint" style={{ margin: '-6px 4px 14px' }}>
            {parsed.mode === 'add' ? '매입' : parsed.mode === 'sell' ? '판매' : '지출'}
            {' · '}
            {parsed.name || '이름 없음'}
            {parsed.mode === 'add' && parsed.buyPrice ? ` · ${fmtNum(parsed.buyPrice)}원` : ''}
            {parsed.mode === 'sell' && parsed.sellPrice ? ` · ${fmtNum(parsed.sellPrice)}원` : ''}
            {parsed.mode === 'add' && parsed.buyFrom ? ` · ${parsed.buyFrom}` : ''}
            {' — 엔터를 누르면 확인 화면으로'}
          </div>
        ) : null}
        <div className="record-grid">
          <button className="record-tile primary" onClick={() => next(() => openBuy(ui))}>
            <span className="ic">
              <Icon name="cart" />
            </span>
            <span>
              <b>매입</b>
              <small>샀어요</small>
            </span>
          </button>
          <button className="record-tile" onClick={() => next(() => openSell(ui, {}))} disabled={!calc.held.length}>
            <span className="ic">
              <Icon name="tag" />
            </span>
            <span>
              <b>판매</b>
              <small>보유 {calc.held.length}개 중에서</small>
            </span>
          </button>
          <button className="record-tile" onClick={() => next(() => openLot(ui))}>
            <span className="ic">
              <Icon name="layers" />
            </span>
            <span>
              <b>묶음 매입</b>
              <small>여러 개를 한 번에</small>
            </span>
          </button>
          <button className="record-tile" onClick={() => next(() => openExpense(ui, {}))}>
            <span className="ic">
              <Icon name="receipt" />
            </span>
            <span>
              <b>지출</b>
              <small>포장재·교통비</small>
            </span>
          </button>
        </div>
        <button className="list-row" style={{ background: 'var(--surface)', borderRadius: 20, marginTop: 10 }} onClick={() => next(() => openPaste(ui))}>
          <span className="lead">
            <Icon name="clipboard" size={20} />
          </span>
          <span className="grow">
            <span className="t">AI 답변 붙여넣기</span>
            <span className="s" style={{ display: 'block' }}>
              링크·등록코드·요약을 받은함으로
            </span>
          </span>
          <span className="end">
            <Icon name="chevron" size={18} />
          </span>
        </button>
      </div>
    </SheetFrame>
  );
}

// ───────────── 빠른 매입 ─────────────

interface BuyState {
  name: string;
  categoryId: string | null;
  catTouched: boolean;
  price: number | null;
  date: string;
  source: string;
  personal: boolean;
  listed: boolean;
  more: boolean;
  spec: string;
  color: string;
  storage: string;
  condition: string;
  costs: Array<{ kind: CostKind; amount: number | null }>;
  expected: number | null;
  ask: number | null;
  floor: number | null;
  memo: string;
  gifts: string[];
}

function emptyBuy(): BuyState {
  return {
    name: '',
    categoryId: null,
    catTouched: false,
    price: null,
    date: todayISO(),
    source: '',
    personal: false,
    listed: false,
    more: false,
    spec: '',
    color: '',
    storage: '',
    condition: '',
    costs: [],
    expected: null,
    ask: null,
    floor: null,
    memo: '',
    gifts: [],
  };
}

export function openBuy(ui: UIApi, opts: { draft?: DraftData } = {}) {
  ui.openSheet(({ close }) => <BuySheet close={close} draft={opts.draft} />);
}

function BuySheet({ close, draft }: { close: () => void; draft?: DraftData }) {
  const { repo, data, kind } = useLedger();
  const { toast } = useUI();
  const key = `buy:${kind}`;
  const [restored, setRestored] = useState(false);
  const [s, setS] = useState<BuyState>(() => {
    if (draft && draft.mode === 'add') {
      return {
        ...emptyBuy(),
        name: draft.name,
        price: draft.buyPrice ?? null,
        date: draft.buyDate ?? todayISO(),
        source: draft.buyFrom ?? '',
        categoryId: draft.categoryId ?? null,
        costs: draft.costs.map((c) => ({ kind: c.kind === 'v1' ? 'other' : c.kind, amount: c.amount })),
        more: draft.costs.length > 0,
      };
    }
    const saved = prefs.draft<BuyState>(key);
    if (saved && (saved.name || saved.price)) {
      setTimeout(() => setRestored(true));
      return saved;
    }
    return emptyBuy();
  });
  useEffect(() => {
    prefs.setDraft(key, s.name || s.price ? s : null);
  }, [s, key]);
  const set = <K extends keyof BuyState>(k: K, v: BuyState[K]) => setS((p) => ({ ...p, [k]: v }));
  const cat = s.catTouched ? s.categoryId : s.categoryId ?? (s.name ? guessCategory(s.name) : null);
  const sources = useMemo(() => {
    const recent = [...new Set(data.items.slice(-40).reverse().map((i) => i.buy.source).filter(Boolean) as string[])];
    return [...new Set([...data.channels.map((c) => c.name), ...recent])].slice(0, 10);
  }, [data.items, data.channels]);
  const [err, setErr] = useState<string | null>(null);

  const save = async () => {
    setErr(null);
    if (!s.name.trim()) return setErr('물건 이름을 입력해 주세요.');
    if (s.price === null) return setErr('매입가를 입력해 주세요. 사은품이면 0원으로 적어 주세요.');
    try {
      const { result } = await repo.createItem({
        name: s.name,
        categoryId: cat ?? 'other',
        usage: s.personal ? 'personal' : 'resale',
        status: s.listed ? 'listed' : 'stock',
        buy: { date: s.date, price: s.price, source: s.source || undefined },
        spec: s.spec,
        color: s.color,
        storage: s.storage,
        condition: s.condition,
        costs: s.costs.filter((c) => c.amount).map((c) => ({ kind: c.kind, amount: c.amount! })),
        prices: { expected: s.expected ?? undefined, ask: s.ask ?? undefined, floor: s.floor ?? undefined },
        memo: s.memo,
        gifts: s.gifts.filter((g) => g.trim()).map((name) => ({ name, categoryId: guessCategory(name) === 'other' ? 'accessory' : guessCategory(name) })),
      });
      prefs.setDraft(key, null);
      close();
      const main = result[0];
      toast(`${main.code} 저장했어요${result.length > 1 ? ` · 사은품 ${result.length - 1}개 연결` : ''}`, {
        action: { label: '보기', run: () => go(`/item/${main.id}`) },
      });
    } catch (e) {
      setErr(errorMessage(e));
    }
  };

  return (
    <SheetFrame title="매입 기록">
      <div className="sheet-body">
        {restored ? (
          <div className="banner neutral">
            <Icon name="restore" size={18} />
            <span className="grow">작성하던 내용을 불러왔어요</span>
            <button className="btn xs soft" onClick={() => { setS(emptyBuy()); setRestored(false); }}>
              새로 쓰기
            </button>
          </div>
        ) : null}
        <Field label="물건" htmlFor="buy-name">
          <input id="buy-name" className="input" placeholder="예: 아이폰 15 프로 256" value={s.name} onChange={(e) => set('name', e.target.value)} autoFocus={!draft} autoComplete="off" />
        </Field>
        <div className="field">
          <Chips
            value={cat}
            onChange={(v) => setS((p) => ({ ...p, categoryId: v, catTouched: true }))}
            options={data.categories.map((c) => [c.id, c.name])}
          />
        </div>
        <Field label="매입가">
          <MoneyInput value={s.price} onChange={(v) => set('price', v)} />
        </Field>
        <div className="grid2">
          <Field label="매입일">
            <input type="date" className="input" value={s.date} max={todayISO()} onChange={(e) => set('date', e.target.value || todayISO())} />
          </Field>
          <Field label="매입처">
            <input className="input" placeholder="당근" value={s.source} onChange={(e) => set('source', e.target.value)} list="sources" />
            <datalist id="sources">
              {sources.map((x) => (
                <option key={x} value={x} />
              ))}
            </datalist>
          </Field>
        </div>
        <div className="chips" style={{ marginTop: -6, marginBottom: 12 }}>
          {sources.slice(0, 6).map((x) => (
            <button key={x} type="button" className={`chip sm ${s.source === x ? 'on' : ''}`} onClick={() => set('source', s.source === x ? '' : x)}>
              {x}
            </button>
          ))}
        </div>
        <div className="card" style={{ padding: '4px 16px' }}>
          <div className="switch-row">
            <span>
              <b style={{ fontWeight: 650 }}>실사용</b>
              <span className="field-hint" style={{ display: 'block' }}>
                직접 쓰는 기기 — 체감가에 반영
              </span>
            </span>
            <Switch on={s.personal} onChange={(v) => set('personal', v)} label="실사용" />
          </div>
          <div className="divider" style={{ margin: 0 }} />
          <div className="switch-row">
            <span style={{ fontWeight: 650 }}>바로 판매중으로</span>
            <Switch on={s.listed} onChange={(v) => set('listed', v)} label="판매중" />
          </div>
        </div>

        <button className="btn ghost block" style={{ marginTop: 8 }} onClick={() => set('more', !s.more)}>
          {s.more ? '간단히' : '상세·비용·사은품 더 입력'}
          <Icon name={s.more ? 'up' : 'down'} size={18} />
        </button>

        {s.more ? (
          <div style={{ marginTop: 8 }}>
            <div className="grid2">
              <Field label="상세·스펙">
                <input className="input" placeholder="16GB · 512GB" value={s.spec} onChange={(e) => set('spec', e.target.value)} />
              </Field>
              <Field label="상태·등급">
                <input className="input" placeholder="A급 · 배터리 92%" value={s.condition} onChange={(e) => set('condition', e.target.value)} />
              </Field>
              <Field label="색상">
                <input className="input" value={s.color} onChange={(e) => set('color', e.target.value)} />
              </Field>
              <Field label="용량">
                <input className="input" placeholder="256GB" value={s.storage} onChange={(e) => set('storage', e.target.value)} />
              </Field>
            </div>
            <CostEditor costs={s.costs} onChange={(c) => set('costs', c)} />
            <div className="grid3">
              <Field label="예상 판매가">
                <SmallMoney value={s.expected} onChange={(v) => set('expected', v)} />
              </Field>
              <Field label="희망가">
                <SmallMoney value={s.ask} onChange={(v) => set('ask', v)} />
              </Field>
              <Field label="최저가">
                <SmallMoney value={s.floor} onChange={(v) => set('floor', v)} />
              </Field>
            </div>
            <Field label="사은품" hint="함께 받은 물건은 0원으로 같은 묶음에 연결돼요">
              <div className="col">
                {s.gifts.map((g, i) => (
                  <div className="row" key={i}>
                    <input className="input sm" value={g} placeholder="예: 매직 키보드" onChange={(e) => set('gifts', s.gifts.map((x, j) => (j === i ? e.target.value : x)))} />
                    <button className="icon-btn" onClick={() => set('gifts', s.gifts.filter((_, j) => j !== i))} aria-label="사은품 빼기">
                      <Icon name="close" size={18} />
                    </button>
                  </div>
                ))}
                <button className="btn soft sm" onClick={() => set('gifts', [...s.gifts, ''])}>
                  <Icon name="gift" size={18} /> 사은품 추가
                </button>
              </div>
            </Field>
            <Field label="메모">
              <textarea className="textarea" value={s.memo} onChange={(e) => set('memo', e.target.value)} placeholder="일련번호 끝자리, 하자 등" />
            </Field>
          </div>
        ) : null}
        {err ? <div className="field-error" role="alert">{err}</div> : null}
      </div>
      <div className="sheet-foot">
        <AsyncButton onClick={save}>저장</AsyncButton>
      </div>
    </SheetFrame>
  );
}

export function CostEditor({
  costs,
  onChange,
  label = '부대비용',
  kinds = ['shipping', 'fee', 'repair', 'inspection', 'parts', 'other'],
}: {
  costs: Array<{ kind: CostKind; amount: number | null }>;
  onChange: (c: Array<{ kind: CostKind; amount: number | null }>) => void;
  label?: string;
  kinds?: CostKind[];
}) {
  // 방금 추가한 줄의 금액 칸으로 바로 이동
  const [focusIdx, setFocusIdx] = useState(-1);
  return (
    <div className="field">
      <span className="label" style={{ fontSize: 13, fontWeight: 620, color: 'var(--ink-2)' }}>
        {label}
      </span>
      {costs.map((c, i) => (
        <div className="row" key={i}>
          <select className="select sm" style={{ width: 128 }} value={c.kind} onChange={(e) => onChange(costs.map((x, j) => (j === i ? { ...x, kind: e.target.value as CostKind } : x)))}>
            {kinds.map((k) => (
              <option key={k} value={k}>
                {COST_LABEL[k]}
              </option>
            ))}
          </select>
          <div className="grow">
            <SmallMoney autoFocus={i === focusIdx} value={c.amount} onChange={(v) => onChange(costs.map((x, j) => (j === i ? { ...x, amount: v } : x)))} />
          </div>
          <button className="icon-btn" onClick={() => onChange(costs.filter((_, j) => j !== i))} aria-label="비용 빼기">
            <Icon name="close" size={18} />
          </button>
        </div>
      ))}
      <div className="chips wrap">
        {kinds.slice(0, 4).map((k) => (
          <button key={k} type="button" className="chip sm" onClick={() => {
              setFocusIdx(costs.length);
              onChange([...costs, { kind: k, amount: null }]);
            }}>
            <Icon name="plus" size={14} stroke={2.4} /> {COST_LABEL[k]}
          </button>
        ))}
      </div>
    </div>
  );
}

// ───────────── 묶음 매입 ─────────────

interface LotMemberState {
  name: string;
  categoryId: string;
  role: LotRole;
  expected: number | null;
  ratio: string;
  manual: number | null;
}

export function openLot(ui: UIApi) {
  ui.openSheet(({ close }) => <LotSheet close={close} />);
}

function LotSheet({ close }: { close: () => void }) {
  const { repo, data } = useLedger();
  const { toast } = useUI();
  const [name, setName] = useState('');
  const [date, setDate] = useState(todayISO());
  const [source, setSource] = useState('');
  const [total, setTotal] = useState<number | null>(null);
  const [shared, setShared] = useState<Array<{ kind: CostKind; amount: number | null }>>([]);
  const [method, setMethod] = useState<AllocMethod>('main');
  const [members, setMembers] = useState<LotMemberState[]>([
    { name: '', categoryId: 'laptop', role: 'main', expected: null, ratio: '', manual: null },
    { name: '', categoryId: 'accessory', role: 'gift', expected: null, ratio: '', manual: null },
  ]);
  const [err, setErr] = useState<string | null>(null);
  const upd = (i: number, patch: Partial<LotMemberState>) => setMembers((m) => m.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  const preview = useMemo(() => {
    const ids = members.map((_, i) => `m${i}`);
    const weights = buildWeights(
      method,
      members.map((m, i) => ({ id: ids[i], role: m.role, expected: m.expected ?? undefined, ratio: parseFloat(m.ratio) || 0, manual: m.manual ?? 0 })),
    );
    const mainIdx = Math.max(0, members.findIndex((m) => m.role === 'main'));
    const w = ids.map((id) => [id, weights[id]] as [string, number]);
    const p = splitByWeights(total ?? 0, w, ids[mainIdx]);
    const sh = splitByWeights(shared.reduce((a, c) => a + (c.amount ?? 0), 0), w, ids[mainIdx]);
    return ids.map((id) => (p.get(id) ?? 0) + (sh.get(id) ?? 0));
  }, [members, method, total, shared]);

  const ratioSum = members.reduce((a, m) => a + (parseFloat(m.ratio) || 0), 0);
  const manualSum = members.reduce((a, m) => a + (m.manual ?? 0), 0);

  const save = async () => {
    setErr(null);
    if (total === null) return setErr('묶음 총액을 입력해 주세요.');
    if (members.some((m) => !m.name.trim())) return setErr('물건 이름을 모두 입력해 주세요.');
    try {
      const { result } = await repo.createLot({
        name,
        buyDate: date,
        source,
        totalPrice: total,
        sharedCosts: shared.filter((c) => c.amount).map((c) => ({ kind: c.kind, amount: c.amount! })),
        method,
        members: members.map((m) => ({
          name: m.name,
          categoryId: m.categoryId,
          role: m.role,
          expected: m.expected ?? undefined,
          ratio: parseFloat(m.ratio) || 0,
          manual: m.manual ?? 0,
        })),
      });
      close();
      toast(`${result.lot.code} 묶음 · ${result.items.length}개 저장했어요`, { action: { label: '보기', run: () => go(`/lot/${result.lot.id}`) } });
    } catch (e) {
      setErr(errorMessage(e));
    }
  };

  return (
    <SheetFrame title="묶음 매입">
      <div className="sheet-body">
        <Field label="묶음 이름">
          <input className="input" placeholder="예: 사무실 정리 묶음" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="묶음 총액">
          <MoneyInput value={total} onChange={setTotal} />
        </Field>
        <div className="grid2">
          <Field label="매입일">
            <input type="date" className="input" value={date} max={todayISO()} onChange={(e) => setDate(e.target.value || todayISO())} />
          </Field>
          <Field label="매입처">
            <input className="input" value={source} onChange={(e) => setSource(e.target.value)} placeholder="중고나라" />
          </Field>
        </div>
        <CostEditor costs={shared} onChange={setShared} label="공통 비용 (같은 비율로 배분)" kinds={['shipping', 'fee', 'other']} />

        <div className="section-head" style={{ marginTop: 8 }}>
          <h2>물건</h2>
        </div>
        {members.map((m, i) => (
          <div className="card" key={i} style={{ padding: 14, marginBottom: 8 }}>
            <div className="row">
              <input className="input sm grow" placeholder={i === 0 ? '본체 이름' : '구성품·사은품 이름'} value={m.name} onChange={(e) => upd(i, { name: e.target.value, categoryId: guessCategory(e.target.value) === 'other' ? m.categoryId : guessCategory(e.target.value) })} />
              {members.length > 1 ? (
                <button className="icon-btn" onClick={() => setMembers(members.filter((_, j) => j !== i))} aria-label="물건 빼기">
                  <Icon name="close" size={18} />
                </button>
              ) : null}
            </div>
            <div className="row" style={{ marginTop: 8 }}>
              <Seg
                value={m.role}
                onChange={(v) => setMembers(members.map((x, j) => (j === i ? { ...x, role: v } : v === 'main' && x.role === 'main' ? { ...x, role: 'part' } : x)))}
                options={[
                  ['main', '본체'],
                  ['part', '구성품'],
                  ['gift', '사은품'],
                ]}
              />
              <select className="select sm" style={{ width: 120 }} value={m.categoryId} onChange={(e) => upd(i, { categoryId: e.target.value })}>
                {data.categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="row" style={{ marginTop: 8 }}>
              {method === 'ratio' ? (
                <div className="input-wrap grow">
                  <input className="input sm" inputMode="decimal" placeholder="비율" value={m.ratio} onChange={(e) => upd(i, { ratio: e.target.value })} />
                  <span className="suffix" style={{ right: 12 }}>%</span>
                </div>
              ) : method === 'manual' ? (
                <div className="grow">
                  <SmallMoney value={m.manual} onChange={(v) => upd(i, { manual: v })} placeholder="배분 금액" />
                </div>
              ) : (
                <div className="grow">
                  <SmallMoney value={m.expected} onChange={(v) => upd(i, { expected: v })} placeholder="예상 판매가" />
                </div>
              )}
              <div style={{ width: 120, textAlign: 'right' }}>
                <div className="label">배분 원가</div>
                <b className="num">{fmtNum(preview[i] ?? 0)}</b>
              </div>
            </div>
          </div>
        ))}
        <button className="btn soft sm block" onClick={() => setMembers([...members, { name: '', categoryId: 'accessory', role: 'part', expected: null, ratio: '', manual: null }])}>
          <Icon name="plus" size={16} /> 물건 추가
        </button>

        <div className="field" style={{ marginTop: 18 }}>
          <span className="label" style={{ fontSize: 13, fontWeight: 620, color: 'var(--ink-2)' }}>
            원가 배분
          </span>
          <Chips value={method} onChange={(v) => v && setMethod(v)} wrap options={(['main', 'expected', 'equal', 'ratio', 'manual'] as AllocMethod[]).map((k) => [k, ALLOC_LABEL[k]])} />
          <div className="field-hint">
            {method === 'main' && '본체가 총액을 모두 갖고 구성품·사은품은 0원이에요. 나중에 바꿀 수 있어요(첫 판매 전까지).'}
            {method === 'expected' && '예상 판매가 비율로 나눠요. 사은품은 0원.'}
            {method === 'equal' && '사은품을 뺀 물건에 똑같이 나눠요.'}
            {method === 'ratio' && `비율 합 ${ratioSum}% — 100%가 되어야 해요.`}
            {method === 'manual' && `입력 합 ${fmtNum(manualSum)}원 / 총액 ${fmtNum(total ?? 0)}원`}
            {' 남는 1원 단위는 본체에 붙어요.'}
          </div>
        </div>
        {err ? <div className="field-error" role="alert">{err}</div> : null}
      </div>
      <div className="sheet-foot">
        <AsyncButton onClick={save}>묶음 저장</AsyncButton>
      </div>
    </SheetFrame>
  );
}

// ───────────── 지출 ─────────────

export function openExpense(ui: UIApi, opts: { expense?: Expense; draft?: DraftData }) {
  ui.openSheet(({ close }) => <ExpenseSheet close={close} expense={opts.expense} draft={opts.draft} />);
}

function ExpenseSheet({ close, expense, draft }: { close: () => void; expense?: Expense; draft?: DraftData }) {
  const { repo, data } = useLedger();
  const ui = useUI();
  const d = draft?.mode === 'expense' ? draft : undefined;
  const [date, setDate] = useState(expense?.date ?? d?.date ?? todayISO());
  const [name, setName] = useState(expense?.name ?? d?.name ?? '');
  const [amount, setAmount] = useState<number | null>(expense?.amount ?? d?.amount ?? null);
  const [memo, setMemo] = useState(expense?.memo ?? '');
  const [err, setErr] = useState<string | null>(null);
  const frequent = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of data.expenses) if (!e.deletedAt) m.set(e.name, (m.get(e.name) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([n]) => n);
  }, [data.expenses]);

  const save = async () => {
    setErr(null);
    if (amount === null) return setErr('금액을 입력해 주세요.');
    try {
      if (expense) await repo.updateExpense(expense.id, expense.rev, { date, name, amount, memo });
      else await repo.createExpense({ date, name, amount, memo });
      close();
      ui.toast(expense ? '지출을 고쳤어요' : '지출을 기록했어요');
    } catch (e) {
      setErr(errorMessage(e));
    }
  };
  const del = async () => {
    if (!expense) return;
    try {
      const { batchId } = await repo.deleteExpense(expense.id, expense.rev);
      close();
      ui.toast('지출을 휴지통으로 옮겼어요', { action: { label: '되돌리기', run: () => repo.undo(batchId).catch((e) => ui.toast(errorMessage(e), { kind: 'error' })) } });
    } catch (e) {
      setErr(errorMessage(e));
    }
  };
  return (
    <SheetFrame title={expense ? '지출 수정' : '지출 기록'}>
      <div className="sheet-body">
        <Field label="항목">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="포장재" autoFocus={!expense} />
        </Field>
        {frequent.length ? (
          <div className="chips" style={{ marginTop: -8, marginBottom: 14 }}>
            {frequent.map((f) => (
              <button key={f} className={`chip sm ${name === f ? 'on' : ''}`} onClick={() => setName(f)}>
                {f}
              </button>
            ))}
          </div>
        ) : null}
        <Field label="금액">
          <MoneyInput value={amount} onChange={setAmount} />
        </Field>
        <Field label="날짜">
          <input type="date" className="input" value={date} onChange={(e) => setDate(e.target.value || todayISO())} />
        </Field>
        <Field label="메모">
          <input className="input" value={memo} onChange={(e) => setMemo(e.target.value)} />
        </Field>
        <p className="field-hint">물건에 딸린 비용(택배비·수리비)은 그 물건의 비용으로 넣어 주세요. 같은 돈이 두 번 계산되지 않아요.</p>
        {err ? <div className="field-error" role="alert">{err}</div> : null}
      </div>
      <div className="sheet-foot">
        <div className="btn-row">
          {expense ? (
            <AsyncButton className="btn danger" onClick={del}>
              삭제
            </AsyncButton>
          ) : null}
          <AsyncButton className="btn primary" onClick={save}>
            저장
          </AsyncButton>
        </div>
      </div>
    </SheetFrame>
  );
}

// ───────────── AI 붙여넣기 ─────────────

export function openPaste(ui: UIApi) {
  ui.openSheet(({ close }) => <PasteSheet close={close} />);
}

function PasteSheet({ close }: { close: () => void }) {
  const { repo } = useLedger();
  const { toast } = useUI();
  const [text, setText] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const caps = useMemo(() => (text.trim() ? extractCaptures(text) : []), [text]);
  const count = caps.reduce((a, c) => a + c.drafts.length, 0);
  const fromClipboard = async () => {
    setErr(null);
    try {
      const t = await navigator.clipboard.readText();
      if (!t.trim()) setErr('클립보드가 비어 있어요.');
      setText(t);
    } catch {
      setErr('클립보드를 읽을 권한이 없어요. 아래 칸에 직접 붙여넣어 주세요.');
    }
  };
  const save = async () => {
    if (!count) return setErr('등록할 거래를 찾지 못했어요. 링크·등록코드·"키: 값" 형식을 붙여넣어 주세요.');
    const { result } = await addCaptures(repo, caps, 'paste');
    close();
    toast(result.added.length ? `받은함에 ${result.added.length}건 넣었어요${result.skipped ? ` · 중복 ${result.skipped}건 제외` : ''}` : '이미 받은함에 있는 거래예요');
    go('/inbox');
  };
  return (
    <SheetFrame title="AI 답변 붙여넣기">
      <div className="sheet-body">
        <button className="btn dark block" onClick={fromClipboard}>
          <Icon name="clipboard" size={20} /> 클립보드에서 가져오기
        </button>
        <div className="field" style={{ marginTop: 14 }}>
          <textarea className="textarea" style={{ minHeight: 160 }} value={text} onChange={(e) => setText(e.target.value)} placeholder={'AI 답변을 그대로 붙여넣으세요.\n링크 여러 개, 등록코드(JSON), "모델명: …" 요약 모두 인식해요.'} />
          <div className="field-hint">
            {text.trim() ? (count ? `거래 ${count}건을 찾았어요 — 받은함에서 확인 후 등록해요` : '아직 거래를 찾지 못했어요') : '바로 저장되지 않아요. 받은함에서 미리 보고 고른 것만 등록돼요.'}
          </div>
        </div>
        {err ? <div className="field-error" role="alert">{err}</div> : null}
      </div>
      <div className="sheet-foot">
        <AsyncButton onClick={save} disabled={!count}>
          받은함에 넣기{count ? ` (${count}건)` : ''}
        </AsyncButton>
      </div>
    </SheetFrame>
  );
}
