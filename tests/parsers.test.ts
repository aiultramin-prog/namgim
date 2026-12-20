import { describe, expect, it } from 'vitest';
import { fmtCompact, fmtKorean, fmtPct, fmtSigned, parseAmount } from '../src/domain/money';
import { daysBetween, parseDate } from '../src/domain/dates';
import { autoPick, conflicts, extractAttrs, rankCandidates } from '../src/domain/match';
import { captureFromHash, draftIssues, extractCaptures, fingerprint, parseOneLine } from '../src/domain/capture';
import { mkItem } from './helpers';

describe('한국어 금액 (v1 대조)', () => {
  const cases: Array<[string, number | null]> = [
    ['145만 5천원', 1_455_000],
    ['1.5만원', 15_000],
    ['1억 2천만', 120_000_000],
    ['3천5백', 3_500],
    ['12,000', 12_000],
    ['₩980,000', 980_000],
    ['만원', 10_000],
    ['오천원', 5_000],
    ['150k', 150_000],
    ['95만', 950_000],
    ['0', 0],
    ['abc', null],
    ['', null],
    ['12만원 정도', 120_000],
  ];
  for (const [input, expected] of cases) {
    it(`${input || '(빈칸)'} → ${expected}`, () => expect(parseAmount(input)).toBe(expected));
  }
  it('표시', () => {
    expect(fmtKorean(1_455_000)).toBe('145만 5천원');
    expect(fmtCompact(3_240_000)).toBe('324만');
    expect(fmtCompact(484_000)).toBe('48.4만');
    expect(fmtSigned(-23_000)).toBe('−23,000');
    expect(fmtPct(null)).toBe('—');
    expect(fmtPct(0.125)).toBe('+12.5%');
  });
});

describe('날짜', () => {
  const T = '2026-12-19';
  it('상대 날짜', () => {
    expect(parseDate('오늘', T)).toBe(T);
    expect(parseDate('어제', T)).toBe('2026-12-18');
    expect(parseDate('그제', T)).toBe('2026-12-17');
  });
  it('형식들', () => {
    expect(parseDate('2026-03-05', T)).toBe('2026-03-05');
    expect(parseDate('20260305', T)).toBe('2026-03-05');
    expect(parseDate('26.03.05', T)).toBe('2026-03-05');
    expect(parseDate('3월 5일', T)).toBe('2026-03-05');
    expect(parseDate('12/1', T)).toBe('2026-12-01');
  });
  it('존재하지 않는 날짜 거부 (v1 P19 수정)', () => {
    expect(parseDate('2026-02-31', T)).toBeNull();
    expect(parseDate('2월 30일', T)).toBeNull();
  });
  it('연도 없는 미래 날짜는 작년', () => {
    expect(parseDate('3/20', '2026-01-05')).toBe('2025-03-20');
  });
  it('일수', () => expect(daysBetween('2026-10-18', '2026-12-19')).toBe(62));
});

describe('기기 매칭 — 충돌 시 자동 선택 금지', () => {
  const a = mkItem({ id: 'a', code: 'N-0139', name: '아이폰 15 프로', storage: '256GB', color: '블루' });
  const b = mkItem({ id: 'b', code: 'N-0140', name: '아이폰 15 프로', storage: '256GB', color: '블루' });
  const c = mkItem({ id: 'c', code: 'N-0141', name: '갤럭시 탭 S9' });
  const d = mkItem({ id: 'd', code: 'N-0142', name: '맥북 에어 M2 13' });

  it('동일 모델 두 대면 자동 선택하지 않는다', () => {
    expect(autoPick(rankCandidates('아이폰15프로 256', [a, b, c, d]))).toBeNull();
  });
  it('유일하고 충분히 비슷하면 자동 선택', () => {
    expect(autoPick(rankCandidates('맥북에어 M2', [a, c, d]))?.item.id).toBe('d');
  });
  it('세대 충돌 (M2 ↔ M3)', () => {
    expect(conflicts('맥북 에어 M3', '맥북 에어 M2 13')).toContain('모델·세대');
    expect(autoPick(rankCandidates('맥북 에어 M3', [d]))).toBeNull();
  });
  it('용량 충돌 (128 ↔ 256)', () => {
    expect(conflicts('아이폰 15 프로 128기가', '아이폰 15 프로 256GB 블루')).toContain('용량');
    expect(autoPick(rankCandidates('아이폰 15 프로 128기가', [a]))).toBeNull();
  });
  it('변형 충돌 (프로 ↔ 일반)', () => {
    expect(conflicts('아이폰 15', '아이폰 15 프로 256GB')).toContain('변형');
  });
  it('재고번호는 정확히 그 물건', () => {
    const r = rankCandidates('N-0140', [a, b]);
    expect(r[0].item.id).toBe('b');
    expect(r[0].score).toBe(1);
  });
  it('속성 추출', () => {
    expect(extractAttrs('아이폰15프로 1TB').storage).toBe(1024);
    expect(extractAttrs('갤럭시 S24 울트라 512').models).toContain('s24');
  });
});

describe('AI 캡처 (v1 링크 호환 + 다건)', () => {
  const T = '2026-12-19';
  it('v1 매입 링크 + 사은품', () => {
    const c = captureFromHash('#/quick?mode=add&cat=laptop&name=맥북 에어 M2&buyPrice=95만&buyFrom=당근&buyExtra=4천&personal=1&gift=매직 키보드', T)!;
    const d = c.drafts[0].data;
    expect(d.mode).toBe('add');
    if (d.mode !== 'add') throw 0;
    expect(d.buyPrice).toBe(950_000);
    expect(d.costs).toEqual([{ kind: 'v1', amount: 4_000 }]);
    expect(d.usage).toBe('personal');
    expect(d.gifts).toEqual(['매직 키보드']);
    expect(d.categoryId).toBe('laptop');
  });
  it('여러 링크를 전부 인식 (ChatGPT 보고 1번)', () => {
    const text = `첫째 https://x.pages.dev/#/quick?mode=sell&name=아이폰&sellPrice=100만&rid=a1
둘째 #/quick?mode=expense&name=택배박스&amount=5천&rid=a2
셋째 #/quick?mode=add&name=에어팟 프로 2&buyPrice=15만`;
    const caps = extractCaptures(text, T);
    expect(caps.length).toBe(3);
    expect(caps.map((c) => c.drafts[0].data.mode)).toEqual(['sell', 'expense', 'add']);
    expect(caps[0].drafts[0].rid).toBe('a1');
  });
  it('한 링크에 여러 건 (n, 1.name …) + 묶음', () => {
    const c = captureFromHash('#/quick?mode=add&n=2&lot=책상정리&lotPrice=100만&buyDate=어제&1.name=노트북&2.name=모니터&rid=r9', T)!;
    expect(c.drafts.length).toBe(2);
    expect(c.drafts[0].group).toBe('lot:책상정리');
    expect(c.drafts[1].rid).toBe('r9#2');
    const d = c.drafts[1].data;
    if (d.mode !== 'add') throw 0;
    expect(d.lotPrice).toBe(1_000_000);
    expect(d.buyDate).toBe('2026-12-18');
  });
  it('JSON 배열 등록코드', () => {
    const caps = extractCaptures('```json\n[{"모드":"매입","모델명":"갤럭시 S24","매입가":"62만"},{"mode":"sell","name":"아이패드","price":"40만","target":"N-0012"}]\n```', T);
    expect(caps.length).toBe(1);
    expect(caps[0].drafts.length).toBe(2);
    const s = caps[0].drafts[1].data;
    expect(s.mode).toBe('sell');
    if (s.mode !== 'sell') throw 0;
    expect(s.target).toBe('N-0012');
    expect(s.sellPrice).toBe(400_000);
  });
  it('한국어 키: 값 요약 두 블록', () => {
    const caps = extractCaptures('모드: 매입\n모델명: LG 27 모니터\n매입가: 21만원\n매입처: 당근\n\n모드: 지출\n항목: 포장재\n금액: 1만 2천원', T);
    expect(caps.length).toBe(2);
    expect(caps[1].drafts[0].data.mode).toBe('expense');
  });
  it('필수값 누락은 문제로 표시', () => {
    const c = captureFromHash('#/quick?mode=add&name=무언가', T)!;
    expect(draftIssues(c.drafts[0].data)).toContain('매입가가 없어요');
  });
  it('같은 내용은 같은 지문, 다른 가격은 다른 지문', () => {
    const a = captureFromHash('#/quick?mode=add&name=아이폰 15&buyPrice=80만&buyDate=2026-12-01', T)!.drafts[0].data;
    const b = captureFromHash('#/quick?mode=add&name=아이폰15&buyPrice=800000&buyDate=2026-12-01', T)!.drafts[0].data;
    const c = captureFromHash('#/quick?mode=add&name=아이폰15&buyPrice=810000&buyDate=2026-12-01', T)!.drafts[0].data;
    expect(fingerprint(a)).toBe(fingerprint(b));
    expect(fingerprint(a)).not.toBe(fingerprint(c));
  });
  it('한 줄 입력', () => {
    const d = parseOneLine('맥북에어 M2 95 당근 택배4천', ['당근', '번개장터'], T)!;
    expect(d.mode).toBe('add');
    if (d.mode !== 'add') throw 0;
    expect(d.name).toBe('맥북에어 M2');
    expect(d.buyPrice).toBe(950_000);
    expect(d.buyFrom).toBe('당근');
    expect(d.costs).toEqual([{ kind: 'shipping', amount: 4_000 }]);
    const s = parseOneLine('아이폰 15 프로 판매 112만 번개장터', ['당근', '번개장터'], T)!;
    expect(s.mode).toBe('sell');
  });
  it('거래처 줄임말(번개·번장·중나)과 "~에서"', () => {
    const ch = ['당근', '번개장터', '중고나라'];
    const a = parseOneLine('에어팟 프로2 12만 번개', ch, T)!;
    if (a.mode !== 'add') throw 0;
    expect(a.name).toBe('에어팟 프로2');
    expect(a.buyFrom).toBe('번개장터');
    const b = parseOneLine('갤럭시 S24 72만 중나에서', ch, T)!;
    if (b.mode !== 'add') throw 0;
    expect(b.buyFrom).toBe('중고나라');
    // 목록에 없는 거래처의 줄임말은 이름으로 남긴다
    const c = parseOneLine('번개 충전기 2만', ['당근'], T)!;
    if (c.mode !== 'add') throw 0;
    expect(c.buyFrom).toBeUndefined();
  });
});
