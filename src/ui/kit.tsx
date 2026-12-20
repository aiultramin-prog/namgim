/** 공통 UI 부품 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon, type IconName } from './Icon';
import { fmtCompact, fmtKorean, fmtNum, fmtSigned, parseAmount } from '../domain/money';
import { useLedger } from '../app/ledger';
import { usePhotoUrl } from '../data/photos';
import type { Item, ItemStatus } from '../domain/types';
import { STATUS_LABEL } from '../domain/types';
import { useUI } from '../app/ui';
import { ConflictError, LockedError, ValidationError } from '../data/tx';

// ───────────── 금액 표시 ─────────────

export function Money({
  value,
  signed,
  compact,
  unit,
  tone,
  className,
}: {
  value: number;
  signed?: boolean;
  compact?: boolean;
  unit?: boolean;
  tone?: 'auto' | 'none';
  className?: string;
}) {
  const { hide } = useLedger();
  const toneCls = tone === 'auto' ? (value > 0 ? 'gain' : value < 0 ? 'loss' : '') : '';
  if (hide) return <span className={`num hidden-amount ${className ?? ''}`}>••••</span>;
  let s: string;
  if (compact) s = signed ? (value > 0 ? '+' : value < 0 ? '−' : '') + fmtCompact(Math.abs(value)) : fmtCompact(value);
  else s = signed ? fmtSigned(value) : value < 0 ? `−${fmtNum(-value)}` : fmtNum(value);
  return (
    <span className={`num ${toneCls} ${className ?? ''}`}>
      {s}
      {unit ? '원' : ''}
    </span>
  );
}

/** 숫자가 굴러 올라가는 카운트업 */
export function CountUp({ value, signed, className }: { value: number; signed?: boolean; className?: string }) {
  const { hide } = useLedger();
  const [shown, setShown] = useState(value);
  const from = useRef(0);
  const raf = useRef(0);
  useEffect(() => {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduce) {
      setShown(value);
      return;
    }
    const start = performance.now();
    const a = from.current;
    const dur = 900;
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / dur);
      const e = 1 - Math.pow(2, -10 * p);
      setShown(Math.round(a + (value - a) * (p >= 1 ? 1 : e)));
      if (p < 1) raf.current = requestAnimationFrame(tick);
      else from.current = value;
    };
    raf.current = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf.current);
      from.current = value;
    };
  }, [value]);
  if (hide) return <span className={`num hidden-amount ${className ?? ''}`}>••••••</span>;
  const s = signed ? fmtSigned(shown) : fmtNum(shown);
  return <span className={`num ${className ?? ''}`}>{s}</span>;
}

export function pctText(r: number | null | undefined) {
  if (r === null || r === undefined || !Number.isFinite(r)) return '—';
  const v = r * 100;
  return `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}%`;
}

// ───────────── 입력 ─────────────

/** 한 건 금액 상한: 100억 원 미만(오타 방지) */
export const MONEY_MAX = 9_999_999_999;
const clampMoney = (v: number) => Math.min(MONEY_MAX, v);

export function MoneyInput({
  value,
  onChange,
  placeholder = '0',
  units = true,
  autoFocus,
  id,
  allowNegative,
}: {
  value: number | null;
  onChange: (v: number | null) => void;
  placeholder?: string;
  units?: boolean;
  autoFocus?: boolean;
  id?: string;
  allowNegative?: boolean;
}) {
  const [text, setText] = useState(value === null ? '' : fmtNum(value));
  const last = useRef(value);
  useEffect(() => {
    if (value !== last.current) {
      setText(value === null ? '' : fmtNum(value));
      last.current = value;
    }
  }, [value]);
  const commit = (t: string) => {
    setText(t);
    const v = t.trim() === '' ? null : parseAmount(t);
    const ok = v === null ? v : clampMoney(allowNegative ? v : Math.max(0, v));
    last.current = ok;
    onChange(ok);
  };
  const add = (n: number) => {
    const v = clampMoney((value ?? 0) + n);
    setText(fmtNum(v));
    last.current = v;
    onChange(v);
  };
  const reading = value !== null && value !== 0 ? fmtKorean(value) : '';
  const parsed = text.trim() === '' ? 0 : parseAmount(text);
  const invalid = text.trim() !== '' && parsed === null;
  const tooBig = parsed !== null && Math.abs(parsed) > MONEY_MAX;
  return (
    <div className="money-input">
      <div className="input-wrap">
        <input
          id={id}
          className="input"
          inputMode="numeric"
          enterKeyHint="done"
          autoComplete="off"
          placeholder={placeholder}
          value={text}
          autoFocus={autoFocus}
          onChange={(e) => commit(e.target.value)}
          onBlur={() => value !== null && !invalid && setText(fmtNum(value))}
          aria-invalid={invalid}
        />
        <span className="suffix">원</span>
      </div>
      <div className="reading" style={invalid || tooBig ? { color: 'var(--loss)' } : undefined}>
        {invalid ? '금액을 읽을 수 없어요 (예: 145만 5천)' : tooBig ? '한 건에 100억 원 미만까지 넣을 수 있어요' : reading}
      </div>
      {units ? (
        <div className="units">
          {[
            ['+100만', 1_000_000],
            ['+10만', 100_000],
            ['+1만', 10_000],
            ['+5천', 5_000],
          ].map(([l, n]) => (
            <button type="button" key={l} onClick={() => add(n as number)}>
              {l}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function SmallMoney({ value, onChange, placeholder, autoFocus }: { value: number | null; onChange: (v: number | null) => void; placeholder?: string; autoFocus?: boolean }) {
  const [text, setText] = useState(value === null ? '' : fmtNum(value));
  const last = useRef(value);
  useEffect(() => {
    if (value !== last.current) {
      setText(value === null ? '' : fmtNum(value));
      last.current = value;
    }
  }, [value]);
  return (
    <div className="input-wrap">
      <input
        className="input sm num"
        inputMode="numeric"
        placeholder={placeholder ?? '0'}
        value={text}
        autoFocus={autoFocus}
        onChange={(e) => {
          setText(e.target.value);
          const v = e.target.value.trim() === '' ? null : parseAmount(e.target.value);
          last.current = v;
          onChange(v === null ? null : clampMoney(Math.max(0, v)));
        }}
        onBlur={() => value !== null && setText(fmtNum(value))}
        style={{ paddingRight: 34, textAlign: 'right' }}
      />
      <span className="suffix" style={{ right: 12, fontSize: 13 }}>
        원
      </span>
    </div>
  );
}

export function Field({ label, children, hint, error, htmlFor }: { label?: ReactNode; children: ReactNode; hint?: ReactNode; error?: ReactNode; htmlFor?: string }) {
  return (
    <div className="field">
      {label ? <label htmlFor={htmlFor}>{label}</label> : null}
      {children}
      {error ? <div className="field-error">{error}</div> : hint ? <div className="field-hint">{hint}</div> : null}
    </div>
  );
}

export function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} className={`switch ${on ? 'on' : ''}`} onClick={() => onChange(!on)} />
  );
}

export function Check({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="checkbox" aria-checked={on} aria-label={label} className={`check ${on ? 'on' : ''}`} onClick={() => onChange(!on)}>
      <Icon name="check" size={16} stroke={2.6} />
    </button>
  );
}

export function Seg<T extends string>({ value, options, onChange }: { value: T; options: Array<[T, ReactNode]>; onChange: (v: T) => void }) {
  return (
    <div className="seg" role="tablist">
      {options.map(([v, l]) => (
        <button key={v} role="tab" aria-selected={v === value} className={v === value ? 'on' : ''} onClick={() => onChange(v)}>
          {l}
        </button>
      ))}
    </div>
  );
}

export function Chips<T extends string>({
  value,
  options,
  onChange,
  wrap,
  accent,
  allowNone,
}: {
  value: T | null;
  options: Array<[T, ReactNode]>;
  onChange: (v: T | null) => void;
  wrap?: boolean;
  accent?: boolean;
  allowNone?: boolean;
}) {
  return (
    <div className={`chips ${wrap ? 'wrap' : ''}`}>
      {options.map(([v, l]) => (
        <button
          type="button"
          key={v}
          className={`chip ${accent ? 'accent' : ''} ${v === value ? 'on' : ''}`}
          onClick={() => onChange(allowNone && v === value ? null : v)}
          aria-pressed={v === value}
        >
          {l}
        </button>
      ))}
    </div>
  );
}

// ───────────── 표시 ─────────────

const TILE: Record<string, [string, string]> = {
  laptop: ['#E4ECE8', '#2F5E4C'],
  phone: ['#E9E6F0', '#4B4566'],
  tablet: ['#E5EAF1', '#3D5470'],
  monitor: ['#ECE7DF', '#6B5536'],
  accessory: ['#F0E6E2', '#7A4A3A'],
  appliance: ['#E6EDEF', '#355E66'],
  fashion: ['#F1E8EC', '#7B4660'],
  other: ['#ECEBE6', '#55595E'],
};
const TILE_DARK: Record<string, [string, string]> = {
  laptop: ['#16241F', '#7FD1AE'],
  phone: ['#1E1C27', '#B3A9E0'],
  tablet: ['#18202A', '#93B3D9'],
  monitor: ['#25211A', '#D9B886'],
  accessory: ['#271C19', '#E0A592'],
  appliance: ['#172224', '#8CC6D0'],
  fashion: ['#261C21', '#DDA2BF'],
  other: ['#1C1F22', '#A7ADB4'],
};

export function tileStyle(icon: string): React.CSSProperties {
  const dark = document.documentElement.dataset.theme === 'dark';
  const [bg, ink] = (dark ? TILE_DARK : TILE)[icon] ?? (dark ? TILE_DARK : TILE).other;
  return { ['--tile-bg' as string]: bg, ['--tile-ink' as string]: ink };
}

export function Thumb({ item, size, className }: { item: Item; size?: number; className?: string }) {
  const { db, catIcon } = useLedger();
  const url = usePhotoUrl(db, item.photoId, 'thumb');
  const icon = catIcon(item.categoryId);
  const s = size ? { width: size, height: size } : undefined;
  return (
    <div className={`thumb ${className ?? ''}`} style={{ ...tileStyle(icon), ...s }}>
      {url ? <img src={url} alt="" loading="lazy" /> : <Icon name={icon} size={size ? Math.round(size * 0.46) : 22} stroke={1.6} />}
    </div>
  );
}

export function PhotoTile({ item, children }: { item: Item; children?: ReactNode }) {
  const { db, catIcon } = useLedger();
  const url = usePhotoUrl(db, item.photoId, 'thumb');
  const icon = catIcon(item.categoryId);
  return (
    <div className="ph" style={tileStyle(icon)}>
      {url ? <img src={url} alt="" loading="lazy" /> : <Icon name={icon} size={54} stroke={1.15} />}
      {children}
    </div>
  );
}

export function StatusPill({ status }: { status: ItemStatus }) {
  const cls = status === 'listed' ? 'accent' : status === 'reserved' ? 'warn' : status === 'sold' ? 'ink' : '';
  return <span className={`pill ${cls}`}>{STATUS_LABEL[status]}</span>;
}

export function Gauge({ value }: { value: number }) {
  return (
    <div className="gauge" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)}>
      <i style={{ width: `${Math.max(0, Math.min(1, value)) * 100}%` }} />
    </div>
  );
}

export function Empty({ icon = 'box', title, body, children }: { icon?: IconName | string; title: string; body?: ReactNode; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="ring">
        <Icon name={icon} size={28} />
      </div>
      <b>{title}</b>
      {body ? <p>{body}</p> : null}
      {children}
    </div>
  );
}

export function SectionHead({ title, link, onLink }: { title: ReactNode; link?: ReactNode; onLink?: () => void }) {
  return (
    <div className="section-head">
      <h2>{title}</h2>
      {link ? (
        <button className="link" onClick={onLink}>
          {link}
          <Icon name="chevron" size={14} stroke={2.2} />
        </button>
      ) : null}
    </div>
  );
}

// ───────────── 명령 실행 도우미 ─────────────

export function errorMessage(e: unknown): string {
  if (e instanceof ValidationError || e instanceof ConflictError || e instanceof LockedError) return e.message;
  if (e instanceof Error) {
    if (e.name === 'QuotaExceededError' || /quota/i.test(e.message)) return '기기 저장 공간이 부족해 저장하지 못했어요. 입력한 내용은 그대로 있어요.';
    if (e.name === 'InjectedFailure') return '저장에 실패했어요(오류 주입 시험). 아무것도 저장되지 않았어요.';
    return `저장하지 못했어요: ${e.message}`;
  }
  return '알 수 없는 오류로 저장하지 못했어요.';
}

/** 비동기 버튼: 저장이 끝날 때까지 잠그고, 실패하면 오류를 보여준다 */
export function AsyncButton({
  onClick,
  children,
  className = 'btn primary block',
  disabled,
}: {
  onClick: () => Promise<unknown>;
  children: ReactNode;
  className?: string;
  disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const { toast } = useUI();
  return (
    <button
      className={className}
      disabled={disabled || busy}
      onClick={async () => {
        setBusy(true);
        try {
          await onClick();
        } catch (e) {
          toast(errorMessage(e), { kind: 'error' });
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? <span className="spinner" /> : children}
    </button>
  );
}

export function useDebounced<T>(v: T, ms = 150): T {
  const [d, setD] = useState(v);
  useEffect(() => {
    const t = setTimeout(() => setD(v), ms);
    return () => clearTimeout(t);
  }, [v, ms]);
  return d;
}
