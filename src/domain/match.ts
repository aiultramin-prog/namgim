/**
 * 보유 기기 매칭.
 * - v1: 동의어 치환 후 토큰 점수 + bigram Dice. 0.28 이상이면 자동 선택(오매칭 원인).
 * - v2: 1위 0.75 이상 + (충돌 없는) 2위와 0.15 이상 차이 + 모델·세대·용량·변형 충돌 없음일 때만 자동 선택.
 *       재고번호(target)가 있으면 매칭 없이 그 물건.
 */
import type { Item } from './types';

const SYN: Array<[RegExp, string]> = [
  [/에어\s*팟/g, ' airpods '],
  [/airpods?/g, ' airpods '],
  [/애플\s*워치|apple\s*watch/g, ' applewatch '],
  [/갤\s*탭/g, ' galaxy tab '],
  [/갤\s*버즈/g, ' galaxy buds '],
  [/갤럭시/g, ' galaxy '],
  [/갤(?=\s*[sazf]\d)/g, ' galaxy '],
  [/아이\s*폰|i\s*폰/g, ' iphone '],
  [/아이\s*패드/g, ' ipad '],
  [/맥\s*북/g, ' macbook '],
  [/맥\s*미니|mac\s*mini/g, ' macmini '],
  [/아이\s*맥/g, ' imac '],
  [/프로\s*맥스|promax/g, ' pro max '],
  [/울트라/g, ' ultra '],
  [/프로/g, ' pro '],
  [/맥스/g, ' max '],
  [/플러스/g, ' plus '],
  [/미니/g, ' mini '],
  [/에어/g, ' air '],
  [/라이트/g, ' lite '],
  [/폴드/g, ' fold '],
  [/플립/g, ' flip '],
  [/버즈/g, ' buds '],
  [/탭/g, ' tab '],
  [/모니터/g, ' monitor '],
  [/키보드/g, ' keyboard '],
  [/마우스/g, ' mouse '],
  [/트랙\s*패드/g, ' trackpad '],
  [/매직/g, ' magic '],
  [/로지텍/g, ' logitech '],
  [/엘지/g, ' lg '],
  [/삼성/g, ' samsung '],
  [/소니/g, ' sony '],
  [/닌텐도/g, ' nintendo '],
  [/스위치/g, ' switch '],
  [/플스|플레이\s*스테이션|playstation/g, ' ps '],
  [/다이슨/g, ' dyson '],
  [/그램/g, ' gram '],
  [/노트북/g, ' laptop '],
  [/스페이스\s*그레이/g, ' spacegray '],
  [/스페이스\s*블랙/g, ' spaceblack '],
  [/미드나이트/g, ' midnight '],
  [/스타라이트/g, ' starlight '],
  [/그라파이트/g, ' graphite '],
  [/티타늄/g, ' titanium '],
  [/블루/g, ' blue '],
  [/블랙/g, ' black '],
  [/화이트/g, ' white '],
  [/실버/g, ' silver '],
  [/골드/g, ' gold '],
  [/핑크/g, ' pink '],
  [/퍼플/g, ' purple '],
  [/그린/g, ' green '],
  [/기가/g, 'gb '],
  [/테라/g, 'tb '],
  [/세대/g, ' gen '],
  [/인치|"/g, ' inch '],
];

const VARIANTS = ['pro', 'max', 'plus', 'mini', 'ultra', 'air', 'se', 'fe', 'lite', 'fold', 'flip'];
const STOP = new Set(['the', '및', '외', '중고', '판매', '팝니다', '새상품', '미개봉', '풀박스', '풀박']);
const STORAGE_NUMS = new Set([16, 32, 64, 128, 256, 512, 1024, 2048]);

export function normalizeName(s: string): string {
  let t = ` ${(s || '').toLowerCase()} `;
  for (const [re, rep] of SYN) t = t.replace(re, rep);
  t = t
    .replace(/[()[\]{}·,./_\-+|~!?:;'`]/g, ' ')
    // 긴 영문 단어 뒤 숫자 분리: iphone15 → iphone 15 (m2, s24 같은 짧은 접두는 유지)
    .replace(/([a-z]{3,})(\d)/g, '$1 $2')
    // 숫자 뒤 글자 분리: 15pro → 15 pro, 256gb → 256 gb
    .replace(/(\d)([a-z가-힣])/g, '$1 $2')
    .replace(/([가-힣])(\d)/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
  return t;
}

export function tokens(s: string): string[] {
  return normalizeName(s)
    .split(' ')
    .filter((x) => x && !STOP.has(x));
}

export interface Attrs {
  storage: number | null;
  models: string[];
  variants: Set<string>;
}

export function extractAttrs(s: string): Attrs {
  const tk = tokens(s);
  let storage: number | null = null;
  const used = new Set<number>();
  for (let i = 0; i < tk.length; i++) {
    const n = Number(tk[i]);
    if (!Number.isFinite(n) || !/^\d+$/.test(tk[i])) continue;
    const next = tk[i + 1];
    if (next === 'gb' || next === 'g') {
      storage = n;
      used.add(i);
    } else if (next === 'tb' || next === 't') {
      storage = n * 1024;
      used.add(i);
    } else if (storage === null && STORAGE_NUMS.has(n) && n >= 64) {
      storage = n;
      used.add(i);
    }
  }
  const models = tk.filter((t, i) => /\d/.test(t) && !used.has(i) && !['gb', 'tb'].includes(t));
  const variants = new Set(tk.filter((t) => VARIANTS.includes(t)));
  return { storage, models, variants };
}

function shape(t: string): string {
  return t.replace(/\d+/g, '#');
}

/** 질의와 후보의 모델·세대·용량·변형 충돌 */
export function conflicts(query: string, cand: string): string[] {
  const q = extractAttrs(query);
  const c = extractAttrs(cand);
  const out: string[] = [];
  if (q.storage !== null && c.storage !== null && q.storage !== c.storage) out.push('용량');
  for (const qm of q.models) {
    if (c.models.includes(qm)) continue;
    const sh = shape(qm);
    if (c.models.some((cm) => shape(cm) === sh)) {
      out.push('모델·세대');
      break;
    }
  }
  const vq = [...q.variants];
  const vc = [...c.variants];
  if (vq.some((v) => !c.variants.has(v)) || vc.some((v) => !q.variants.has(v))) out.push('변형');
  return out;
}

function bigrams(s: string): Map<string, number> {
  const t = s.replace(/\s+/g, '');
  const m = new Map<string, number>();
  for (let i = 0; i < t.length - 1; i++) {
    const g = t.slice(i, i + 2);
    m.set(g, (m.get(g) ?? 0) + 1);
  }
  return m;
}

function overlap(a: Map<string, number>, b: Map<string, number>): number {
  let n = 0;
  for (const [g, c] of a) n += Math.min(c, b.get(g) ?? 0);
  return n;
}

/** 0~1 유사도. 질의 토큰이 후보에 모두 들어 있으면 높게 본다. */
export function similarity(query: string, cand: string): number {
  const qt = tokens(query);
  const ct = tokens(cand);
  if (!qt.length || !ct.length) return 0;
  const cs = new Set(ct);
  const hit = qt.filter((t) => cs.has(t)).length;
  const containment = hit / qt.length;
  const dice = (2 * hit) / (qt.length + ct.length);
  const tokenScore = containment * 0.7 + dice * 0.3;
  const qb = bigrams(normalizeName(query));
  const cb = bigrams(normalizeName(cand));
  const qn = [...qb.values()].reduce((a, b) => a + b, 0);
  const cn = [...cb.values()].reduce((a, b) => a + b, 0);
  const ov = overlap(qb, cb);
  const bContain = qn ? ov / qn : 0;
  const bDice = qn + cn ? (2 * ov) / (qn + cn) : 0;
  const bigramScore = bContain * 0.5 + bDice * 0.5;
  return Math.round((tokenScore * 0.5 + bigramScore * 0.5) * 1000) / 1000;
}

export function itemLabel(it: Pick<Item, 'name' | 'spec' | 'color' | 'storage'>): string {
  return [it.name, it.spec, it.storage, it.color].filter(Boolean).join(' ');
}

export interface Candidate {
  item: Item;
  score: number;
  conflicts: string[];
}

export const AUTO_MIN = 0.75;
export const AUTO_GAP = 0.15;

export function rankCandidates(query: string, items: Item[], limit = 6): Candidate[] {
  const q = query.trim();
  if (!q) return [];
  const codeMatch = /\b[NL]-?\d{3,5}\b/i.exec(q);
  return items
    .map((item) => {
      if (codeMatch && item.code.replace('-', '').toUpperCase() === codeMatch[0].replace('-', '').toUpperCase()) {
        return { item, score: 1, conflicts: [] };
      }
      const label = itemLabel(item);
      return { item, score: similarity(q, label), conflicts: conflicts(q, label) };
    })
    .filter((c) => c.score >= 0.2)
    .sort((a, b) => b.score - a.score || b.item.buy.date.localeCompare(a.item.buy.date))
    .slice(0, limit);
}

/** 자동 선택 여부. 애매하면 null (사용자가 고른다). */
export function autoPick(ranked: Candidate[]): Candidate | null {
  const top = ranked[0];
  if (!top) return null;
  if (top.conflicts.length) return null;
  if (top.score < AUTO_MIN) return null;
  const second = ranked.slice(1).find((c) => c.conflicts.length === 0);
  if (second && top.score - second.score < AUTO_GAP) return null;
  return top;
}

/** 재고번호 정확 일치 (판매 가능한 물건만) */
export function findByCode(code: string, items: Item[]): Item | undefined {
  const k = code.replace(/\s|-/g, '').toUpperCase();
  return items.find((it) => it.code.replace('-', '').toUpperCase() === k);
}
