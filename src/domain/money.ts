/**
 * 한국어 금액 파서와 표시 함수.
 * v1 규칙: 억·만·천·백·십 단위와 소수를 지원한다.
 *   "145만 5천원" → 1,455,000 / "1.5만원" → 15,000 / "1억 2천만" → 120,000,000
 */
import type { Won } from './types';

const SMALL_UNITS: Record<string, number> = { 천: 1000, 백: 100, 십: 10 };
const BIG_UNITS: Record<string, number> = { 조: 1e12, 억: 1e8, 만: 1e4 };
const KO_DIGITS: Record<string, number> = {
  영: 0, 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 칠: 7, 팔: 8, 구: 9,
};

/** 금액 문자열을 원 단위 정수로. 해석할 수 없으면 null */
export function parseAmount(input: unknown): Won | null {
  if (typeof input === 'number') return Number.isFinite(input) ? Math.round(input) : null;
  if (typeof input !== 'string') return null;
  let s = input.trim();
  if (!s) return null;
  let negative = false;
  if (/^[-−]/.test(s)) {
    negative = true;
    s = s.slice(1);
  }
  s = s
    .replace(/[₩,\s]/g, '')
    .replace(/정도|쯤|가량|^약/g, '')
    .replace(/(원|krw|won)$/i, '');
  if (!s) return null;

  // 150k, 1.2m
  const km = /^(\d+(?:\.\d+)?)([km])$/i.exec(s);
  if (km) {
    const v = parseFloat(km[1]) * (km[2].toLowerCase() === 'k' ? 1e3 : 1e6);
    return sign(Math.round(v), negative);
  }

  if (/^\d+(?:\.\d+)?$/.test(s)) return sign(Math.round(parseFloat(s)), negative);

  // 토큰화: 숫자 | 한글숫자 | 단위
  const re = /(\d+(?:\.\d+)?)|([영일이삼사오육칠팔구])|([조억만천백십])/g;
  let consumed = 0;
  let total = 0;
  let section = 0;
  let num: number | null = null;
  let m: RegExpExecArray | null;
  let sawUnit = false;
  while ((m = re.exec(s))) {
    if (m.index !== consumed) return null; // 해석할 수 없는 글자
    consumed = re.lastIndex;
    if (m[1] !== undefined) {
      if (num !== null) return null;
      num = parseFloat(m[1]);
    } else if (m[2] !== undefined) {
      if (num !== null) return null;
      num = KO_DIGITS[m[2]];
    } else if (m[3] !== undefined) {
      sawUnit = true;
      const u = m[3];
      if (u in SMALL_UNITS) {
        section += (num ?? 1) * SMALL_UNITS[u];
      } else {
        section += num ?? 0;
        if (section === 0) section = 1;
        total += section * BIG_UNITS[u];
        section = 0;
      }
      num = null;
    }
  }
  if (consumed !== s.length) return null;
  if (!sawUnit && num === null) return null;
  total += section + (num ?? 0);
  return sign(Math.round(total), negative);
}

function sign(v: number, negative: boolean) {
  return negative ? -v : v;
}

const nf = new Intl.NumberFormat('ko-KR');

/** 1,455,000 */
export function fmtNum(n: number): string {
  return nf.format(Math.round(n));
}

/** 1,455,000원 */
export function fmtWon(n: number): string {
  return `${fmtNum(n)}원`;
}

/** +89,000 / −12,000 (부호 포함) */
export function fmtSigned(n: number): string {
  if (n > 0) return `+${fmtNum(n)}`;
  if (n < 0) return `−${fmtNum(Math.abs(n))}`;
  return '0';
}

/** 145만 5천원 처럼 읽기 쉬운 한글 금액 */
export function fmtKorean(n: number): string {
  if (!Number.isFinite(n)) return '';
  const neg = n < 0;
  let v = Math.abs(Math.round(n));
  if (v === 0) return '0원';
  const parts: string[] = [];
  const eok = Math.floor(v / 1e8);
  v -= eok * 1e8;
  const man = Math.floor(v / 1e4);
  v -= man * 1e4;
  const cheon = Math.floor(v / 1000);
  v -= cheon * 1000;
  if (eok) parts.push(`${fmtNum(eok)}억`);
  if (man) parts.push(`${fmtNum(man)}만`);
  if (cheon) parts.push(`${cheon}천`);
  if (v) parts.push(`${v}`);
  return `${neg ? '−' : ''}${parts.join(' ')}원`;
}

/** 324만 / 48.4만 / 1.2억 — 좁은 칸용 */
export function fmtCompact(n: number): string {
  const neg = n < 0;
  const v = Math.abs(n);
  let s: string;
  if (v >= 1e8) s = `${trim(v / 1e8, v >= 1e9 ? 1 : 2)}억`;
  else if (v >= 1e4) s = `${trim(v / 1e4, v >= 1e6 ? 0 : 1)}만`;
  else s = fmtNum(v);
  return (neg ? '−' : '') + s;
}

export function fmtCompactSigned(n: number): string {
  const s = fmtCompact(Math.abs(n));
  if (n > 0) return `+${s}`;
  if (n < 0) return `−${s}`;
  return '0';
}

function trim(v: number, digits: number) {
  const f = Math.pow(10, digits);
  const r = Math.round(v * f) / f;
  return nf.format(r);
}

/** 수익률 표시. null이면 — */
export function fmtPct(r: number | null | undefined, digits = 1): string {
  if (r === null || r === undefined || !Number.isFinite(r)) return '—';
  const v = r * 100;
  const s = `${Math.abs(v).toFixed(digits)}%`;
  if (v > 0.00001) return `+${s}`;
  if (v < -0.00001) return `−${s}`;
  return s;
}

export function sum(values: Iterable<number>): number {
  let t = 0;
  for (const v of values) t += v;
  return t;
}
