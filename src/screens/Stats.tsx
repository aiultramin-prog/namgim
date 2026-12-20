/** 통계: 기간 KPI · 월별 막대 · 분류·거래처 · 최고/최저 · 재고 지표 */
import { useMemo, useState } from 'react';
import { useLedger } from '../app/ledger';
import { go, parseHash } from '../app/router';
import { Icon } from '../ui/Icon';
import { Money, Seg, SectionHead, Thumb, pctText } from '../ui/kit';
import { HBars, MonthlyBars, Sparkline } from '../ui/charts';
import { fmtMonth, monthKey, monthRange } from '../domain/dates';
import { fmtNum } from '../domain/money';
import { itemLabel } from '../domain/match';
import type { ItemCalc, MonthAgg } from '../domain/calc';

type Period = '6' | '12' | 'year' | 'all';

export function Stats() {
  const { calc, catName } = useLedger();
  const q = parseHash().query;
  const [period, setPeriod] = useState<Period>('6');
  const [tab, setTab] = useState<'flow' | 'stock'>(q.get('tab') === 'stock' ? 'stock' : 'flow');
  const cur = monthKey(calc.today);
  const [sel, setSel] = useState<string>(q.get('m') ?? cur);

  const keys = useMemo(() => {
    if (period === '6') return monthRange(cur, 6);
    if (period === '12') return monthRange(cur, 12);
    if (period === 'year') return monthRange(cur, Number(cur.slice(5, 7)));
    const all = [...calc.months.keys()].sort();
    if (!all.length) return monthRange(cur, 6);
    const first = all[0];
    const n = (Number(cur.slice(0, 4)) - Number(first.slice(0, 4))) * 12 + Number(cur.slice(5, 7)) - Number(first.slice(5, 7)) + 1;
    return monthRange(cur, Math.max(1, Math.min(n, 60)));
  }, [period, cur, calc.months]);
  const keySet = useMemo(() => new Set(keys), [keys]);

  const agg = useMemo(() => {
    const zero: MonthAgg = { key: '', profit: 0, expenses: 0, net: 0, salesCount: 0, salesGross: 0, proceeds: 0, purchases: 0, buysCount: 0, cashFlow: 0 };
    for (const k of keys) {
      const m = calc.months.get(k);
      if (!m) continue;
      for (const f of ['profit', 'expenses', 'net', 'salesCount', 'salesGross', 'proceeds', 'purchases', 'buysCount', 'cashFlow'] as const) zero[f] += m[f];
    }
    return zero;
  }, [keys, calc.months]);

  const soldIn = useMemo(() => calc.sold.filter((c) => keySet.has(monthKey(c.item.sale!.date))), [calc.sold, keySet]);
  const byCat = useMemo(() => groupSum(soldIn, (c) => catName(c.item.categoryId)), [soldIn, catName]);
  const byCh = useMemo(() => groupSum(soldIn, (c) => c.item.sale!.channel || '미지정'), [soldIn]);
  const best = useMemo(() => [...soldIn].sort((a, b) => b.profit - a.profit).slice(0, 3), [soldIn]);
  const worst = useMemo(() => [...soldIn].filter((c) => c.profit < 0).sort((a, b) => a.profit - b.profit).slice(0, 3), [soldIn]);
  const rois = soldIn.map((c) => c.roi).filter((r): r is number => r !== null);
  const avgRoi = rois.length ? rois.reduce((a, b) => a + b, 0) / rois.length : null;
  const avgDays = soldIn.length ? Math.round(soldIn.reduce((a, c) => a + c.heldDays, 0) / soldIn.length) : null;

  const cumul = useMemo(() => {
    let run = 0;
    return keys.map((k) => (run += calc.months.get(k)?.net ?? 0));
  }, [keys, calc.months]);

  const m = calc.months.get(sel);
  const monthSales = calc.sold.filter((c) => monthKey(c.item.sale!.date) === sel).sort((a, b) => b.item.sale!.date.localeCompare(a.item.sale!.date));

  return (
    <div className="screen">
      <header className="topbar">
        <div>
          <div className="title">통계</div>
          <div className="sub">판매일 기준 확정수익 · 지출은 지출일 기준</div>
        </div>
        <Seg
          value={tab}
          onChange={setTab}
          options={[
            ['flow', '수익'],
            ['stock', '재고'],
          ]}
        />
      </header>

      {tab === 'stock' ? (
        <StockMetrics />
      ) : (
        <>
          <div className="field">
            <Seg
              value={period}
              onChange={setPeriod}
              options={[
                ['6', '6개월'],
                ['12', '12개월'],
                ['year', '올해'],
                ['all', '전체'],
              ]}
            />
          </div>

          <div className="kpis">
            <div className="kpi">
              <small>순수익</small>
              <b className={agg.net < 0 ? 'loss' : ''}>
                <Money value={agg.net} signed />
              </b>
              <em>수익 − 지출</em>
            </div>
            <div className="kpi">
              <small>확정수익</small>
              <b>
                <Money value={agg.profit} signed tone="auto" />
              </b>
              <em>판매 {agg.salesCount}건</em>
            </div>
            <div className="kpi">
              <small>매출(판매가)</small>
              <b>
                <Money value={agg.salesGross} />
              </b>
              <em>실수령 {fmtNum(agg.proceeds)}</em>
            </div>
            <div className="kpi">
              <small>지출</small>
              <b>
                <Money value={agg.expenses} />
              </b>
              <em>물건 밖 운영비</em>
            </div>
            <div className="kpi">
              <small>평균 수익률</small>
              <b>{pctText(avgRoi)}</b>
              <em>원가 0원 거래 제외</em>
            </div>
            <div className="kpi">
              <small>평균 판매 기간</small>
              <b>{avgDays !== null ? `${avgDays}일` : '—'}</b>
              <em>매입 → 판매</em>
            </div>
            <div className="kpi">
              <small>매입</small>
              <b>
                <Money value={agg.purchases} />
              </b>
              <em>{agg.buysCount}건 (묶음은 1건)</em>
            </div>
            <div className="kpi">
              <small>현금 흐름</small>
              <b className={agg.cashFlow < 0 ? 'loss' : ''}>
                <Money value={agg.cashFlow} signed />
              </b>
              <em>실수령 − 매입 − 지출</em>
            </div>
          </div>

          <div className="stats-grid">
            <section className="section">
              <SectionHead title="월별 순수익" />
              <div className="chart-card">
                <MonthlyBars data={keys.map((k) => ({ key: k, value: calc.months.get(k)?.net ?? 0, label: keys.length > 8 ? fmtMonth(k).replace('월', '') : undefined }))} selected={sel} onSelect={setSel} height={170} />
                <div className="cumul">
                  <span className="faint">기간 누적</span>
                  <Sparkline values={[0, ...cumul]} height={38} />
                </div>
              </div>
              <div className="card month-card">
                <div className="between">
                  <b>{fmtMonth(sel, true)}</b>
                  <span className={`num ${(m?.net ?? 0) < 0 ? 'loss' : ''}`} style={{ fontWeight: 760 }}>
                    순수익 <Money value={m?.net ?? 0} signed unit />
                  </span>
                </div>
                <div className="month-strip" style={{ marginTop: 8 }}>
                  <span>
                    <small>수익</small>
                    <Money value={m?.profit ?? 0} signed tone="auto" />
                  </span>
                  <span>
                    <small>지출</small>
                    <Money value={m?.expenses ?? 0} />
                  </span>
                  <span>
                    <small>판매</small>
                    <b className="num">{m?.salesCount ?? 0}건</b>
                  </span>
                  <span>
                    <small>매입</small>
                    <Money value={m?.purchases ?? 0} />
                  </span>
                </div>
                {monthSales.length ? (
                  <div style={{ marginTop: 10 }}>
                    {monthSales.slice(0, 8).map((c) => (
                      <TradeRow key={c.item.id} c={c} />
                    ))}
                  </div>
                ) : (
                  <p className="field-hint">이 달에는 판매가 없어요.</p>
                )}
              </div>
            </section>

            <div>
              <section className="section">
                <SectionHead title="분류별 수익" />
                <div className="card">{byCat.length ? <HBars rows={byCat} /> : <p className="field-hint">판매가 없어요.</p>}</div>
              </section>
              <section className="section">
                <SectionHead title="거래처별 수익" />
                <div className="card">{byCh.length ? <HBars rows={byCh} /> : <p className="field-hint">판매가 없어요.</p>}</div>
              </section>
              {best.length ? (
                <section className="section">
                  <SectionHead title="가장 많이 남긴 거래" />
                  <div className="card" style={{ padding: '6px 14px' }}>
                    {best.map((c) => (
                      <TradeRow key={c.item.id} c={c} />
                    ))}
                  </div>
                </section>
              ) : null}
              {worst.length ? (
                <section className="section">
                  <SectionHead title="손실 거래" />
                  <div className="card" style={{ padding: '6px 14px' }}>
                    {worst.map((c) => (
                      <TradeRow key={c.item.id} c={c} />
                    ))}
                  </div>
                </section>
              ) : null}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function groupSum(list: ItemCalc[], key: (c: ItemCalc) => string) {
  const m = new Map<string, { value: number; n: number }>();
  for (const c of list) {
    const k = key(c);
    const v = m.get(k) ?? { value: 0, n: 0 };
    v.value += c.profit;
    v.n++;
    m.set(k, v);
  }
  return [...m.entries()].sort((a, b) => b[1].value - a[1].value).map(([label, v]) => ({ label, value: v.value, sub: `${v.n}건` }));
}

function TradeRow({ c }: { c: ItemCalc }) {
  return (
    <button className="trade-row tap" onClick={() => go(`/item/${c.item.id}`)}>
      <Thumb item={c.item} size={34} />
      <span className="grow" style={{ minWidth: 0 }}>
        <b className="ellipsis" style={{ display: 'block', fontSize: 14 }}>
          {itemLabel(c.item)}
        </b>
        <span className="faint" style={{ fontSize: 12 }}>
          {c.item.sale!.date.slice(5).replace('-', '.')} · {c.item.sale!.channel ?? '—'} · {pctText(c.roi)}
        </span>
      </span>
      <b className="num">
        <Money value={c.profit} signed tone="auto" />
      </b>
    </button>
  );
}

/** 재고 지표: 금융 계산 최종 정의를 그대로 보여준다 */
function StockMetrics() {
  const { calc } = useLedger();
  const t = calc.totals;
  const Row = ({ k, v, f, signed, strong }: { k: string; v: number; f: string; signed?: boolean; strong?: boolean }) => (
    <div className={`metric-row ${strong ? 'strong' : ''}`}>
      <div>
        <div className="mk">{k}</div>
        <div className="mf">{f}</div>
      </div>
      <div className="mv num">
        <Money value={v} signed={signed} tone={signed ? 'auto' : 'none'} />
        <span className="unit">원</span>
      </div>
    </div>
  );
  return (
    <>
      <div className="kpis">
        <div className="kpi">
          <small>보유</small>
          <b>{t.heldCount}개</b>
          <em>판매용 {t.heldCount - t.personalCount} · 실사용 {t.personalCount}</em>
        </div>
        <div className="kpi">
          <small>장기재고</small>
          <b className={t.staleCount ? 'warn' : ''}>{t.staleCount}개</b>
          <em>
            <Money value={t.staleCost} />원 묶임
          </em>
        </div>
        <div className="kpi">
          <small>예상가 없음</small>
          <b>{t.expectedMissing}개</b>
          <em>예상 지표에서 빠짐</em>
        </div>
        <div className="kpi">
          <small>손실 거래</small>
          <b className={t.lossCount ? 'loss' : ''}>{t.lossCount}건</b>
          <em>원가 0원 판매 {t.zeroCostSold}건</em>
        </div>
      </div>

      <section className="section">
        <SectionHead title="묶인 돈" />
        <div className="card metrics">
          <Row k="전체 재고 원가" v={t.inventoryCost} f="보유 물건 총원가(비용·배분 포함)" strong />
          <Row k="판매용 재고 원가" v={t.inventoryCostResale} f="실사용 기기 제외" />
          <Row k="실사용 기기 원가" v={t.personalCost} f="직접 쓰는 기기 총원가" />
        </div>
      </section>

      <section className="section">
        <SectionHead title="체감가" />
        <div className="card metrics">
          <Row k="기존 체감 보유금액" v={t.feltHolding} f="전체 재고 원가 − 누적 확정수익" strong />
          <Row k="실사용 체감가" v={t.personalFelt} f="실사용 기기 원가 합계 − 누적 순수익" strong />
          <Row k="누적 확정수익" v={t.realizedProfit} f="판매완료 물건 수익 합계" signed />
          <Row k="누적 순수익" v={t.netProfit} f="누적 확정수익 − 지출" signed />
        </div>
        <p className="field-hint">
          개별 본체 체감가(본체 총원가 − 연결된 구성품 확정수익)는 각 본체 화면에 표시돼요. 표시 전용이라 수익 합계에 다시 더하지 않아요.
        </p>
      </section>

      <section className="section">
        <SectionHead title="다 팔면" />
        <div className="card metrics">
          <Row k="재고 예상이익" v={t.expectedProfit} f="현재 재고를 예상가에 팔 때 추가로 생기는 수익" signed strong />
          <Row k="예상 회수금액" v={t.expectedRecovery} f="현재 재고의 예상 판매 실수령액 합계" />
          <Row k="다 팔면 순수익" v={t.afterAllSold} f="누적 순수익 + 재고 예상이익" signed />
        </div>
        {t.expectedMissing ? (
          <button className="banner warn tap" style={{ width: '100%', marginTop: 10 }} onClick={() => go('/stock?noexp=1')}>
            <Icon name="tag" size={18} />
            <span className="grow" style={{ textAlign: 'left' }}>
              예상가가 없는 물건 {t.expectedMissing}개는 빠져 있어요
            </span>
            <Icon name="chevron" size={16} />
          </button>
        ) : null}
      </section>
    </>
  );
}
