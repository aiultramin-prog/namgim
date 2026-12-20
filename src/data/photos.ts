/** 사진: Canvas로 WebP 압축(긴 변 1,280px) + 썸네일(320px). 외부 서비스 없음. */
import { useEffect, useState } from 'react';
import type { LedgerDB } from './db';

async function loadBitmap(file: Blob): Promise<ImageBitmap | HTMLImageElement> {
  if ('createImageBitmap' in window) {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions);
    } catch {
      /* 폴백 */
    }
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('이미지를 읽을 수 없어요.'));
    };
    img.src = url;
  });
}

async function render(src: ImageBitmap | HTMLImageElement, maxSide: number, quality: number, square = false) {
  const w = 'naturalWidth' in src ? src.naturalWidth : src.width;
  const h = 'naturalHeight' in src ? src.naturalHeight : src.height;
  let sx = 0;
  let sy = 0;
  let sw = w;
  let sh = h;
  if (square) {
    const s = Math.min(w, h);
    sx = (w - s) / 2;
    sy = (h - s) / 2;
    sw = sh = s;
  }
  const scale = Math.min(1, maxSide / Math.max(sw, sh));
  const cw = Math.round(sw * scale);
  const ch = Math.round(sh * scale);
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, sx, sy, sw, sh, 0, 0, cw, ch);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/webp', quality));
  const out = blob ?? (await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', quality)));
  if (!out) throw new Error('이미지를 변환할 수 없어요.');
  return { blob: out, width: cw, height: ch };
}

export async function compressPhoto(file: Blob) {
  if (file.size > 40 * 1024 * 1024) throw new Error('사진이 너무 커요(40MB 초과).');
  const src = await loadBitmap(file);
  const full = await render(src, 1280, 0.82);
  const thumb = await render(src, 320, 0.78, true);
  return { blob: full.blob, thumb: thumb.blob, bytes: full.blob.size + thumb.blob.size, width: full.width, height: full.height };
}

const cache = new Map<string, string>();

export function usePhotoUrl(db: LedgerDB | null, photoId: string | undefined, kind: 'thumb' | 'full' = 'thumb') {
  const key = photoId ? `${db?.name}:${photoId}:${kind}` : '';
  const [url, setUrl] = useState<string | null>(() => (key ? cache.get(key) ?? null : null));
  useEffect(() => {
    let alive = true;
    if (!db || !photoId) {
      setUrl(null);
      return;
    }
    const hit = cache.get(key);
    if (hit) {
      setUrl(hit);
      return;
    }
    const load = () =>
      db.photos.get(photoId).then((p) => {
        // 다른 기기에서 온 사진은 내용이 도착하기 전까지 blob이 없다 → 도착 이벤트를 기다린다
        if (!alive || !p?.blob || !p.thumb) return;
        const u = URL.createObjectURL(kind === 'thumb' ? p.thumb : p.blob);
        cache.set(key, u);
        setUrl(u);
      });
    void load();
    const onArrive = (e: Event) => {
      if ((e as CustomEvent<string>).detail === photoId) void load();
    };
    window.addEventListener('namgim:photo', onArrive);
    return () => {
      alive = false;
      window.removeEventListener('namgim:photo', onArrive);
    };
  }, [db, photoId, kind, key]);
  return url;
}
