/** 앱 껍데기: 장부 열기 → 화면 틀(사이드바·하단 탭) → 라우트 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { LedgerProvider, useLedger } from './ledger';
import { UIProvider, useUI } from './ui';
import { go, useMedia, useRoute } from './router';
import { prefs } from './prefs';
import { Icon, Logo } from '../ui/Icon';
import { errorMessage } from '../ui/kit';
import { captureFromHash } from '../domain/capture';
import { addCaptures } from '../data/inbox';
import { fmtRelative, localDateOf, todayISO } from '../domain/dates';
import { openRecordMenu } from '../sheets/record';
import { useSWUpdate } from './sw';
import { Home } from '../screens/Home';
import { Stock } from '../screens/Stock';
import { ItemScreen } from '../screens/ItemDetail';
import { LotScreen } from '../screens/LotDetail';
import { Inbox } from '../screens/Inbox';
import { Stats } from '../screens/Stats';
import { Expenses } from '../screens/Expenses';
import { More, Channels, Categories, Trash, Diagnostics } from '../screens/More';
import { Backup, ImportV1 } from '../screens/Backup';
import { AiGuide } from '../screens/AiGuide';
import { SyncProvider } from './sync';
import { syncConfig } from './syncConfig';
import { ConnectLink, LockScreen, SyncDot, SyncScreen, runPendingWipe } from '../screens/Sync';

export function App() {
  // boot: 예약된 사본 지우기(연결 끊고 지우기) → 공용 PC면 잠금 화면 → 장부 열기
  const [phase, setPhase] = useState<'boot' | 'locked' | 'open'>('boot');
  useEffect(() => {
    runPendingWipe()
      .catch(() => undefined)
      .finally(() => setPhase(syncConfig.isLocked() ? 'locked' : 'open'));
  }, []);
  if (phase === 'boot') return <Boot status="opening" retry={() => undefined} />;
  if (phase === 'locked') return <LockScreen onUnlock={() => setPhase('open')} />;
  return (
    <LedgerProvider fallback={(s) => <Boot {...s} />}>
      <UIProvider>
        <SyncProvider onLock={() => setPhase('locked')}>
          <Shell />
        </SyncProvider>
      </UIProvider>
    </LedgerProvider>
  );
}

function Boot({ status, error, retry }: { status: string; error?: Error; retry: () => void }) {
  if (status !== 'error') {
    return (
      <div className="fatal" aria-busy="true">
        <Logo size={44} className="boot-logo" />
      </div>
    );
  }
  const isMain = prefs.ledger() === 'main';
  return (
    <div className="fatal" role="alert">
      <Logo size={40} />
      <h1>장부를 열지 못했어요</h1>
      <p>
        기기 저장소를 읽는 중 문제가 생겼어요. <b>아무것도 지우거나 덮어쓰지 않았어요.</b> 다시 시도하거나, 다른 탭에서 앱이 업데이트 중이면 그 탭을 닫고 다시 열어 주세요.
      </p>
      <code className="mono">{error?.name}: {error?.message}</code>
      <div className="btn-row" style={{ width: '100%', maxWidth: 360 }}>
        <button className="btn primary" onClick={retry}>
          다시 시도
        </button>
        {isMain ? (
          <button
            className="btn soft"
            onClick={() => {
              prefs.setLedger('sample');
              location.reload();
            }}
          >
            샘플 장부 열기
          </button>
        ) : null}
      </div>
    </div>
  );
}

const NAV: Array<{ path: string; label: string; icon: string; match: (p: string) => boolean }> = [
  { path: '/', label: '홈', icon: 'home', match: (p) => p === '/' },
  { path: '/stock', label: '재고', icon: 'box', match: (p) => p.startsWith('/stock') || p.startsWith('/item') || p.startsWith('/lot') },
  { path: '/stats', label: '통계', icon: 'chart', match: (p) => p.startsWith('/stats') },
  { path: '/more', label: '더보기', icon: 'more', match: (p) => p.startsWith('/more') || p.startsWith('/expenses') },
];

function Shell() {
  const route = useRoute();
  const ledger = useLedger();
  const ui = useUI();
  const desktop = useMedia('(min-width: 1024px)');
  const handled = useRef<string>('');
  useSWUpdate(ui);

  // 기존 AI 링크(#/quick?...) 호환: 받은함에 초안으로 넣고 받은함으로 이동
  useEffect(() => {
    if (route.path !== '/quick') {
      handled.current = ''; // 같은 링크를 다시 열면 다시 처리(중복은 받은함이 걸러 준다)
      return;
    }
    // 주소창이 이미 다른 곳으로 바뀌었으면(받은함 이동 직후 재실행) 아무것도 하지 않는다
    if (!location.hash.startsWith('#/quick')) return;
    const raw = '#' + route.raw;
    if (handled.current === raw) return;
    if (ledger.kind === 'sample') {
      handled.current = '';
      ui.toast('AI 링크는 내 장부 받은함으로 들어가요');
      ledger.switchLedger('main');
      return;
    }
    handled.current = raw;
    const cap = captureFromHash(raw);
    if (!cap || !cap.drafts.length) {
      ui.toast('링크에서 거래를 읽지 못했어요', { kind: 'error' });
      go('/inbox', { replace: true });
      return;
    }
    addCaptures(ledger.repo, [cap], 'link')
      .then(({ result }) => {
        ui.toast(result.added.length ? `받은함에 ${result.added.length}건 넣었어요 — 확인 후 등록하세요` : '이미 받은함에 있는 거래예요');
        go('/inbox', { replace: true });
      })
      .catch((e) => {
        ui.toast(errorMessage(e), { kind: 'error' });
        go('/inbox', { replace: true });
      });
  }, [route.path, ledger, ui]);

  // 데스크톱 단축키: N 기록, / 검색
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, select, [contenteditable]') || e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.querySelector('.sheet')) return;
      if (e.key === 'n' || e.key === 'N') {
        e.preventDefault();
        openRecordMenu(ui);
      } else if (e.key === '/') {
        e.preventDefault();
        if (!route.path.startsWith('/stock')) go('/stock?focus=1');
        else document.querySelector<HTMLInputElement>('#stock-search')?.focus();
      }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [ui, route.path]);

  const pending = ledger.data.pending.length;
  const screen = renderRoute(route.parts, desktop, route.query.toString());

  return (
    <div className={`app ${ledger.kind === 'sample' ? 'is-sample' : ''}`}>
      <aside className="sidebar" aria-label="메뉴">
        <button className="brand" onClick={() => go('/')}>
          <Logo size={26} />
          남김
        </button>
        <button className="btn primary block side-cta" onClick={() => openRecordMenu(ui)}>
          <Icon name="plus" size={20} stroke={2.4} /> 기록하기 <kbd className="kbd">N</kbd>
        </button>
        {[
          { path: '/', label: '홈', icon: 'home', on: route.path === '/' },
          { path: '/stock', label: '재고', icon: 'box', on: /^\/(stock|item|lot)/.test(route.path) },
          { path: '/inbox', label: '받은함', icon: 'inbox', on: route.path.startsWith('/inbox'), badge: pending },
          { path: '/stats', label: '통계', icon: 'chart', on: route.path.startsWith('/stats') },
          { path: '/expenses', label: '지출', icon: 'receipt', on: route.path.startsWith('/expenses') },
          { path: '/more', label: '설정·백업', icon: 'settings', on: route.path.startsWith('/more') },
        ].map((n) => (
          <a key={n.path} href={`#${n.path}`} className={`side-item ${n.on ? 'on' : ''}`} aria-current={n.on ? 'page' : undefined}>
            <Icon name={n.icon} size={20} />
            {n.label}
            {n.badge ? <span className="badge">{n.badge}</span> : null}
          </a>
        ))}
        <SideFoot />
      </aside>

      <main className="main" id="main">
        {ledger.kind === 'sample' ? <SampleStrip /> : null}
        {screen}
      </main>

      <nav className="bottom-nav" aria-label="탭">
        {NAV.slice(0, 2).map((n) => (
          <NavItem key={n.path} {...n} on={n.match(route.path)} badge={n.path === '/' ? pending : 0} />
        ))}
        <button className="nav-plus" onClick={() => openRecordMenu(ui)} aria-label="기록하기">
          <Icon name="plus" size={26} stroke={2.4} />
        </button>
        {NAV.slice(2).map((n) => (
          <NavItem key={n.path} {...n} on={n.match(route.path)} badge={0} />
        ))}
      </nav>
    </div>
  );
}

function NavItem({ path, label, icon, on, badge }: { path: string; label: string; icon: string; on: boolean; badge: number }) {
  return (
    <a href={`#${path}`} className={`nav-item ${on ? 'on' : ''}`} aria-current={on ? 'page' : undefined}>
      <Icon name={icon} size={24} stroke={on ? 2.1 : 1.8} />
      {label}
      {badge ? <span className="badge">{badge}</span> : null}
    </a>
  );
}

function SideFoot() {
  const { kind, data, hide, setHide, switchLedger } = useLedger();
  const last = data.lastBackupAt;
  return (
    <div className="side-foot">
      <div className="between">
        <span className={`pill ${kind === 'sample' ? 'warn' : 'accent'}`}>{kind === 'sample' ? '샘플 장부' : '내 장부'}</span>
        <button className="link-btn" onClick={() => switchLedger(kind === 'sample' ? 'main' : 'sample')}>
          {kind === 'sample' ? '내 장부로' : '샘플 보기'}
        </button>
      </div>
      {kind === 'main' ? <SyncDot /> : null}
      <div className="between">
        <span>마지막 백업</span>
        <b style={{ color: 'var(--ink-2)' }}>{last ? fmtRelative(localDateOf(last), todayISO()) : '없음'}</b>
      </div>
      <button className="between" onClick={() => setHide(!hide)} style={{ textAlign: 'left' }}>
        <span>금액 {hide ? '숨김' : '표시'}</span>
        <Icon name={hide ? 'eyeOff' : 'eye'} size={18} />
      </button>
    </div>
  );
}

function SampleStrip() {
  const { switchLedger } = useLedger();
  return (
    <div className="sample-strip">
      <span>
        <b>샘플 장부</b> · 가상의 거래로 둘러보는 중이에요. 내 장부와 완전히 분리돼 있어요.
      </span>
      <button onClick={() => switchLedger('main')}>
        내 장부로 <Icon name="arrowRight" size={14} stroke={2.4} />
      </button>
    </div>
  );
}

function renderRoute(parts: string[], desktop: boolean, qs: string): ReactNode {
  const [a, b] = parts;
  switch (a) {
    case undefined:
      return <Home />;
    case 'stock':
      return <Stock key={qs} desktop={desktop} />;
    case 'item':
      return b ? <ItemScreen key={b} id={b} /> : <Stock desktop={desktop} />;
    case 'lot':
      return b ? <LotScreen key={b} id={b} /> : <Stock desktop={desktop} />;
    case 'inbox':
      return <Inbox />;
    case 'stats':
      return <Stats />;
    case 'expenses':
      return <Expenses />;
    case 'quick':
      return <div className="screen" />;
    case 'connect':
      return <ConnectLink />;
    case 'more':
      switch (b) {
        case 'backup':
          return <Backup />;
        case 'import':
          return <ImportV1 />;
        case 'ai':
          return <AiGuide />;
        case 'channels':
          return <Channels />;
        case 'categories':
          return <Categories />;
        case 'trash':
          return <Trash />;
        case 'diag':
          return <Diagnostics />;
        case 'sync':
          return <SyncScreen />;
        default:
          return <More />;
      }
    default:
      return <Home />;
  }
}
