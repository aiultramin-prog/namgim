/** 더보기 · 거래처 · 분류 · 휴지통 · 진단 */
import { useEffect, useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useLedger } from '../app/ledger';
import { SheetFrame, useUI } from '../app/ui';
import { back, go } from '../app/router';
import { applyTheme, prefs, type Theme } from '../app/prefs';
import { Icon, Logo } from '../ui/Icon';
import { AsyncButton, Empty, Field, Money, Seg, SmallMoney, Switch, errorMessage } from '../ui/kit';
import { fmtDate, fmtRelative, localDateOf, todayISO } from '../domain/dates';
import { fmtNum } from '../domain/money';
import type { Category, Channel } from '../domain/types';
import { DB_NAMES } from '../data/db';
import { resetDemo } from '../data/demo';
import { APP_VERSION } from '../data/backup';
import { undoToast } from '../sheets/item';
import { syncLabel, useSync } from '../app/sync';

function Page({ title, sub, children, backTo = '/more' }: { title: string; sub?: ReactNode; children: ReactNode; backTo?: string }) {
  return (
    <div className="screen narrow">
      <header className="topbar">
        <div className="row" style={{ gap: 4, minWidth: 0 }}>
          <button className="icon-btn back-btn" onClick={() => back(backTo)} aria-label="뒤로">
            <Icon name="back" />
          </button>
          <div style={{ minWidth: 0 }}>
            <div className="title">{title}</div>
            {sub ? <div className="sub">{sub}</div> : null}
          </div>
        </div>
      </header>
      {children}
    </div>
  );
}
export { Page };

function Row({ icon, label, sub, to, run, end }: { icon: string; label: string; sub?: ReactNode; to?: string; run?: () => void; end?: ReactNode }) {
  return (
    <button className="list-row tap" onClick={run ?? (() => to && go(to))}>
      <span className="lead">
        <Icon name={icon} size={20} />
      </span>
      <span className="grow" style={{ minWidth: 0 }}>
        <span className="t" style={{ display: 'block' }}>
          {label}
        </span>
        {sub ? <span className="s">{sub}</span> : null}
      </span>
      <span className="end">{end ?? <Icon name="chevron" size={18} />}</span>
    </button>
  );
}

function SyncRow() {
  const { status, pending, lastAt, config } = useSync();
  const { text, tone } = syncLabel(status, pending, lastAt);
  return (
    <Row
      icon={tone === 'bad' || tone === 'warn' ? 'cloudOff' : 'cloud'}
      label={config ? '폰 · 노트북 · 병원 PC 동기화' : '폰 · 노트북 · 병원 PC에서 같은 장부'}
      sub={
        config ? (
          <span className="row" style={{ gap: 6 }}>
            <span className={`sync-led tone-${tone}`} />
            {text}
          </span>
        ) : (
          '내 GitHub 비공개 저장소로 맞춰요 · 0원'
        )
      }
      to="/more/sync"
    />
  );
}

export function More() {
  const { kind, switchLedger, data, hide, setHide, repo } = useLedger();
  const ui = useUI();
  const [theme, setTheme] = useState<Theme>(prefs.theme());
  const trashCount = data.items.filter((i) => i.deletedAt).length + data.lots.filter((l) => l.deletedAt).length + data.expenses.filter((e) => e.deletedAt).length;
  const reset = async () => {
    const ok = await ui.confirm({ title: '샘플 장부를 처음 상태로 되돌릴까요?', body: '샘플 장부만 다시 만들어요. 내 장부는 건드리지 않아요.', ok: '되돌리기' });
    if (!ok) return;
    try {
      await resetDemo(repo);
      ui.toast('샘플 장부를 새로 만들었어요');
    } catch (e) {
      ui.toast(errorMessage(e), { kind: 'error' });
    }
  };
  return (
    <div className="screen narrow">
      <header className="topbar">
        <div className="title">더보기</div>
      </header>

      <div className="ledger-card">
        <div className="between">
          <div>
            <div className="kicker">지금 보는 장부</div>
            <div className="ledger-name">{kind === 'sample' ? '샘플 장부' : '내 장부'}</div>
          </div>
          <Logo size={34} />
        </div>
        <Seg
          value={kind}
          onChange={(k) => switchLedger(k)}
          options={[
            ['main', '내 장부'],
            ['sample', '샘플 장부'],
          ]}
        />
        <p className="field-hint" style={{ marginBottom: 0 }}>
          두 장부는 서로 다른 저장소({DB_NAMES.main} / {DB_NAMES.sample})에 있어 절대 섞이지 않아요.
          {kind === 'sample' ? ' 샘플에서 마음껏 눌러 보세요.' : ''}
        </p>
        {kind === 'sample' ? (
          <button className="btn soft sm" style={{ marginTop: 10 }} onClick={reset}>
            <Icon name="refresh" size={16} /> 샘플 처음 상태로
          </button>
        ) : null}
      </div>

      <section className="section">
        <div className="section-head">
          <h2>기기 간 동기화</h2>
        </div>
        <div className="list">
          <SyncRow />
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <h2>장부</h2>
        </div>
        <div className="list">
          <Row icon="receipt" label="지출" sub="포장재·교통비 등 운영비" to="/expenses" />
          <Row icon="inbox" label="AI 받은함" sub={data.pending.length ? `확인할 거래 ${data.pending.length}건` : '비어 있어요'} to="/inbox" />
          <Row icon="spark" label="AI 연결 안내" sub="AI가 만든 링크·등록코드로 원클릭 등록" to="/more/ai" />
          <Row icon="trash" label="휴지통" sub={trashCount ? `${trashCount}건 — 복원할 수 있어요` : '비어 있어요'} to="/more/trash" />
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <h2>데이터</h2>
        </div>
        <div className="list">
          <Row
            icon="shield"
            label="백업·복원·CSV"
            sub={data.lastBackupAt ? `마지막 백업 ${fmtRelative(localDateOf(data.lastBackupAt), todayISO())}` : '아직 백업이 없어요'}
            to="/more/backup"
          />
          <Row icon="upload" label="기존 앱(v1) 데이터 가져오기" sub="내 장부로만 가져와요 · 전후 합계 검증" to="/more/import" />
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <h2>설정</h2>
        </div>
        <div className="list">
          <Row icon="store" label="거래처·수수료" sub={`${data.channels.length}곳 · 판매 비용 자동 계산`} to="/more/channels" />
          <Row icon="folder" label="분류·장기재고 기준" sub={`${data.categories.length}개 분류`} to="/more/categories" />
          <div className="list-row">
            <span className="lead">
              <Icon name={theme === 'dark' ? 'moon' : theme === 'light' ? 'sun' : 'auto'} size={20} />
            </span>
            <span className="t grow">화면</span>
            <Seg
              value={theme}
              onChange={(t) => {
                setTheme(t);
                prefs.setTheme(t);
                applyTheme(t);
              }}
              options={[
                ['auto', '자동'],
                ['light', '라이트'],
                ['dark', '다크'],
              ]}
            />
          </div>
          <div className="list-row">
            <span className="lead">
              <Icon name="eyeOff" size={20} />
            </span>
            <span className="grow">
              <span className="t" style={{ display: 'block' }}>
                금액 숨기기
              </span>
              <span className="s">사람 많은 곳에서 화면을 열 때</span>
            </span>
            <Switch on={hide} onChange={setHide} label="금액 숨기기" />
          </div>
          <Row icon="info" label="진단·정보" sub={`남김 ${APP_VERSION}`} to="/more/diag" />
        </div>
      </section>
      <p className="field-hint center" style={{ marginTop: 24 }}>
        남김은 이 기기 안에만 저장해요. 서버로 보내는 데이터가 없어요.
      </p>
    </div>
  );
}

// ───────────── 거래처 ─────────────

export function Channels() {
  const { data } = useLedger();
  const ui = useUI();
  return (
    <Page title="거래처·수수료" sub="판매할 때 수수료·택배비를 자동으로 넣어요">
      <div className="list">
        {data.channels.map((c) => (
          <Row
            key={c.id}
            icon="store"
            label={c.name}
            sub={`수수료 ${c.feeRate}%${c.feeFixed ? ` + ${fmtNum(c.feeFixed)}원` : ''} · 택배비 ${c.defaultShipping ? `${fmtNum(c.defaultShipping)}원` : '없음'}`}
            run={() => ui.openSheet(({ close }) => <ChannelSheet close={close} ch={c} />)}
          />
        ))}
      </div>
      <button className="btn soft block" style={{ marginTop: 12 }} onClick={() => ui.openSheet(({ close }) => <ChannelSheet close={close} />)}>
        <Icon name="plus" size={18} /> 거래처 추가
      </button>
    </Page>
  );
}

function ChannelSheet({ close, ch }: { close: () => void; ch?: Channel }) {
  const { repo } = useLedger();
  const ui = useUI();
  const [name, setName] = useState(ch?.name ?? '');
  const [rate, setRate] = useState(ch ? String(ch.feeRate) : '0');
  const [fixed, setFixed] = useState<number | null>(ch?.feeFixed ?? 0);
  const [ship, setShip] = useState<number | null>(ch?.defaultShipping ?? 0);
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    const r = parseFloat(rate);
    if (!Number.isFinite(r) || r < 0 || r > 100) return setErr('수수료율은 0~100% 사이로 입력해 주세요.');
    try {
      await repo.saveChannel({ id: ch?.id, name, feeRate: r, feeFixed: fixed ?? 0, defaultShipping: ship ?? 0 }, ch?.rev);
      close();
      ui.toast('거래처를 저장했어요');
    } catch (e) {
      setErr(errorMessage(e));
    }
  };
  const del = async () => {
    if (!ch) return;
    if (!(await ui.confirm({ title: `${ch.name}을(를) 지울까요?`, body: '이미 기록한 판매의 거래처 이름은 그대로 남아요.', ok: '지우기', danger: true }))) return;
    try {
      const { batchId } = await repo.deleteChannel(ch.id);
      close();
      undoToast(ui, repo, '거래처를 지웠어요', batchId);
    } catch (e) {
      setErr(errorMessage(e));
    }
  };
  return (
    <SheetFrame title={ch ? '거래처 수정' : '거래처 추가'}>
      <div className="sheet-body">
        <Field label="이름">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus={!ch} />
        </Field>
        <div className="grid2">
          <Field label="수수료율(%)">
            <input className="input num" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} />
          </Field>
          <Field label="건당 고정 수수료">
            <SmallMoney value={fixed} onChange={setFixed} />
          </Field>
        </div>
        <Field label="기본 택배비(판매자 부담)">
          <SmallMoney value={ship} onChange={setShip} />
        </Field>
        <p className="field-hint">판매가 10만원이면 수수료 {fmtNum(Math.round((100000 * (parseFloat(rate) || 0)) / 100) + (fixed ?? 0))}원이 자동으로 들어가요. 판매할 때 고칠 수 있어요.</p>
        {err ? <div className="field-error">{err}</div> : null}
      </div>
      <div className="sheet-foot">
        <div className="btn-row">
          {ch ? (
            <AsyncButton className="btn danger" onClick={del}>
              삭제
            </AsyncButton>
          ) : null}
          <AsyncButton className="btn primary" onClick={save}>
            저장
          </AsyncButton>
        </div>
      </div>
    </SheetFrame>
  );
}

// ───────────── 분류 ─────────────

const ICONS = ['laptop', 'phone', 'tablet', 'monitor', 'accessory', 'appliance', 'fashion', 'other'];

export function Categories() {
  const { data, calc } = useLedger();
  const ui = useUI();
  return (
    <Page title="분류·장기재고 기준" sub="분류마다 며칠 지나면 장기재고로 볼지 정해요">
      <div className="list">
        {data.categories.map((c) => {
          const n = calc.held.filter((h) => h.item.categoryId === c.id).length;
          return (
            <Row
              key={c.id}
              icon={c.icon}
              label={c.name}
              sub={`${c.staleDays}일 지나면 장기재고 · 보유 ${n}개`}
              run={() => ui.openSheet(({ close }) => <CategorySheet close={close} cat={c} />)}
            />
          );
        })}
      </div>
      <button className="btn soft block" style={{ marginTop: 12 }} onClick={() => ui.openSheet(({ close }) => <CategorySheet close={close} />)}>
        <Icon name="plus" size={18} /> 분류 추가
      </button>
    </Page>
  );
}

function CategorySheet({ close, cat }: { close: () => void; cat?: Category }) {
  const { repo } = useLedger();
  const ui = useUI();
  const [name, setName] = useState(cat?.name ?? '');
  const [days, setDays] = useState(String(cat?.staleDays ?? 30));
  const [icon, setIcon] = useState(cat?.icon ?? 'other');
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    try {
      await repo.saveCategory({ id: cat?.id, name, staleDays: parseInt(days, 10), icon }, cat?.rev);
      close();
      ui.toast('분류를 저장했어요');
    } catch (e) {
      setErr(errorMessage(e));
    }
  };
  return (
    <SheetFrame title={cat ? '분류 수정' : '분류 추가'} small>
      <div className="sheet-body">
        <Field label="이름">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="장기재고 기준(일)">
          <input className="input num" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))} />
        </Field>
        <div className="field">
          <span className="label" style={{ fontSize: 13, fontWeight: 620, color: 'var(--ink-2)' }}>
            아이콘
          </span>
          <div className="icon-pick">
            {ICONS.map((i) => (
              <button key={i} className={icon === i ? 'on' : ''} onClick={() => setIcon(i)} aria-label={i} aria-pressed={icon === i}>
                <Icon name={i} size={22} />
              </button>
            ))}
          </div>
        </div>
        {err ? <div className="field-error">{err}</div> : null}
      </div>
      <div className="sheet-foot">
        <AsyncButton onClick={save}>저장</AsyncButton>
      </div>
    </SheetFrame>
  );
}

// ───────────── 휴지통 ─────────────

export function Trash() {
  const { data, repo } = useLedger();
  const ui = useUI();
  const lots = data.lots.filter((l) => l.deletedAt);
  const lotIds = new Set(lots.map((l) => l.id));
  const items = data.items.filter((i) => i.deletedAt && !(i.lotId && lotIds.has(i.lotId) && i.deletedAt === data.lots.find((l) => l.id === i.lotId)?.deletedAt));
  const expenses = data.expenses.filter((e) => e.deletedAt);
  const run = async (p: Promise<unknown>, msg: string) => {
    try {
      await p;
      ui.toast(msg);
    } catch (e) {
      ui.toast(errorMessage(e), { kind: 'error' });
    }
  };
  const empty = !lots.length && !items.length && !expenses.length;
  return (
    <Page title="휴지통" sub="지운 기록은 계산에서 빠지고, 여기에서 복원할 수 있어요">
      {empty ? <Empty icon="trash" title="휴지통이 비어 있어요" /> : null}
      {lots.length ? (
        <section className="section">
          <div className="section-head">
            <h2>묶음</h2>
          </div>
          <div className="list">
            {lots.map((l) => (
              <div className="list-row" key={l.id}>
                <span className="lead">
                  <Icon name="layers" size={18} />
                </span>
                <span className="grow" style={{ minWidth: 0 }}>
                  <span className="t ellipsis" style={{ display: 'block' }}>
                    {l.name}
                  </span>
                  <span className="s">
                    {l.code} · 구성원 {data.items.filter((i) => i.lotId === l.id).length}개 · {fmtDate(l.deletedAt!.slice(0, 10))} 삭제
                  </span>
                </span>
                <button className="btn xs soft" onClick={() => run(repo.restoreLot(l.id), '묶음을 복원했어요')}>
                  복원
                </button>
              </div>
            ))}
          </div>
        </section>
      ) : null}
      {items.length ? (
        <section className="section">
          <div className="section-head">
            <h2>물건</h2>
          </div>
          <div className="list">
            {items.map((i) => (
              <div className="list-row" key={i.id}>
                <span className="lead">
                  <Icon name="box" size={18} />
                </span>
                <button className="grow" style={{ minWidth: 0, textAlign: 'left' }} onClick={() => go(`/item/${i.id}`)}>
                  <span className="t ellipsis" style={{ display: 'block' }}>
                    {i.name}
                  </span>
                  <span className="s">
                    {i.code} · <Money value={i.buy.price} />원 · {fmtDate(i.deletedAt!.slice(0, 10))} 삭제
                  </span>
                </button>
                <button className="btn xs soft" onClick={() => run(repo.restoreItem(i.id), '물건을 복원했어요')}>
                  복원
                </button>
              </div>
            ))}
          </div>
        </section>
      ) : null}
      {expenses.length ? (
        <section className="section">
          <div className="section-head">
            <h2>지출</h2>
          </div>
          <div className="list">
            {expenses.map((e) => (
              <div className="list-row" key={e.id}>
                <span className="lead">
                  <Icon name="receipt" size={18} />
                </span>
                <span className="grow" style={{ minWidth: 0 }}>
                  <span className="t ellipsis" style={{ display: 'block' }}>
                    {e.name}
                  </span>
                  <span className="s">
                    {fmtDate(e.date)} · <Money value={e.amount} />원
                  </span>
                </span>
                <button className="btn xs soft" onClick={() => run(repo.restoreExpense(e.id), '지출을 복원했어요')}>
                  복원
                </button>
              </div>
            ))}
          </div>
        </section>
      ) : null}
    </Page>
  );
}

// ───────────── 진단 ─────────────

export function Diagnostics() {
  const { repo, db, calc, kind } = useLedger();
  const ui = useUI();
  const counts = useLiveQuery(async () => {
    const out: Record<string, number> = {};
    for (const t of db.tables) out[t.name] = await t.count();
    return out;
  }, [db]);
  const [est, setEst] = useState<{ usage?: number; quota?: number; persisted?: boolean } | null>(null);
  const [verify, setVerify] = useState<string | null>(null);
  const [armed, setArmed] = useState(repo.failNext);
  useEffect(() => {
    (async () => {
      try {
        const e = await navigator.storage?.estimate?.();
        const p = await navigator.storage?.persisted?.();
        setEst({ usage: e?.usage, quota: e?.quota, persisted: p });
      } catch {
        setEst({});
      }
    })();
  }, []);
  const check = async () => {
    const fresh = await repo.computeNow(calc.today);
    const a = fresh.totals;
    const b = calc.totals;
    const keys = ['realizedProfit', 'expensesTotal', 'netProfit', 'inventoryCost', 'feltHolding', 'personalFelt', 'expectedProfit', 'expectedRecovery'] as const;
    const bad = keys.filter((k) => a[k] !== b[k]);
    setVerify(bad.length ? `불일치: ${bad.join(', ')}` : `일치 — 확정수익 ${fmtNum(a.realizedProfit)} · 재고원가 ${fmtNum(a.inventoryCost)} · 순수익 ${fmtNum(a.netProfit)}`);
  };
  const mb = (n?: number) => (n === undefined ? '—' : `${(n / 1024 / 1024).toFixed(1)}MB`);
  return (
    <Page title="진단·정보" sub={`남김 ${APP_VERSION}`}>
      <div className="card">
        <div className="kv-row">
          <span className="k">장부</span>
          <span className="v">
            {kind === 'sample' ? '샘플' : '내 장부'} · <span className="mono">{DB_NAMES[kind]}</span>
          </span>
        </div>
        <div className="kv-row">
          <span className="k">저장 공간</span>
          <span className="v">
            {mb(est?.usage)} / {mb(est?.quota)}
          </span>
        </div>
        <div className="kv-row">
          <span className="k">영구 저장</span>
          <span className="v">{est?.persisted ? '허용됨' : '브라우저가 정리할 수 있음'}</span>
        </div>
        <div className="kv-row">
          <span className="k">다중 탭 쓰기 잠금</span>
          <span className="v">{'locks' in navigator ? 'Web Locks' : '탭 내부 대기열'}</span>
        </div>
        <div className="kv-row">
          <span className="k">계산에서 뺀 기록</span>
          <span className="v">{calc.quarantined.length ? calc.quarantined.join(', ') : '없음'}</span>
        </div>
      </div>
      <section className="section">
        <div className="section-head">
          <h2>저장된 기록</h2>
        </div>
        <div className="card">
          {counts
            ? Object.entries(counts).map(([k, v]) => (
                <div className="kv-row" key={k}>
                  <span className="k mono">{k}</span>
                  <span className="v">{fmtNum(v)}</span>
                </div>
              ))
            : null}
        </div>
      </section>
      <section className="section">
        <div className="section-head">
          <h2>점검</h2>
        </div>
        <div className="card">
          <button className="btn soft block" onClick={check}>
            저장소에서 다시 읽어 합계 대조
          </button>
          {verify ? <p className={`field-hint ${verify.startsWith('불일치') ? 'loss' : 'gain'}`}>{verify}</p> : null}
          <div className="divider" />
          <div className="switch-row">
            <span>
              <b style={{ fontWeight: 650 }}>다음 저장 실패시키기</b>
              <span className="field-hint" style={{ display: 'block' }}>
                저장 실패 시 아무것도 남지 않고 성공 메시지도 뜨지 않는지 확인해요
              </span>
            </span>
            <Switch
              on={armed}
              onChange={(v) => {
                repo.failNext = v;
                setArmed(v);
                if (v) ui.toast('다음 저장 한 번이 실패해요');
              }}
              label="오류 주입"
            />
          </div>
        </div>
      </section>
    </Page>
  );
}
