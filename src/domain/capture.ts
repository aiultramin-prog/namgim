/**
 * AI 등록 캡처 — 붙여넣은 텍스트에서 링크·JSON·"키: 값" 블록을 **전부** 찾아 초안으로 만든다.
 * v1 `#/quick?...` 파라미터를 그대로 받고, rid·target·다건(n, 1.name …)·묶음·비용 구분을 더한다.
 * 결과는 항상 받은함 초안이며 바로 저장하지 않는다.
 */
import type {
  CostKind,
  DraftAdd,
  DraftCost,
  DraftData,
  DraftExpense,
  DraftMode,
  DraftSell,
  ISODate,
} from './types';
import { parseAmount } from './money';
import { parseDate, todayISO } from './dates';
import { resolveCategory } from './defaults';
import { hash64 } from './ids';
import { normalizeName } from './match';

type Canon =
  | 'mode' | 'cat' | 'status' | 'name' | 'spec' | 'personal'
  | 'buyDate' | 'buyPrice' | 'buyFrom' | 'buyExtra'
  | 'sellDate' | 'sellPrice' | 'sellTo' | 'sellExtra'
  | 'memo' | 'gift' | 'date' | 'amount' | 'rid' | 'target'
  | 'buyShip' | 'buyFee' | 'repair' | 'inspection' | 'sellShip' | 'sellFee'
  | 'ask' | 'expect' | 'floor' | 'cond' | 'color' | 'storage' | 'url'
  | 'lot' | 'lotPrice' | 'n'
  // 모드에 따라 뜻이 달라지는 일반 키
  | '_price' | '_extra' | '_ship' | '_fee' | '_date' | '_party' | '_item';

const ALIASES: Record<Canon, string[]> = {
  mode: ['mode', '모드', '유형', '구분', '거래유형', '종류', 'type'],
  cat: ['cat', 'category', '분류', '카테고리', '품목분류'],
  status: ['status', '상태', '거래상태', '판매상태'],
  name: ['name', 'model', '모델', '모델명', '이름', '상품', '상품명', '제품', '제품명', '물건', '기기', '품명', 'title'],
  spec: ['spec', 'specs', '상세', '스펙', '옵션', '사양', 'detail', 'details'],
  personal: ['personal', '실사용', '개인용', '직접사용', '본인사용', '사용중'],
  buyDate: ['buydate', '매입일', '구매일', '구입일', '산날', '매입날짜', '구매날짜', '매입일자', '구매일자'],
  buyPrice: ['buyprice', '매입가', '구매가', '구입가', '매입금액', '구매금액', '산가격', '매입가격', '구매가격', '매입단가'],
  buyFrom: ['buyfrom', '매입처', '구매처', '구입처', '산곳', '매입경로'],
  buyExtra: ['buyextra', '매입부대비용', '매입추가비용', '구매부대비용', '매입비용', '구매추가비용'],
  sellDate: ['selldate', '판매일', '판날', '판매날짜', '판매일자'],
  sellPrice: ['sellprice', '판매가', '판매금액', '판가격', '판매가격', '판금액', '판매단가'],
  sellTo: ['sellto', '판매처', '판곳', '판매경로'],
  sellExtra: ['sellextra', '판매부대비용', '판매추가비용', '판매비용'],
  memo: ['memo', '메모', '비고', 'note', 'notes', '참고'],
  gift: ['gift', 'gifts', '사은품', '증정품', '덤', '서비스품'],
  date: ['date', '지출일', '지출날짜'],
  amount: ['amount', '지출금액', '지출액', '경비'],
  rid: ['rid', '등록id', '등록아이디', '등록번호', 'requestid'],
  target: ['target', '재고번호', '대상', 'stockcode', 'code', '물건번호'],
  buyShip: ['buyship', '매입배송비', '매입택배비', '구매배송비', '구매택배비'],
  buyFee: ['buyfee', '매입수수료', '구매수수료'],
  repair: ['repair', '수리비', '수리비용', '수리'],
  inspection: ['inspect', 'inspection', '검수비', '감정비', '검수'],
  sellShip: ['sellship', '판매배송비', '판매택배비'],
  sellFee: ['sellfee', '판매수수료'],
  ask: ['ask', '희망가', '희망판매가', '올린가격'],
  expect: ['expect', 'expected', '예상가', '예상판매가', '예상실판매가', '시세'],
  floor: ['floor', '최저가', '하한가', '마지노선'],
  cond: ['cond', 'condition', '등급', '컨디션', '상품상태', '외관'],
  color: ['color', 'colour', '색상', '컬러', '색'],
  storage: ['storage', '용량', '저장용량'],
  url: ['url', '링크', '판매글', '판매글링크'],
  lot: ['lot', '묶음', '묶음이름', '묶음매입'],
  lotPrice: ['lotprice', '묶음가', '묶음총액', '묶음가격', '묶음금액'],
  n: ['n', '건수', 'count'],
  _price: ['price', '가격', '금액', '단가'],
  _extra: ['extra', '부대비용', '추가비용', '기타비용'],
  _ship: ['ship', 'shipping', '배송비', '택배비', '운송비'],
  _fee: ['fee', '수수료'],
  _date: ['날짜', '일자', '거래일', 'day'],
  _party: ['거래처', '상대', '채널', 'channel', 'where', '플랫폼'],
  _item: ['item', '항목', '지출항목', '내용', '지출명', '사용처'],
};

const KEY_MAP = new Map<string, Canon>();
for (const [canon, list] of Object.entries(ALIASES) as Array<[Canon, string[]]>) {
  for (const a of list) KEY_MAP.set(normKey(a), canon);
}

function normKey(k: string): string {
  return k.toLowerCase().replace(/[\s_\-.·]/g, '');
}

export function canonKey(k: string): Canon | null {
  return KEY_MAP.get(normKey(k)) ?? null;
}

const MODE_WORDS: Record<DraftMode, RegExp> = {
  add: /^(add|buy|bought|purchase|매입|구매|구입|추가|등록|샀|산)/i,
  sell: /^(sell|sold|sale|판매|팔았|팜|판매완료|처분)/i,
  expense: /^(expense|cost|지출|경비|비용)/i,
};

function parseMode(v: string | undefined): DraftMode | null {
  if (!v) return null;
  const s = v.trim();
  for (const m of ['sell', 'expense', 'add'] as DraftMode[]) if (MODE_WORDS[m].test(s)) return m;
  return null;
}

function parseBool(v: string | undefined): boolean {
  if (!v) return false;
  return /^(1|true|yes|y|o|on|네|예|응|맞음|실사용|개인용|사용|ㅇ)$/i.test(v.trim());
}

function splitList(v: string | undefined): string[] {
  if (!v) return [];
  return v
    .split(/[,，、/|+]|\s및\s|\s그리고\s/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export type Fields = Partial<Record<Canon, string>>;

/** 원본 키-값 → 정규 키. 모르는 키는 버리지 않고 memo 뒤에 붙인다 */
export function canonicalize(rec: Record<string, unknown>): { fields: Fields; unknown: string[] } {
  const fields: Fields = {};
  const unknown: string[] = [];
  for (const [k, raw] of Object.entries(rec)) {
    if (raw === null || raw === undefined) continue;
    const v = Array.isArray(raw) ? raw.join(', ') : typeof raw === 'object' ? JSON.stringify(raw) : String(raw);
    if (!v.trim()) continue;
    const c = canonKey(k);
    if (c) {
      if (!(c in fields)) fields[c] = v.trim();
    } else unknown.push(`${k}: ${v}`);
  }
  return { fields, unknown };
}

function inferMode(f: Fields): DraftMode {
  const explicit = parseMode(f.mode);
  if (explicit) return explicit;
  if (f.target || (f.sellPrice && !f.buyPrice)) return 'sell';
  if (f.buyPrice || f.buyDate || f.buyFrom || f.gift) return 'add';
  if (f.amount || (f._item && f._price && !f.name)) return 'expense';
  if (f.sellDate || f.sellTo) return 'sell';
  return 'add';
}

function amt(v: string | undefined): number | undefined {
  if (v === undefined) return undefined;
  const a = parseAmount(v);
  return a === null ? undefined : a;
}

function dt(v: string | undefined, today: ISODate): ISODate | undefined {
  if (!v) return undefined;
  return parseDate(v, today) ?? undefined;
}

function costs(pairs: Array<[CostKind, string | undefined]>): DraftCost[] {
  const out: DraftCost[] = [];
  for (const [kind, v] of pairs) {
    const a = amt(v);
    if (a) out.push({ kind, amount: a });
  }
  return out;
}

const SOLD_STATUS = /^(sold|판매완료|판매|완료|팔림)$/i;

export interface ParsedDraft {
  data: DraftData;
  rid?: string;
  group?: string;
  warnings: string[];
}

/** 정규 키 묶음 하나 → 초안 하나 (+ 사은품은 본체 초안 안에 gifts로) */
export function fieldsToDraft(f: Fields, today: ISODate = todayISO(), extraMemo: string[] = []): ParsedDraft {
  const mode = inferMode(f);
  const warnings: string[] = [];
  const memo = [f.memo, ...extraMemo].filter(Boolean).join(' · ') || undefined;
  if (mode === 'expense') {
    const d: DraftExpense = {
      mode: 'expense',
      name: f._item || f.name || f.memo || '기타 지출',
      date: dt(f.date ?? f._date, today) ?? today,
      amount: amt(f.amount ?? f._price),
      memo: f._item || f.name ? memo : undefined,
    };
    if ((f.date ?? f._date) && !dt(f.date ?? f._date, today)) warnings.push('날짜를 해석하지 못해 오늘로 넣었어요');
    return { data: d, rid: f.rid, warnings };
  }
  if (mode === 'sell') {
    const d: DraftSell = {
      mode: 'sell',
      name: f.name || '',
      spec: f.spec,
      target: f.target,
      sellDate: dt(f.sellDate ?? f._date ?? f.date, today) ?? today,
      sellPrice: amt(f.sellPrice ?? f._price),
      sellTo: f.sellTo ?? f._party,
      costs: costs([
        ['v1', f.sellExtra ?? f._extra],
        ['shipping', f.sellShip ?? f._ship],
        ['fee', f.sellFee ?? f._fee],
      ]),
      memo,
    };
    return { data: d, rid: f.rid, warnings };
  }
  const name = f.name || '';
  const sold = f.status && SOLD_STATUS.test(f.status.trim());
  const condFromStatus = f.status && !sold && !/^(stock|보유|재고|보유중)$/i.test(f.status.trim()) ? f.status : undefined;
  const d: DraftAdd = {
    mode: 'add',
    name,
    spec: f.spec,
    catRaw: f.cat,
    categoryId: resolveCategory(f.cat, `${name} ${f.spec ?? ''}`),
    buyDate: dt(f.buyDate ?? f._date ?? f.date, today) ?? today,
    buyPrice: amt(f.buyPrice ?? f._price),
    buyFrom: f.buyFrom ?? f._party,
    costs: costs([
      ['v1', f.buyExtra ?? f._extra],
      ['shipping', f.buyShip ?? f._ship],
      ['fee', f.buyFee ?? f._fee],
      ['repair', f.repair],
      ['inspection', f.inspection],
    ]),
    usage: parseBool(f.personal) ? 'personal' : 'resale',
    memo,
    gifts: splitList(f.gift),
    prices: { ask: amt(f.ask), expected: amt(f.expect), floor: amt(f.floor) },
    color: f.color,
    storage: f.storage,
    condition: f.cond ?? condFromStatus,
    url: f.url,
    lot: f.lot,
    lotPrice: amt(f.lotPrice),
  };
  if (sold || f.sellPrice) {
    d.soldNow = {
      sellDate: dt(f.sellDate, today) ?? today,
      sellPrice: amt(f.sellPrice),
      sellTo: f.sellTo,
      costs: costs([
        ['v1', f.sellExtra],
        ['shipping', f.sellShip],
        ['fee', f.sellFee],
      ]),
    };
  }
  return { data: d, rid: f.rid, group: f.lot ? `lot:${f.lot}` : undefined, warnings };
}

/** URLSearchParams(또는 객체) → 초안들. n=2&1.name=…&2.name=… 다건 지원 */
export function paramsToDrafts(params: Record<string, string>, today: ISODate = todayISO()): ParsedDraft[] {
  const shared: Record<string, string> = {};
  const per = new Map<number, Record<string, string>>();
  for (const [k, v] of Object.entries(params)) {
    const m = /^(\d{1,2})[._](\D.*)$/.exec(k);
    if (m) {
      const i = +m[1];
      const rec = per.get(i) ?? {};
      rec[m[2]] = v;
      per.set(i, rec);
    } else {
      shared[k] = v;
    }
  }
  if (!per.size) {
    const { fields, unknown } = canonicalize(shared);
    return [fieldsToDraft(fields, today, unknown)];
  }
  const { fields: sharedF } = canonicalize(shared);
  const out: ParsedDraft[] = [];
  const idxs = [...per.keys()].sort((a, b) => a - b);
  const lotKey = sharedF.lot || (sharedF.lotPrice ? `묶음 ${today}` : undefined);
  idxs.forEach((i, pos) => {
    const { fields, unknown } = canonicalize(per.get(i)!);
    const merged: Fields = { ...sharedF, ...fields };
    delete merged.n;
    if (sharedF.rid) merged.rid = `${sharedF.rid}#${i}`;
    if (lotKey) merged.lot = lotKey;
    if (pos > 0) delete merged.gift;
    const d = fieldsToDraft(merged, today, unknown);
    if (lotKey && d.data.mode === 'add') {
      d.group = `lot:${lotKey}`;
      d.data.lot = lotKey;
      d.data.lotPrice = amt(sharedF.lotPrice);
    }
    out.push(d);
  });
  return out;
}

export interface Capture {
  source: 'link' | 'json' | 'text';
  raw: string;
  drafts: ParsedDraft[];
}

const LINK_START = /(?:https?:\/\/[^\s#"'<>()]*)?#\/quick\?/g;
const NUMERIC_KEYS = new Set<Canon>([
  'buyPrice', 'sellPrice', 'buyExtra', 'sellExtra', 'amount', 'buyDate', 'sellDate', 'date', 'lotPrice',
  'buyShip', 'buyFee', 'repair', 'inspection', 'sellShip', 'sellFee', 'ask', 'expect', 'floor', 'n', 'rid', 'target',
  'personal', 'mode', 'cat', 'status', '_price', '_extra', '_ship', '_fee', '_date',
]);

/**
 * 텍스트 속 등록 링크를 모두 찾는다. AI가 값에 공백을 그대로 넣는 경우가 많아
 * 링크는 줄 끝 또는 다음 링크 시작까지로 보고, 마지막 값 뒤에 붙은 설명 문장은 잘라낸다.
 */
export function findLinks(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const starts: number[] = [];
    LINK_START.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = LINK_START.exec(line))) starts.push(m.index);
    starts.forEach((s, i) => {
      let seg = line.slice(s, i + 1 < starts.length ? starts[i + 1] : line.length);
      const qpos = seg.indexOf('#/quick?') + '#/quick?'.length;
      const cut = seg.slice(qpos).search(/[)\]<>"'`]/);
      if (cut >= 0) seg = seg.slice(0, qpos + cut);
      seg = seg.replace(/[\s.,;!?]+$/, '');
      // 마지막 파라미터가 숫자형인데 공백 뒤에 설명이 붙었으면 잘라낸다
      const amp = seg.lastIndexOf('&');
      const lastStart = Math.max(amp, qpos - 1) + 1;
      const last = seg.slice(lastStart);
      const eq = last.indexOf('=');
      if (eq > 0) {
        const key = canonKey(decodeSafe(last.slice(0, eq)));
        const val = last.slice(eq + 1);
        if (key && NUMERIC_KEYS.has(key) && /\s/.test(val)) seg = seg.slice(0, lastStart + eq + 1) + val.split(/\s/)[0];
      }
      out.push(seg.trim());
    });
  }
  return out;
}

function decodeSafe(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
}

function queryToRecord(q: string): Record<string, string> {
  const out: Record<string, string> = {};
  const sp = new URLSearchParams(q.replace(/&amp;/g, '&'));
  for (const [k, v] of sp) out[k] = v;
  return out;
}

/** 균형 잡힌 JSON 조각(객체·배열)을 찾는다 */
function findJsonSegments(text: string): Array<{ start: number; end: number; value: unknown }> {
  const out: Array<{ start: number; end: number; value: unknown }> = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch !== '{' && ch !== '[') {
      i++;
      continue;
    }
    let depth = 0;
    let inStr = false;
    let esc = false;
    let j = i;
    for (; j < text.length; j++) {
      const c = text[j];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === '{' || c === '[') depth++;
      else if (c === '}' || c === ']') {
        depth--;
        if (depth === 0) break;
      }
    }
    if (depth === 0 && j < text.length) {
      const seg = text.slice(i, j + 1);
      try {
        const value = JSON.parse(seg);
        if (value && typeof value === 'object') {
          out.push({ start: i, end: j + 1, value });
          i = j + 1;
          continue;
        }
      } catch {
        /* 무시 */
      }
    }
    i++;
  }
  return out;
}

function jsonToDrafts(value: unknown, today: ISODate): ParsedDraft[] {
  const list: Record<string, unknown>[] = [];
  let shared: Record<string, unknown> = {};
  if (Array.isArray(value)) list.push(...(value.filter((v) => v && typeof v === 'object') as Record<string, unknown>[]));
  else if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const arr = (obj.items ?? obj.거래 ?? obj.list ?? obj.entries) as unknown;
    if (Array.isArray(arr)) {
      shared = { ...obj };
      delete shared.items;
      delete shared.거래;
      delete shared.list;
      delete shared.entries;
      list.push(...(arr as Record<string, unknown>[]));
    } else list.push(obj);
  }
  const out: ParsedDraft[] = [];
  const sharedF = canonicalize(shared).fields;
  const lotKey = sharedF.lot || (sharedF.lotPrice ? `묶음 ${today}` : undefined);
  list.forEach((rec, i) => {
    const { fields, unknown } = canonicalize(rec);
    const merged: Fields = { ...sharedF, ...fields };
    if (sharedF.rid && !fields.rid && list.length > 1) merged.rid = `${sharedF.rid}#${i + 1}`;
    if (lotKey && !fields.lot) merged.lot = lotKey;
    if (lotKey && !merged.lotPrice && sharedF.lotPrice) merged.lotPrice = sharedF.lotPrice;
    if (Object.keys(fields).length === 0) return;
    const d = fieldsToDraft(merged, today, unknown);
    out.push(d);
  });
  return out;
}

/** "키: 값" 블록 (빈 줄 또는 --- 로 구분) */
function textBlocks(text: string): Array<{ raw: string; rec: Record<string, string> }> {
  const blocks = text.split(/\n\s*(?:-{3,}|={3,}|\*{3,})?\s*\n/);
  const out: Array<{ raw: string; rec: Record<string, string> }> = [];
  for (const b of blocks) {
    const rec: Record<string, string> = {};
    let known = 0;
    for (const line of b.split('\n')) {
      const m = /^\s*(?:[-*•·]|\d+[.)])?\s*\**([^:：=\n]{1,20}?)\**\s*[:：=]\s*(.+?)\s*$/.exec(line);
      if (!m) continue;
      const k = m[1].trim();
      if (canonKey(k)) known++;
      rec[k] = m[2].trim();
    }
    if (known >= 2) out.push({ raw: b.trim(), rec });
  }
  return out;
}

/** 붙여넣은 텍스트 → 캡처 목록. 링크·JSON·요약 블록을 모두 찾는다. */
export function extractCaptures(text: string, today: ISODate = todayISO()): Capture[] {
  const out: Capture[] = [];
  let rest = text;
  // 1) 링크
  const links = findLinks(text);
  for (const raw of links) {
    const q = raw.slice(raw.indexOf('#/quick?') + '#/quick?'.length);
    const drafts = paramsToDrafts(queryToRecord(q), today);
    out.push({ source: 'link', raw, drafts });
    rest = rest.replace(raw, ' ');
  }
  // 2) JSON
  const segs = findJsonSegments(rest);
  let cleaned = '';
  let cursor = 0;
  for (const s of segs) {
    const drafts = jsonToDrafts(s.value, today);
    if (drafts.length) out.push({ source: 'json', raw: rest.slice(s.start, s.end), drafts });
    cleaned += rest.slice(cursor, s.start) + '\n\n';
    cursor = s.end;
  }
  cleaned += rest.slice(cursor);
  // 3) 한국어 요약 블록
  for (const b of textBlocks(cleaned.replace(/\r/g, ''))) {
    const { fields, unknown } = canonicalize(b.rec);
    out.push({ source: 'text', raw: b.raw, drafts: [fieldsToDraft(fields, today, unknown)] });
  }
  return out;
}

/** 단일 링크(#/quick?...)의 해시 부분 → 캡처 */
export function captureFromHash(hash: string, today: ISODate = todayISO()): Capture | null {
  const i = hash.indexOf('quick?');
  if (i < 0) return null;
  const q = hash.slice(i + 'quick?'.length);
  const drafts = paramsToDrafts(queryToRecord(q), today);
  return { source: 'link', raw: `#/quick?${q}`, drafts };
}

/** 지문: 모드 + 정규화한 이름 + 날짜 + 금액 + 거래처 */
export function fingerprint(d: DraftData): string {
  const n = normalizeName(d.mode === 'sell' ? d.target || d.name : d.name).replace(/\s/g, '');
  if (d.mode === 'add') return hash64(`add|${n}|${d.buyDate}|${d.buyPrice ?? ''}|${(d.buyFrom ?? '').trim()}`);
  if (d.mode === 'sell') return hash64(`sell|${n}|${d.sellDate}|${d.sellPrice ?? ''}|${(d.sellTo ?? '').trim()}`);
  return hash64(`expense|${n}|${d.date}|${d.amount ?? ''}`);
}

/** 저장 전에 반드시 고쳐야 하는 문제 */
export function draftIssues(d: DraftData): string[] {
  const out: string[] = [];
  if (d.mode === 'add') {
    if (!d.name.trim()) out.push('물건 이름이 없어요');
    if (d.buyPrice === undefined) out.push('매입가가 없어요');
    else if (d.buyPrice < 0) out.push('매입가가 음수예요');
    if (d.soldNow && d.soldNow.sellPrice === undefined) out.push('판매가가 없어요');
  } else if (d.mode === 'sell') {
    if (!d.name.trim() && !d.target) out.push('판매한 물건을 알 수 없어요');
    if (d.sellPrice === undefined) out.push('판매가가 없어요');
  } else {
    if (d.amount === undefined) out.push('지출 금액이 없어요');
  }
  return out;
}

export function draftAmount(d: DraftData): number | undefined {
  if (d.mode === 'add') return d.buyPrice;
  if (d.mode === 'sell') return d.sellPrice;
  return d.amount;
}

export function draftDate(d: DraftData): ISODate | undefined {
  if (d.mode === 'add') return d.buyDate;
  if (d.mode === 'sell') return d.sellDate;
  return d.date;
}

/** 거래처 줄임말 → 기본 거래처 이름 */
const CHANNEL_SHORT: Record<string, string> = {
  번개: '번개장터',
  번장: '번개장터',
  당근마켓: '당근',
  중나: '중고나라',
  오프: '오프라인',
};

/**
 * 한 줄 입력: "맥북에어 M2 95 당근 택배4천"
 * - 단위 없는 1~4자리 숫자는 만원 단위로 본다(95 → 950,000)
 * - 거래처 이름, "택배/배송비 4천", "수수료 3천" 인식
 * - "판매", "팔았" 이 있으면 판매 초안
 */
export function parseOneLine(input: string, channels: string[], today: ISODate = todayISO()): DraftData | null {
  const s = input.trim();
  if (!s) return null;
  const isSell = /(판매|팔았|팔음|판매완료|sold)/.test(s);
  const isExpense = /^(지출|경비)\s/.test(s);
  const words = s.replace(/(판매완료|판매|팔았어|팔았음|팔았|팔음|sold)/g, ' ').replace(/^(지출|경비)\s/, '').split(/\s+/).filter(Boolean);
  const nameParts: string[] = [];
  let price: number | undefined;
  let channel: string | undefined;
  const cs: DraftCost[] = [];
  let date: ISODate | undefined;
  for (const w of words) {
    const cm = /^(택배|배송비?|택배비)([\d.,]+[만천백]?원?|[\d.,]*[만천]+.*)$/.exec(w);
    if (cm) {
      const a = parseAmount(cm[2]);
      if (a) cs.push({ kind: 'shipping', amount: a });
      continue;
    }
    const fm = /^(수수료)(.+)$/.exec(w);
    if (fm) {
      const a = parseAmount(fm[2]);
      if (a) cs.push({ kind: 'fee', amount: a });
      continue;
    }
    const bare = w.replace(/에서$/, '');
    const ch =
      channels.find((c) => c === bare) ??
      (CHANNEL_SHORT[bare] && channels.includes(CHANNEL_SHORT[bare]) ? CHANNEL_SHORT[bare] : undefined);
    if (ch && !channel) {
      channel = ch;
      continue;
    }
    const dd = parseDate(w, today);
    if (dd && !/^\d{1,4}$/.test(w)) {
      date = dd;
      continue;
    }
    if (price === undefined && nameParts.length > 0) {
      if (/^\d{1,4}(\.\d+)?$/.test(w)) {
        price = Math.round(parseFloat(w) * 10000);
        continue;
      }
      if (/\d/.test(w) && /[만천억원]$/.test(w)) {
        const a = parseAmount(w);
        if (a !== null) {
          price = a;
          continue;
        }
      }
      if (/^\d{5,}$/.test(w.replace(/,/g, ''))) {
        price = parseAmount(w) ?? undefined;
        continue;
      }
    }
    nameParts.push(w);
  }
  const name = nameParts.join(' ');
  if (isExpense) return { mode: 'expense', name: name || '기타 지출', amount: price, date: date ?? today };
  if (isSell) return { mode: 'sell', name, sellPrice: price, sellTo: channel, sellDate: date ?? today, costs: cs };
  return {
    mode: 'add',
    name,
    categoryId: resolveCategory(undefined, name),
    buyPrice: price,
    buyFrom: channel,
    buyDate: date ?? today,
    costs: cs,
    usage: 'resale',
    gifts: [],
    prices: {},
  };
}
