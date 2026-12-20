/** 물건 관련 시트: 판매, 판매 수정, 정보 수정, 비용, 반품, 조정 */
import { useMemo, useState } from 'react';
import { SheetFrame, useUI } from '../app/ui';
import { useLedger } from '../app/ledger';
import { go } from '../app/router';
import { Icon } from '../ui/Icon';
import { AsyncButton, Check, Chips, Field, Money, MoneyInput, SmallMoney, Switch, Thumb, errorMessage, pctText, useDebounced } from '../ui/kit';
import { todayISO, fmtDate } from '../domain/dates';
import { channelCosts, simulateSale, type ItemCalc } from '../domain/calc';
import { itemLabel, rankCandidates } from '../domain/match';
import { fmtNum, fmtSigned } from '../domain/money';
import type { CostKind, Item } from '../domain/types';
import { COST_LABEL } from '../domain/types';
import { CostEditor } from './record';

type UIApi = ReturnType<typeof useUI>;

export function undoToast(ui: UIApi, repo: { undo: (b: string) => Promise<unknown> }, msg: string, batchId: string, extra?: { label: string; run: () => void }) {
  ui.toast(msg, {
    action: extra ?? {
      label: '되돌리기',
      run: () =>
        repo
          .undo(batchId)
          .then(() => ui.toast('되돌렸어요'))
          .catch((e) => ui.toast(errorMessage(e), { kind: 'error' })),
    },
  });
}

// ───────────── 판매 ─────────────

export function openSell(ui: UIApi, opts: { itemId?: string; query?: string; price?: number | null; channel?: string; edit?: boolean }) {
  ui.openSheet(({ close }) => <SellSheet close={close} {...opts} />);
}

function SellSheet({ close, itemId, query, price: price0, channel: ch0, edit }: { close: () => void; itemId?: string; query?: string; price?: number | null; channel?: string; edit?: boolean }) {
  const { calc } = useLedger();
  const [picked, setPicked] = useState<string | undefined>(itemId);
  const c = picked ? calc.byId.get(picked) : undefined;
  if (!c) return <PickItem query={query ?? ''} onPick={setPicked} />;
  return <SellForm close={close} c={c} price0={price0 ?? null} ch0={ch0} edit={!!edit} onRepick={itemId ? undefined : () => setPicked(undefined)} />;
}

function PickItem({ query, onPick }: { query: string; onPick: (id: string) => void }) {
  const { calc } = useLedger();
  const [q, setQ] = useState(query);
  const dq = useDebounced(q, 120);
  const list = useMemo(() => {
    const held = calc.held.map((h) => h.item);
    if (!dq.trim()) return [...calc.held].sort((a, b) => (b.item.status === 'listed' ? 1 : 0) - (a.item.status === 'listed' ? 1 : 0) || b.heldDays - a.heldDays).map((h) => ({ c: h, conflicts: [] as string[] }));
    return rankCandidates(dq, held, 30).map((r) => ({ c: calc.byId.get(r.item.id)!, conflicts: r.conflicts }));
  }, [dq, calc]);
  return (
    <SheetFrame title="어떤 물건을 팔았나요?">
      <div className="sheet-body">
        <div className="input-wrap" style={{ marginBottom: 12 }}>
          <span className="prefix-icon">
            <Icon name="search" size={18} />
          </span>
          <input className="input with-icon" placeholder="이름·재고번호로 찾기" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
        </div>
        {list.length === 0 ? <p className="field-hint">맞는 보유 물건이 없어요.</p> : null}
        {list.map(({ c, conflicts }) => (
          <button key={c.item.id} className="item-row tap" onClick={() => onPick(c.item.id)} style={{ background: 'var(--surface-2)' }}>
            <Thumb item={c.item} size={42} />
            <span className="m">
              <span className="n">
                <span className="ellipsis">{itemLabel(c.item)}</span>
              </span>
              <span className="s">
                <span className="code">{c.item.code}</span>
                <span className="dot">{c.heldDays}일째</span>
                {conflicts.length ? <span className="dot warn">{conflicts.join('·')} 다름</span> : null}
              </span>
            </span>
            <span className="r">
              <b>
                <Money value={c.totalCost} />
              </b>
              <small className="muted">원가</small>
            </span>
          </button>
        ))}
      </div>
    </SheetFrame>
  );
}

function SellForm({ close, c, price0, ch0, edit, onRepick }: { close: () => void; c: ItemCalc; price0: number | null; ch0?: string; edit: boolean; onRepick?: () => void }) {
  const { repo, data, calc } = useLedger();
  const ui = useUI();
  const it = c.item;
  const sale = edit ? it.sale : undefined;
  const findCh = (name?: string) => data.channels.find((x) => x.name === name);
  const [price, setPrice] = useState<number | null>(sale?.price ?? price0 ?? it.prices.ask ?? it.prices.expected ?? null);
  const [date, setDate] = useState(sale?.date ?? todayISO());
  const [channel, setChannel] = useState<string>(sale?.channel ?? ch0 ?? data.channels[0]?.name ?? '');
  const [auto, setAuto] = useState(!sale);
  const initial = (): Array<{ kind: CostKind; amount: number | null }> => {
    if (sale) return sale.costs.map((x) => ({ kind: x.kind, amount: x.amount }));
    return [];
  };
  const [costs, setCosts] = useState(initial);
  const [err, setErr] = useState<string | null>(null);

  const chCosts = channelCosts(findCh(channel), price ?? 0);
  const autoCosts: Array<{ kind: CostKind; amount: number | null }> = [
    ...(chCosts.fee ? [{ kind: 'fee' as CostKind, amount: chCosts.fee }] : []),
    ...(chCosts.shipping ? [{ kind: 'shipping' as CostKind, amount: chCosts.shipping }] : []),
  ];
  const allCosts = auto ? [...autoCosts, ...costs] : costs;
  const costTotal = allCosts.reduce((a, x) => a + (x.amount ?? 0), 0);
  const lot = it.lotId ? calc.lots.get(it.lotId) : null;
  const sim = price !== null ? simulateSale(c, price, costTotal, lot) : null;

  const save = async () => {
    setErr(null);
    if (price === null) return setErr('판매가를 입력해 주세요.');
    const payload = { date, price, channel, costs: allCosts.filter((x) => x.amount).map((x) => ({ kind: x.kind, amount: x.amount! })) };
    try {
      if (edit) {
        await repo.updateSale(it.id, it.rev, payload);
        close();
        ui.toast('판매 기록을 고쳤어요');
      } else {
        const { batchId } = await repo.sell(it.id, it.rev, payload);
        close();
        undoToast(ui, repo, `판매 기록 · ${sim ? fmtSigned(sim.profit) : ''}원`, batchId);
      }
    } catch (e) {
      setErr(errorMessage(e));
    }
  };

  return (
    <SheetFrame title={edit ? '판매 수정' : '판매 기록'}>
      <div className="sheet-body">
        <div className="item-row" style={{ background: 'var(--surface-2)', animation: 'none' }}>
          <Thumb item={it} size={44} />
          <span className="m">
            <span className="n">
              <span className="ellipsis">{itemLabel(it)}</span>
            </span>
            <span className="s">
              <span className="code">{it.code}</span>
              <span className="dot">
                원가 <Money value={c.totalCost} />
              </span>
              <span className="dot">{c.heldDays}일 보유</span>
            </span>
          </span>
          {onRepick ? (
            <button className="btn xs soft" onClick={onRepick}>
              바꾸기
            </button>
          ) : null}
        </div>
        <div style={{ height: 14 }} />
        <Field label="판매가">
          <MoneyInput value={price} onChange={setPrice} autoFocus />
        </Field>
        <div className="chips" style={{ marginTop: -6, marginBottom: 14 }}>
          {(
            [
              ['희망가', it.prices.ask],
              ['예상가', it.prices.expected],
              ['최저가', it.prices.floor],
            ] as const
          )
            .filter(([, v]) => v)
            .map(([l, v]) => (
              <button key={l} className={`chip sm ${price === v ? 'on' : ''}`} onClick={() => setPrice(v!)}>
                {l} {fmtNum(v!)}
              </button>
            ))}
        </div>
        <div className="grid2">
          <Field label="판매일">
            <input type="date" className="input" value={date} max={todayISO()} onChange={(e) => setDate(e.target.value || todayISO())} />
          </Field>
          <Field label="거래처">
            <input className="input" value={channel} onChange={(e) => setChannel(e.target.value)} list="channels" />
            <datalist id="channels">
              {data.channels.map((x) => (
                <option key={x.id} value={x.name} />
              ))}
            </datalist>
          </Field>
        </div>
        <div className="field" style={{ marginTop: -6 }}>
          <Chips value={channel} onChange={(v) => setChannel(v ?? '')} options={data.channels.map((x) => [x.name, x.name])} />
        </div>
        {auto && autoCosts.length ? (
          <div className="banner neutral" style={{ marginBottom: 12 }}>
            <Icon name="bolt" size={18} />
            <span className="grow">
              {channel} 자동 비용: {autoCosts.map((x) => `${COST_LABEL[x.kind]} ${fmtNum(x.amount!)}원`).join(' · ')}
            </span>
            <button
              className="btn xs soft"
              onClick={() => {
                setCosts([...autoCosts, ...costs]);
                setAuto(false);
              }}
            >
              직접 수정
            </button>
          </div>
        ) : null}
        <CostEditor costs={costs} onChange={setCosts} label="판매 비용" kinds={['shipping', 'fee', 'inspection', 'other']} />

        {sim ? (
          <div className="result-card">
            <div className="kv-row">
              <span className="k">실수령</span>
              <span className="v">
                <Money value={sim.proceeds} unit />
              </span>
            </div>
            <div className="kv-row">
              <span className="k">원가{c.allocShared || c.ownCosts ? ' (비용 포함)' : ''}</span>
              <span className="v">
                <Money value={c.totalCost} unit />
              </span>
            </div>
            <div className="kv-row total">
              <span className="k">이번 판매 수익</span>
              <span className="v big">
                <Money value={sim.profit} signed unit tone="auto" />
              </span>
            </div>
            <div className="field-hint" style={{ marginTop: 6 }}>
              수익률 {pctText(sim.roi)}
              {c.totalCost === 0 ? ' · 원가 0원(사은품)이라 수익률은 계산하지 않아요' : ''}
              {lot && sim.lotUnrecoveredAfter !== null ? ` · 판매 후 묶음 미회수 ${fmtNum(sim.lotUnrecoveredAfter)}원` : ''}
            </div>
            {sim.profit < 0 ? (
              <div className="field-hint loss" style={{ marginTop: 4 }}>
                손실 거래예요. 그대로 기록하면 통계에 손실로 반영돼요.
              </div>
            ) : null}
          </div>
        ) : null}
        {err ? <div className="field-error" role="alert">{err}</div> : null}
      </div>
      <div className="sheet-foot">
        <AsyncButton onClick={save}>{edit ? '판매 수정 저장' : '판매 저장'}</AsyncButton>
      </div>
    </SheetFrame>
  );
}

// ───────────── 정보 수정 ─────────────

export function openEditItem(ui: UIApi, item: Item) {
  ui.openSheet(({ close }) => <EditSheet close={close} item={item} />);
}

function EditSheet({ close, item }: { close: () => void; item: Item }) {
  const { repo, data } = useLedger();
  const ui = useUI();
  const [s, setS] = useState({
    name: item.name,
    spec: item.spec ?? '',
    color: item.color ?? '',
    storage: item.storage ?? '',
    condition: item.condition ?? '',
    serial: item.serial ?? '',
    categoryId: item.categoryId,
    personal: item.usage === 'personal',
    buyDate: item.buy.date,
    buyPrice: item.buy.price as number | null,
    source: item.buy.source ?? '',
    ask: item.prices.ask ?? null,
    expected: item.prices.expected ?? null,
    floor: item.prices.floor ?? null,
    expectedSellCost: item.expectedSellCost ?? null,
    memo: item.memo ?? '',
    url: item.url ?? '',
  });
  const set = <K extends keyof typeof s>(k: K, v: (typeof s)[K]) => setS((p) => ({ ...p, [k]: v }));
  const [err, setErr] = useState<string | null>(null);
  const inLot = !!item.lotId;
  const save = async () => {
    setErr(null);
    if (s.buyPrice === null) return setErr('매입가를 입력해 주세요(0원 가능).');
    try {
      const { batchId } = await repo.updateItem(item.id, item.rev, {
        name: s.name,
        spec: s.spec,
        color: s.color,
        storage: s.storage,
        condition: s.condition,
        serial: s.serial,
        categoryId: s.categoryId,
        usage: s.personal ? 'personal' : 'resale',
        buy: { date: s.buyDate, price: inLot ? item.buy.price : s.buyPrice, source: s.source.trim() || undefined },
        prices: { ask: s.ask ?? undefined, expected: s.expected ?? undefined, floor: s.floor ?? undefined },
        expectedSellCost: s.expectedSellCost ?? undefined,
        memo: s.memo,
        url: s.url,
      });
      close();
      undoToast(ui, repo, '저장했어요', batchId);
    } catch (e) {
      setErr(errorMessage(e));
    }
  };
  return (
    <SheetFrame title="정보 수정">
      <div className="sheet-body">
        <Field label="물건">
          <input className="input" value={s.name} onChange={(e) => set('name', e.target.value)} />
        </Field>
        <div className="field">
          <Chips value={s.categoryId} onChange={(v) => v && set('categoryId', v)} options={data.categories.map((c) => [c.id, c.name])} />
        </div>
        <div className="grid2">
          <Field label="상세·스펙">
            <input className="input" value={s.spec} onChange={(e) => set('spec', e.target.value)} />
          </Field>
          <Field label="상태·등급">
            <input className="input" value={s.condition} onChange={(e) => set('condition', e.target.value)} />
          </Field>
          <Field label="색상">
            <input className="input" value={s.color} onChange={(e) => set('color', e.target.value)} />
          </Field>
          <Field label="용량">
            <input className="input" value={s.storage} onChange={(e) => set('storage', e.target.value)} />
          </Field>
        </div>
        <Field label="일련번호">
          <input className="input" value={s.serial} onChange={(e) => set('serial', e.target.value)} />
        </Field>
        <div className="card" style={{ padding: '4px 16px', marginBottom: 14 }}>
          <div className="switch-row">
            <span style={{ fontWeight: 650 }}>실사용 기기</span>
            <Switch on={s.personal} onChange={(v) => set('personal', v)} label="실사용" />
          </div>
        </div>
        <Field label="매입가" hint={inLot ? '묶음 물건의 원가는 묶음 화면의 배분에서 정해져요.' : undefined}>
          {inLot ? <input className="input" disabled value="묶음 배분" /> : <MoneyInput value={s.buyPrice} onChange={(v) => set('buyPrice', v)} units={false} />}
        </Field>
        <div className="grid2">
          <Field label="매입일">
            <input type="date" className="input" value={s.buyDate} onChange={(e) => set('buyDate', e.target.value || s.buyDate)} />
          </Field>
          <Field label="매입처">
            <input className="input" value={s.source} onChange={(e) => set('source', e.target.value)} />
          </Field>
        </div>
        <div className="grid3">
          <Field label="희망가">
            <SmallMoney value={s.ask} onChange={(v) => set('ask', v)} />
          </Field>
          <Field label="예상가">
            <SmallMoney value={s.expected} onChange={(v) => set('expected', v)} />
          </Field>
          <Field label="최저가">
            <SmallMoney value={s.floor} onChange={(v) => set('floor', v)} />
          </Field>
        </div>
        <Field label="예상 판매 비용" hint="수수료·택배비 예상. 재고 예상이익 계산에 써요.">
          <SmallMoney value={s.expectedSellCost} onChange={(v) => set('expectedSellCost', v)} />
        </Field>
        <Field label="링크">
          <input className="input" inputMode="url" value={s.url} onChange={(e) => set('url', e.target.value)} placeholder="https://" />
        </Field>
        <Field label="메모">
          <textarea className="textarea" value={s.memo} onChange={(e) => set('memo', e.target.value)} />
        </Field>
        {err ? <div className="field-error" role="alert">{err}</div> : null}
      </div>
      <div className="sheet-foot">
        <AsyncButton onClick={save}>저장</AsyncButton>
      </div>
    </SheetFrame>
  );
}

// ───────────── 비용 추가 ─────────────

export function openAddCost(ui: UIApi, item: Item) {
  ui.openSheet(({ close }) => <CostSheet close={close} item={item} />);
}

function CostSheet({ close, item }: { close: () => void; item: Item }) {
  const { repo } = useLedger();
  const ui = useUI();
  const [kind, setKind] = useState<CostKind>('shipping');
  const [amount, setAmount] = useState<number | null>(null);
  const [date, setDate] = useState(todayISO());
  const [memo, setMemo] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    if (!amount) return setErr('금액을 입력해 주세요.');
    try {
      const { batchId } = await repo.addCost(item.id, item.rev, { kind, amount, date, memo: memo || undefined });
      close();
      undoToast(ui, repo, `${COST_LABEL[kind]} ${fmtNum(amount)}원을 원가에 더했어요`, batchId);
    } catch (e) {
      setErr(errorMessage(e));
    }
  };
  return (
    <SheetFrame title="비용 추가" small>
      <div className="sheet-body">
        <div className="field">
          <Chips value={kind} onChange={(v) => v && setKind(v)} wrap options={(['shipping', 'repair', 'inspection', 'parts', 'fee', 'other'] as CostKind[]).map((k) => [k, COST_LABEL[k]])} />
        </div>
        <Field label="금액">
          <MoneyInput value={amount} onChange={setAmount} autoFocus units={false} />
        </Field>
        <div className="grid2">
          <Field label="날짜">
            <input type="date" className="input" value={date} onChange={(e) => setDate(e.target.value || todayISO())} />
          </Field>
          <Field label="메모">
            <input className="input" value={memo} onChange={(e) => setMemo(e.target.value)} />
          </Field>
        </div>
        {err ? <div className="field-error">{err}</div> : null}
      </div>
      <div className="sheet-foot">
        <AsyncButton onClick={save}>원가에 더하기</AsyncButton>
      </div>
    </SheetFrame>
  );
}

// ───────────── 판매 후 조정 ─────────────

export function openAdjust(ui: UIApi, item: Item) {
  ui.openSheet(({ close }) => <AdjustSheet close={close} item={item} />);
}

function AdjustSheet({ close, item }: { close: () => void; item: Item }) {
  const { repo } = useLedger();
  const ui = useUI();
  const [amount, setAmount] = useState<number | null>(null);
  const [date, setDate] = useState(todayISO());
  const [memo, setMemo] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    if (!amount) return setErr('금액을 입력해 주세요.');
    try {
      const { batchId } = await repo.addAdjustment(item.id, item.rev, { amount, date, memo: memo || undefined });
      close();
      undoToast(ui, repo, `실수령에서 ${fmtNum(amount)}원을 뺐어요`, batchId);
    } catch (e) {
      setErr(errorMessage(e));
    }
  };
  return (
    <SheetFrame title="판매 후 조정" small>
      <div className="sheet-body">
        <p className="field-hint" style={{ marginTop: 0, marginBottom: 14 }}>
          부분 환불·사후 네고처럼 판매 뒤에 돌려준 금액이에요. 판매는 유지되고 실수령만 줄어요.
        </p>
        <Field label="돌려준 금액">
          <MoneyInput value={amount} onChange={setAmount} autoFocus units={false} />
        </Field>
        <div className="grid2">
          <Field label="날짜">
            <input type="date" className="input" value={date} onChange={(e) => setDate(e.target.value || todayISO())} />
          </Field>
          <Field label="사유">
            <input className="input" value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="액정 기스 네고" />
          </Field>
        </div>
        {err ? <div className="field-error">{err}</div> : null}
      </div>
      <div className="sheet-foot">
        <AsyncButton onClick={save}>조정 저장</AsyncButton>
      </div>
    </SheetFrame>
  );
}

// ───────────── 반품 ─────────────

export function openReturn(ui: UIApi, item: Item) {
  ui.openSheet(({ close }) => <ReturnSheet close={close} item={item} />);
}

function ReturnSheet({ close, item }: { close: () => void; item: Item }) {
  const { repo } = useLedger();
  const ui = useUI();
  const sale = item.sale!;
  const [date, setDate] = useState(todayISO());
  const [refunded, setRefunded] = useState<Set<string>>(new Set());
  const [extra, setExtra] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const kept = sale.costs.filter((c) => !refunded.has(c.id)).reduce((a, c) => a + c.amount, 0) + (extra ?? 0);
  const save = async () => {
    try {
      const { batchId } = await repo.returnSale(item.id, item.rev, {
        date,
        refundedCostIds: [...refunded],
        extraCosts: extra ? [{ kind: 'shipping', amount: extra }] : [],
        reason: reason || undefined,
      });
      close();
      undoToast(ui, repo, kept ? `반품 처리 · ${fmtNum(kept)}원은 원가로 남겼어요` : '반품 처리했어요', batchId);
    } catch (e) {
      setErr(errorMessage(e));
    }
  };
  return (
    <SheetFrame title="실제 반품">
      <div className="sheet-body">
        <div className="banner neutral">
          <Icon name="info" size={18} />
          <span className="grow">
            판매는 있었고 물건이 돌아왔어요. 돌려받지 못한 비용은 물건 원가로 남아 다음 판매 수익에 반영돼요. 실수로 입력한 판매는 ‘판매 취소’를 쓰세요.
          </span>
        </div>
        <Field label="반품일">
          <input type="date" className="input" value={date} onChange={(e) => setDate(e.target.value || todayISO())} />
        </Field>
        {sale.costs.length ? (
          <div className="field">
            <span className="label" style={{ fontSize: 13, fontWeight: 620, color: 'var(--ink-2)' }}>
              판매 때 낸 비용 — 돌려받은 것만 체크
            </span>
            <div className="card flat" style={{ padding: '2px 14px' }}>
              {sale.costs.map((c) => (
                <div className="switch-row" key={c.id}>
                  <span>
                    {COST_LABEL[c.kind]} <b className="num">{fmtNum(c.amount)}원</b>
                  </span>
                  <Check
                    on={refunded.has(c.id)}
                    label="돌려받음"
                    onChange={(v) => {
                      const n = new Set(refunded);
                      if (v) n.add(c.id);
                      else n.delete(c.id);
                      setRefunded(n);
                    }}
                  />
                </div>
              ))}
            </div>
          </div>
        ) : null}
        <Field label="반품 배송비 (내가 낸 것)">
          <SmallMoney value={extra} onChange={setExtra} />
        </Field>
        <Field label="사유">
          <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="구매자 단순 변심" />
        </Field>
        <div className="result-card">
          <div className="kv-row total">
            <span className="k">원가에 남는 비용</span>
            <span className="v">
              <Money value={kept} unit />
            </span>
          </div>
        </div>
        {err ? <div className="field-error">{err}</div> : null}
      </div>
      <div className="sheet-foot">
        <AsyncButton onClick={save}>반품 처리</AsyncButton>
      </div>
    </SheetFrame>
  );
}

// ───────────── 판매 취소 ─────────────

export async function cancelSaleFlow(ui: UIApi, repo: { cancelSale: (id: string, rev: number) => Promise<{ batchId: string }>; undo: (b: string) => Promise<unknown> }, item: Item) {
  const ok = await ui.confirm({
    title: '판매를 취소할까요?',
    body: (
      <>
        판매가 <b>없던 일</b>이 돼요. 판매가·판매 비용이 통계에서 빠지고 물건은 보유로 돌아가요({fmtDate(item.sale?.date)} 판매 기록은 이력에 남아요).
        <br />
        실제로 물건이 돌아왔고 비용을 돌려받지 못했다면 <b>반품</b>을 쓰세요.
      </>
    ),
    ok: '판매 취소',
    danger: true,
  });
  if (!ok) return;
  try {
    const { batchId } = await repo.cancelSale(item.id, item.rev);
    undoToast(ui, repo, '판매를 취소했어요', batchId);
  } catch (e) {
    ui.toast(errorMessage(e), { kind: 'error' });
  }
}

export async function duplicateFlow(ui: UIApi, repo: { duplicateItem: (id: string) => Promise<{ result: Item; batchId: string }>; undo: (b: string) => Promise<unknown> }, item: Item) {
  try {
    const { result, batchId } = await repo.duplicateItem(item.id);
    ui.toast(`${result.code}로 복제했어요`, {
      action: { label: '열기', run: () => go(`/item/${result.id}`) },
    });
    void batchId;
  } catch (e) {
    ui.toast(errorMessage(e), { kind: 'error' });
  }
}
