/**
 * 동기화 실행기: 언제 맞출지 정하고 상태를 화면에 알린다.
 *   - 앱을 열 때, 다시 화면에 돌아올 때, 인터넷이 다시 연결될 때
 *   - 기록을 저장하면 1.2초 뒤(연달아 저장하면 한 번에)
 *   - 화면을 보고 있는 동안 90초마다(다른 기기 변경 받기)
 * 탭이 여러 개면 한 탭만 맞춘다(Web Locks). 내 장부에서만 동작한다(샘플 장부는 기기 안에만).
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useLedger } from './ledger';
import { useUI } from './ui';
import { syncConfig, type SyncConfig } from './syncConfig';
import { GitHubStore } from '../data/github';
import {
  SyncAuthError,
  SyncNeedsChoice,
  SyncOfflineError,
  downloadMissingPhotos,
  getSyncState,
  resetSyncState,
  syncOnce,
  type InitialChoice,
  type LedgerCounts,
  type SyncResult,
} from '../data/sync';

export type SyncStatus =
  | { s: 'off' }
  | { s: 'sample' }
  | { s: 'idle' }
  | { s: 'syncing' }
  | { s: 'ok' }
  | { s: 'offline' }
  | { s: 'error'; message: string; auth: boolean }
  | { s: 'choice'; local: LedgerCounts; remote: LedgerCounts };

interface SyncCtx {
  config: SyncConfig | null;
  status: SyncStatus;
  pending: number;
  lastAt: string | null;
  syncNow: (opts?: { choice?: InitialChoice; quiet?: boolean }) => Promise<SyncResult | null>;
  /** 설정 화면에서 연결 정보를 바꾼 뒤 호출 */
  reload: () => void;
  disconnect: () => Promise<void>;
  lock: () => Promise<boolean>;
}

const Ctx = createContext<SyncCtx | null>(null);

export function useSync(): SyncCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error('SyncProvider 밖');
  return c;
}

const POLL_MS = 90_000;
const DEBOUNCE_MS = 1_200;
const AUTO_LOCK_MS = 15 * 60_000;

export function SyncProvider({ children, onLock }: { children: ReactNode; onLock: () => void }) {
  const { repo, db, kind } = useLedger();
  const ui = useUI();
  const [config, setConfig] = useState<SyncConfig | null>(() => syncConfig.get());
  const [token, setToken] = useState<string | null>(() => syncConfig.token());
  const [status, setStatus] = useState<SyncStatus>({ s: 'idle' });
  const [lastAt, setLastAt] = useState<string | null>(null);
  const pending = useLiveQuery(() => db.dirty.count(), [db]) ?? 0;

  const store = useMemo(() => {
    if (!config || !token) return null;
    try {
      return new GitHubStore(config.repo, token);
    } catch {
      return null;
    }
  }, [config, token]);

  const active = kind === 'main' && !!store;
  const running = useRef<Promise<SyncResult | null> | null>(null);
  const again = useRef(false);
  const blocked = useRef(false); // 인증 오류·선택 대기 중에는 자동으로 다시 시도하지 않는다
  const lastRun = useRef(0);

  useEffect(() => {
    getSyncState(db).then((s) => setLastAt(s.at)).catch(() => undefined);
  }, [db]);

  const syncNow = useCallback(
    async (opts: { choice?: InitialChoice; quiet?: boolean; auto?: boolean } = {}): Promise<SyncResult | null> => {
      if (!active || !store || !config) return null;
      if (opts.auto && blocked.current) return null;
      if (running.current) {
        again.current = true;
        return running.current;
      }
      const job = (async () => {
        const work = async (): Promise<SyncResult | null> => {
          setStatus({ s: 'syncing' });
          lastRun.current = Date.now();
          try {
            const r = await syncOnce(repo, store, { choice: opts.choice, deviceLabel: config.device });
            blocked.current = false;
            setStatus({ s: 'ok' });
            setLastAt(new Date().toISOString());
            if (r.mode === 'adopt') ui.toast(`GitHub 장부를 받았어요 · 기록 ${r.pulled}건`);
            else if (r.mode === 'push') ui.toast('GitHub에 장부를 만들었어요. 이제 다른 기기에서도 열 수 있어요.');
            else if (r.mode === 'merge') ui.toast(`이 기기 기록을 GitHub 장부에 합쳤어요 · 올림 ${r.pushed}건`);
            else if (r.pulled && !opts.quiet) ui.toast(`다른 기기의 변경 ${r.pulled}건을 반영했어요`);
            if (r.renumbered.length) ui.toast(`재고번호가 겹쳐 새 번호를 줬어요: ${r.renumbered.join(', ')}`, { duration: 8000 });
            downloadMissingPhotos(repo, store).catch(() => undefined);
            return r;
          } catch (e) {
            if (e instanceof SyncNeedsChoice) {
              blocked.current = true;
              setStatus({ s: 'choice', local: e.local, remote: e.remote });
            } else if (e instanceof SyncOfflineError) {
              setStatus({ s: 'offline' });
            } else {
              const auth = e instanceof SyncAuthError;
              if (auth) blocked.current = true;
              setStatus({ s: 'error', message: e instanceof Error ? e.message : String(e), auth });
              if (!opts.auto) throw e;
            }
            return null;
          }
        };
        const locks = navigator.locks;
        if (locks?.request) {
          // 다른 탭이 맞추는 중이면 이 탭은 건너뛴다(그 탭의 결과가 실시간으로 보인다)
          return locks.request('namgim:sync', { ifAvailable: true }, (lock) => (lock ? work() : null)) as Promise<SyncResult | null>;
        }
        return work();
      })();
      running.current = job;
      try {
        return await job;
      } finally {
        running.current = null;
        if (again.current) {
          again.current = false;
          setTimeout(() => void syncNow({ quiet: true, auto: true }), 300);
        }
      }
    },
    [active, store, config, repo, ui],
  );

  // 상태 초기값
  useEffect(() => {
    if (!config) setStatus({ s: 'off' });
    else if (kind !== 'main') setStatus({ s: 'sample' });
    else if (!token) setStatus({ s: 'off' });
    else setStatus({ s: 'idle' });
  }, [config, kind, token]);

  // 열 때
  useEffect(() => {
    if (active) void syncNow({ quiet: true, auto: true });
  }, [active, syncNow]);

  // 저장하면 잠시 뒤 올리기
  useEffect(() => {
    if (!active || !pending) return;
    const t = setTimeout(() => void syncNow({ quiet: true, auto: true }), DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [active, pending, syncNow]);

  // 화면 복귀·온라인·주기적으로 받기 + 공용 PC 자동 잠금
  useEffect(() => {
    if (!active) return;
    let hiddenAt = 0;
    const onVis = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
        if (pending) void syncNow({ quiet: true, auto: true });
        return;
      }
      if (config?.mode === 'shared' && hiddenAt && Date.now() - hiddenAt > AUTO_LOCK_MS) {
        void lockRef.current();
        return;
      }
      if (Date.now() - lastRun.current > 15_000) void syncNow({ quiet: false, auto: true });
    };
    const onOnline = () => void syncNow({ quiet: true, auto: true });
    const t = setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine !== false) void syncNow({ quiet: false, auto: true });
    }, POLL_MS);
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('online', onOnline);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('online', onOnline);
    };
  }, [active, pending, syncNow, config]);

  const reload = useCallback(() => {
    blocked.current = false;
    setConfig(syncConfig.get());
    setToken(syncConfig.token());
  }, []);

  const disconnect = useCallback(async () => {
    syncConfig.forget();
    await resetSyncState(repo);
    reload();
  }, [repo, reload]);

  /** 공용 PC 잠금: 먼저 올리고, 남은 기록이 없으면 이 PC의 장부 사본은 잠금 화면에서 지운다 */
  const lock = useCallback(async (): Promise<boolean> => {
    try {
      await syncNow({ quiet: true });
    } catch {
      /* 아래에서 남은 건수로 판단 */
    }
    const left = await db.dirty.count();
    if (left > 0) {
      const ok = await ui.confirm({
        title: `아직 올라가지 않은 기록 ${left}건이 있어요`,
        body: '지금 잠그면 이 PC에 남아 있다가, 다음에 PIN으로 열 때 GitHub에 올라가요. 인터넷이 되는 곳에서 잠그는 게 좋아요.',
        ok: '그래도 잠그기',
      });
      if (!ok) return false;
    }
    syncConfig.lock();
    onLock();
    return true;
  }, [db, syncNow, ui, onLock]);

  const lockRef = useRef(lock);
  lockRef.current = lock;

  const value = useMemo<SyncCtx>(
    () => ({ config, status, pending, lastAt, syncNow: (o) => syncNow(o ?? {}), reload, disconnect, lock }),
    [config, status, pending, lastAt, syncNow, reload, disconnect, lock],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** 상태 한 줄 요약(사이드바·더보기·홈) */
export function syncLabel(st: SyncStatus, pending: number, lastAt: string | null): { text: string; tone: 'ok' | 'busy' | 'warn' | 'bad' | 'off' } {
  switch (st.s) {
    case 'off':
      return { text: '연결 안 됨', tone: 'off' };
    case 'sample':
      return { text: '샘플 장부는 이 기기에만', tone: 'off' };
    case 'syncing':
      return { text: '맞추는 중…', tone: 'busy' };
    case 'offline':
      return { text: pending ? `오프라인 · 올릴 기록 ${pending}건` : '오프라인', tone: 'warn' };
    case 'error':
      return { text: st.auth ? '다시 연결 필요' : '맞추기 실패 · 다시 시도해요', tone: 'bad' };
    case 'choice':
      return { text: '합치는 방법을 골라 주세요', tone: 'warn' };
    default:
      if (pending) return { text: `올릴 기록 ${pending}건`, tone: 'busy' };
      return { text: lastAt ? `맞춤 · ${ago(lastAt)}` : '연결됨', tone: 'ok' };
  }
}

export function ago(iso: string): string {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 45) return '방금';
  if (s < 3600) return `${Math.round(s / 60)}분 전`;
  if (s < 86400) return `${Math.round(s / 3600)}시간 전`;
  return `${Math.round(s / 86400)}일 전`;
}
