/** 토스트·바텀시트·확인창 호스트 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../ui/Icon';

export interface ToastOpts {
  kind?: 'ok' | 'error' | 'info';
  action?: { label: string; run: () => void };
  duration?: number;
}
interface ToastItem extends ToastOpts {
  id: number;
  msg: string;
  closing?: boolean;
}

export interface SheetApi {
  close: () => void;
}
type SheetRender = (api: SheetApi) => ReactNode;
interface SheetItem {
  id: number;
  render: SheetRender;
  closing?: boolean;
}

interface ConfirmOpts {
  title: string;
  body?: ReactNode;
  ok?: string;
  cancel?: string;
  danger?: boolean;
}

interface UI {
  toast: (msg: string, opts?: ToastOpts) => void;
  openSheet: (render: SheetRender) => () => void;
  confirm: (opts: ConfirmOpts) => Promise<boolean>;
}

const Ctx = createContext<UI | null>(null);

export function useUI(): UI {
  const c = useContext(Ctx);
  if (!c) throw new Error('UIProvider 밖');
  return c;
}

let seq = 0;

export function vibrate(ms = 8) {
  try {
    // 사용자가 화면을 만지기 전(자동 토스트 등)에는 진동하지 않는다
    const act = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
    if (act && !act.isActive) return;
    navigator.vibrate?.(ms);
  } catch {
    /* 지원 안 함 */
  }
}

export function UIProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [sheets, setSheets] = useState<SheetItem[]>([]);

  const dismissToast = useCallback((id: number) => {
    setToasts((t) => t.map((x) => (x.id === id ? { ...x, closing: true } : x)));
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 230);
  }, []);

  const toast = useCallback(
    (msg: string, opts: ToastOpts = {}) => {
      const id = ++seq;
      setToasts((t) => [...t.slice(-2), { id, msg, ...opts }]);
      if (opts.kind !== 'error') vibrate(opts.action ? 12 : 6);
      setTimeout(() => dismissToast(id), opts.duration ?? (opts.action ? 5000 : opts.kind === 'error' ? 5200 : 2600));
    },
    [dismissToast],
  );

  const closeSheet = useCallback((id: number) => {
    setSheets((s) => s.map((x) => (x.id === id ? { ...x, closing: true } : x)));
    setTimeout(() => setSheets((s) => s.filter((x) => x.id !== id)), 260);
  }, []);

  const openSheet = useCallback(
    (render: SheetRender) => {
      const id = ++seq;
      setSheets((s) => [...s, { id, render }]);
      return () => closeSheet(id);
    },
    [closeSheet],
  );

  const confirm = useCallback(
    (o: ConfirmOpts) =>
      new Promise<boolean>((resolve) => {
        let done = false;
        const finish = (v: boolean, close: () => void) => {
          if (done) return;
          done = true;
          resolve(v);
          close();
        };
        openSheet(({ close }) => (
          <SheetFrame title={o.title} onClose={() => finish(false, close)} small>
            <div className="sheet-body">
              {o.body ? <div style={{ color: 'var(--ink-2)', fontSize: 15, lineHeight: 1.55 }}>{o.body}</div> : null}
            </div>
            <div className="sheet-foot">
              <div className="btn-row">
                <button className="btn soft" onClick={() => finish(false, close)}>
                  {o.cancel ?? '취소'}
                </button>
                <button className={`btn ${o.danger ? 'danger' : 'primary'}`} onClick={() => finish(true, close)} autoFocus>
                  {o.ok ?? '확인'}
                </button>
              </div>
            </div>
          </SheetFrame>
        ));
      }),
    [openSheet],
  );

  const ui = useMemo(() => ({ toast, openSheet, confirm }), [toast, openSheet, confirm]);

  return (
    <Ctx.Provider value={ui}>
      {children}
      {createPortal(
        <>
          {sheets.map((s, i) => (
            <SheetLayer key={s.id} item={s} top={i === sheets.length - 1} onClose={() => closeSheet(s.id)} />
          ))}
          <div className="toast-host" aria-live="polite">
            {toasts.map((t) => (
              <div key={t.id} className={`toast ${t.kind === 'error' ? 'error' : ''} ${t.closing ? 'closing' : ''}`} role="status">
                <Icon name={t.kind === 'error' ? 'alert' : 'check'} size={20} stroke={2.2} className="ic" />
                <span className="msg">{t.msg}</span>
                {t.action ? (
                  <button
                    className="act"
                    onClick={() => {
                      t.action!.run();
                      dismissToast(t.id);
                    }}
                  >
                    {t.action.label}
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        </>,
        document.body,
      )}
    </Ctx.Provider>
  );
}

const SheetCloseCtx = createContext<{ close: () => void; closing: boolean; top: boolean } | null>(null);

function SheetLayer({ item, top, onClose }: { item: SheetItem; top: boolean; onClose: () => void }) {
  const api = useMemo(() => ({ close: onClose }), [onClose]);
  return (
    <SheetCloseCtx.Provider value={{ close: onClose, closing: !!item.closing, top }}>
      {item.render(api)}
    </SheetCloseCtx.Provider>
  );
}

/** 시트 틀: 오버레이 + 드래그로 닫기 + Esc + 포커스 가두기 */
export function SheetFrame({
  title,
  children,
  onClose,
  small,
  headRight,
}: {
  title?: ReactNode;
  children: ReactNode;
  onClose?: () => void;
  small?: boolean;
  headRight?: ReactNode;
}) {
  const ctx = useContext(SheetCloseCtx)!;
  const close = onClose ?? ctx.close;
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ y: number; dy: number; id: number } | null>(null);

  // 최신 값은 ref로 읽어, 효과가 렌더마다 다시 돌지 않게 한다(포커스가 튀어 Enter가 다른 버튼을 누르는 문제 방지)
  const closeRef = useRef(close);
  closeRef.current = close;
  const topRef = useRef(ctx.top);
  topRef.current = ctx.top;

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const el = ref.current;
    const t = setTimeout(() => {
      if (!el || el.contains(document.activeElement)) return;
      const auto = el.querySelector<HTMLElement>('[autofocus], [data-autofocus]');
      (auto ?? el).focus({ preventScroll: true });
    }, 80);
    document.body.style.overflow = 'hidden';
    return () => {
      clearTimeout(t);
      if (!document.querySelector('.sheet:not(.closing)')) document.body.style.overflow = '';
      const a = document.activeElement;
      // 다른 시트가 포커스를 가져갔으면 건드리지 않는다
      if ((!a || a === document.body || el?.contains(a)) && prev && document.contains(prev)) prev.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    const el = ref.current;
    const onKey = (e: KeyboardEvent) => {
      if (!topRef.current) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        closeRef.current();
      }
      if (e.key === 'Tab' && el) {
        const f = [...el.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])')].filter(
          (x) => !x.hasAttribute('disabled'),
        );
        if (!f.length) return;
        const i = f.indexOf(document.activeElement as HTMLElement);
        if (e.shiftKey && i <= 0) {
          e.preventDefault();
          f[f.length - 1].focus();
        } else if (!e.shiftKey && i === f.length - 1) {
          e.preventDefault();
          f[0].focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const onDown = (e: React.PointerEvent) => {
    if (window.matchMedia('(min-width: 720px)').matches) return;
    if ((e.target as HTMLElement).closest('button, input, a')) return;
    drag.current = { y: e.clientY, dy: 0, id: e.pointerId };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onMove = (e: React.PointerEvent) => {
    if (!drag.current || !ref.current) return;
    const dy = Math.max(0, e.clientY - drag.current.y);
    drag.current.dy = dy;
    ref.current.style.transition = 'none';
    ref.current.style.transform = `translateY(${dy}px)`;
  };
  const onUp = () => {
    if (!drag.current || !ref.current) return;
    const { dy } = drag.current;
    drag.current = null;
    ref.current.style.transition = 'transform 260ms cubic-bezier(.2,.8,.2,1)';
    if (dy > 110) {
      ref.current.style.transform = 'translateY(100%)';
      setTimeout(close, 180);
    } else ref.current.style.transform = '';
  };

  return (
    <>
      <div className={`overlay ${ctx.closing ? 'closing' : ''}`} onClick={close} />
      <div
        ref={ref}
        className={`sheet ${ctx.closing ? 'closing' : ''}`}
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        aria-label={typeof title === 'string' ? title : undefined}
        style={small ? { maxHeight: 'min(70dvh, 520px)' } : undefined}
      >
        <div className="sheet-grip" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} />
        {title !== undefined ? (
          <div className="sheet-head" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
            <h3>{title}</h3>
            <div className="row">
              {headRight}
              <button className="icon-btn" onClick={close} aria-label="닫기">
                <Icon name="close" />
              </button>
            </div>
          </div>
        ) : null}
        {children}
      </div>
    </>
  );
}

export function useSheetClose() {
  return useContext(SheetCloseCtx)?.close ?? (() => undefined);
}
