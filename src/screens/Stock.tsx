/** 재고: 목록(A) · 사진 격자(C) · 표(B, PC) + PC 분할 상세 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLedger } from '../app/ledger';
import { useUI } from '../app/ui';
import { go, parseHash } from '../app/router';
import { prefs } from '../app/prefs';
import { Icon } from '../ui/Icon';
import { Chips, Empty, Money, PhotoTile, StatusPill, Thumb, pctText, useDebounced } from '../ui/kit';
import type { ItemCalc } from '../domain/calc';
import { fmtDate } from '../domain/dates';
import { itemLabel, normalizeName } from '../domain/match';
import { fmtNum } from '../domain/money';
import { openSell } from '../sheets/item';
import { openBuy } from '../sheets/record';
import { ItemDetailView } from './ItemDetail';

type F = 'held' | 'listed' | 'reserved' | 'stock' | 'sold' | 'all';
type SortKey = 'recent' | 'old' | 'cost' | 'expProfit' | 'profit' | 'saleDate' | 'name' | 'roi';
type View = 'list' | 'grid' | 'table';

interface StockState {
  f: F;
  q: string;
  cat: string | null;
  personal: boolean;
  stale: boolean;
  noexp: boolean;
  lot: boolean;
  sort: SortKey;
  dir: 1 | -1;
}

const DEFAULT: StockState = { f: 'held', q: '', cat: null, personal: false, stale: false, noexp: false, lot: false, sort: 'recent', dir: -1 };
let remembered: StockState | null = null;

function initial(): StockState {
  const r = parseHash();
  const q = r.query;
  const has = [...q.keys()].some((k) => k !== 'focus' && k !== 'keep');
  if (!has) return remembered ?? DEFAULT;
  const f = (q.get('f') as F) || 'held';
  return {
    ...DEFAULT,
    f,
    cat: q.get('cat'),
    personal: q.get('personal') === '1',
    stale: q.get('stale') === '1',
    noexp: q.get('noexp') === '1',
    lot: q.get('lot') === '1',
    sort: q.get('stale') === '1' ? 'old' : f === 'sold' ? 'saleDate' : 'recent',
  };
}

export function Stock({ desktop }: { desktop: boolean }) {
  const { calc, data, catName } = useLedger();
  const ui = useUI();
  const [s, setS] = useState<StockState>(initial);
  const [view, setViewState] = useState<View>(() => (desktop ? prefs.stockViewDesk() : prefs.stockView() === 'table' ? 'list' : prefs.stockView()));
  const [sel, setSel] = useState<string | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const dq = useDebounced(s.q, 120);
  useEffect(() => {
    remembered = s;
  }, [s]);
  useEffect(() => {
    if (parseHash().query.get('focus')) search.current?.focus();
  }, []);
  useEffect(() => {
    setViewState(desktop ? prefs.stockViewDesk() : prefs.stockView() === 'table' ? 'list' : prefs.stockView());
  }, [desktop]);
  const setView = (v: View) => {
    setViewState(v);
    if (desktop) prefs.setStockViewDesk(v);
    else prefs.setStockView(v);
  };
  const set = (p: Partial<StockState>) => setS((x) => ({ ...x, ...p }));

  const counts = useMemo(() => {
    const c = { held: 0, listed: 0, reserved: 0, stock: 0, sold: 0, all: calc.active.length };
    for (const x of calc.active) {
      c[x.item.status]++;
      if (!x.sold) c.held++;
    }
    return c;
  }, [calc]);

  const rows = useMemo(() => {
    let list: ItemCalc[] = calc.active;
    if (s.f === 'held') list = list.filter((c) => !c.sold);
    else if (s.f !== 'all') list = list.filter((c) => c.item.status === s.f);
    if (s.cat) list = list.filter((c) => c.item.categoryId === s.cat);
    if (s.personal) list = list.filter((c) => c.item.usage === 'personal');
    if (s.stale) list = list.filter((c) => c.stale);
    if (s.noexp) list = list.filter((c) => !c.sold && c.expectedNet === null);
    if (s.lot) list = list.filter((c) => !!c.item.lotId);
    if (dq.trim()) {
      const qn = normalizeName(dq).replace(/\s/g, '');
      const code = dq.trim().toUpperCase();
      list = list.filter((c) => {
        const it = c.item;
        if (it.code.toUpperCase().includes(code)) return true;
        const hay = normalizeName([it.name, it.spec, it.color, it.storage, it.memo, it.buy.source, it.sale?.channel, catName(it.categoryId)].filter(Boolean).join(' ')).replace(/\s/g, '');
        return hay.includes(qn);
      });
    }
    const key = (c: ItemCalc): number | string => {
      switch (s.sort) {
        case 'recent':
          return c.item.buy.date + c.item.createdAt;
        case 'old':
          return c.heldDays;
        case 'cost':
          return c.totalCost;
        case 'expProfit':
          return c.sold ? c.profit : c.expectedProfit ?? -Infinity;
        case 'profit':
          return c.sold ? c.profit : -Infinity;
        case 'saleDate':
          return c.item.sale?.date ?? '';
        case 'roi':
          return c.roi ?? -Infinity;
        case 'name':
          return c.item.name;
      }
    };
    return [...list].sort((a, b) => {
      const ka = key(a);
      const kb = key(b);
      return (ka < kb ? -1 : ka > kb ? 1 : 0) * s.dir;
    });
  }, [calc, s, dq, catName]);

  const sum = useMemo(
    () => ({
      cost: rows.reduce((a, c) => a + (c.sold ? 0 : c.totalCost), 0),
      expNet: rows.reduce((a, c) => a + (c.expectedNet ?? 0), 0),
      expProfit: rows.reduce((a, c) => a + (c.expectedProfit ?? 0), 0),
      profit: rows.reduce((a, c) => a + (c.sold ? c.profit : 0), 0),
      gross: rows.reduce((a, c) => a + c.saleGross, 0),
      sold: rows.filter((c) => c.sold).length,
    }),
    [rows],
  );

  const open = (id: string) => {
    if (desktop) setSel(id);
    else go(`/item/${id}`);
  };

  const sortOptions: Array<[SortKey, string]> =
    s.f === 'sold'
      ? [
          ['saleDate', '최근 판매'],
          ['profit', '수익 큰'],
          ['roi', '수익률'],
          ['old', '오래 걸린'],
        ]
      : [
          ['recent', '최근 매입'],
          ['old', '오래 보유'],
          ['cost', '원가 큰'],
          ['expProfit', '예상이익'],
        ];

  const filtered = s.cat || s.personal || s.stale || s.noexp || s.lot || dq;
  const body =
    rows.length === 0 ? (
      <Empty icon="box" title={filtered ? '조건에 맞는 물건이 없어요' : s.f === 'sold' ? '판매한 물건이 없어요' : '보유한 물건이 없어요'}>
        {filtered ? (
          <button className="btn soft sm" onClick={() => setS({ ...DEFAULT, f: s.f })}>
            필터 지우기
          </button>
        ) : (
          <button className="btn primary sm" onClick={() => openBuy(ui)}>
            매입 기록
          </button>
        )}
      </Empty>
    ) : view === 'grid' ? (
      <Grid rows={rows} open={open} sel={sel} />
    ) : view === 'table' ? (
      <Table rows={rows} open={open} sel={sel} s={s} set={set} sum={sum} />
    ) : (
      <List rows={rows} open={open} sel={sel} />
    );

  const main = (
    <>
      <header className="topbar">
        <div>
          <div className="title">재고</div>
          <div className="sub">
            {s.f === 'sold' ? (
              <>
                판매 {sum.sold}건 · 수익 <Money value={sum.profit} signed />원
              </>
            ) : (
              <>
                {rows.length}개 · 원가 <Money value={sum.cost} />원
                {sum.expProfit ? (
                  <>
                    {' '}
                    · 예상이익 <Money value={sum.expProfit} signed />원
                  </>
                ) : null}
              </>
            )}
          </div>
        </div>
        <div className="seg icon-seg" role="tablist" aria-label="보기 방식">
          {(desktop ? (['table', 'list', 'grid'] as View[]) : (['list', 'grid'] as View[])).map((v) => (
            <button key={v} role="tab" aria-selected={view === v} className={view === v ? 'on' : ''} onClick={() => setView(v)} aria-label={v === 'table' ? '표' : v === 'grid' ? '사진' : '목록'}>
              <Icon name={v} size={18} />
            </button>
          ))}
        </div>
      </header>

      {counts.all === 0 ? (
        <Empty icon="box" title="아직 기록한 물건이 없어요" body="첫 매입을 기록하면 재고번호가 자동으로 붙어요.">
          <button className="btn primary sm" onClick={() => openBuy(ui)}>
            첫 매입 기록
          </button>
        </Empty>
      ) : (
      <>
      <div className="input-wrap" style={{ marginBottom: 12 }}>
        <span className="prefix-icon">
          <Icon name="search" size={18} />
        </span>
        <input
          id="stock-search"
          ref={search}
          className="input with-icon"
          type="search"
          placeholder="이름·재고번호·메모 검색"
          value={s.q}
          onChange={(e) => set({ q: e.target.value })}
          enterKeyHint="search"
        />
        {desktop ? <kbd className="kbd in-input">/</kbd> : null}
      </div>

      <div className="chips" style={{ marginBottom: 8 }}>
        {(
          [
            ['held', '보유중', counts.held],
            ['listed', '판매중', counts.listed],
            ['reserved', '예약중', counts.reserved],
            ['sold', '판매완료', counts.sold],
            ['all', '전체', counts.all],
          ] as Array<[F, string, number]>
        ).map(([k, l, n]) => (
          <button key={k} className={`chip ${s.f === k ? 'on' : ''}`} onClick={() => set({ f: k, sort: k === 'sold' ? 'saleDate' : s.sort === 'saleDate' || s.sort === 'profit' || s.sort === 'roi' ? 'recent' : s.sort, dir: -1 })}>
            {l}
            <span className="count">{n}</span>
          </button>
        ))}
      </div>
      <div className="chips filter-chips" style={{ marginBottom: 14 }}>
        <button className={`chip sm ${s.personal ? 'on' : ''}`} onClick={() => set({ personal: !s.personal })}>
          <Icon name="person" size={14} /> 실사용
        </button>
        <button className={`chip sm ${s.stale ? 'on' : ''}`} onClick={() => set({ stale: !s.stale, sort: !s.stale ? 'old' : s.sort })}>
          <Icon name="clock" size={14} /> 장기재고
        </button>
        <button className={`chip sm ${s.lot ? 'on' : ''}`} onClick={() => set({ lot: !s.lot })}>
          <Icon name="layers" size={14} /> 묶음
        </button>
        {s.noexp ? (
          <button className="chip sm on" onClick={() => set({ noexp: false })}>
            예상가 없음 <Icon name="close" size={12} />
          </button>
        ) : null}
        <span className="chip-sep" />
        {data.categories
          .filter((c) => calc.active.some((x) => x.item.categoryId === c.id))
          .map((c) => (
            <button key={c.id} className={`chip sm ${s.cat === c.id ? 'on' : ''}`} onClick={() => set({ cat: s.cat === c.id ? null : c.id })}>
              {c.name}
            </button>
          ))}
      </div>
      {view !== 'table' ? (
        <div className="between sort-row" style={{ marginBottom: 10 }}>
          <span className="faint count" style={{ fontSize: 12.5, fontWeight: 600 }}>
            {rows.length}개
          </span>
          <Chips value={s.sort} onChange={(v) => v && set({ sort: v, dir: v === 'name' ? 1 : -1 })} options={sortOptions} />
        </div>
      ) : null}
      {body}
      </>
      )}
    </>
  );

  if (!desktop) return <div className="screen">{main}</div>;
  return (
    <div className="screen wide">
      <div className={`split ${sel ? 'has-sel' : ''}`}>
        <div style={{ minWidth: 0 }}>{main}</div>
        <aside className="split-panel" aria-label="선택한 물건">
          {sel && calc.byId.get(sel) && !calc.byId.get(sel)!.item.deletedAt ? (
            <ItemDetailView id={sel} embedded onClose={() => setSel(null)} />
          ) : (
            <PanelSummary />
          )}
        </aside>
      </div>
    </div>
  );
}

function List({ rows, open, sel }: { rows: ItemCalc[]; open: (id: string) => void; sel: string | null }) {
  const ui = useUI();
  const { calc } = useLedger();
  return (
    <div role="list">
      {rows.slice(0, 300).map((c, i) => {
        const it = c.item;
        const lot = it.lotId ? calc.lots.get(it.lotId) : null;
        return (
          <div key={it.id} role="listitem" className={`item-row ${sel === it.id ? 'selected' : ''}`} style={{ animationDelay: `${Math.min(i, 12) * 25}ms` }}>
            <button className="row grow tap" style={{ gap: 12, minWidth: 0, textAlign: 'left' }} onClick={() => open(it.id)}>
              <Thumb item={it} size={48} />
              <span className="m">
                <span className="n">
                  <span className="ellipsis">{itemLabel(it)}</span>
                  {it.usage === 'personal' ? <span className="pill outline xs-pill">실사용</span> : null}
                  {lot ? <Icon name="layers" size={14} className="faint" /> : null}
                </span>
                <span className="s">
                  <span className="code">{it.code}</span>
                  {c.sold ? (
                    <>
                      <span className="dot">{fmtDate(it.sale!.date)} 판매</span>
                      {it.sale!.channel ? <span className="dot">{it.sale!.channel}</span> : null}
                    </>
                  ) : (
                    <>
                      <span className={`dot ${c.stale ? 'warn' : ''}`} style={c.stale ? { fontWeight: 700 } : undefined}>
                        {c.heldDays}일째
                      </span>
                      {it.status !== 'stock' ? <span className="dot">{it.status === 'listed' ? '판매중' : '예약중'}</span> : null}
                    </>
                  )}
                </span>
              </span>
              <span className="r">
                {c.sold ? (
                  <>
                    <b>
                      <Money value={c.profit} signed tone="auto" />
                    </b>
                    <small className="muted">
                      <Money value={c.saleGross} />에 판매
                    </small>
                  </>
                ) : (
                  <>
                    <b>
                      <Money value={c.totalCost} />
                    </b>
                    <small className={c.expectedProfit === null ? 'faint' : c.expectedProfit >= 0 ? 'gain' : 'loss'}>
                      {c.expectedProfit === null ? '예상가 없음' : <>예상 <Money value={c.expectedProfit} signed /></>}
                    </small>
                  </>
                )}
              </span>
            </button>
            {!c.sold ? (
              <button className="sell-fab" onClick={() => openSell(ui, { itemId: it.id })} aria-label={`${it.name} 판매 기록`}>
                <Icon name="tag" size={18} stroke={2} />
              </button>
            ) : null}
          </div>
        );
      })}
      {rows.length > 300 ? <p className="field-hint center">처음 300개만 보여요. 검색으로 좁혀 주세요.</p> : null}
    </div>
  );
}

function Grid({ rows, open, sel }: { rows: ItemCalc[]; open: (id: string) => void; sel: string | null }) {
  return (
    <div className="photo-grid">
      {rows.slice(0, 300).map((c, i) => {
        const it = c.item;
        const price = it.prices.ask ?? it.prices.expected;
        return (
          <button key={it.id} className={`photo-card ${sel === it.id ? 'selected' : ''}`} style={{ animationDelay: `${Math.min(i, 12) * 30}ms` }} onClick={() => open(it.id)}>
            <PhotoTile item={it}>
              {!c.sold ? <span className={`d ${c.stale ? 'old' : ''}`}>D+{c.heldDays}</span> : null}
              {it.status !== 'stock' ? (
                <span className="flag">
                  <StatusPill status={it.status} />
                </span>
              ) : it.usage === 'personal' ? (
                <span className="flag">
                  <span className="pill">실사용</span>
                </span>
              ) : null}
            </PhotoTile>
            <div className="t ellipsis">{itemLabel(it)}</div>
            {c.sold ? (
              <>
                <div className="p">
                  <Money value={c.saleGross} unit />
                </div>
                <div className="x">
                  수익 <Money value={c.profit} signed tone="auto" />
                </div>
              </>
            ) : (
              <>
                <div className="p">{price ? <Money value={price} unit /> : <span className="faint">가격 미정</span>}</div>
                <div className="x">
                  원가 <Money value={c.totalCost} />
                  {c.expectedProfit !== null ? (
                    <>
                      {' · '}
                      <Money value={c.expectedProfit} signed tone="auto" />
                    </>
                  ) : null}
                </div>
              </>
            )}
          </button>
        );
      })}
    </div>
  );
}

function Table({
  rows,
  open,
  sel,
  s,
  set,
  sum,
}: {
  rows: ItemCalc[];
  open: (id: string) => void;
  sel: string | null;
  s: StockState;
  set: (p: Partial<StockState>) => void;
  sum: { cost: number; expNet: number; expProfit: number; profit: number; gross: number; sold: number };
}) {
  const { catName } = useLedger();
  const th = (label: string, key: SortKey | null, cls = '') => (
    <th
      className={cls}
      onClick={key ? () => set({ sort: key, dir: s.sort === key ? ((-s.dir) as 1 | -1) : key === 'name' ? 1 : -1 }) : undefined}
      aria-sort={key && s.sort === key ? (s.dir === 1 ? 'ascending' : 'descending') : undefined}
    >
      {label}
      {key && s.sort === key ? <span className="sort-ic">{s.dir === 1 ? '▲' : '▼'}</span> : null}
    </th>
  );
  const sold = s.f === 'sold';
  return (
    <div className="table-card">
      <table className="dtable">
        <thead>
          <tr>
            {th('재고번호', null, 'l opt2')}
            {th('물건', 'name', 'l')}
            {th('상태', null, 'l opt')}
            {th('매입일', 'recent', 'opt')}
            {th('보유', 'old')}
            {th('원가', 'cost')}
            {sold ? th('판매가', null, 'opt2') : th('예상가', null, 'opt2')}
            {sold ? th('수익', 'profit') : th('예상이익', 'expProfit')}
            {th('수익률', sold ? 'roi' : null, 'opt')}
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, 500).map((c) => {
            const it = c.item;
            return (
              <tr key={it.id} className={sel === it.id ? 'selected' : ''} onClick={() => open(it.id)} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && open(it.id)}>
                <td className="l opt2">
                  <span className="code">{it.code}</span>
                </td>
                <td className="l name-cell">
                  <span className="row" style={{ gap: 10 }}>
                    <Thumb item={it} size={30} />
                    <span style={{ minWidth: 0 }}>
                      <b className="ellipsis" style={{ fontWeight: 650, display: 'block', maxWidth: 260 }}>
                        {itemLabel(it)}
                      </b>
                      <span className="sub">
                        {catName(it.categoryId)}
                        {it.usage === 'personal' ? ' · 실사용' : ''}
                        {it.lotId ? ' · 묶음' : ''}
                      </span>
                    </span>
                  </span>
                </td>
                <td className="l opt">
                  <StatusPill status={it.status} />
                </td>
                <td className="muted opt">{it.buy.date.slice(2).replace(/-/g, '.')}</td>
                <td className={c.stale ? 'warn' : ''} style={c.stale ? { fontWeight: 700 } : undefined}>
                  {c.heldDays}일
                </td>
                <td>
                  <Money value={c.totalCost} />
                </td>
                <td className="opt2">{c.sold ? <Money value={c.saleGross} /> : it.prices.expected ? <Money value={it.prices.expected} /> : <span className="faint">—</span>}</td>
                <td>
                  {c.sold ? (
                    <b>
                      <Money value={c.profit} signed tone="auto" />
                    </b>
                  ) : c.expectedProfit !== null ? (
                    <Money value={c.expectedProfit} signed tone="auto" />
                  ) : (
                    <span className="faint">—</span>
                  )}
                </td>
                <td className="muted opt">
                  {c.sold ? pctText(c.roi) : c.expectedProfit !== null && c.totalCost > 0 ? pctText(c.expectedProfit / c.totalCost) : '—'}
                </td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr>
            <td className="l opt2">합계</td>
            <td className="l">{rows.length}개</td>
            <td className="opt" />
            <td className="opt" />
            <td />
            <td>
              <Money value={sold ? rows.reduce((a, c) => a + c.totalCost, 0) : sum.cost} />
            </td>
            <td className="opt2">{sold ? <Money value={sum.gross} /> : <Money value={sum.expNet} />}</td>
            <td>
              <b>{sold ? <Money value={sum.profit} signed tone="auto" /> : <Money value={sum.expProfit} signed tone="auto" />}</b>
            </td>
            <td className="opt" />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

/** PC 오른쪽 패널 기본: 재고 지표(정밀 숫자) */
function PanelSummary() {
  const { calc } = useLedger();
  const t = calc.totals;
  const row = (k: string, v: number, opt: { signed?: boolean; hint?: string } = {}) => (
    <div className="kv-row">
      <span className="k">
        {k}
        {opt.hint ? <small className="faint block-hint">{opt.hint}</small> : null}
      </span>
      <span className="v">
        <Money value={v} signed={opt.signed} tone={opt.signed ? 'auto' : 'none'} unit />
      </span>
    </div>
  );
  return (
    <div>
      <div className="kicker">재고 지표</div>
      <div className="panel-big num">
        <Money value={t.inventoryCost} />
        <span className="unit">원</span>
      </div>
      <div className="muted" style={{ fontSize: 13, marginBottom: 16 }}>
        보유 {t.heldCount}개 · 판매용 {fmtNum(t.inventoryCostResale)}원 · 실사용 {fmtNum(t.personalCost)}원
      </div>
      <div className="card">
        {row('재고 예상이익', t.expectedProfit, { signed: true, hint: '지금 재고를 예상가에 팔 때 더 생기는 수익' })}
        {row('예상 회수금액', t.expectedRecovery, { hint: '예상 판매 실수령액 합계' })}
        {row('다 팔면 순수익', t.afterAllSold, { signed: true, hint: '누적 순수익 + 재고 예상이익' })}
      </div>
      <div className="card" style={{ marginTop: 10 }}>
        {row('기존 체감 보유금액', t.feltHolding, { hint: '전체 재고 원가 − 누적 확정수익' })}
        {row('실사용 체감가', t.personalFelt, { hint: '실사용 기기 원가 − 누적 순수익' })}
        {row('장기재고 원가', t.staleCost, { hint: `${t.staleCount}개` })}
      </div>
      {t.expectedMissing ? <p className="field-hint">예상가가 없는 물건 {t.expectedMissing}개는 예상 지표에서 빠졌어요.</p> : null}
      <p className="field-hint">목록에서 물건을 고르면 여기에서 바로 확인·수정할 수 있어요.</p>
    </div>
  );
}
