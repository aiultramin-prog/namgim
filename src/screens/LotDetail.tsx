/** 묶음: 회수 진행 · 구성원 · 원가 배분(첫 판매 후 잠금) */
import { useMemo, useState } from 'react';
import { useLedger } from '../app/ledger';
import { SheetFrame, useUI } from '../app/ui';
import { back, go } from '../app/router';
import { Icon } from '../ui/Icon';
import { AsyncButton, Chips, Empty, Field, Gauge, Money, MoneyInput, SmallMoney, StatusPill, Thumb, errorMessage } from '../ui/kit';
import { buildWeights, splitByWeights, type LotCalc } from '../domain/calc';
import { fmtDate } from '../domain/dates';
import { fmtNum } from '../domain/money';
import { itemLabel } from '../domain/match';
import { ALLOC_LABEL, COST_LABEL, type AllocMethod, type CostKind } from '../domain/types';
import { LockedError } from '../data/tx';
import { undoToast } from '../sheets/item';
import { CostEditor } from '../sheets/record';
import { openAddMember } from './ItemDetail';

export function LotScreen({ id }: { id: string }) {
  const { calc, repo } = useLedger();
  const ui = useUI();
  const lc = calc.lots.get(id);
  if (!lc) {
    return (
      <div className="screen narrow">
        <header className="topbar">
          <button className="icon-btn back-btn" onClick={() => back('/stock')} aria-label="뒤로">
            <Icon name="back" />
          </button>
        </header>
        <Empty icon="layers" title="묶음을 찾을 수 없어요" body="삭제된 묶음은 휴지통에서 복원할 수 있어요.">
          <button className="btn soft sm" onClick={() => go('/more/trash')}>
            휴지통
          </button>
        </Empty>
      </div>
    );
  }
  const lot = lc.lot;
  const main = lc.members.find((m) => m.item.lotRole === 'main') ?? lc.members[0];

  const del = async () => {
    const ok = await ui.confirm({
      title: '묶음 전체를 휴지통으로 옮길까요?',
      body: `구성원 ${lc.members.length}개가 함께 옮겨져요. 판매 기록이 있는 물건도 계산에서 빠져요. 휴지통에서 복원할 수 있어요.`,
      ok: '휴지통으로',
      danger: true,
    });
    if (!ok) return;
    try {
      const { batchId } = await repo.deleteLot(lot.id, lot.rev);
      undoToast(ui, repo, '묶음을 휴지통으로 옮겼어요', batchId);
      back('/stock');
    } catch (e) {
      ui.toast(errorMessage(e), { kind: 'error' });
    }
  };

  return (
    <div className="screen narrow">
      <header className="topbar">
        <button className="icon-btn back-btn" onClick={() => back('/stock')} aria-label="뒤로">
          <Icon name="back" />
        </button>
        <span className="code">{lot.code}</span>
        <button className="icon-btn" onClick={() => openLotEdit(ui, lc)} aria-label="묶음 수정">
          <Icon name="edit" size={20} />
        </button>
      </header>

      <div className="kicker">묶음 매입 · {fmtDate(lot.buyDate, 'long')}{lot.source ? ` · ${lot.source}` : ''}</div>
      <h1 className="detail-title" style={{ marginTop: 4 }}>
        {lot.name}
      </h1>

      <div className="big-result" style={{ marginTop: 16 }}>
        <div className="between">
          <span className="label">{lc.surplus ? '원금을 넘겨 회수' : '미회수 원금'}</span>
          <span className="pill outline">{Math.round(lc.progress * 100)}% 회수</span>
        </div>
        <div className={`v num ${lc.surplus ? 'gain' : ''}`}>
          <Money value={lc.surplus || lc.unrecovered} />
          <span className="unit">원</span>
        </div>
        <Gauge value={lc.progress} />
        <div className="lot-stats">
          <div>
            <small>총 투입</small>
            <b className="num">
              <Money value={lc.totalCost} />
            </b>
          </div>
          <div>
            <small>회수(실수령)</small>
            <b className="num">
              <Money value={lc.recovered} />
            </b>
          </div>
          <div>
            <small>확정수익</small>
            <b className="num">
              <Money value={lc.realizedProfit} signed tone="auto" />
            </b>
          </div>
          <div>
            <small>남은 재고 원가</small>
            <b className="num">
              <Money value={lc.remainingStockCost} />
            </b>
          </div>
        </div>
      </div>

      {main && main.bodyFelt !== null && main.linkedProfit ? (
        <div className="felt-note" style={{ marginTop: 10 }}>
          <span>본체 체감가 · {main.item.name}</span>
          <b>
            <Money value={main.bodyFelt} unit />
          </b>
          <small>
            본체 원가 {fmtNum(main.totalCost)}원 − 구성품 확정수익 {fmtNum(main.linkedProfit)}원. 표시 전용 — 누적 수익에 다시 더하지 않아요.
          </small>
        </div>
      ) : null}

      <section className="section">
        <div className="section-head">
          <h2>구성원 {lc.members.length}</h2>
          <button className="link" onClick={() => main && openAddMember(ui, main.item)}>
            <Icon name="plus" size={14} stroke={2.4} /> 추가
          </button>
        </div>
        {lc.members.map((m) => (
          <button key={m.item.id} className="item-row tap" onClick={() => go(`/item/${m.item.id}`)}>
            <Thumb item={m.item} size={44} />
            <span className="m">
              <span className="n">
                <span className="ellipsis">{itemLabel(m.item)}</span>
              </span>
              <span className="s">
                <span className="code">{m.item.code}</span>
                <span className="dot">{m.item.lotRole === 'main' ? '본체' : m.item.lotRole === 'gift' ? '사은품' : '구성품'}</span>
                <span className="dot">
                  <StatusPill status={m.item.status} />
                </span>
              </span>
            </span>
            <span className="r">
              {m.sold ? (
                <>
                  <b>
                    <Money value={m.profit} signed tone="auto" />
                  </b>
                  <small className="muted">
                    원가 <Money value={m.totalCost} />
                  </small>
                </>
              ) : (
                <>
                  <b>
                    <Money value={m.totalCost} />
                  </b>
                  <small className="muted">배분 원가</small>
                </>
              )}
            </span>
          </button>
        ))}
      </section>

      <section className="section">
        <div className="section-head">
          <h2>원가 배분</h2>
          <button className="link" onClick={() => openRealloc(ui, lc)}>
            {lc.locked ? <Icon name="lock" size={13} /> : null} 바꾸기
          </button>
        </div>
        <div className="card">
          <div className="kv-row">
            <span className="k">방식</span>
            <span className="v">{ALLOC_LABEL[lot.allocation.method]}</span>
          </div>
          <div className="kv-row">
            <span className="k">묶음 총액</span>
            <span className="v">
              <Money value={lot.totalPrice} unit />
            </span>
          </div>
          {lot.sharedCosts.map((c) => (
            <div className="kv-row" key={c.id}>
              <span className="k">공통 {COST_LABEL[c.kind]}</span>
              <span className="v">
                <Money value={c.amount} unit />
              </span>
            </div>
          ))}
          <div className="divider" />
          {lc.members.map((m) => (
            <div className="kv-row" key={m.item.id}>
              <span className="k ellipsis">{m.item.name}</span>
              <span className="v">
                <Money value={m.allocPrice} />
                {m.allocShared ? (
                  <span className="faint">
                    {' '}
                    + <Money value={m.allocShared} />
                  </span>
                ) : null}
                원
              </span>
            </div>
          ))}
          {lc.locked ? (
            <p className="field-hint" style={{ marginBottom: 0 }}>
              <Icon name="lock" size={12} /> 첫 판매 이후라 배분이 잠겨 있어요. 바꾸면 이미 판매한 물건의 수익도 바뀌어요.
            </p>
          ) : (
            <p className="field-hint" style={{ marginBottom: 0 }}>남는 1원 단위는 본체에 붙어요. 첫 판매 뒤에는 기본으로 잠겨요.</p>
          )}
        </div>
      </section>

      {lot.memo ? <div className="memo card">{lot.memo}</div> : null}

      <button className="btn ghost block loss" style={{ marginTop: 24 }} onClick={del}>
        <Icon name="trash" size={18} /> 묶음 전체 휴지통으로
      </button>
    </div>
  );
}

// ───────────── 배분 바꾸기 ─────────────

function openRealloc(ui: ReturnType<typeof useUI>, lc: LotCalc) {
  ui.openSheet(({ close }) => <ReallocSheet close={close} lotId={lc.lot.id} />);
}

function ReallocSheet({ close, lotId }: { close: () => void; lotId: string }) {
  const { calc, repo } = useLedger();
  const ui = useUI();
  const lc = calc.lots.get(lotId)!;
  const lot = lc.lot;
  const [method, setMethod] = useState<AllocMethod>(lot.allocation.method);
  const [vals, setVals] = useState<Record<string, { expected: number | null; ratio: string; manual: number | null }>>(() =>
    Object.fromEntries(
      lc.members.map((m) => [
        m.item.id,
        {
          expected: m.item.prices.expected ?? null,
          ratio: lot.allocation.method === 'ratio' ? String((lot.allocation.weights[m.item.id] ?? 0) / 100) : '',
          manual: lot.allocation.method === 'manual' ? lot.allocation.weights[m.item.id] ?? 0 : m.allocPrice,
        },
      ]),
    ),
  );
  const [err, setErr] = useState<string | null>(null);
  const inputs = lc.members.map((m) => ({
    id: m.item.id,
    role: m.item.lotRole ?? 'part',
    expected: vals[m.item.id].expected ?? undefined,
    ratio: parseFloat(vals[m.item.id].ratio) || 0,
    manual: vals[m.item.id].manual ?? 0,
  }));
  const preview = useMemo(() => {
    const w = buildWeights(method, inputs);
    const mainId = lc.members.find((m) => m.item.lotRole === 'main')?.item.id ?? lc.members[0]?.item.id ?? '';
    // 삭제된 구성원 몫까지 포함한 기존 가중치 중 남은 구성원만 미리보기
    const pairs = lc.members.map((m) => [m.item.id, w[m.item.id] ?? 0] as [string, number]);
    const p = splitByWeights(lot.totalPrice, pairs, mainId);
    const sh = splitByWeights(lot.sharedCosts.reduce((a, c) => a + c.amount, 0), pairs, mainId);
    return new Map(lc.members.map((m) => [m.item.id, (p.get(m.item.id) ?? 0) + (sh.get(m.item.id) ?? 0)]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [method, vals, lc]);

  const save = async (force = false) => {
    setErr(null);
    try {
      const { batchId } = await repo.reallocateLot(
        lot.id,
        lot.rev,
        method,
        inputs.map(({ id, expected, ratio, manual }) => ({ id, expected, ratio, manual })),
        { force },
      );
      close();
      undoToast(ui, repo, '원가 배분을 바꿨어요', batchId);
    } catch (e) {
      if (e instanceof LockedError) {
        const ok = await ui.confirm({
          title: '판매된 물건이 있어요',
          body: '첫 판매 이후 배분은 잠겨 있어요. 바꾸면 이미 확정된 판매 수익과 월별 통계가 함께 바뀌어요. 그래도 바꿀까요?',
          ok: '그래도 바꾸기',
          danger: true,
        });
        if (ok) return save(true);
        return;
      }
      setErr(errorMessage(e));
    }
  };
  const ratioSum = inputs.reduce((a, x) => a + x.ratio, 0);
  const manualSum = inputs.reduce((a, x) => a + x.manual, 0);
  return (
    <SheetFrame title="원가 배분 바꾸기">
      <div className="sheet-body">
        {lc.locked ? (
          <div className="banner warn">
            <Icon name="lock" size={18} />
            <span className="grow">첫 판매 이후라 잠겨 있어요. 저장할 때 한 번 더 확인해요.</span>
          </div>
        ) : null}
        <div className="field">
          <Chips value={method} onChange={(v) => v && setMethod(v)} wrap options={(['main', 'expected', 'equal', 'ratio', 'manual'] as AllocMethod[]).map((k) => [k, ALLOC_LABEL[k]])} />
        </div>
        {lc.members.map((m) => (
          <div className="card flat realloc-row" key={m.item.id}>
            <div className="grow" style={{ minWidth: 0 }}>
              <b className="ellipsis" style={{ display: 'block' }}>
                {m.item.name}
              </b>
              <small className="muted">
                {m.item.lotRole === 'main' ? '본체' : m.item.lotRole === 'gift' ? '사은품' : '구성품'}
                {m.sold ? ' · 판매완료' : ''}
              </small>
            </div>
            <div style={{ width: 128 }}>
              {method === 'expected' ? (
                <SmallMoney value={vals[m.item.id].expected} onChange={(v) => setVals({ ...vals, [m.item.id]: { ...vals[m.item.id], expected: v } })} placeholder="예상가" />
              ) : method === 'ratio' ? (
                <div className="input-wrap">
                  <input
                    className="input sm num"
                    inputMode="decimal"
                    value={vals[m.item.id].ratio}
                    onChange={(e) => setVals({ ...vals, [m.item.id]: { ...vals[m.item.id], ratio: e.target.value } })}
                    style={{ textAlign: 'right', paddingRight: 30 }}
                    aria-label={`${m.item.name} 비율`}
                  />
                  <span className="suffix" style={{ right: 12 }}>%</span>
                </div>
              ) : method === 'manual' ? (
                <SmallMoney value={vals[m.item.id].manual} onChange={(v) => setVals({ ...vals, [m.item.id]: { ...vals[m.item.id], manual: v } })} />
              ) : null}
            </div>
            <div className="num" style={{ width: 92, textAlign: 'right', fontWeight: 700 }}>
              {fmtNum(preview.get(m.item.id) ?? 0)}
            </div>
          </div>
        ))}
        <p className="field-hint">
          {method === 'ratio' ? `비율 합 ${ratioSum}% (100%가 되어야 해요) · ` : ''}
          {method === 'manual' ? `입력 합 ${fmtNum(manualSum)}원 / 총액 ${fmtNum(lot.totalPrice)}원 · ` : ''}
          오른쪽 숫자는 공통 비용까지 포함한 배분 원가예요.
        </p>
        {err ? <div className="field-error">{err}</div> : null}
      </div>
      <div className="sheet-foot">
        <AsyncButton onClick={() => save(false)}>배분 저장</AsyncButton>
      </div>
    </SheetFrame>
  );
}

// ───────────── 묶음 수정 ─────────────

function openLotEdit(ui: ReturnType<typeof useUI>, lc: LotCalc) {
  ui.openSheet(({ close }) => <LotEditSheet close={close} lotId={lc.lot.id} />);
}

function LotEditSheet({ close, lotId }: { close: () => void; lotId: string }) {
  const { calc, repo } = useLedger();
  const ui = useUI();
  const lc = calc.lots.get(lotId)!;
  const lot = lc.lot;
  const [name, setName] = useState(lot.name);
  const [date, setDate] = useState(lot.buyDate);
  const [source, setSource] = useState(lot.source ?? '');
  const [total, setTotal] = useState<number | null>(lot.totalPrice);
  const [shared, setShared] = useState<Array<{ kind: CostKind; amount: number | null }>>(lot.sharedCosts.map((c) => ({ kind: c.kind, amount: c.amount })));
  const [memo, setMemo] = useState(lot.memo ?? '');
  const [err, setErr] = useState<string | null>(null);
  const moneyChanged = total !== lot.totalPrice || JSON.stringify(shared) !== JSON.stringify(lot.sharedCosts.map((c) => ({ kind: c.kind, amount: c.amount })));
  const save = async (force = false) => {
    setErr(null);
    if (total === null) return setErr('묶음 총액을 입력해 주세요.');
    try {
      const patch: Parameters<typeof repo.updateLot>[2] = { name, buyDate: date, source, memo };
      if (moneyChanged) {
        patch.totalPrice = total;
        patch.sharedCosts = shared.filter((c) => c.amount).map((c) => ({ kind: c.kind, amount: c.amount! }));
      }
      const { batchId } = await repo.updateLot(lot.id, lot.rev, patch, { force });
      close();
      undoToast(ui, repo, '묶음을 고쳤어요', batchId);
    } catch (e) {
      if (e instanceof LockedError) {
        const ok = await ui.confirm({
          title: '판매된 물건이 있어요',
          body: '총액·공통 비용을 바꾸면 이미 판매한 물건의 원가와 수익도 바뀌어요. 그래도 바꿀까요?',
          ok: '그래도 바꾸기',
          danger: true,
        });
        if (ok) return save(true);
        return;
      }
      setErr(errorMessage(e));
    }
  };
  return (
    <SheetFrame title="묶음 수정">
      <div className="sheet-body">
        <Field label="이름">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <div className="grid2">
          <Field label="매입일">
            <input type="date" className="input" value={date} onChange={(e) => setDate(e.target.value || date)} />
          </Field>
          <Field label="매입처">
            <input className="input" value={source} onChange={(e) => setSource(e.target.value)} />
          </Field>
        </div>
        <Field label="묶음 총액" hint={lc.locked ? '첫 판매 이후라 금액을 바꾸면 한 번 더 확인해요.' : undefined}>
          <MoneyInput value={total} onChange={setTotal} units={false} />
        </Field>
        <CostEditor costs={shared} onChange={setShared} label="공통 비용" kinds={['shipping', 'fee', 'other']} />
        <Field label="메모">
          <textarea className="textarea" value={memo} onChange={(e) => setMemo(e.target.value)} />
        </Field>
        {err ? <div className="field-error">{err}</div> : null}
      </div>
      <div className="sheet-foot">
        <AsyncButton onClick={() => save(false)}>저장</AsyncButton>
      </div>
    </SheetFrame>
  );
}
