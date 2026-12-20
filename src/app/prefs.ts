/**
 * 기기별 화면 설정(localStorage, 'nmg.' 접두). 장부 데이터는 여기에 두지 않는다.
 * 같은 github.io 주소 아래 다른 앱(예: 다른 버전의 남김)과 키가 겹치지 않도록 고유 접두를 쓴다.
 * public/theme-boot.js도 같은 테마 키를 읽는다.
 */
import type { LedgerKind } from '../data/db';
import { shortId } from '../domain/ids';

const P = 'nmg.';
const K = {
  ledger: `${P}ledger`,
  theme: `${P}theme`,
  hide: `${P}hideAmounts`,
  device: `${P}deviceId`,
  stockView: `${P}stockView`,
} as const;

function get(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function set(key: string, v: string) {
  try {
    localStorage.setItem(key, v);
  } catch {
    /* 저장 불가 환경 */
  }
}

export type Theme = 'auto' | 'light' | 'dark';

export const prefs = {
  ledger(): LedgerKind {
    return get(K.ledger) === 'main' ? 'main' : 'sample';
  },
  setLedger(k: LedgerKind) {
    set(K.ledger, k);
  },
  theme(): Theme {
    const t = get(K.theme);
    return t === 'light' || t === 'dark' ? t : 'auto';
  },
  setTheme(t: Theme) {
    set(K.theme, t);
  },
  hide(): boolean {
    return get(K.hide) === '1';
  },
  setHide(v: boolean) {
    set(K.hide, v ? '1' : '0');
  },
  deviceId(): string {
    let id = get(K.device);
    if (!id) {
      id = shortId(10);
      set(K.device, id);
    }
    return id;
  },
  stockView(): 'list' | 'grid' | 'table' {
    const v = get(K.stockView);
    return v === 'grid' || v === 'table' ? v : 'list';
  },
  setStockView(v: 'list' | 'grid' | 'table') {
    set(K.stockView, v);
  },
  stockViewDesk(): 'list' | 'grid' | 'table' {
    const v = get(`${K.stockView}.desk`);
    return v === 'grid' || v === 'list' ? v : 'table';
  },
  setStockViewDesk(v: 'list' | 'grid' | 'table') {
    set(`${K.stockView}.desk`, v);
  },
  draft<T>(key: string): T | null {
    const raw = get(`${P}draft.${key}`);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  },
  setDraft(key: string, v: unknown) {
    if (v === null) {
      try {
        localStorage.removeItem(`${P}draft.${key}`);
      } catch {
        /* */
      }
      return;
    }
    set(`${P}draft.${key}`, JSON.stringify(v));
  },
};

export function applyTheme(t: Theme) {
  const dark = t === 'dark' || (t === 'auto' && window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? '#0E1012' : '#F6F5F1');
}
