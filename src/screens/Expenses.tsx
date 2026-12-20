/** 지출: 월별로 묶어 보기 · 추가 · 수정 · 삭제(휴지통) */
import { useMemo } from 'react';
import { useLedger } from '../app/ledger';
import { useUI } from '../app/ui';
import { back } from '../app/router';
import { Icon } from '../ui/Icon';
import { Empty, Money } from '../ui/kit';
import { fmtDate, fmtMonth, monthKey } from '../domain/dates';
import { openExpense } from '../sheets/record';

export function Expenses() {
  const { data } = useLedger();
  const ui = useUI();
  const groups = useMemo(() => {
    const list = data.expenses.filter((e) => !e.deletedAt).sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
    const m = new Map<string, typeof list>();
    for (const e of list) {
      const k = monthKey(e.date);
      m.set(k, [...(m.get(k) ?? []), e]);
    }
    return [...m.entries()];
  }, [data.expenses]);
  const total = groups.reduce((a, [, l]) => a + l.reduce((s, e) => s + e.amount, 0), 0);
  return (
    <div className="screen narrow">
      <header className="topbar">
        <div className="row" style={{ gap: 4 }}>
          <button className="icon-btn back-btn mobile-only" onClick={() => back('/more')} aria-label="뒤로">
            <Icon name="back" />
          </button>
          <div>
            <div className="title">지출</div>
            <div className="sub">
              누적 <Money value={total} />원 · 물건에 딸린 비용은 물건 원가로 들어가요
            </div>
          </div>
        </div>
        <button className="btn primary sm" onClick={() => openExpense(ui, {})}>
          <Icon name="plus" size={18} /> 지출
        </button>
      </header>
      {groups.length === 0 ? (
        <Empty icon="receipt" title="지출 기록이 없어요" body="포장재·교통비·광고비처럼 특정 물건에 딸리지 않은 비용을 적어요." />
      ) : (
        groups.map(([k, list]) => (
          <section className="section" key={k}>
            <div className="section-head">
              <h2>{fmtMonth(k, true)}</h2>
              <span className="num muted" style={{ fontWeight: 700, fontSize: 14 }}>
                <Money value={list.reduce((a, e) => a + e.amount, 0)} unit />
              </span>
            </div>
            <div className="list">
              {list.map((e) => (
                <button key={e.id} className="list-row tap" onClick={() => openExpense(ui, { expense: e })}>
                  <span className="lead">
                    <Icon name="receipt" size={18} />
                  </span>
                  <span className="grow" style={{ minWidth: 0 }}>
                    <span className="t ellipsis" style={{ display: 'block' }}>
                      {e.name}
                    </span>
                    <span className="s">
                      {fmtDate(e.date)}
                      {e.memo ? ` · ${e.memo}` : ''}
                    </span>
                  </span>
                  <span className="end num" style={{ fontWeight: 700, color: 'var(--ink)' }}>
                    <Money value={e.amount} unit />
                  </span>
                </button>
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  );
}
