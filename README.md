# 남김 (NAMGIM) — resale-ledger-v2

개인 리셀 장부. 팔고 나서 **남은 돈**만 또렷하게 보여 줍니다.
서버 없이 브라우저 안(IndexedDB)에만 저장하는 PWA이며, 월 운영비 0원을 목표로 합니다.

- 버전: `2.0.0-alpha.1` (1차 개발)
- 스택: React 19 · TypeScript 6 · Vite 8 · Dexie 4(IndexedDB) · Zod 4 · vite-plugin-pwa · Vitest
- 저장: 기기 안에만 저장합니다. 외부 API·서버·분석 도구는 없습니다(CSP `connect-src 'self'`).

## 실행

Node 20 이상이 필요합니다.

```powershell
npm install
```

```powershell
npm run dev
```

http://localhost:5173 에서 열립니다. 처음 실행하면 **샘플 장부**(가상 거래 33건)가 열립니다.
상단의 "내 장부로"를 누르면 비어 있는 **내 장부**로 바뀝니다. 두 장부는 다른 데이터베이스이며 서로 섞이지 않습니다.

| 명령 | 내용 |
|---|---|
| `npm run dev` | 개발 서버 |
| `npm test` | 자동 테스트(Vitest, 77개) |
| `npm run typecheck` | 타입 검사 |
| `npm run build` | 타입 검사 + 프로덕션 빌드(`dist/`) + 서비스 워커 |
| `npm run preview` | 빌드 결과 미리보기(http://localhost:4173, 오프라인 동작 확인용) |
| `npm run icons` | 앱 아이콘 PNG 다시 만들기 |

## Cloudflare Pages 배포 (아직 하지 않음)

외부 배포는 아직 승인되지 않아 **하지 않았습니다**. 구조만 준비되어 있습니다.

- 빌드 명령 `npm run build`, 출력 폴더 `dist`
- `public/_headers`에 보안 헤더(CSP, nosniff, no-referrer, COOP)와 캐시 규칙(`index.html`·`sw.js`는 매번 확인, `assets/`는 1년)이 들어 있습니다.
- 해시 라우터(`#/...`)를 써서 서버 리라이트 규칙이 필요 없습니다.
- 무료 플랜으로 충분합니다(정적 파일만 제공).

## 폴더 구조

```
src/
  domain/   순수 함수(저장소·화면과 무관) — 금액·날짜·계산·배분·매칭·AI 캡처·v1 형식·스키마
  data/     IndexedDB(Dexie) — 쓰기 단일 진입점(repo), 트랜잭션·작업 로그(tx), 받은함, 백업, v1 가져오기, 샘플
  app/      장부 열기(ledger), 라우터, 토스트·시트(ui), 설정(prefs), 서비스 워커 연결(sw), 앱 껍데기(App)
  screens/  홈·재고·물건·묶음·받은함·통계·지출·더보기·백업·AI 안내
  sheets/   기록하기(매입·묶음·지출·붙여넣기), 판매·수정·비용·조정·반품 시트
  ui/       공통 컴포넌트(kit), 차트, 아이콘
  styles/   디자인 토큰(라이트·다크), 컴포넌트, 화면
tests/      calc(계산 검증 사례) · parsers(금액·날짜·매칭·AI 캡처) · repo(저장 안전성·백업·v1·받은함·샘플)
docs/       검수 요약, 기능 목록, 테스트 결과, 화면 캡처
```

## 데이터 안전 장치 요약

- 모든 쓰기는 `repo.run()` 하나로 들어갑니다: **Web Locks 쓰기 잠금 → Dexie 단일 트랜잭션(기록 + 작업 로그) → 커밋 후에만 결과 반환**. 화면은 반환된 뒤에만 "저장했어요"를 띄웁니다.
- 각 기록에 `rev`가 있어 다른 탭이 먼저 고친 기록은 덮어쓰지 않습니다(`ConflictError`).
- 장부를 읽지 못하면 아무것도 만들거나 덮어쓰지 않고 오류 화면을 보여 줍니다.
- 삭제는 휴지통(복원 가능), 모든 변경은 작업 로그(전후 스냅샷)로 되돌리기를 지원합니다.
- 백업 내보내기는 읽기 전용 트랜잭션 + 쓰기 잠금 안에서 만들어 내보내는 동안 거래 데이터가 바뀌지 않습니다.

자세한 내용은 [docs/REVIEW.md](docs/REVIEW.md)를 보세요.
