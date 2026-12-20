/**
 * 활성 장부(샘플 / 내 장부) 열기와 실시간 데이터 제공.
 * - 열기·읽기에 실패하면 오류 화면만 보여주고 어떤 쓰기도 하지 않는다.
 * - Dexie liveQuery는 다른 탭의 변경도 받아 화면을 갱신한다.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import Dexie from 'dexie';
import { DB_NAMES, LedgerDB, type LedgerKind } from '../data/db';
import { Repo } from '../data/repo';
import { seedDemo } from '../data/demo';
import { autoSnapshotIfDue } from '../data/backup';
import { computeLedger, type LedgerCalc } from '../domain/calc';
import type { Category, Channel, Expense, InboxDraft, Item, Lot } from '../domain/types';
import { todayISO } from '../domain/dates';
import { prefs } from './prefs';

export interface LedgerData {
  items: Item[];
  lots: Lot[];
  expenses: Expense[];
  channels: Channel[];
  categories: Category[];
  pending: InboxDraft[];
  lastBackupAt: string | null;
}

interface LedgerCtx {
  kind: LedgerKind;
  repo: Repo;
  db: LedgerDB;
  data: LedgerData;
  calc: LedgerCalc;
  catName: (id: string) => string;
  catIcon: (id: string) => string;
  switchLedger: (k: LedgerKind) => void;
  hide: boolean;
  setHide: (v: boolean) => void;
}

const Ctx = createContext<LedgerCtx | null>(null);

export function useLedger(): LedgerCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error('LedgerProvider 밖');
  return c;
}

type OpenState = { status: 'opening' } | { status: 'ready'; repo: Repo; db: LedgerDB } | { status: 'error'; error: Error };

export function LedgerProvider({ children, fallback }: { children: ReactNode; fallback: (s: { status: string; error?: Error; retry: () => void }) => ReactNode }) {
  const [kind, setKind] = useState<LedgerKind>(() => prefs.ledger());
  const [state, setState] = useState<OpenState>({ status: 'opening' });
  const [attempt, setAttempt] = useState(0);
  const [hide, setHideState] = useState(() => prefs.hide());

  useEffect(() => {
    let alive = true;
    let db: LedgerDB | null = null;
    setState({ status: 'opening' });
    (async () => {
      try {
        db = new LedgerDB(DB_NAMES[kind]);
        await db.open();
        const repo = new Repo(db, { kind, deviceId: prefs.deviceId() });
        const created = await repo.ensureInitialized();
        if (kind === 'sample' && (created || (await db.items.count()) === 0)) await seedDemo(repo);
        try {
          await navigator.storage?.persist?.();
        } catch {
          /* 선택 기능 */
        }
        autoSnapshotIfDue(repo).catch(() => undefined);
        if (alive) setState({ status: 'ready', repo, db });
        (window as unknown as { __namgim?: unknown }).__namgim = { repo, kind };
      } catch (e) {
        db?.close();
        if (alive) setState({ status: 'error', error: e instanceof Error ? e : new Error(String(e)) });
      }
    })();
    return () => {
      alive = false;
      db?.close();
    };
  }, [kind, attempt]);

  const switchLedger = useCallback((k: LedgerKind) => {
    prefs.setLedger(k);
    setKind(k);
  }, []);

  const setHide = useCallback((v: boolean) => {
    prefs.setHide(v);
    setHideState(v);
  }, []);

  if (state.status !== 'ready') {
    return <>{fallback({ status: state.status, error: state.status === 'error' ? state.error : undefined, retry: () => setAttempt((a) => a + 1) })}</>;
  }
  return (
    <LiveLedger key={kind + attempt} kind={kind} repo={state.repo} db={state.db} switchLedger={switchLedger} hide={hide} setHide={setHide}>
      {children}
    </LiveLedger>
  );
}

function LiveLedger({
  kind,
  repo,
  db,
  switchLedger,
  hide,
  setHide,
  children,
}: {
  kind: LedgerKind;
  repo: Repo;
  db: LedgerDB;
  switchLedger: (k: LedgerKind) => void;
  hide: boolean;
  setHide: (v: boolean) => void;
  children: ReactNode;
}) {
  const items = useLiveQuery(() => db.items.toArray(), [db]);
  const lots = useLiveQuery(() => db.lots.toArray(), [db]);
  const expenses = useLiveQuery(() => db.expenses.toArray(), [db]);
  const channels = useLiveQuery(() => db.channels.orderBy('order').toArray(), [db]);
  const categories = useLiveQuery(() => db.categories.orderBy('order').toArray(), [db]);
  const pending = useLiveQuery(() => db.inbox.where('state').equals('pending').sortBy('createdAt'), [db]);
  const lastBackup = useLiveQuery(() => db.meta.get('lastBackupAt'), [db]);
  const [today, setToday] = useState(todayISO());
  useEffect(() => {
    const t = setInterval(() => setToday(todayISO()), 60_000);
    return () => clearInterval(t);
  }, []);

  const ready = items && lots && expenses && channels && categories && pending;
  const calc = useMemo(
    () => computeLedger({ items: items ?? [], lots: lots ?? [], expenses: expenses ?? [], categories: categories ?? [], today }),
    [items, lots, expenses, categories, today],
  );
  const catMap = useMemo(() => new Map((categories ?? []).map((c) => [c.id, c])), [categories]);
  const catName = useCallback((id: string) => catMap.get(id)?.name ?? '기타', [catMap]);
  const catIcon = useCallback((id: string) => catMap.get(id)?.icon ?? 'other', [catMap]);

  const value = useMemo<LedgerCtx | null>(
    () =>
      ready
        ? {
            kind,
            repo,
            db,
            data: {
              items: items!,
              lots: lots!,
              expenses: expenses!,
              channels: channels!,
              categories: categories!,
              pending: pending!,
              lastBackupAt: (lastBackup?.value as string) ?? null,
            },
            calc,
            catName,
            catIcon,
            switchLedger,
            hide,
            setHide,
          }
        : null,
    [ready, kind, repo, db, items, lots, expenses, channels, categories, pending, lastBackup, calc, catName, catIcon, switchLedger, hide, setHide],
  );
  if (!value) return <div className="screen" />;
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export async function deleteLedgerDatabase(kind: LedgerKind) {
  await Dexie.delete(DB_NAMES[kind]);
}
