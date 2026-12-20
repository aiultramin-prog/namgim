/** AI 연결 안내: 프롬프트 복사 · 링크 형식 · 장부 브리핑(외부 전송 없음, 복사만) */
import { useMemo, useState } from 'react';
import { useLedger } from '../app/ledger';
import { useUI } from '../app/ui';
import { Icon } from '../ui/Icon';
import { Seg } from '../ui/kit';
import { fmtMonth, monthKey } from '../domain/dates';
import { fmtNum } from '../domain/money';
import { itemLabel } from '../domain/match';
import { disposalPriority } from '../domain/calc';
import { Page } from './More';

function baseUrl() {
  return `${location.origin}${location.pathname}`;
}

const PROMPTS = (base: string) => ({
  add: `너는 내 중고거래 장부 '남김'의 등록 도우미야.
내가 산 물건 설명을 보내면, 아래 형식의 등록 링크를 한 줄에 하나씩 만들어 줘.
${base}#/quick?mode=add&name=모델명&spec=상세&buyPrice=매입가&buyDate=YYYY-MM-DD&buyFrom=매입처&buyShip=배송비&expect=예상판매가&rid=고유번호
- 금액은 숫자만(원 단위). 모르는 값은 빼.
- 실사용 기기면 &personal=1, 사은품은 &gift=이름 (여러 개면 쉼표).
- rid는 이 대화에서 처음 만드는 링크마다 서로 다른 짧은 문자열(예: a1b2)로.
- 링크 아래에 한 줄 요약을 덧붙여 줘.`,
  sell: `너는 내 중고거래 장부 '남김'의 등록 도우미야.
내가 판 물건 설명을 보내면, 아래 형식의 판매 링크를 만들어 줘.
${base}#/quick?mode=sell&name=모델명&spec=용량·세대&target=재고번호&sellPrice=판매가&sellDate=YYYY-MM-DD&sellTo=판매처&sellShip=택배비&sellFee=수수료&rid=고유번호
- 재고번호(N-0012 같은)를 알면 target에 꼭 넣어. 모르면 빼고 모델명·용량·세대를 정확히.
- 금액은 숫자만. 모르는 값은 빼.`,
  multi: `너는 내 중고거래 장부 '남김'의 등록 도우미야.
여러 거래를 한 번에 정리할 땐 링크 하나에 번호를 붙여 담아 줘.
${base}#/quick?n=2&1.mode=add&1.name=…&1.buyPrice=…&2.mode=expense&2.item=포장재&2.amount=…&rid=고유번호
- 한 번에 산 묶음은 같은 lot 이름과 lotPrice(묶음 총액)를 각 물건에 붙여.
- 또는 아래 형식의 등록코드(JSON)로 줘도 돼:
{"items":[{"mode":"add","name":"…","buyPrice":0,"buyDate":"YYYY-MM-DD"}]}`,
});

export function AiGuide() {
  const ui = useUI();
  const { calc, data, catName } = useLedger();
  const [tab, setTab] = useState<'add' | 'sell' | 'multi'>('add');
  const base = baseUrl();
  const prompts = PROMPTS(base);
  const copy = async (text: string, msg = '복사했어요') => {
    try {
      await navigator.clipboard.writeText(text);
      ui.toast(msg);
    } catch {
      ui.toast('복사 권한이 없어요. 길게 눌러 직접 복사해 주세요.', { kind: 'error' });
    }
  };
  const briefing = useMemo(() => {
    const t = calc.totals;
    const cur = monthKey(calc.today);
    const m = calc.months.get(cur);
    const top = disposalPriority(calc.held, 5);
    const lines = [
      `[남김 장부 브리핑 · ${calc.today}]`,
      `${fmtMonth(cur)} 순수익 ${fmtNum(m?.net ?? 0)}원 (판매 ${m?.salesCount ?? 0}건, 지출 ${fmtNum(m?.expenses ?? 0)}원)`,
      `누적 확정수익 ${fmtNum(t.realizedProfit)}원 · 누적 순수익 ${fmtNum(t.netProfit)}원`,
      `보유 ${t.heldCount}개 · 재고 원가 ${fmtNum(t.inventoryCost)}원 · 장기재고 ${t.staleCount}개(${fmtNum(t.staleCost)}원)`,
      `재고 예상이익 ${fmtNum(t.expectedProfit)}원 · 예상 회수금액 ${fmtNum(t.expectedRecovery)}원 (예상가 없음 ${t.expectedMissing}개)`,
      '',
      '[먼저 정리할 재고]',
      ...top.map((c) => `- ${c.item.code} ${itemLabel(c.item)} (${catName(c.item.categoryId)}) · 원가 ${fmtNum(c.totalCost)}원 · ${c.heldDays}일째${c.item.prices.ask ? ` · 희망가 ${fmtNum(c.item.prices.ask)}원` : ''}`),
      '',
      '[보유 재고 전체]',
      ...calc.held.slice(0, 60).map((c) => `- ${c.item.code} ${itemLabel(c.item)} · 원가 ${fmtNum(c.totalCost)} · ${c.heldDays}일${c.item.usage === 'personal' ? ' · 실사용' : ''}`),
      '',
      '이 장부를 보고 이번 주에 무엇을 얼마에 팔면 좋을지 조언해 줘.',
    ];
    return lines.join('\n');
  }, [calc, catName]);
  const sample = `${base}#/quick?mode=add&name=${encodeURIComponent('아이패드 에어 5')}&spec=64GB&buyPrice=520000&buyDate=${calc.today}&buyFrom=${encodeURIComponent('당근')}&expect=610000&rid=guide01`;
  return (
    <Page title="AI 연결 안내" sub="ChatGPT·Claude 등 쓰던 AI에 그대로 붙여 쓰세요. 남김은 AI에 직접 접속하지 않아요.">
      <div className="steps-card card">
        <div className="step">
          <span className="n">1</span>
          <span>아래 프롬프트를 복사해 AI 대화 첫 메시지로 보내요.</span>
        </div>
        <div className="step">
          <span className="n">2</span>
          <span>거래를 말로 설명하면 AI가 등록 링크를 만들어 줘요.</span>
        </div>
        <div className="step">
          <span className="n">3</span>
          <span>링크를 누르거나 답변 전체를 붙여넣으면 받은함에 들어가요. 확인 후 한 번에 등록해요.</span>
        </div>
      </div>

      <section className="section">
        <div className="section-head">
          <h2>프롬프트</h2>
        </div>
        <div className="field">
          <Seg
            value={tab}
            onChange={setTab}
            options={[
              ['add', '매입'],
              ['sell', '판매'],
              ['multi', '여러 건'],
            ]}
          />
        </div>
        <pre className="code-block">{prompts[tab]}</pre>
        <button className="btn primary block" onClick={() => copy(prompts[tab], '프롬프트를 복사했어요')}>
          <Icon name="copy" size={18} /> 프롬프트 복사
        </button>
      </section>

      <section className="section">
        <div className="section-head">
          <h2>링크 형식</h2>
        </div>
        <div className="card">
          <p className="field-hint" style={{ marginTop: 0 }}>
            기존 앱의 <span className="mono">#/quick?…</span> 링크를 그대로 받아요. 한국어 키(매입가·판매처 등)와 영어 키 모두 인식하고, 같은 rid는 두 번 등록되지 않아요.
          </p>
          <pre className="code-block small">{sample}</pre>
          <div className="btn-row">
            <button className="btn soft sm" onClick={() => copy(sample)}>
              예시 링크 복사
            </button>

          </div>
          <p className="field-hint">모델·세대·저장 용량이 다른 물건은 자동으로 짝짓지 않아요. 재고번호(target)를 넣으면 가장 정확해요.</p>
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <h2>장부 브리핑</h2>
        </div>
        <div className="card">
          <p className="field-hint" style={{ marginTop: 0 }}>
            지금 장부 요약을 텍스트로 복사해 AI에 상담할 수 있어요. 복사만 하고 어디에도 보내지 않아요. 보유 {data.items.filter((i) => !i.deletedAt && i.status !== 'sold').length}개 기준.
          </p>
          <pre className="code-block small" style={{ maxHeight: 220 }}>
            {briefing}
          </pre>
          <button className="btn dark block" onClick={() => copy(briefing, '브리핑을 복사했어요')}>
            <Icon name="clipboard" size={18} /> 브리핑 복사
          </button>
        </div>
      </section>
    </Page>
  );
}
