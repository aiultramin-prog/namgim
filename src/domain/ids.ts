/** ULID, 하이브리드 논리 시계(HLC), 지문 해시 */

const ENC = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function rand(n: number): Uint8Array {
  const a = new Uint8Array(n);
  globalThis.crypto.getRandomValues(a);
  return a;
}

let lastTime = -1;
let lastRand: number[] = [];

/** 단조 증가 ULID (같은 밀리초에서도 정렬 순서 보장) */
export function ulid(now = Date.now()): string {
  let r: number[];
  if (now === lastTime) {
    r = lastRand.slice();
    for (let i = r.length - 1; i >= 0; i--) {
      if (r[i] < 31) {
        r[i]++;
        break;
      }
      r[i] = 0;
    }
  } else {
    r = Array.from(rand(16), (b) => b % 32);
    lastTime = now;
  }
  lastRand = r;
  let t = now;
  let time = '';
  for (let i = 0; i < 10; i++) {
    time = ENC[t % 32] + time;
    t = Math.floor(t / 32);
  }
  return time + r.map((x) => ENC[x]).join('');
}

export function shortId(len = 8): string {
  return Array.from(rand(len), (b) => ENC[b % 32]).join('');
}

/**
 * 하이브리드 논리 시계. 기기 시계가 틀려도 순서가 거꾸로 가지 않는다.
 * 형식: <ms base36 9자리>:<counter base36 4자리>:<deviceId>
 */
export class HybridClock {
  private ms = 0;
  private counter = 0;
  constructor(public readonly deviceId: string) {}

  tick(now = Date.now()): string {
    if (now > this.ms) {
      this.ms = now;
      this.counter = 0;
    } else {
      this.counter++;
    }
    return this.format();
  }

  /** 다른 기기의 시계를 받았을 때(2차 동기화용) */
  observe(remote: string, now = Date.now()) {
    const [rms, rc] = remote.split(':');
    const r = parseInt(rms, 36);
    const c = parseInt(rc, 36);
    const prev = this.ms;
    this.ms = Math.max(prev, r, now);
    if (this.ms === prev && this.ms === r) this.counter = Math.max(this.counter, c) + 1;
    else if (this.ms === prev) this.counter++;
    else if (this.ms === r) this.counter = c + 1;
    else this.counter = 0;
  }

  private format() {
    return `${this.ms.toString(36).padStart(9, '0')}:${this.counter
      .toString(36)
      .padStart(4, '0')}:${this.deviceId}`;
  }
}

/** FNV-1a 32bit 두 번(서로 다른 seed) → 16자리 hex. 지문용(보안 목적 아님) */
export function hash64(s: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c;
    h2 = Math.imul(h2, 0x01000193 + 2);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}
