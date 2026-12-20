/**
 * GitHub 비공개 저장소를 원격 장부로 쓰는 RemoteStore.
 * - 브라우저에서 api.github.com만 호출한다(서버 없음, 비용 0원).
 * - 토큰은 사용자가 만든 fine-grained 토큰(해당 저장소 Contents 읽기·쓰기만).
 * - 쓰기는 sha를 붙여 보낸다. 다른 기기가 먼저 바꿨으면 409 → RemoteConflictError.
 */
import {
  RemoteConflictError,
  SyncAuthError,
  SyncOfflineError,
  SyncRemoteError,
  parseDoc,
  serializeDoc,
  type PhotoKind,
  type RemoteSnapshot,
  type RemoteStore,
  type SyncDoc,
} from './sync';

const API = 'https://api.github.com';
export const LEDGER_PATH = 'ledger.json';

export function bytesToBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function base64ToBytes(b64: string): Uint8Array {
  const s = atob(b64.replace(/\s+/g, ''));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function isRepoName(s: string): boolean {
  return /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(s);
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class GitHubStore implements RemoteStore {
  private etag: string | null = null;
  private cached: RemoteSnapshot | null = null;

  constructor(
    public readonly repo: string,
    private readonly token: string,
    private readonly fetchFn: FetchLike = (i, init) => fetch(i, init),
    private readonly path = LEDGER_PATH,
  ) {
    if (!isRepoName(repo)) throw new SyncAuthError('저장소 이름은 "아이디/저장소" 형식이에요.');
  }

  private async req(url: string, init: RequestInit = {}, accept = 'application/vnd.github+json'): Promise<Response> {
    try {
      return await this.fetchFn(url, {
        ...init,
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        headers: {
          Accept: accept,
          Authorization: `Bearer ${this.token}`,
          'X-GitHub-Api-Version': '2022-11-28',
          ...(init.headers as Record<string, string> | undefined),
        },
      });
    } catch {
      throw new SyncOfflineError();
    }
  }

  private async fail(res: Response, what: string): Promise<never> {
    let msg = '';
    try {
      msg = ((await res.json()) as { message?: string }).message ?? '';
    } catch {
      /* 본문 없음 */
    }
    if (res.status === 401) throw new SyncAuthError('GitHub 토큰이 만료되었거나 올바르지 않아요. 새 토큰으로 다시 연결해 주세요.');
    if ((res.status === 403 || res.status === 429) && (res.headers.get('x-ratelimit-remaining') === '0' || /rate limit/i.test(msg))) {
      throw new SyncRemoteError('GitHub 요청 한도에 걸렸어요. 잠시 후 자동으로 다시 맞춰요.');
    }
    if (res.status === 403) throw new SyncAuthError('이 토큰으로는 저장소를 읽거나 쓸 수 없어요. 토큰의 Contents 권한(읽기·쓰기)을 확인해 주세요.');
    if (res.status === 404) throw new SyncAuthError(`저장소 ${this.repo}를 찾을 수 없어요. 이름과 토큰의 저장소 접근 범위를 확인해 주세요.`);
    if (res.status >= 500) throw new SyncRemoteError('GitHub 서버가 응답하지 않아요. 잠시 후 자동으로 다시 맞춰요.');
    throw new SyncRemoteError(`GitHub ${what} 실패(${res.status}) ${msg}`.trim());
  }

  private contentsUrl(path: string) {
    return `${API}/repos/${this.repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}`;
  }

  /** 저장소 접근 확인(연결 화면). 쓰기 권한이 확실히 없으면 알려 준다 */
  async check(): Promise<{ private: boolean; canWrite: boolean | null; hasLedger: boolean }> {
    const res = await this.req(`${API}/repos/${this.repo}`);
    if (!res.ok) await this.fail(res, '저장소 확인');
    const j = (await res.json()) as { private?: boolean; permissions?: { push?: boolean } };
    const snap = await this.read();
    return { private: !!j.private, canWrite: j.permissions ? !!j.permissions.push : null, hasLedger: !!snap };
  }

  async read(): Promise<RemoteSnapshot | null> {
    const headers: Record<string, string> = {};
    if (this.etag && this.cached) headers['If-None-Match'] = this.etag;
    const res = await this.req(this.contentsUrl(this.path), { headers });
    if (res.status === 304 && this.cached) return this.cached;
    if (res.status === 404) {
      // 파일이 없는 것인지, 저장소에 접근할 수 없는 것인지 구분
      const r2 = await this.req(`${API}/repos/${this.repo}`);
      if (!r2.ok) await this.fail(r2, '저장소 확인');
      this.cached = null;
      this.etag = null;
      return null;
    }
    if (!res.ok) await this.fail(res, '장부 읽기');
    const j = (await res.json()) as { sha: string; content?: string; encoding?: string };
    let b64 = j.encoding === 'base64' ? j.content ?? '' : '';
    if (!b64) {
      // 1MB가 넘으면 contents API가 내용을 비워 준다 → blob API로 받는다
      const rb = await this.req(`${API}/repos/${this.repo}/git/blobs/${j.sha}`);
      if (!rb.ok) await this.fail(rb, '장부 읽기');
      b64 = ((await rb.json()) as { content: string }).content;
    }
    const doc = parseDoc(new TextDecoder().decode(base64ToBytes(b64)));
    this.cached = { doc, sha: j.sha };
    this.etag = res.headers.get('ETag');
    return this.cached;
  }

  async write(doc: SyncDoc, sha: string | null, message: string): Promise<string> {
    const body = {
      message,
      content: bytesToBase64(new TextEncoder().encode(serializeDoc(doc))),
      ...(sha ? { sha } : {}),
    };
    const res = await this.req(this.contentsUrl(this.path), {
      method: 'PUT',
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
    });
    // 409: sha 불일치 / 422: 이미 파일이 생겼는데 sha 없이 씀 → 다시 받아 합친다
    if (res.status === 409 || (res.status === 422 && !sha)) throw new RemoteConflictError();
    if (!res.ok) await this.fail(res, '장부 저장');
    const j = (await res.json()) as { content: { sha: string } };
    this.cached = null;
    this.etag = null;
    return j.content.sha;
  }

  private photoPath(id: string, kind: PhotoKind) {
    return `photos/${id}${kind === 'thumb' ? '.thumb' : ''}.webp`;
  }

  async putPhoto(id: string, kind: PhotoKind, blob: Blob): Promise<void> {
    const content = bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
    for (let i = 0; i < 3; i++) {
      const res = await this.req(this.contentsUrl(this.photoPath(id, kind)), {
        method: 'PUT',
        body: JSON.stringify({ message: `사진 ${id.slice(-6)}`, content }),
        headers: { 'Content-Type': 'application/json' },
      });
      if (res.ok || res.status === 422) return; // 422: 이미 올라가 있음(사진 파일은 바뀌지 않는다)
      if (res.status === 409) {
        await new Promise((r) => setTimeout(r, 400 * (i + 1)));
        continue;
      }
      await this.fail(res, '사진 올리기');
    }
    throw new SyncRemoteError('사진을 올리지 못했어요. 잠시 후 다시 시도해요.');
  }

  async getPhoto(id: string, kind: PhotoKind): Promise<Blob | null> {
    const res = await this.req(this.contentsUrl(this.photoPath(id, kind)), {}, 'application/vnd.github.raw+json');
    if (res.status === 404) return null;
    if (!res.ok) await this.fail(res, '사진 받기');
    const buf = await res.arrayBuffer();
    return new Blob([buf], { type: 'image/webp' });
  }
}
