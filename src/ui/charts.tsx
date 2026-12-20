/** SVG·CSS 차트 — 라이브러리 없이 직접 그린다 */
import { useMemo, useState } from 'react';
import { fmtMonth } from '../domain/dates';
import { fmtCompactSigned } from '../domain/money';
import { useLedger } from '../app/ledger';

export interface BarDatum {
  key: string;
  value: number;
  label?: string;
}

/** 월별 막대(음수 지원). 막대를 누르면 값이 뜬다. */
export function MonthlyBars({
  data,
  selected,
  onSelect,
  height = 150,
}: {
  data: BarDatum[];
  selected?: string | null;
  onSelect?: (key: string) => void;
  height?: number;
}) {
  const { hide } = useLedger();
  const [peek, setPeek] = useState<string | null>(null);
  const max = Math.max(1, ...data.map((d) => d.value));
  const min = Math.min(0, ...data.map((d) => d.value));
  const range = max - min || 1;
  const zeroTop = (max / range) * 100;
  const active = selected ?? peek ?? data[data.length - 1]?.key;
  return (
    <div className="bars" style={{ height }} role="list" aria-label="월별 수익">
      {data.map((d, i) => {
        const h = (Math.abs(d.value) / range) * 100;
        const neg = d.value < 0;
        const top = neg ? zeroTop : zeroTop - h;
        const on = d.key === active;
        return (
          <button
            key={d.key}
            className={`col-bar ${on ? 'on' : ''}`}
            role="listitem"
            aria-label={`${d.label ?? fmtMonth(d.key)} ${d.value.toLocaleString('ko-KR')}원`}
            onClick={() => {
              setPeek(d.key);
              onSelect?.(d.key);
            }}
          >
            <div className="track">
              <div className="zero" style={{ top: `${zeroTop}%` }} />
              <div
                className={`bar ${neg ? 'neg' : ''}`}
                style={{ top: `${top}%`, height: `max(${h}%, 3px)`, animationDelay: `${i * 45}ms` }}
              />
              {on && !hide ? (
                <span className="val num" style={{ top: `calc(${neg ? top + h : top}% ${neg ? '+ 6px' : '- 26px'})` }}>
                  {fmtCompactSigned(d.value)}
                </span>
              ) : null}
            </div>
            <span className="mlabel">{d.label ?? fmtMonth(d.key)}</span>
          </button>
        );
      })}
    </div>
  );
}

export function HBars({ rows }: { rows: Array<{ label: string; value: number; sub?: string }> }) {
  const { hide } = useLedger();
  const max = useMemo(() => Math.max(1, ...rows.map((r) => Math.abs(r.value))), [rows]);
  return (
    <div>
      {rows.map((r, i) => (
        <div className="hbar" key={r.label}>
          <span className="ellipsis" style={{ fontWeight: 620 }}>
            {r.label}
          </span>
          <div className="track">
            <div
              className={`fill ${r.value < 0 ? 'neg' : ''}`}
              style={{ width: `${(Math.abs(r.value) / max) * 100}%`, animationDelay: `${i * 60}ms` }}
            />
          </div>
          <span className={`num ${r.value < 0 ? 'loss' : ''}`} style={{ fontWeight: 700, fontSize: 13 }}>
            {hide ? '••••' : fmtCompactSigned(r.value)}
            {r.sub ? <small className="muted" style={{ marginLeft: 6, fontWeight: 600 }}>{r.sub}</small> : null}
          </span>
        </div>
      ))}
    </div>
  );
}

/** 작은 꺾은선(누적 추이) */
export function Sparkline({ values, height = 44 }: { values: number[]; height?: number }) {
  if (values.length < 2) return null;
  const w = 100;
  const max = Math.max(...values);
  const min = Math.min(...values);
  const r = max - min || 1;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * w},${height - ((v - min) / r) * (height - 6) - 3}`);
  return (
    <svg viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" style={{ width: '100%', height, display: 'block' }} aria-hidden>
      <defs>
        <linearGradient id="sg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.22" />
          <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon points={`0,${height} ${pts.join(' ')} ${w},${height}`} fill="url(#sg)" />
      <polyline points={pts.join(' ')} fill="none" stroke="var(--accent)" strokeWidth="1.8" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}
