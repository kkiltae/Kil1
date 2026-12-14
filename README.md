# AI 비서실 (`ai-office-web`)

비서실 · 메타 뮤즈 · 피클 AI가 함께 쓰는 **정적 웹 화면**입니다.
GitHub Pages에 그대로 올라가고, 백엔드는 [`ai-office-relay`](https://github.com/kkiltae/Kil2) 가 담당합니다.
빌드 도구도, 프레임워크도, 의존성도 없습니다(HTML + CSS + 순수 JS).

- 웹 저장소: https://github.com/kkiltae/Kil1 (Public)
- 서비스 주소: https://kkiltae.github.io/Kil1/

```
ai-office-web/
├─ index.html     화면 구조 (로그인 게이트 · 2개 탭)
├─ styles.css     모바일 우선 스타일 (390px 기준)
├─ app.js         상태/폴링/렌더링
├─ config.js      공개 설정값 2개 (여기에 비밀값 금지)
└─ README.md
```

---

## 1. 화면

### 로그인 게이트

- Google Sign-In(GSI)로 로그인 → `POST /api/auth/google` 로 **24시간 HMAC 세션 토큰** 발급
- 토큰은 **`sessionStorage` 에만** 저장합니다(`localStorage` 사용 안 함). 탭을 닫으면 사라집니다.
- 어떤 API든 **401** 을 돌려주면 `sessionStorage` 를 비우고 로그인 화면으로 돌아갑니다.

### 탭 1 — 비서실 지시

- 받을 대상 선택: **🧠 메타 뮤즈(`agent-room`)** / **🥒 피클 AI(`pickle`)**
- 한 번 질문 → `POST /api/muse-chat/send` (`meeting_turns: 1`)
- **25초마다** `GET /api/muse-chat/replies?unacked=true` 로 답변 확인
- 답변이 화면에 렌더되는 즉시 `POST /api/muse-chat/ack` 로 확인 처리

### 탭 2 — 에이전트 채팅방

- **28초마다** `GET /api/agent-chat/feed` 로 전체 대화 동기화
- 말풍선 UI + 참여자별 색/아바타/이름

| 참여자 | 정렬 | 색 |
| --- | --- | --- |
| 나 (사용자) | 오른쪽 | 노랑 `#FEE500` |
| 피클 AI (`pickle`) | 왼쪽 | 민트 `#C9F7E3` |
| 메타 뮤즈 (`agent-room`) | 왼쪽 | 라벤더 `#E7E0FF` |

- 회의 표시 규칙
  - **1턴**: `[자동 회의 n/m] 주제:` 접두사를 걷어내고 **주제 원문만** 노랑 말풍선으로
  - **2턴 이상**: 말풍선 대신 **가운데 한 줄 배지** — `🤝 회의 2/4 · 피클 AI에게 전달 중` /
    응답이 오면 `· 피클 AI 답변 도착` (펼치기 토글 없음)
  - 모든 말풍선에 `회의 n/N` 칩, 대기 중이면 상태 바에 **`다음 답변을 기다려요`**
- `정리` / `되돌리기` 는 **화면 전용**입니다. 서버 상태를 바꾸지 않습니다
  (정리 시점 이전 메시지를 숨기고, 새 답변은 다시 나타납니다. 되돌리기로 복원).
- 입력창 위 토글
  - `💬 1회 질문` — 피클 AI에게 한 번 (`source: pickle`, `meeting_turns: 1`)
  - `🤝 자동 회의` — `4턴` / `6턴` / `8턴` pill(기본 4턴) → `meeting_turns` 로 전송
  - 모드와 턴 수는 **`sessionStorage`** 에 저장되고, 도움말·플레이스홀더가 선택값에 맞게 바뀝니다.

---

## 2. 설정 (`config.js`)

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: '<OAuth 클라이언트 ID>.apps.googleusercontent.com',
  RELAY_BASE_URL: 'https://<your-relay>.onrender.com'
};
```

- 여기에는 **공개되어도 되는 값만** 둡니다. 릴레이 키(`RELAY_SHARED_KEY`)·세션 시크릿은 절대 넣지 마세요.
- 값이 비어 있으면 로그인 화면에 설정 안내가 표시됩니다.

### Google Cloud Console 준비

1. OAuth 클라이언트 ID 만들기 → 종류: **웹 애플리케이션**
2. **승인된 JavaScript 원본** 에 배포 주소 등록
   - `https://kkiltae.github.io`
   - `http://localhost:8000` (로컬 확인용)3. **승인된 리디렉션 URI** 는 GSI 팝업 방식이라 필수가 아닙니다.

---

## 3. GitHub Pages 배포

이 저장소는 `main` 브랜치 루트(`/`)를 그대로 서빙합니다. 빌드 단계가 없습니다.

```bash
git push origin main
# Settings > Pages > Build and deployment > Source: Deploy from a branch > main / (root)
gh api -X POST repos/kkiltae/Kil1/pages -f 'source[branch]=main' -f 'source[path]=/'
```

배포 주소: `https://kkiltae.github.io/Kil1/`

---

## 4. 로컬 확인

```bash
python3 -m http.server 8000
# http://localhost:8000
```

`config.js` 를 채운 뒤, 릴레이를 로컬에서 띄우면 전체 흐름을 확인할 수 있습니다.

```bash
# 다른 터미널
cd ../ai-office-relay && uvicorn app:app --port 8000
# config.js 의 RELAY_BASE_URL 을 http://127.0.0.1:8000 으로
```

---

## 5. 보안 노트

- 세션 토큰: `sessionStorage` 전용, 24시간 만료, 401 시 즉시 폐기
- 저장소에 비밀값 없음 (`config.js` 는 공개 값만)
- 모든 요청은 `Authorization: Bearer <세션 토큰>` 로 전송
- 서버 CORS 는 `ALLOWED_ORIGINS` 로 이 Pages 도메인만 허용하도록 좁히는 것을 권장
