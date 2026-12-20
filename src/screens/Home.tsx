/** 홈: 이번 달 순수익 · 묶인 돈 · 실사용 체감가 · 다 팔면 · 할 일 · 월별 추이 · 최근 거래 */
import { useMemo, useRef, useState } from 'react';
import { useLedger } from '../app/ledger';
import { useUI } from '../app/ui';
import { go } from '../app/router';
import { Icon, Logo } from '../ui/Icon';
import { CountUp, Empty, Money, SectionHead, Thumb, pctText } from '../ui/kit';
import { MonthlyBars } from '../ui/charts';
import { addMonths, daysBetween, fmtMonth, fmtRelative, localDateOf, monthKey, monthRange } from '../domain/dates';
import { disposalPriority, type ItemCalc } from '../domain/calc';
import { fmtCompact, fmtCompactSigned } from '../domain/money';
import { itemLabel } from '../domain/match';
import { openBuy, openPaste } from '../sheets/record';
import { openSell } from '../sheets/item';
import { SyncDot } from './Sync';

export function Home() {
  const { calc, data, kind, hide, setHide } = useLedger();
  const ui = useUI();
  const t = calc.totals;
  const cur = monthKey(calc.today);
  const prev = addMonths(cur, -1);
  const mCur = calc.months.get(cur);
  const mPrev = calc.months.get(prev);
  const delta = (mCur?.net ?? 0) - (mPrev?.net ?? 0);
  const keys = monthRange(cur, 6);
  const bars = keys.map((k) => ({ key: k, value: calc.months.get(k)?.net ?? 0 }));
  const [sel, setSel] = useState<string>(cur);
  const selM = calc.months.get(sel);

  const empty = kind === 'main' && data.items.length === 0 && data.expenses.length === 0;

  const todo = useMemo(() => {
    const out: Array<{ key: string; icon: string; tone: string; t: string; s: string; e?: string; run: () => void }> = [];
    if (data.pending.length)
      out.push({ key: 'inbox', icon: 'inbox', tone: 'accent', t: `받은함 ${data.pending.length}건 확인`, s: 'AI가 정리한 거래를 확인하고 등록해요', e: '열기', run: () => go('/inbox') });
    const top = disposalPriority(calc.held, 1)[0];
    if (t.staleCount)
      out.push({
        key: 'stale',
        icon: 'clock',
        tone: 'warn',
        t: `장기재고 ${t.staleCount}개`,
        s: `${fmtCompact(t.staleCost)}원이 묶여 있어요`,
        e: '보기',
        run: () => go('/stock?stale=1'),
      });
    if (top)
      out.push({
        key: 'top',
        icon: 'flag',
        tone: 'loss',
        t: `먼저 정리: ${top.item.name}`,
        s: top.reason,
        e: '판매',
        run: () => openSell(ui, { itemId: top.item.id }),
      });
    const noExp = calc.held.filter((c) => c.expectedNet === null && c.item.usage === 'resale').length;
    if (noExp)
      out.push({ key: 'exp', icon: 'tag', tone: '', t: `예상가 없는 물건 ${noExp}개`, s: '넣으면 "다 팔면" 금액이 정확해져요', e: '입력', run: () => go('/stock?noexp=1') });
    const lastDays = data.lastBackupAt ? daysBetween(localDateOf(data.lastBackupAt), calc.today) : null;
    if (kind === 'main' && data.items.length && (lastDays === null || lastDays >= 7))
      out.push({
        key: 'backup',
        icon: 'shield',
        tone: 'warn',
        t: lastDays === null ? '아직 백업이 없어요' : `백업한 지 ${lastDays}일`,
        s: '파일 하나로 기기 밖에 보관해 두세요',
        e: '백업',
        run: () => go('/more/backup'),
      });
    if (kind === 'sample' && data.lastBackupAt)
      out.push({
        key: 'backup-s',
        icon: 'shield',
        tone: '',
        t: `백업한 지 ${daysBetween(localDateOf(data.lastBackupAt), calc.today)}일`,
        s: '샘플 장부 예시 — 내 장부에서도 알려 드려요',
        e: '백업',
        run: () => go('/more/backup'),
      });
    if (calc.quarantined.length)
      out.push({ key: 'q', icon: 'alert', tone: 'loss', t: `읽지 못한 기록 ${calc.quarantined.length}건`, s: '계산에서 빼 두었어요. 진단에서 확인하세요', run: () => go('/more/diag') });
    return out;
  }, [calc, data, kind, t, ui]);

  const recent = useMemo(() => {
    const ev: Array<{ c: ItemCalc; kind: 'sell' | 'buy'; date: string; at: string }> = [];
    for (const c of calc.active) {
      if (c.item.lotRole && c.item.lotRole !== 'main' && !c.sold) continue;
      ev.push({ c, kind: 'buy', date: c.item.buy.date, at: c.item.createdAt });
      if (c.sold) ev.push({ c, kind: 'sell', date: c.item.sale!.date, at: c.item.updatedAt });
    }
    return ev.sort((a, b) => b.date.localeCompare(a.date) || b.at.localeCompare(a.at)).slice(0, 7);
  }, [calc]);

  if (empty) return <Welcome />;

  return (
    <div className="screen">
      <header className="topbar">
        <div className="brand mobile-only">
          <Logo size={24} />
          남김
        </div>
        <div className="desk-only">
          <div className="title">홈</div>
          <div className="sub">{fmtMonth(cur, true)} · 오늘 {calc.today.slice(5).replace('-', '.')}</div>
        </div>
        <div className="row" style={{ gap: 2 }}>
          {kind === 'main' ? <SyncDot compact /> : null}
          <button className="icon-btn" onClick={() => setHide(!hide)} aria-label={hide ? '금액 보이기' : '금액 숨기기'}>
            <Icon name={hide ? 'eyeOff' : 'eye'} />
          </button>
          <button className="icon-btn mobile-only rel" onClick={() => go('/inbox')} aria-label={`받은함 ${data.pending.length}건`}>
            <Icon name="inbox" />
            {data.pending.length ? <span className="badge dot-badge">{data.pending.length}</span> : null}
          </button>
        </div>
      </header>

      <div className="home-grid">
        <div>
          <HeroCard
            slides={[
              {
                label: `${fmtMonth(cur)} 순수익`,
                value: mCur?.net ?? 0,
                foot: (
                  <span className={`hero-delta ${delta >= 0 ? 'gain' : 'loss'}`}>
                    <Icon name={delta >= 0 ? 'up' : 'down'} size={15} stroke={2.4} />
                    지난달보다 {hide ? '••' : fmtCompactSigned(delta)}
                    <span className="muted" style={{ fontWeight: 550 }}>
                      · 판매 {mCur?.salesCount ?? 0}건 · 지출 {hide ? '••' : fmtCompact(mCur?.expenses ?? 0)}
                    </span>
                  </span>
                ),
              },
              {
                label: '누적 확정수익',
                value: t.realizedProfit,
                foot: (
                  <span className="hero-delta muted">
                    판매 {t.soldCount}건 · 평균 수익률 {pctText(t.avgRoi)} · 평균 {t.avgRecoveryDays !== null ? Math.round(t.avgRecoveryDays) : '—'}일 회수
                  </span>
                ),
              },
              {
                label: '누적 순수익',
                value: t.netProfit,
                foot: (
                  <span className="hero-delta muted">
                    확정수익 {hide ? '••' : fmtCompact(t.realizedProfit)} − 지출 {hide ? '••' : fmtCompact(t.expensesTotal)}
                  </span>
                ),
              },
            ]}
          />

          <div className="tri" style={{ marginTop: 16 }}>
            <button className="tap" onClick={() => go('/stock')}>
              <small>묶인 돈</small>
              <b>
                <Money value={t.inventoryCost} compact />
              </b>
              <em>보유 {t.heldCount}개</em>
            </button>
            <button className="tap" onClick={() => go('/stock?personal=1')}>
              <small>실사용 체감가</small>
              <b>
                <Money value={t.personalFelt} compact />
              </b>
              <em>{t.personalCount}대 − 순수익</em>
            </button>
            <button className="tap" onClick={() => go('/stats?tab=stock')}>
              <small>다 팔면</small>
              <b className={t.afterAllSold >= 0 ? '' : 'loss'}>
                <Money value={t.afterAllSold} compact signed />
              </b>
              <em>{t.expectedMissing ? `예상가 ${t.expectedMissing}개 빠짐` : '순수익 + 예상이익'}</em>
            </button>
          </div>

          <section className="section">
            <SectionHead title="월별 순수익" link="통계" onLink={() => go('/stats')} />
            <div className="chart-card">
              <MonthlyBars data={bars} selected={sel} onSelect={setSel} />
              <div className="month-strip">
                <span>
                  <small>수익</small>
                  <Money value={selM?.profit ?? 0} signed tone="auto" />
                </span>
                <span>
                  <small>지출</small>
                  <Money value={-(selM?.expenses ?? 0)} signed />
                </span>
                <span>
                  <small>판매</small>
                  <b className="num">{selM?.salesCount ?? 0}건</b>
                </span>
                <button className="link" onClick={() => go(`/stats?m=${sel}`)} aria-label={`${fmtMonth(sel)} 자세히`}>
                  {fmtMonth(sel)} <Icon name="chevron" size={14} stroke={2.2} />
                </button>
              </div>
            </div>
          </section>
        </div>

        <div>
          {todo.length ? (
            <section className="section first-desk">
              <SectionHead title="할 일" />
              <div className="card" style={{ padding: '4px 0' }}>
                {todo.map((x) => (
                  <button key={x.key} className="todo-row tap" onClick={x.run}>
                    <span className={`ic ${x.tone}`}>
                      <Icon name={x.icon} size={18} stroke={2} />
                    </span>
                    <span style={{ minWidth: 0 }}>
                      <div className="t ellipsis">{x.t}</div>
                      <div className="s ellipsis">{x.s}</div>
                    </span>
                    {x.e ? (
                      <span className="e">
                        {x.e}
                        <Icon name="chevron" size={14} stroke={2.2} />
                      </span>
                    ) : null}
                  </button>
                ))}
              </div>
            </section>
          ) : null}

          <section className="section">
            <SectionHead title="최근 거래" link="재고 전체" onLink={() => go('/stock?f=all')} />
            {recent.length === 0 ? (
              <Empty icon="receipt" title="아직 거래가 없어요" />
            ) : (
              recent.map(({ c, kind: k, date }, i) => (
                <button key={c.item.id + k} className="item-row tap" style={{ animationDelay: `${i * 35}ms` }} onClick={() => go(`/item/${c.item.id}`)}>
                  <Thumb item={c.item} size={44} />
                  <span className="m">
                    <span className="n">
                      <span className="ellipsis">{itemLabel(c.item)}</span>
                    </span>
                    <span className="s">
                      <span className={k === 'sell' ? 'gain' : ''} style={{ fontWeight: 650 }}>
                        {k === 'sell' ? '판매' : '매입'}
                      </span>
                      {(k === 'sell' ? c.item.sale?.channel : c.item.buy.source) ? (
                        <span className="dot">{k === 'sell' ? c.item.sale?.channel : c.item.buy.source}</span>
                      ) : null}
                      <span className="dot">{fmtRelative(date, calc.today)}</span>
                    </span>
                  </span>
                  <span className="r">
                    {k === 'sell' ? (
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
                          <Money value={c.item.lotId ? calc.lots.get(c.item.lotId)?.totalCost ?? c.totalCost : c.totalCost} />
                        </b>
                        <small className="muted">{c.item.lotId ? '묶음 매입' : '매입'}</small>
                      </>
                    )}
                  </span>
                </button>
              ))
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

function HeroCard({ slides }: { slides: Array<{ label: string; value: number; foot: React.ReactNode }> }) {
  const ref = useRef<HTMLDivElement>(null);
  const [idx, setIdx] = useState(0);
  return (
    <div className="hero-card">
      <div
        className="hero-carousel"
        ref={ref}
        onScroll={(e) => {
          const el = e.currentTarget;
          setIdx(Math.round(el.scrollLeft / el.clientWidth));
        }}
      >
        {slides.map((s, i) => (
          <div className="hero-slide" key={s.label} aria-hidden={i !== idx}>
            <div className="hero-label">{s.label}</div>
            <div className={`hero-num ${s.value < 0 ? 'loss' : ''}`}>
              <CountUp value={s.value} signed={s.value < 0} />
              <span className="unit">원</span>
            </div>
            {s.foot}
          </div>
        ))}
      </div>
      <div className="dots" role="tablist">
        {slides.map((s, i) => (
          <button
            key={s.label}
            role="tab"
            aria-selected={i === idx}
            aria-label={s.label}
            className="dot-btn"
            onClick={() => ref.current?.scrollTo({ left: i * ref.current.clientWidth, behavior: 'smooth' })}
          >
            <i className={i === idx ? 'on' : ''} />
          </button>
        ))}
      </div>
    </div>
  );
}

function Welcome() {
  const ui = useUI();
  const { switchLedger } = useLedger();
  return (
    <div className="screen narrow">
      <div className="welcome">
        <Logo size={52} />
        <h1>
          남김에 오신 걸 환영해요
          <br />
          <span className="muted">팔고 나서 남은 돈만 또렷하게.</span>
        </h1>
        <p>이 장부는 비어 있어요. 기록은 이 기기 안에만 저장되고, 백업 파일로 옮길 수 있어요.</p>
        <div className="col" style={{ gap: 10, width: '100%' }}>
          <button className="btn primary block" onClick={() => openBuy(ui)}>
            <Icon name="cart" size={20} /> 첫 매입 기록하기
          </button>
          <button className="btn soft block" onClick={() => openPaste(ui)}>
            <Icon name="clipboard" size={20} /> AI 답변 붙여넣기
          </button>
          <button className="btn soft block" onClick={() => go('/more/import')}>
            <Icon name="upload" size={20} /> 기존 앱(v1) 데이터 가져오기
          </button>
          <button className="btn ghost block" onClick={() => go('/more/backup')}>
            남김 백업에서 복원
          </button>
          <button className="btn ghost block" onClick={() => switchLedger('sample')}>
            샘플 장부 둘러보기
          </button>
        </div>
      </div>
    </div>
  );
}
