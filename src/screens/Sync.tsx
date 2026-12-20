/** 기기 간 동기화: 연결 · 상태 · 다른 기기 연결(QR) · 공용 PC 잠금 화면 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Dexie from 'dexie';
import { encode } from 'uqr';
import { useLedger } from '../app/ledger';
import { SheetFrame, useUI, vibrate } from '../app/ui';
import { go, useRoute } from '../app/router';
import { ago, syncLabel, useSync } from '../app/sync';
import {
  appUrl,
  DATA_REPO,
  defaultDeviceName,
  fmtPairCode,
  makePairCode,
  makePairLink,
  MAX_PIN_FAILS,
  openPairLink,
  PAIR_TTL_MIN,
  parsePairQuery,
  suggestedRepo,
  syncConfig,
  tokenCreateUrl,
  type DeviceMode,
  type PairPayload,
  type Sealed,
} from '../app/syncConfig';
import { GitHubStore, isRepoName } from '../data/github';
import { DB_NAMES, LedgerDB } from '../data/db';
import { Icon, Logo } from '../ui/Icon';
import { AsyncButton, Field, Seg } from '../ui/kit';
import { Page } from './More';
import { prefs } from '../app/prefs';

// ───────────── QR ─────────────

export function QR({ text, size = 232 }: { text: string; size?: number }) {
  const { d, n } = useMemo(() => {
    const qr = encode(text, { ecc: 'L', border: 2 });
    let p = '';
    qr.data.forEach((row, y) =>
      row.forEach((on, x) => {
        if (on) p += `M${x} ${y}h1v1h-1z`;
      }),
    );
    return { d: p, n: qr.size };
  }, [text]);
  return (
    <svg className="qr" viewBox={`0 0 ${n} ${n}`} width={size} height={size} shapeRendering="crispEdges" role="img" aria-label="연결 QR 코드">
      <rect width={n} height={n} fill="#fff" />
      <path d={d} fill="#14171a" />
    </svg>
  );
}

// ───────────── 상태 표시(사이드바·홈) ─────────────

export function SyncDot({ compact }: { compact?: boolean }) {
  const { status, pending, lastAt, config } = useSync();
  const { text, tone } = syncLabel(status, pending, lastAt);
  if (compact) {
    if (!config) return null;
    return (
      <button className={`icon-btn rel mobile-only sync-chip tone-${tone}`} onClick={() => go('/more/sync')} aria-label={`동기화: ${text}`} title={text}>
        <Icon name={tone === 'bad' || tone === 'warn' ? 'cloudOff' : 'cloud'} />
        <span className={`sync-led tone-${tone}`} />
      </button>
    );
  }
  return (
    <button className="between sync-row" onClick={() => go('/more/sync')}>
      <span className="row" style={{ gap: 8 }}>
        <span className={`sync-led tone-${tone}`} />
        동기화
      </span>
      <b>{config ? text : '설정하기'}</b>
    </button>
  );
}

// ───────────── 동기화 화면 ─────────────

export function SyncScreen() {
  const sync = useSync();
  const { kind } = useLedger();
  return (
    <Page title="기기 간 동기화" sub="폰 · 노트북 · 병원 PC에서 같은 장부">
      {sync.config ? <Connected /> : <ConnectForm />}
      {kind === 'sample' && sync.config ? (
        <div className="banner neutral">
          <Icon name="info" size={18} />
          <span className="grow">지금은 샘플 장부를 보고 있어요. 동기화는 내 장부에서만 돌아가요.</span>
        </div>
      ) : null}
      <DeviceGuide />
    </Page>
  );
}

function Hero() {
  return (
    <div className="sync-hero">
      <div className="sync-orbit" aria-hidden>
        <span className="dev d1">
          <Icon name="phone" size={20} />
        </span>
        <span className="dev d2">
          <Icon name="phone" size={20} />
        </span>
        <span className="dev d3">
          <Icon name="laptop" size={20} />
        </span>
        <span className="dev d4">
          <Icon name="monitor" size={20} />
        </span>
        <span className="hub">
          <Logo size={30} />
        </span>
      </div>
      <h2>어느 기기에서 적어도, 같은 장부</h2>
      <p>
        기록은 <b>내 GitHub 비공개 저장소</b>에 저장돼요. 서버도 요금도 없어요. 기기마다 사본이 있어 인터넷이 끊겨도 쓸 수 있고, 연결되면 알아서 맞춰요.
      </p>
    </div>
  );
}

export function ConnectForm({ preset, onDone }: { preset?: PairPayload; onDone?: () => void }) {
  const sync = useSync();
  const ui = useUI();
  const { kind, switchLedger } = useLedger();
  const [repoName, setRepoName] = useState(preset?.r ?? suggestedRepo());
  const [token, setToken] = useState(preset?.t ?? '');
  const [mode, setMode] = useState<DeviceMode>('personal');
  const [device, setDevice] = useState(defaultDeviceName());
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const repoOk = isRepoName(repoName.trim());
  const tokenOk = /^(github_pat_|ghp_)[A-Za-z0-9_]{20,}$/.test(token.trim());
  const pinOk = mode === 'personal' || (/^\d{6}$/.test(pin) && pin === pin2);

  const connect = async () => {
    setErr(null);
    const repo = repoName.trim();
    const t = token.trim();
    try {
      const info = await new GitHubStore(repo, t).check();
      if (!info.private) {
        const ok = await ui.confirm({
          title: '공개 저장소예요',
          body: `${repo}는 누구나 볼 수 있는 저장소예요. 장부가 공개돼요. 비공개로 바꾼 뒤 연결하는 걸 권해요.`,
          ok: '그래도 연결',
          danger: true,
        });
        if (!ok) return;
      }
      if (info.canWrite === false) throw new Error('이 토큰은 저장소에 쓸 수 없어요. Contents 권한을 "Read and write"로 만들어 주세요.');
      await syncConfig.connect({ repo, token: t, mode, device, pin: mode === 'shared' ? pin : undefined });
      sync.reload();
      if (kind !== 'main') {
        ui.toast('내 장부로 바꿔 GitHub와 맞출게요');
        switchLedger('main');
      } else ui.toast(info.hasLedger ? 'GitHub 장부와 맞추는 중이에요' : '연결했어요. GitHub에 장부를 만드는 중이에요');
      onDone?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <>
      {preset ? null : <Hero />}
      <div className="card sync-steps">
        <Step n={1} title="장부 저장소">
          <Field hint="GitHub 아이디/저장소 이름. 비공개 저장소여야 해요.">
            <input className="input repo" value={repoName} onChange={(e) => setRepoName(e.target.value)} placeholder={`아이디/${DATA_REPO}`} autoCapitalize="off" autoCorrect="off" spellCheck={false} />
          </Field>
        </Step>
        <Step n={2} title="이 기기용 토큰">
          {preset ? (
            <p className="field-hint">연결 링크에서 토큰을 받았어요.</p>
          ) : (
            <>
              <a className="btn soft sm" href={tokenCreateUrl(repoName, device)} target="_blank" rel="noopener noreferrer">
                <Icon name="key" size={16} /> GitHub에서 토큰 만들기 <Icon name="arrowUpRight" size={14} />
              </a>
              <ul className="token-how">
                <li>
                  Repository access: <b>Only select repositories</b> → <span className="mono">{repoName.split('/')[1] || DATA_REPO}</span> (기본값 Public repositories로 두면 연결이 안 돼요)
                </li>
                <li>
                  Permissions → Contents: <b>Read and write</b>
                </li>
                <li>만든 뒤 보이는 토큰(github_pat_…)을 복사해 아래에 붙여 넣기</li>
              </ul>
              <Field error={token && !tokenOk ? 'github_pat_로 시작하는 토큰을 붙여 넣어 주세요.' : undefined}>
                <input
                  className="input mono"
                  type="password"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder="github_pat_…"
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                />
              </Field>
            </>
          )}
        </Step>
        <Step n={3} title="이 기기는">
          <Seg
            value={mode}
            onChange={setMode}
            options={[
              ['personal', '내 기기'],
              ['shared', '공용 PC'],
            ]}
          />
          <p className="field-hint">
            {mode === 'personal'
              ? '폰·내 노트북. 열면 바로 장부가 보이고 알아서 맞춰요.'
              : '병원 PC처럼 다른 사람도 쓰는 PC. PIN으로 잠그고, 탭을 닫거나 15분 넘게 자리를 비우면 잠겨요. 잠기면 이 PC의 장부 사본은 지워지고 PIN으로 열 때 다시 받아요.'}
          </p>
          <Field label="기기 이름" hint="GitHub 저장 기록에 남아요(어느 기기에서 고쳤는지).">
            <input className="input" value={device} onChange={(e) => setDevice(e.target.value)} maxLength={24} />
          </Field>
          {mode === 'shared' ? (
            <div className="grid2">
              <Field label="PIN 6자리">
                <input className="input mono" type="password" inputMode="numeric" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} autoComplete="new-password" />
              </Field>
              <Field label="한 번 더" error={pin2.length === 6 && pin !== pin2 ? '달라요' : undefined}>
                <input className="input mono" type="password" inputMode="numeric" maxLength={6} value={pin2} onChange={(e) => setPin2(e.target.value.replace(/\D/g, ''))} autoComplete="new-password" />
              </Field>
            </div>
          ) : null}
        </Step>
        {err ? (
          <div className="banner loss" role="alert">
            <Icon name="alert" size={18} />
            <span className="grow">{err}</span>
          </div>
        ) : null}
        <AsyncButton onClick={connect} disabled={!repoOk || !(preset || tokenOk) || !pinOk}>
          <Icon name="cloud" size={18} /> 연결하고 맞추기
        </AsyncButton>
      </div>
    </>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <section className="sync-step">
      <div className="sync-step-head">
        <span className="num">{n}</span>
        <h3>{title}</h3>
      </div>
      <div className="sync-step-body">{children}</div>
    </section>
  );
}

function Connected() {
  const sync = useSync();
  const ui = useUI();
  const cfg = sync.config!;
  const { text, tone } = syncLabel(sync.status, sync.pending, sync.lastAt);
  const st = sync.status;
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 20_000);
    return () => clearInterval(t);
  }, []);

  const disconnect = () =>
    ui.openSheet((api) => (
      <SheetFrame title="연결 끊기" onClose={api.close}>
        <div className="sheet-body">
        <p className="sheet-lead">GitHub의 장부는 그대로 남아요. 다른 기기는 계속 쓸 수 있어요.</p>
        <div className="stack">
          <AsyncButton
            className="btn soft block"
            onClick={async () => {
              await sync.disconnect();
              api.close();
              ui.toast('연결을 끊었어요. 이 기기의 장부는 그대로 있어요.');
            }}
          >
            연결만 끊기 (이 기기 장부는 남김)
          </AsyncButton>
          <AsyncButton
            className="btn danger block"
            onClick={async () => {
              if (sync.pending) {
                try {
                  await sync.syncNow({ quiet: true });
                } catch {
                  /* 아래 확인 */
                }
              }
              const ok = await ui.confirm({
                title: '이 기기에서 장부를 지울까요?',
                body: sync.pending
                  ? `아직 올라가지 않은 기록이 있어요. 지우면 그 기록은 사라져요.`
                  : '이 기기의 장부 사본과 연결 정보만 지워요. GitHub 장부와 다른 기기는 그대로예요. 노트북을 팔거나 넘길 때 쓰세요.',
                ok: '지우기',
                danger: true,
              });
              if (!ok) return;
              syncConfig.forget();
              localStorage.setItem(WIPE_FLAG, '1');
              location.reload();
            }}
          >
            연결 끊고 이 기기에서 지우기
          </AsyncButton>
        </div>
        </div>
      </SheetFrame>
    ));

  return (
    <>
      <div className={`sync-status tone-${tone}`}>
        <div className="sync-badge">
          {st.s === 'syncing' ? <span className="spinner" /> : <Icon name={tone === 'bad' || tone === 'warn' ? 'cloudOff' : 'cloud'} size={26} />}
        </div>
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="kicker">{cfg.mode === 'shared' ? '공용 PC · PIN 잠금' : '내 기기'}</div>
          <div className="sync-title">{text}</div>
          <div className="sync-sub mono">{cfg.repo}</div>
        </div>
      </div>

      {st.s === 'error' ? (
        <div className="banner loss" role="alert">
          <Icon name="alert" size={18} />
          <span className="grow">{st.message}</span>
          {st.auth ? (
            <button className="btn sm soft" onClick={disconnect}>
              다시 연결
            </button>
          ) : null}
        </div>
      ) : null}
      {st.s === 'offline' ? (
        <div className="banner warn">
          <Icon name="cloudOff" size={18} />
          <span className="grow">인터넷이 연결되면 자동으로 맞춰요. 그동안 기록은 이 기기에 안전하게 저장돼요.</span>
        </div>
      ) : null}
      {st.s === 'choice' ? <ChoiceCard local={st.local} remote={st.remote} /> : null}

      <div className="btn-row" style={{ marginBottom: 18 }}>
        <AsyncButton
          className="btn primary"
          onClick={async () => {
            const r = await sync.syncNow();
            if (r && !r.pulled && !r.pushed) ui.toast('이미 최신이에요');
          }}
        >
          <Icon name="refresh" size={18} /> 지금 맞추기
        </AsyncButton>
        <button className="btn soft" onClick={() => openPair(ui, cfg.repo)}>
          <Icon name="qr" size={18} /> 다른 기기 연결
        </button>
      </div>

      <div className="card flat kv">
        <div className="kv-row">
          <span className="k">이 기기</span>
          <span className="v">{cfg.device}</span>
        </div>
        <div className="kv-row">
          <span className="k">올릴 기록</span>
          <span className="v">{sync.pending ? `${sync.pending}건` : '없음'}</span>
        </div>
        <div className="kv-row">
          <span className="k">마지막으로 맞춘 때</span>
          <span className="v">{sync.lastAt ? ago(sync.lastAt) : '아직'}</span>
        </div>
        <div className="kv-row">
          <span className="k">연결한 날</span>
          <span className="v">{cfg.since.slice(0, 10)}</span>
        </div>
      </div>

      <div className="list" style={{ marginTop: 14 }}>
        {cfg.mode === 'shared' ? (
          <button className="list-row tap" onClick={() => void sync.lock()}>
            <span className="lead">
              <Icon name="lock" size={20} />
            </span>
            <span className="grow">
              <span className="t" style={{ display: 'block' }}>
                잠그고 자리 비우기
              </span>
              <span className="s">올린 뒤 이 PC의 장부 사본을 지워요</span>
            </span>
            <span className="end">
              <Icon name="chevron" size={18} />
            </span>
          </button>
        ) : null}
        <button
          className="list-row tap"
          onClick={() =>
            ui.openSheet((api) => (
              <RenameSheet
                close={api.close}
                current={cfg.device}
                onSave={(v) => {
                  syncConfig.rename(v);
                  sync.reload();
                }}
              />
            ))
          }
        >
          <span className="lead">
            <Icon name="edit" size={20} />
          </span>
          <span className="t grow">기기 이름 바꾸기</span>
          <span className="end">
            <Icon name="chevron" size={18} />
          </span>
        </button>
        <a className="list-row tap" href={`https://github.com/${cfg.repo}/commits`} target="_blank" rel="noopener noreferrer">
          <span className="lead">
            <Icon name="clock" size={20} />
          </span>
          <span className="grow">
            <span className="t" style={{ display: 'block' }}>
              GitHub에서 저장 기록 보기
            </span>
            <span className="s">기기별로 언제 무엇이 올라갔는지</span>
          </span>
          <span className="end">
            <Icon name="arrowUpRight" size={16} />
          </span>
        </a>
        <button className="list-row tap" onClick={disconnect}>
          <span className="lead">
            <Icon name="unlock" size={20} />
          </span>
          <span className="grow">
            <span className="t" style={{ display: 'block' }}>
              연결 끊기
            </span>
            <span className="s">노트북을 팔 때는 &lsquo;이 기기에서 지우기&rsquo;까지</span>
          </span>
          <span className="end">
            <Icon name="chevron" size={18} />
          </span>
        </button>
      </div>
    </>
  );
}

function RenameSheet({ close, current, onSave }: { close: () => void; current: string; onSave: (v: string) => void }) {
  const [v, setV] = useState(current);
  return (
    <SheetFrame title="기기 이름" onClose={close} small>
      <div className="sheet-body">
        <Field hint="GitHub 저장 기록에 이 이름으로 남아요.">
          <input className="input" value={v} onChange={(e) => setV(e.target.value)} maxLength={24} data-autofocus />
        </Field>
      </div>
      <div className="sheet-foot">
        <button
          className="btn primary block"
          onClick={() => {
            onSave(v);
            close();
          }}
        >
          저장
        </button>
      </div>
    </SheetFrame>
  );
}

function ChoiceCard({ local, remote }: { local: { items: number; lots: number; expenses: number }; remote: { items: number; lots: number; expenses: number } }) {
  const sync = useSync();
  const ui = useUI();
  const fmt = (c: typeof local) => `물건 ${c.items} · 묶음 ${c.lots} · 지출 ${c.expenses}`;
  const run = async (choice: 'merge' | 'adopt') => {
    if (choice === 'adopt') {
      const ok = await ui.confirm({
        title: 'GitHub 장부로 바꿀까요?',
        body: '이 기기의 기록은 지우기 전에 스냅샷(백업·복원 화면)으로 남겨 둬요.',
        ok: 'GitHub 장부로 바꾸기',
        danger: true,
      });
      if (!ok) return;
    }
    await sync.syncNow({ choice });
  };
  return (
    <div className="card choice-card">
      <div className="kicker">처음 연결</div>
      <h3>이 기기와 GitHub에 서로 다른 장부가 있어요</h3>
      <div className="choice-vs">
        <div>
          <span className="faint">이 기기</span>
          <b>{fmt(local)}</b>
        </div>
        <div>
          <span className="faint">GitHub</span>
          <b>{fmt(remote)}</b>
        </div>
      </div>
      <AsyncButton onClick={() => run('merge')}>
        <Icon name="layers" size={18} /> 합치기 (권장)
      </AsyncButton>
      <p className="field-hint">두 장부의 기록을 모두 남겨요. 같은 이름의 분류·거래처는 하나로 맞춰요.</p>
      <AsyncButton className="btn soft block" onClick={() => run('adopt')}>
        GitHub 장부로 바꾸기
      </AsyncButton>
    </div>
  );
}

// ───────────── 다른 기기 연결: QR + 일회용 코드 ─────────────

function openPair(ui: ReturnType<typeof useUI>, repo: string) {
  ui.openSheet((api) => <PairSheet close={api.close} repo={repo} />);
}

function PairSheet({ close, repo }: { close: () => void; repo: string }) {
  const ui = useUI();
  const [code] = useState(makePairCode);
  const [link, setLink] = useState<{ url: string; expires: number } | null>(null);
  const [left, setLeft] = useState(PAIR_TTL_MIN * 60);
  useEffect(() => {
    const token = syncConfig.token();
    if (!token) return;
    makePairLink(appUrl(), repo, token, code).then(setLink).catch(() => ui.toast('연결 링크를 만들지 못했어요', { kind: 'error' }));
  }, [repo, code, ui]);
  useEffect(() => {
    if (!link) return;
    const t = setInterval(() => setLeft(Math.max(0, Math.round((link.expires - Date.now()) / 1000))), 1000);
    return () => clearInterval(t);
  }, [link]);
  const expired = link && left <= 0;
  return (
    <SheetFrame title="다른 기기 연결" onClose={close}>
      <div className="sheet-body">
      <p className="sheet-lead">새 기기에서 QR을 찍거나 링크를 열고, 아래 코드를 넣으면 연결돼요. 코드 없이는 링크만으로 토큰을 꺼낼 수 없어요.</p>
      <div className="pair">
        <div className={`pair-qr ${expired ? 'expired' : ''}`}>{link ? <QR text={link.url} /> : <span className="spinner" />}</div>
        <div className="pair-code mono" aria-label="연결 코드">
          {fmtPairCode(code)}
        </div>
        <div className="faint" style={{ fontSize: 13 }}>
          {expired ? '만료됐어요. 닫고 다시 열어 주세요.' : `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} 뒤 만료`}
        </div>
      </div>
      <p className="field-hint">아이폰은 홈 화면에 추가한 앱과 Safari의 저장소가 달라요. 아이폰에서는 홈 화면 앱을 먼저 열고 거기서 토큰으로 연결하세요.</p>
      </div>
      <div className="sheet-foot btn-row">
        <button
          className="btn soft"
          disabled={!link || !!expired}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(link!.url);
              ui.toast('링크를 복사했어요. 병원 PC 등에서 열고 코드를 넣으세요.');
            } catch {
              ui.toast('복사하지 못했어요', { kind: 'error' });
            }
          }}
        >
          <Icon name="link" size={18} /> 링크 복사
        </button>
        <button className="btn primary" onClick={close}>
          닫기
        </button>
      </div>
    </SheetFrame>
  );
}

/** #/connect?s=…&i=…&c=… 로 들어온 연결 링크 */
export function ConnectLink() {
  const route = useRoute();
  const sync = useSync();
  const [sealed] = useState<Sealed | null>(() => parsePairQuery(route.query));
  const [code, setCode] = useState('');
  const [payload, setPayload] = useState<PairPayload | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    // 주소창·방문 기록에 암호문을 남겨 두지 않는다
    history.replaceState(null, '', `${location.pathname}#/connect`);
  }, []);

  if (sync.config) {
    return (
      <Page title="다른 기기 연결" backTo="/more/sync">
        <div className="banner">
          <Icon name="check" size={18} />
          <span className="grow">이 기기는 이미 {sync.config.repo}에 연결돼 있어요.</span>
          <button className="btn sm soft" onClick={() => go('/more/sync', { replace: true })}>
            확인
          </button>
        </div>
      </Page>
    );
  }
  if (payload) {
    return (
      <Page title="이 기기 연결" backTo="/more/sync">
        <ConnectForm preset={payload} onDone={() => go('/more/sync', { replace: true })} />
      </Page>
    );
  }
  return (
    <Page title="이 기기 연결" sub="다른 기기 화면의 코드를 넣어 주세요" backTo="/more/sync">
      {!sealed ? (
        <div className="banner loss">
          <Icon name="alert" size={18} />
          <span className="grow">연결 링크가 올바르지 않아요. 다른 기기에서 &lsquo;다른 기기 연결&rsquo;을 다시 열어 주세요.</span>
        </div>
      ) : (
        <div className="card pair-enter">
          <Field label="연결 코드" error={err ?? undefined}>
            <input
              className="input mono code-input"
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="XXXX-XXXX"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              maxLength={9}
              data-autofocus
            />
          </Field>
          <button
            className="btn primary block"
            disabled={busy || code.replace(/[^A-Za-z0-9]/g, '').length !== 8}
            onClick={async () => {
              setBusy(true);
              setErr(null);
              const r = await openPairLink(sealed, code);
              setBusy(false);
              if (r === 'wrong') setErr('코드가 맞지 않아요.');
              else if (r === 'expired') setErr('만료된 링크예요. 다른 기기에서 새로 만들어 주세요.');
              else setPayload(r);
            }}
          >
            {busy ? <span className="spinner" /> : '확인'}
          </button>
        </div>
      )}
    </Page>
  );
}

// ───────────── 기기별 안내 ─────────────

function DeviceGuide() {
  return (
    <section className="section">
      <div className="section-head">
        <h2>기기별로 이렇게 쓰세요</h2>
      </div>
      <div className="guide-grid">
        <GuideCard icon="phone" title="폰 두 대">
          주소를 열고 <b>홈 화면에 추가</b>(안드로이드: 메뉴 → 앱 설치 / 아이폰: 공유 → 홈 화면에 추가). 한 대는 토큰으로, 다른 한 대는 &lsquo;다른 기기 연결&rsquo; QR로.
        </GuideCard>
        <GuideCard icon="laptop" title="자주 바꾸는 노트북">
          <b>내 기기</b>로 연결. 팔거나 넘기기 전에 &lsquo;연결 끊기 → 이 기기에서 지우기&rsquo;. 장부는 GitHub와 다른 기기에 그대로 있어요.
        </GuideCard>
        <GuideCard icon="monitor" title="병원 PC">
          <b>공용 PC</b>로 연결하고 PIN 6자리. 탭을 닫거나 15분 넘게 비우면 잠기고, 잠기면 이 PC의 사본은 지워져요. 링크는 폰의 &lsquo;링크 복사&rsquo;로 보내면 편해요.
        </GuideCard>
        <GuideCard icon="shield" title="안전하게">
          토큰은 <b>{DATA_REPO} 저장소 하나</b>에만 쓰도록 만드세요. QR로 연결한 기기는 같은 토큰을 써요. 기기를 잃어버리면 GitHub에서 그 토큰을 지우고, 새 토큰으로 남은 기기를 다시 연결하세요.
        </GuideCard>
      </div>
    </section>
  );
}

function GuideCard({ icon, title, children }: { icon: string; title: string; children: ReactNode }) {
  return (
    <div className="guide-card">
      <span className="lead">
        <Icon name={icon} size={20} />
      </span>
      <div>
        <h3>{title}</h3>
        <p>{children}</p>
      </div>
    </div>
  );
}

// ───────────── 공용 PC 잠금 화면 ─────────────

export const WIPE_FLAG = 'namgim:wipe-main';

/** 지우기로 예약된 내 장부 사본을 지운다(앱 시작 시) */
export async function runPendingWipe() {
  if (localStorage.getItem(WIPE_FLAG) !== '1') return;
  await Dexie.delete(DB_NAMES.main);
  localStorage.removeItem(WIPE_FLAG);
}

/** 올라가지 않은 기록이 없으면 이 PC의 내 장부 사본을 지운다 */
async function wipeIfClean(): Promise<'wiped' | 'kept'> {
  if (!(await Dexie.exists(DB_NAMES.main))) return 'wiped';
  const db = new LedgerDB(DB_NAMES.main);
  let n = 1;
  try {
    await db.open();
    n = await db.dirty.count();
  } catch {
    n = 1;
  } finally {
    db.close();
  }
  if (n > 0) return 'kept';
  await Dexie.delete(DB_NAMES.main);
  return 'wiped';
}

export function LockScreen({ onUnlock }: { onUnlock: () => void }) {
  const cfg = syncConfig.get();
  const [pin, setPin] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [shake, setShake] = useState(0);
  const wipe = useRef<Promise<'wiped' | 'kept'> | null>(null);
  const [kept, setKept] = useState(false);

  useEffect(() => {
    wipe.current = wipeIfClean().catch(() => 'kept' as const);
    wipe.current.then((r) => setKept(r === 'kept'));
  }, []);

  const submit = async (p: string) => {
    setBusy(true);
    const r = await syncConfig.unlock(p);
    if (r === 'ok') {
      await wipe.current;
      prefs.setLedger('main');
      onUnlock();
      return;
    }
    setBusy(false);
    setPin('');
    setShake((s) => s + 1);
    vibrate(30);
    if (r === 'wrong') setMsg(`PIN이 맞지 않아요 (${syncConfig.fails()}/${MAX_PIN_FAILS})`);
    else setMsg(`PIN을 ${MAX_PIN_FAILS}번 틀려 이 PC의 연결 정보를 지웠어요. 다시 연결해 주세요.`);
  };

  const press = (d: string) => {
    if (busy) return;
    setMsg(null);
    if (d === 'del') return setPin((p) => p.slice(0, -1));
    const next = (pin + d).slice(0, 6);
    setPin(next);
    if (next.length === 6) void submit(next);
  };

  const pressRef = useRef(press);
  pressRef.current = press;
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) pressRef.current(e.key);
      else if (e.key === 'Backspace') pressRef.current('del');
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);

  const gone = !syncConfig.get();
  return (
    <div className="lock">
      <div className="lock-inner">
        <Logo size={44} />
        <h1>남김</h1>
        {gone ? (
          <>
            <p className="lock-sub">{msg}</p>
            <button className="btn primary" onClick={onUnlock}>
              처음 화면으로
            </button>
          </>
        ) : (
          <>
            <p className="lock-sub">{cfg?.device ?? '공용 PC'} · PIN을 입력하세요</p>
            <div className={`pin-dots ${shake ? 'shake' : ''}`} key={shake} aria-label={`${pin.length}자리 입력됨`}>
              {Array.from({ length: 6 }, (_, i) => (
                <span key={i} className={i < pin.length ? 'on' : ''} />
              ))}
            </div>
            <p className="lock-msg" role="status">
              {busy ? '여는 중…' : msg ?? (kept ? '이 PC에 아직 올라가지 않은 기록이 있어요. 열면 GitHub에 올려요.' : '\u00a0')}
            </p>
            <div className="pin-pad">
              {['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del'].map((d, i) =>
                d === '' ? (
                  <span key={i} />
                ) : (
                  <button key={i} className="pin-key" onClick={() => press(d)} aria-label={d === 'del' ? '지우기' : d} disabled={busy}>
                    {d === 'del' ? <Icon name="back" size={22} /> : d}
                  </button>
                ),
              )}
            </div>
            <button
              className="link-btn lock-forget"
              onClick={async () => {
                const warn = kept ? '\n\n아직 GitHub에 올라가지 않은 기록이 있어요. 지우면 그 기록은 사라져요.' : '';
                if (!confirm(`이 PC에서 남김 연결과 장부 사본을 지울까요? GitHub 장부와 다른 기기는 그대로예요.${warn}`)) return;
                syncConfig.forget();
                await wipe.current;
                await Dexie.delete(DB_NAMES.main);
                onUnlock();
              }}
            >
              이 PC에서 연결 지우기
            </button>
          </>
        )}
      </div>
    </div>
  );
}

