import type { Category, Channel } from './types';

export const DEFAULT_CATEGORIES: Array<Pick<Category, 'id' | 'name' | 'staleDays' | 'icon'>> = [
  { id: 'laptop', name: '노트북', staleDays: 30, icon: 'laptop' },
  { id: 'phone', name: '휴대폰', staleDays: 30, icon: 'phone' },
  { id: 'tablet', name: '태블릿', staleDays: 30, icon: 'tablet' },
  { id: 'monitor', name: '모니터', staleDays: 30, icon: 'monitor' },
  { id: 'accessory', name: '주변기기', staleDays: 30, icon: 'accessory' },
  { id: 'appliance', name: '가전', staleDays: 45, icon: 'appliance' },
  { id: 'fashion', name: '패션·명품', staleDays: 45, icon: 'fashion' },
  { id: 'other', name: '기타', staleDays: 30, icon: 'other' },
];

export const DEFAULT_CHANNELS: Array<Pick<Channel, 'id' | 'name' | 'feeRate' | 'feeFixed' | 'defaultShipping'>> = [
  { id: 'daangn', name: '당근', feeRate: 0, feeFixed: 0, defaultShipping: 0 },
  { id: 'bunjang', name: '번개장터', feeRate: 0, feeFixed: 0, defaultShipping: 0 },
  { id: 'joongna', name: '중고나라', feeRate: 0, feeFixed: 0, defaultShipping: 0 },
  { id: 'kream', name: '크림', feeRate: 0, feeFixed: 0, defaultShipping: 0 },
  { id: 'online', name: '온라인몰', feeRate: 0, feeFixed: 0, defaultShipping: 0 },
  { id: 'offline', name: '오프라인', feeRate: 0, feeFixed: 0, defaultShipping: 0 },
];

/** 분류 별칭 (v1 phone/laptop/accessory/other 포함) */
export const CATEGORY_ALIASES: Record<string, string[]> = {
  phone: ['phone', '휴대폰', '핸드폰', '폰', '스마트폰', '모바일'],
  laptop: ['laptop', 'notebook', '노트북', '랩탑'],
  tablet: ['tablet', '태블릿', '패드'],
  monitor: ['monitor', '모니터', '디스플레이'],
  accessory: ['accessory', 'accessories', '주변기기', '액세서리', '악세사리', '악세서리', '부속', '주변기기·액세서리'],
  appliance: ['appliance', '가전', '생활가전', '가전제품'],
  fashion: ['fashion', '패션', '명품', '의류', '신발', '가방', '패션·명품', '잡화'],
  other: ['other', 'etc', '기타'],
};

/** 이름으로 분류 추정 (v1의 '태블릿→노트북' 오분류를 바로잡음) */
const NAME_HINTS: Array<[RegExp, string]> = [
  [/트랙\s*패드|trackpad|매직\s*키보드|magic\s*keyboard|키보드|마우스|펜슬|pencil/i, 'accessory'],
  [/아이\s*패드|ipad|갤\s*탭|galaxy\s*tab|태블릿|tab\s*s\d|패드\s*\d|미패드|레노버\s*탭/i, 'tablet'],
  [/아이\s*폰|iphone|갤럭시\s*[sazf]\d|galaxy\s*[sazf]\d|z\s*플립|z\s*폴드|폴드\d|플립\d|픽셀\s*\d|휴대폰|스마트폰/i, 'phone'],
  [/맥\s*북|macbook|그램|gram|노트북|laptop|씽크패드|thinkpad|갤럭시\s*북|galaxy\s*book|xps|레노버|asus|아수스/i, 'laptop'],
  [/모니터|monitor|오디세이|odyssey|스튜디오\s*디스플레이/i, 'monitor'],
  [/에어\s*팟|airpods|버즈|buds|키보드|keyboard|마우스|mouse|트랙\s*패드|충전기|헤드폰|이어폰|애플\s*워치|워치|펜슬|pencil|허브|케이블/i, 'accessory'],
  [/청소기|다이슨|dyson|냉장고|세탁기|건조기|tv|티비|에어컨|공기청정기|스위치|switch|플스|ps5|ps4|닌텐도/i, 'appliance'],
  [/가방|지갑|신발|운동화|자켓|코트|시계|롤렉스|샤넬|루이비통|나이키|조던/i, 'fashion'],
];

export function guessCategory(name: string): string {
  for (const [re, id] of NAME_HINTS) if (re.test(name)) return id;
  return 'other';
}

export function resolveCategory(raw: string | undefined, name: string): string {
  if (raw) {
    const k = raw.trim().toLowerCase();
    for (const [id, aliases] of Object.entries(CATEGORY_ALIASES)) {
      if (aliases.some((a) => a.toLowerCase() === k)) return id;
    }
  }
  return guessCategory(name);
}
