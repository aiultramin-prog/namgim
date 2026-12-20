/** 해시 라우터. 정적 호스팅에서 새로고침이 안전하고, 해시는 서버로 전송되지 않는다. */
import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';

export interface Route {
  path: string;
  parts: string[];
  query: URLSearchParams;
  raw: string;
}

export function parseHash(hash: string = location.hash): Route {
  const raw = hash.replace(/^#/, '') || '/';
  const [p, q = ''] = raw.split('?');
  const path = p || '/';
  return { path, parts: path.split('/').filter(Boolean), query: new URLSearchParams(q), raw };
}

interface VT {
  ready: Promise<void>;
  finished: Promise<void>;
  updateCallbackDone: Promise<void>;
}
type DocWithVT = Document & { startViewTransition?: (cb: () => void) => VT };
const quiet = () => {};

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseHash());
  useEffect(() => {
    const on = () => {
      const next = parseHash();
      const doc = document as DocWithVT;
      const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      if (doc.startViewTransition && !reduce && document.visibilityState === 'visible') {
        // 빠르게 연달아 이동하면 이전 전환은 건너뛰어진다 — 정상 동작이므로 조용히 무시
        const vt = doc.startViewTransition(() => flushSync(() => setRoute(next)));
        vt.ready.catch(quiet);
        vt.finished.catch(quiet);
        vt.updateCallbackDone.catch(quiet);
      } else setRoute(next);
      if (!next.query.get('keep')) window.scrollTo({ top: 0 });
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

export function go(path: string, opts: { replace?: boolean } = {}) {
  const target = path.startsWith('#') ? path : `#${path}`;
  if (opts.replace) {
    history.replaceState(null, '', target);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else location.hash = target;
}

export function back(fallback = '/') {
  if (history.length > 1 && document.referrer !== '' ) history.back();
  else if (history.length > 1) history.back();
  else go(fallback);
}

export function useMedia(q: string): boolean {
  const [m, setM] = useState(() => (typeof window !== 'undefined' ? window.matchMedia(q).matches : false));
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setM(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [q]);
  return m;
}
