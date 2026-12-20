/** 서비스 워커 등록과 업데이트 안내(사용자가 눌러야 새 버전 적용) */
import { useEffect } from 'react';
import { registerSW } from 'virtual:pwa-register';

type Toast = { toast: (m: string, o?: { action?: { label: string; run: () => void }; duration?: number }) => void };

let started = false;
let current: Toast | null = null;

export function useSWUpdate(ui: Toast) {
  current = ui;
  useEffect(() => {
    if (started || import.meta.env.DEV || !('serviceWorker' in navigator)) return;
    started = true;
    const update = registerSW({
      onNeedRefresh() {
        current?.toast('새 버전이 준비됐어요', { action: { label: '업데이트', run: () => void update(true) }, duration: 20000 });
      },
      onOfflineReady() {
        current?.toast('이제 오프라인에서도 열려요');
      },
    });
  }, []);
}
