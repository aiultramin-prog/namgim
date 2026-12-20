/**
 * 이 기기의 동기화 연결 정보.
 * - 내 기기(폰·내 노트북): 토큰을 이 브라우저에 보관 → 열면 바로 맞춘다.
 * - 공용 PC(병원 PC 등): 토큰을 PIN으로 암호화해 보관, 탭을 닫으면 잠김.
 *   잠기면 이 PC의 장부 사본을 지우고(올라가지 않은 기록이 없을 때) PIN으로 열 때 다시 받는다.
 * 토큰은 api.github.com 외에는 어디에도 보내지 않는다.
 */

export type DeviceMode = 'personal' | 'shared';

export interface Sealed {
  /** base64url: salt, iv, 암호문 */
  s: string;
  i: string;
  c: string;
  /** PBKDF2 반복 횟수 */
  n: number;
}

export interface SyncConfig {
  repo: string;
  mode: DeviceMode;
  device: string;
  since: string;
  /** 공용 PC: PIN으로 잠근 토큰 */
  enc?: Sealed;
}

const CFG = 'namgim:sync';
const TOKEN = 'namgim:sync:token';
const SESSION = 'namgim:sync:session';
const FAILS = 'namgim:sync:fails';
export const MAX_PIN_FAILS = 10;

const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64url(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveKey(secret: string, salt: Uint8Array<ArrayBuffer>, iterations: number) {
  const base = await crypto.subtle.importKey('raw', enc.encode(secret), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
}

export async function seal(plain: string, secret: string, iterations = 310_000): Promise<Sealed> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(secret, salt, iterations);
  const c = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(plain)));
  return { s: b64url(salt), i: b64url(iv), c: b64url(c), n: iterations };
}

/** 비밀번호가 틀리면 예외 */
export async function unseal(sealed: Sealed, secret: string): Promise<string> {
  const key = await deriveKey(secret, fromB64url(sealed.s), sealed.n);
  const p = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64url(sealed.i) }, key, fromB64url(sealed.c));
  return dec.decode(p);
}

function readJSON<T>(store: Storage, key: string): T | null {
  try {
    const v = store.getItem(key);
    return v ? (JSON.parse(v) as T) : null;
  } catch {
    return null;
  }
}

export const syncConfig = {
  get(): SyncConfig | null {
    return readJSON<SyncConfig>(localStorage, CFG);
  },

  token(): string | null {
    const cfg = this.get();
    if (!cfg) return null;
    return cfg.mode === 'shared' ? sessionStorage.getItem(SESSION) : localStorage.getItem(TOKEN);
  },

  isLocked(): boolean {
    const cfg = this.get();
    return !!cfg && cfg.mode === 'shared' && !sessionStorage.getItem(SESSION);
  },

  async connect(input: { repo: string; token: string; mode: DeviceMode; device: string; pin?: string }) {
    const cfg: SyncConfig = { repo: input.repo, mode: input.mode, device: input.device.trim() || defaultDeviceName(), since: new Date().toISOString() };
    if (input.mode === 'shared') {
      if (!input.pin || !/^\d{6}$/.test(input.pin)) throw new Error('공용 PC는 숫자 6자리 PIN이 필요해요.');
      cfg.enc = await seal(input.token, input.pin);
      sessionStorage.setItem(SESSION, input.token);
      localStorage.removeItem(TOKEN);
    } else {
      localStorage.setItem(TOKEN, input.token);
      sessionStorage.removeItem(SESSION);
    }
    localStorage.setItem(CFG, JSON.stringify(cfg));
    localStorage.removeItem(FAILS);
    return cfg;
  },

  rename(device: string) {
    const cfg = this.get();
    if (cfg) localStorage.setItem(CFG, JSON.stringify({ ...cfg, device: device.trim() || cfg.device }));
  },

  fails(): number {
    return Number(localStorage.getItem(FAILS) ?? 0);
  },

  /** 공용 PC 잠금 해제. 틀리면 false, 너무 많이 틀리면 저장된 토큰을 지운다 */
  async unlock(pin: string): Promise<'ok' | 'wrong' | 'wiped'> {
    const cfg = this.get();
    if (!cfg?.enc) return 'wiped';
    try {
      const token = await unseal(cfg.enc, pin);
      sessionStorage.setItem(SESSION, token);
      localStorage.removeItem(FAILS);
      return 'ok';
    } catch {
      const n = this.fails() + 1;
      if (n >= MAX_PIN_FAILS) {
        this.forget();
        return 'wiped';
      }
      localStorage.setItem(FAILS, String(n));
      return 'wrong';
    }
  },

  lock() {
    sessionStorage.removeItem(SESSION);
  },

  /** 이 기기에서 연결 정보 전부 삭제 */
  forget() {
    localStorage.removeItem(CFG);
    localStorage.removeItem(TOKEN);
    localStorage.removeItem(FAILS);
    sessionStorage.removeItem(SESSION);
  },
};

// ───────────── 다른 기기 연결(QR·링크 + 일회용 코드) ─────────────

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const PAIR_TTL_MIN = 15;

export function makePairCode(): string {
  const a = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(a, (b) => CODE_CHARS[b % 32]).join('');
}

export function fmtPairCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

export function normalizePairCode(s: string): string {
  return s.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export interface PairPayload {
  r: string;
  t: string;
  e: number;
}

const PAIR_ITER = 600_000;

/**
 * 연결 링크 만들기: #/connect?s=<salt>&i=<iv>&c=<암호문>
 * 링크만으로는 토큰을 꺼낼 수 없고, 화면에 보이는 8자리 코드(40비트)가 함께 있어야 한다. 15분 뒤 만료.
 */
export async function makePairLink(appUrl: string, repo: string, token: string, code: string): Promise<{ url: string; expires: number }> {
  const expires = Date.now() + PAIR_TTL_MIN * 60_000;
  const s = await seal(`${repo}\n${token}\n${Math.floor(expires / 1000)}`, code, PAIR_ITER);
  return { url: `${appUrl}#/connect?s=${s.s}&i=${s.i}&c=${s.c}`, expires };
}

export function parsePairQuery(q: URLSearchParams): Sealed | null {
  const s = q.get('s');
  const i = q.get('i');
  const c = q.get('c');
  const ok = (v: string | null) => !!v && /^[A-Za-z0-9_-]+$/.test(v);
  return ok(s) && ok(i) && ok(c) ? { s: s!, i: i!, c: c!, n: PAIR_ITER } : null;
}

export async function openPairLink(sealed: Sealed, code: string): Promise<PairPayload | 'wrong' | 'expired'> {
  let raw: string;
  try {
    raw = await unseal(sealed, normalizePairCode(code));
  } catch {
    return 'wrong';
  }
  const [r, t, e] = raw.split('\n');
  const p: PairPayload = { r, t, e: Number(e) * 1000 };
  if (!p.r || !p.t || !p.e || Date.now() > p.e) return 'expired';
  return p;
}

// ───────────── 도움말 ─────────────

export function appUrl(): string {
  return location.origin + location.pathname;
}

/** 이 앱 전용 비공개 데이터 저장소의 기본 이름(다른 앱의 저장소와 섞지 않는다) */
export const DATA_REPO = 'namgim-sync';

/** github.io에 올렸으면 <아이디>/namgim-sync를 기본 저장소로 제안 */
export function suggestedRepo(): string {
  const h = location.hostname;
  if (h.endsWith('.github.io')) return `${h.split('.')[0]}/${DATA_REPO}`;
  return '';
}

/** GitHub fine-grained 토큰 만들기 페이지(이름·권한 미리 채움 — 지원하지 않는 항목은 GitHub가 무시) */
export function tokenCreateUrl(repo: string, device: string): string {
  const owner = repo.split('/')[0] ?? '';
  const stamp = new Date().toISOString().slice(2, 10).replace(/-/g, '');
  const name = `namgim-${device.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'device'}-${stamp}`.slice(0, 40);
  const q = new URLSearchParams({
    name,
    description: `남김 장부 동기화 (${repo.split('/')[1] || DATA_REPO} 저장소 Contents 읽기·쓰기만)`,
    expires_in: 'none',
    contents: 'write',
  });
  if (owner) q.set('target_name', owner);
  return `https://github.com/settings/personal-access-tokens/new?${q.toString()}`;
}

export function defaultDeviceName(): string {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return '아이폰';
  if (/iPad/.test(ua)) return '아이패드';
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? '안드로이드 폰' : '안드로이드 태블릿';
  if (/Macintosh/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows PC';
  return '이 기기';
}
