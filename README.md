# 남김 (NAMGIM) — resale-ledger-v2

개인 리셀 장부. 팔고 나서 **남은 돈**만 또렷하게 보여 줍니다.
서버 없는 PWA로, 장부는 각 기기 안(IndexedDB)에 저장하고, 원하면 **내 비공개 GitHub 저장소 하나**로 폰·노트북·PC를 맞춥니다. 월 운영비 0원.

**앱 주소: https://aiultramin-prog.github.io/namgim/**

- 버전: `2.0.0-alpha.2` (1차 개발 + 기기 간 동기화)
- 스택: React 19 · TypeScript 6 · Vite 8 · Dexie 4(IndexedDB) · Zod 4 · vite-plugin-pwa · Vitest
- 외부로 나가는 통신은 GitHub API(`api.github.com`) 하나뿐입니다(CSP `connect-src 'self' https://api.github.com`). 분석 도구·광고·다른 서버는 없습니다.

## 기기별 사용법

처음 열면 **샘플 장부**(가상 거래)가 보입니다. 상단의 **내 장부로**를 누르면 내 장부로 바뀝니다. 두 장부는 서로 다른 데이터베이스입니다.

### 0. 처음 한 번 — 토큰 만들기 (첫 기기에서)

1. 앱 → 더보기 → **기기 간 동기화**. 저장소 칸에 `aiultramin-prog/namgim-sync`가 미리 들어 있습니다(비공개 저장소, 이미 만들어 둠).
2. **GitHub에서 토큰 만들기** 버튼 → GitHub 화면에서
   - Repository access: **Only select repositories** → `namgim-sync`
   - Permissions → Repository permissions → **Contents: Read and write**
   - Generate token → 보이는 `github_pat_…`를 복사
3. 앱에 붙여 넣고 **연결하고 맞추기**. 이 토큰은 `namgim-sync` 저장소 하나만 읽고 쓸 수 있습니다.

### 폰 두 대

- 주소를 열고 **홈 화면에 추가**(안드로이드 Chrome: 메뉴 → 앱 설치 / 아이폰 Safari: 공유 → 홈 화면에 추가). 이후 아이콘으로 여세요. 오프라인에서도 열립니다.
- 첫 폰은 위의 토큰으로 연결. 둘째 폰은 첫 폰에서 **다른 기기 연결** → QR을 찍거나 링크를 받아 열고, 화면의 **8자리 코드**를 넣으면 끝(토큰을 다시 만들 필요 없음). 링크는 15분 뒤 만료되고, 코드 없이 링크만으로는 토큰을 꺼낼 수 없습니다.
- 아이폰은 홈 화면 앱과 Safari의 저장 공간이 따로입니다. **홈 화면 앱을 먼저 연 뒤** 그 안에서 연결하세요.
- 저장하면 1~2초 안에 GitHub로 올라가고, 다른 폰은 앱을 열 때·화면으로 돌아올 때·90초마다 받아 옵니다.

### 자주 바꾸는 노트북

- **내 기기**로 연결합니다.
- 팔거나 넘기기 전에: 더보기 → 기기 간 동기화 → **연결 끊기 → 연결 끊고 이 기기에서 지우기**. 이 기기의 장부 사본과 토큰이 지워지고, 장부는 GitHub와 다른 기기에 그대로 남습니다.

### 병원 PC (여러 사람이 쓰는 PC)

- **공용 PC**로 연결하고 PIN 6자리를 정합니다. 토큰은 PIN으로 암호화해서만 보관합니다.
- 탭을 닫거나 15분 넘게 자리를 비우면 잠깁니다. 잠기면 그 PC의 장부 사본은 지워지고, PIN을 넣으면 GitHub에서 다시 받아 옵니다. 떠날 때는 **잠그고 자리 비우기**.
- PIN을 10번 틀리면 그 PC의 연결 정보가 지워집니다. 잠금 화면의 **이 PC에서 연결 지우기**로 언제든 지울 수 있습니다.
- 링크는 폰의 **다른 기기 연결 → 링크 복사**로 보내면 편합니다.

### 잃어버렸을 때

QR·링크로 연결한 기기들은 **같은 토큰**을 씁니다. 기기를 잃어버리면 GitHub → Settings → Developer settings → Fine-grained tokens에서 그 토큰을 **Delete**하세요. 그 토큰을 쓰던 기기는 모두 끊기므로, 새 토큰을 만들어 남은 기기를 다시 연결합니다. 장부는 GitHub에 그대로 있습니다.
병원 PC처럼 따로 끊고 싶은 기기는 QR 대신 그 기기용 토큰을 따로 만들어 연결하면 그 토큰만 지울 수 있습니다. 장부 변경 이력은 `namgim-sync` 저장소의 커밋 기록(기기 이름 포함)으로 볼 수 있습니다.

## 동기화 방식

- 원격 파일은 `namgim-sync` 저장소의 `ledger.json` 하나(기록마다 한 줄, 정렬)와 `photos/<id>.webp`.
- 기록 단위로 합칩니다. 같은 기록을 두 기기에서 고치면 **나중에 고친 쪽**(하이브리드 논리 시계)이 이깁니다. 삭제도 기록으로 남아 되살아나지 않습니다.
- GitHub의 sha 비교(compare-and-swap)로 저장하므로 두 기기가 동시에 올려도 덮어쓰지 않고, 다시 읽어 합친 뒤 올립니다.
- 오프라인에서 두 기기가 같은 재고번호를 만들면 나중에 만든 쪽이 다음 번호로 바뀌고 알려 줍니다.
- 원격 파일을 읽지 못하거나 형식이 맞지 않으면 아무것도 덮어쓰지 않고 멈춥니다. 첫 연결 때 양쪽에 장부가 있으면 합칠지/GitHub 것을 쓸지 묻고, 그 전에 스냅샷을 남깁니다.

## 개발

Node 20 이상이 필요합니다.

```powershell
npm install
```

```powershell
npm run dev
```

| 명령 | 내용 |
|---|---|
| `npm run dev` | 개발 서버(http://localhost:5173) |
| `npm test` | 자동 테스트(Vitest, 93개) |
| `npm run typecheck` | 타입 검사 |
| `npm run build` | 타입 검사 + 프로덕션 빌드(`dist/`) + 서비스 워커 + CSP 메타 태그 |
| `npm run preview` | 빌드 결과 미리보기(http://localhost:4173) |
| `npm run icons` | 앱 아이콘 PNG 다시 만들기 |

## 배포

- `main`에 올리면 GitHub Actions(`.github/workflows/deploy.yml`)가 테스트 → 빌드 → GitHub Pages 배포를 합니다. 테스트가 실패하면 배포하지 않습니다.
- git 없이 올릴 때: `node scripts/gh-push.mjs aiultramin-prog/namgim "메시지"` (GitHub CLI 로그인 필요, 바뀐 파일만 업로드).
- GitHub Pages는 `_headers`를 읽지 않으므로 빌드 때 CSP·referrer 정책을 `index.html` 메타 태그로 넣습니다. Cloudflare Pages로 옮길 때는 `public/_headers`가 그대로 쓰입니다.
- 앱 코드 저장소(`namgim`)는 무료 플랜의 Pages 조건 때문에 공개입니다. 코드에는 개인 정보가 없고, 장부 데이터는 비공개 `namgim-sync`에만 있습니다. **`namgim-sync`는 절대 공개로 바꾸지 마세요.**

## 폴더 구조

```
src/
  domain/   순수 함수(저장소·화면과 무관) — 금액·날짜·계산·배분·매칭·AI 캡처·v1 형식·스키마
  data/     IndexedDB(Dexie) — 쓰기 단일 진입점(repo), 트랜잭션·작업 로그(tx), 동기화 엔진(sync), GitHub 저장소(github), 받은함, 백업, v1 가져오기, 샘플
  app/      장부 열기(ledger), 라우터, 토스트·시트(ui), 설정(prefs), 동기화 연결 정보(syncConfig)·상태(sync), 서비스 워커 연결(sw), 앱 껍데기(App)
  screens/  홈·재고·물건·묶음·받은함·통계·지출·더보기·백업·AI 안내·기기 간 동기화(잠금 화면 포함)
  sheets/   기록하기(매입·묶음·지출·붙여넣기), 판매·수정·비용·조정·반품 시트
  ui/       공통 컴포넌트(kit), 차트, 아이콘
  styles/   디자인 토큰(라이트·다크), 컴포넌트, 화면, 동기화
tests/      calc(계산 검증) · parsers(금액·날짜·매칭·AI 캡처) · repo(저장 안전성·백업·v1·받은함·샘플) · sync(기기 간 합치기·충돌·사진)
scripts/    아이콘 생성, gh-push(git 없이 GitHub에 올리기)
docs/       검수 요약, 기능 목록, 테스트 결과, 화면 캡처
```

## 데이터 안전 장치 요약

- 모든 쓰기는 `repo.run()` 하나로 들어갑니다: **Web Locks 쓰기 잠금 → Dexie 단일 트랜잭션(기록 + 작업 로그 + 동기화 대기 표시) → 커밋 후에만 결과 반환**. 화면은 반환된 뒤에만 "저장했어요"를 띄웁니다.
- 각 기록에 `rev`가 있어 다른 탭이 먼저 고친 기록은 덮어쓰지 않습니다(`ConflictError`).
- 장부를 읽지 못하면 아무것도 만들거나 덮어쓰지 않고 오류 화면을 보여 줍니다.
- 삭제는 휴지통(복원 가능), 모든 변경은 작업 로그(전후 스냅샷)로 되돌리기를 지원합니다.
- 백업 내보내기는 읽기 전용 트랜잭션 + 쓰기 잠금 안에서 만들어 내보내는 동안 거래 데이터가 바뀌지 않습니다.

자세한 내용은 [docs/REVIEW.md](docs/REVIEW.md)를 보세요.
