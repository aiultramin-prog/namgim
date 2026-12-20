/**
 * 날짜 파서와 유틸. 모든 날짜는 기기 현지 시간 기준 YYYY-MM-DD 문자열이다.
 * v1 규칙: 오늘·어제·그제, YYYY-MM-DD, YYYYMMDD, YY.MM.DD, M월 D일, M/D
 * v1과 달리 존재하지 않는 날짜(2월 31일)는 거부한다.
 */
import type { ISODate } from './types';

export function toISODate(d: Date): ISODate {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** ISO 타임스탬프(UTC) → 이 기기 시간대의 날짜 */
export function localDateOf(ts: string): ISODate {
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? (ts.slice(0, 10) as ISODate) : toISODate(d);
}

export function todayISO(): ISODate {
  return toISODate(new Date());
}

export function isValidYMD(y: number, m: number, d: number): boolean {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
  if (y < 1990 || y > 2200 || m < 1 || m > 12 || d < 1) return false;
  const last = new Date(y, m, 0).getDate();
  return d <= last;
}

export function isISODate(s: unknown): s is ISODate {
  if (typeof s !== 'string') return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  return !!m && isValidYMD(+m[1], +m[2], +m[3]);
}

function ymd(y: number, m: number, d: number): ISODate | null {
  if (!isValidYMD(y, m, d)) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function addDays(date: ISODate, days: number): ISODate {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(y, m - 1, d + days);
  return toISODate(dt);
}

/** 날짜 문자열 해석. 실패하면 null */
export function parseDate(input: unknown, today: ISODate = todayISO()): ISODate | null {
  if (typeof input !== 'string') return null;
  const s = input.trim().replace(/\s+/g, ' ');
  if (!s) return null;
  if (/^(오늘|today|금일)$/i.test(s)) return today;
  if (/^(어제|yesterday|작일)$/i.test(s)) return addDays(today, -1);
  if (/^(그제|그저께|엊그제)$/.test(s)) return addDays(today, -2);

  let m = /^(\d{4})[-./ ](\d{1,2})[-./ ](\d{1,2})\.?$/.exec(s);
  if (m) return ymd(+m[1], +m[2], +m[3]);
  m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (m) return ymd(+m[1], +m[2], +m[3]);
  m = /^(\d{2})[-./](\d{1,2})[-./](\d{1,2})\.?$/.exec(s);
  if (m) return ymd(2000 + +m[1], +m[2], +m[3]);
  m = /^(?:(\d{4})년\s*)?(\d{1,2})월\s*(\d{1,2})일?$/.exec(s);
  if (m) return m[1] ? ymd(+m[1], +m[2], +m[3]) : guessYear(+m[2], +m[3], today);
  m = /^(\d{1,2})[/.](\d{1,2})$/.exec(s);
  if (m) return guessYear(+m[1], +m[2], today);
  return null;
}

/** 연도가 없는 날짜: 올해로 보되 한 달 넘게 미래면 작년으로 본다 */
function guessYear(m: number, d: number, today: ISODate): ISODate | null {
  const y = +today.slice(0, 4);
  const cand = ymd(y, m, d);
  if (!cand) return ymd(y - 1, m, d);
  if (daysBetween(today, cand) > 31) return ymd(y - 1, m, d);
  return cand;
}

/** b - a (일) */
export function daysBetween(a: ISODate, b: ISODate): number {
  const [y1, m1, d1] = a.split('-').map(Number);
  const [y2, m2, d2] = b.split('-').map(Number);
  const t1 = Date.UTC(y1, m1 - 1, d1);
  const t2 = Date.UTC(y2, m2 - 1, d2);
  return Math.round((t2 - t1) / 86400000);
}

export function monthKey(date: ISODate): string {
  return date.slice(0, 7);
}

export function addMonths(key: string, delta: number): string {
  const [y, m] = key.split('-').map(Number);
  const dt = new Date(y, m - 1 + delta, 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
}

export function monthRange(endKey: string, count: number): string[] {
  const out: string[] = [];
  for (let i = count - 1; i >= 0; i--) out.push(addMonths(endKey, -i));
  return out;
}

export function fmtMonth(key: string, withYear = false): string {
  const [y, m] = key.split('-');
  return withYear ? `${y}년 ${+m}월` : `${+m}월`;
}

export function fmtDate(date: ISODate | undefined, style: 'short' | 'long' = 'short'): string {
  if (!date) return '';
  const [y, m, d] = date.split('-').map(Number);
  if (style === 'long') return `${y}년 ${m}월 ${d}일`;
  return `${String(y).slice(2)}.${String(m).padStart(2, '0')}.${String(d).padStart(2, '0')}`;
}

export function fmtRelative(date: ISODate, today: ISODate = todayISO()): string {
  const d = daysBetween(date, today);
  if (d === 0) return '오늘';
  if (d === 1) return '어제';
  if (d > 1 && d < 7) return `${d}일 전`;
  return fmtDate(date);
}
