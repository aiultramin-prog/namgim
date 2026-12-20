/**
 * 백업·복원·로컬 스냅샷.
 * - 내보내기는 쓰기 잠금 + 읽기 전용 트랜잭션 하나에서 모든 테이블을 읽는다.
 *   → 내보내는 동안 거래 데이터가 바뀌지 않고, 내보내기 자체도 거래 데이터를 바꾸지 않는다.
 * - 복원은 검증(Zod·체크섬) → 직전 스냅샷 → 한 트랜잭션. 실패하면 아무것도 바뀌지 않는다.
 */
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import type { PhotoRecord, SnapshotRecord } from '../domain/types';
import { BackupSchema, formatIssues, type BackupFile } from '../domain/schema';
import { ulid } from '../domain/ids';
import { DATA_TABLES, ENTITY_OF, type LedgerKind } from './db';
import type { Repo } from './repo';
import { ValidationError, withWriteLock } from './tx';

export const APP_VERSION = '2.0.0-alpha.2';
export const BACKUP_FORMAT_VERSION = 1;

type Data = Record<string, unknown[]>;

async function sha256(text: string): Promise<string> {
  const buf = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 일관된 시점의 전체 읽기 (쓰기 잠금 안에서 읽기 전용 트랜잭션) */
export async function readAll(repo: Repo, opts: { photos: boolean; ops: boolean }) {
  return withWriteLock(repo.lockName, () =>
    repo.db.transaction('r', repo.db.tables, async () => {
      const data: Data = {};
      for (const t of DATA_TABLES) data[t] = await repo.db.table(t).toArray();
      data.ops = opts.ops ? await repo.db.ops.toArray() : [];
      const photos: PhotoRecord[] = opts.photos ? await repo.db.photos.toArray() : [];
      return { data, photos };
    }),
  );
}

function ledgerName(kind: LedgerKind): 'main' | 'sample' {
  return kind;
}

export interface ExportResult {
  filename: string;
  blob: Blob;
  counts: Record<string, number>;
}

export async function exportBackup(repo: Repo, format: 'json' | 'zip'): Promise<ExportResult> {
  const { data, photos } = await readAll(repo, { photos: format === 'zip', ops: true });
  data.photos = photos.map(({ blob: _b, thumb: _t, ...meta }) => meta);
  const counts: Record<string, number> = {};
  for (const [k, v] of Object.entries(data)) counts[k] = v.length;
  const dataJson = JSON.stringify(data);
  const file = {
    format: 'namgim-backup',
    formatVersion: BACKUP_FORMAT_VERSION,
    app: 'namgim',
    appVersion: APP_VERSION,
    ledger: ledgerName(repo.opts.kind),
    exportedAt: new Date().toISOString(),
    deviceId: repo.opts.deviceId,
    counts,
    checksum: await sha256(dataJson),
    data,
  };
  const stamp = file.exportedAt.slice(0, 16).replace(/[-:T]/g, '').replace(/^(\d{8})(\d{4})$/, '$1-$2');
  const prefix = repo.opts.kind === 'sample' ? 'namgim-sample' : 'namgim';
  const json = JSON.stringify(file);
  if (format === 'json') {
    return { filename: `${prefix}-backup-${stamp}.json`, blob: new Blob([json], { type: 'application/json' }), counts };
  }
  const entries: Record<string, Uint8Array> = { 'data.json': strToU8(json) };
  for (const p of photos) {
    if (!p.blob || !p.thumb) continue; // 다른 기기에서 아직 받는 중인 사진(GitHub에 원본이 있음)
    entries[`photos/${p.id}.webp`] = new Uint8Array(await p.blob.arrayBuffer());
    entries[`photos/${p.id}.thumb.webp`] = new Uint8Array(await p.thumb.arrayBuffer());
  }
  const zipped = zipSync(entries, { level: 6 });
  return {
    filename: `${prefix}-backup-${stamp}.zip`,
    blob: new Blob([zipped as BlobPart], { type: 'application/zip' }),
    counts: { ...counts, photoFiles: photos.length },
  };
}

export interface ParsedBackup {
  file: BackupFile;
  photos: Map<string, { blob: Blob; thumb: Blob }>;
  checksumOk: boolean;
}

/** 파일(JSON 또는 ZIP)을 해석·검증. 저장하지 않는다. */
export async function parseBackup(bytes: Uint8Array): Promise<ParsedBackup> {
  let json: string;
  const photos = new Map<string, { blob: Blob; thumb: Blob }>();
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (isZip) {
    let files: Record<string, Uint8Array>;
    try {
      files = unzipSync(bytes);
    } catch {
      throw new ValidationError('ZIP 파일을 열 수 없어요.');
    }
    if (!files['data.json']) throw new ValidationError('ZIP 안에 data.json이 없어요.');
    json = strFromU8(files['data.json']);
    for (const name of Object.keys(files)) {
      const m = /^photos\/(.+)\.webp$/.exec(name);
      if (!m || m[1].endsWith('.thumb')) continue;
      const thumb = files[`photos/${m[1]}.thumb.webp`];
      photos.set(m[1], {
        blob: new Blob([files[name] as BlobPart], { type: 'image/webp' }),
        thumb: new Blob([(thumb ?? files[name]) as BlobPart], { type: 'image/webp' }),
      });
    }
  } else {
    json = new TextDecoder().decode(bytes);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new ValidationError('JSON 형식이 아니에요.');
  }
  const parsed = BackupSchema.safeParse(raw);
  if (!parsed.success) throw new ValidationError('남김 백업 파일 형식이 아니거나 손상되었어요.', formatIssues(parsed.error));
  if (parsed.data.formatVersion > BACKUP_FORMAT_VERSION) {
    throw new ValidationError('더 새 버전의 앱에서 만든 백업이에요. 앱을 업데이트한 뒤 복원해 주세요.');
  }
  const checksumOk = (await sha256(JSON.stringify((raw as { data: unknown }).data))) === parsed.data.checksum;
  return { file: parsed.data, photos, checksumOk };
}

export interface RestoreSummary {
  mode: 'replace' | 'merge';
  added: number;
  updated: number;
  kept: number;
  photos: number;
}

/** 복원. replace: 현재 장부를 백업 내용으로 교체 / merge: 없는 기록 추가, 같은 id는 더 최근 수정본 */
export async function restoreBackup(repo: Repo, parsed: ParsedBackup, mode: 'replace' | 'merge'): Promise<RestoreSummary> {
  if (!parsed.checksumOk) throw new ValidationError('체크섬이 맞지 않아 복원하지 않았어요. 파일이 손상되었을 수 있어요.');
  const d = parsed.file.data as unknown as Data;
  await createSnapshot(repo, 'before-restore');
  const summary: RestoreSummary = { mode, added: 0, updated: 0, kept: 0, photos: 0 };
  await repo.run(mode === 'replace' ? '백업 복원(교체)' : '백업 복원(병합)', async (tx) => {
    const tables = [...DATA_TABLES] as string[];
    if (mode === 'replace') {
      const ledgerKind = await tx.db.meta.get('ledgerKind');
      for (const t of tables) await tx.db.table(t).clear();
      await tx.db.photos.clear();
      for (const t of tables) {
        const rows = (d[t] ?? []) as Record<string, unknown>[];
        const filtered = t === 'meta' ? rows.filter((r) => r.key !== 'ledgerKind') : rows;
        if (filtered.length) await tx.db.table(t).bulkPut(filtered);
        summary.added += t === 'items' || t === 'expenses' || t === 'lots' ? filtered.length : 0;
      }
      if (ledgerKind) await tx.db.meta.put(ledgerKind);
      const ops = (d.ops ?? []) as { id: string }[];
      if (ops.length) await tx.db.ops.bulkPut(ops as never[]);
    } else {
      for (const t of ['items', 'lots', 'expenses', 'channels', 'categories', 'captures', 'legacyTombstones', 'inbox']) {
        const rows = (d[t] ?? []) as Record<string, unknown>[];
        const tbl = tx.db.table(t);
        const entity = ENTITY_OF[t];
        for (const r of rows) {
          const key = (r.id ?? r.key ?? r.legacyId) as string;
          const cur = (await tbl.get(key)) as Record<string, unknown> | undefined;
          const counted = t === 'items' || t === 'lots' || t === 'expenses';
          if (!cur) {
            await tbl.put(r);
            tx.log(entity, key, 'create', null, r); // 바뀐 기록만 다른 기기로 올라간다
            if (counted) summary.added++;
          } else if (String(r.updatedAt ?? '') > String(cur.updatedAt ?? '')) {
            const next = { ...r, rev: Math.max(Number(cur.rev ?? 0), Number(r.rev ?? 0)) + 1 };
            await tbl.put(next);
            tx.log(entity, key, 'update', cur, next);
            if (counted) summary.updated++;
          } else if (counted) summary.kept++;
        }
      }
      // 재고번호 순번은 큰 값을 유지
      for (const key of ['seq:item', 'seq:lot']) {
        const incoming = ((d.meta ?? []) as { key: string; value: number }[]).find((m) => m.key === key)?.value ?? 0;
        const cur = ((await tx.db.meta.get(key))?.value as number) ?? 0;
        if (incoming > cur) await tx.db.meta.put({ key, value: incoming });
      }
      const ops = (d.ops ?? []) as { id: string }[];
      for (const op of ops) if (!(await tx.db.ops.get(op.id))) await tx.db.ops.add(op as never);
    }
    const photoMeta = (d.photos ?? []) as Array<Omit<PhotoRecord, 'blob' | 'thumb'>>;
    for (const m of photoMeta) {
      const bin = parsed.photos.get(m.id);
      if (!bin) continue;
      const had = await tx.db.photos.get(m.id);
      await tx.db.photos.put({ ...m, blob: bin.blob, thumb: bin.thumb } as PhotoRecord);
      if (mode === 'merge' && !had) tx.log('photo', m.id, 'create', null, m);
      summary.photos++;
    }
    tx.log('meta', 'restore', 'update', null, { mode, from: parsed.file.exportedAt, counts: parsed.file.counts });
  });
  return summary;
}

// ───────────── 로컬 자동 스냅샷 ─────────────

const AUTO_KEEP = 7;
const OTHER_KEEP = 10;

export async function createSnapshot(repo: Repo, reason: SnapshotRecord['reason']): Promise<SnapshotRecord> {
  const { data } = await readAll(repo, { photos: false, ops: false });
  const counts: Record<string, number> = {};
  for (const [k, v] of Object.entries(data)) counts[k] = v.length;
  const snap: SnapshotRecord = { id: ulid(), at: new Date().toISOString(), reason, counts, json: JSON.stringify(data) };
  await withWriteLock(repo.lockName, () =>
    repo.db.transaction('rw', repo.db.snapshots, async () => {
      await repo.db.snapshots.add(snap);
      const all = await repo.db.snapshots.orderBy('at').reverse().toArray();
      const autos = all.filter((s) => s.reason === 'auto');
      const others = all.filter((s) => s.reason !== 'auto');
      const drop = [...autos.slice(AUTO_KEEP), ...others.slice(OTHER_KEEP)].map((s) => s.id);
      if (drop.length) await repo.db.snapshots.bulkDelete(drop);
    }),
  );
  return snap;
}

/** 하루 한 번 자동 스냅샷 */
export async function autoSnapshotIfDue(repo: Repo, hours = 20): Promise<boolean> {
  const last = await repo.db.snapshots.where('reason').equals('auto').reverse().sortBy('at');
  const newest = last[0];
  if (newest && Date.now() - Date.parse(newest.at) < hours * 3600_000) return false;
  const items = await repo.db.items.count();
  if (!items) return false;
  await createSnapshot(repo, 'auto');
  return true;
}

export async function restoreSnapshot(repo: Repo, id: string) {
  const snap = await repo.db.snapshots.get(id);
  if (!snap) throw new ValidationError('스냅샷을 찾을 수 없어요.');
  const data = JSON.parse(snap.json) as Data;
  await createSnapshot(repo, 'before-restore');
  await repo.run('스냅샷으로 되돌리기', async (tx) => {
    const ledgerKind = await tx.db.meta.get('ledgerKind');
    for (const t of DATA_TABLES) {
      await tx.db.table(t).clear();
      const rows = (data[t] ?? []) as Record<string, unknown>[];
      if (rows.length) await tx.db.table(t).bulkPut(rows);
    }
    if (ledgerKind) await tx.db.meta.put(ledgerKind);
    tx.log('meta', 'snapshot-restore', 'update', null, { snapshot: id, at: snap.at });
  });
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
