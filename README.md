# Duet Hub

의뢰 하나를 여러 AI에게 나눠 맡기고, 결과를 맞대어 보고, 승인한 것만 밖으로 내보내는 앱입니다. 두 가지로 쓸 수 있습니다.

| | 웹 앱 'AI 관제실' (`web/`) | Duet Hub (`src/`, `public/`) |
|---|---|---|
| 여는 곳 | claude.ai. 휴대폰과 다른 노트북에서도 그대로 | 내 컴퓨터에서 실행 |
| 연결 | claude.ai의 Notion 커넥터 하나. 키를 넣지 않음 | Claude Code 로그인과 API 키 |
| 잘하는 일 | Notion 작업함으로 여러 AI에게 맡기고, 결과를 한 화면에서 승인 | 저장소를 직접 고치고 푸시 |

[웹 앱 설명](#웹-앱-ai-관제실)은 아래에 있고, 그 앞까지는 Duet Hub 이야기입니다.

![Duet Hub 화면. AI마다 노선이 하나씩 있고 모든 노선이 오른쪽 끝의 승인에 닿는다](docs/screen.png)

## 시작하기

준비물은 [Node.js](https://nodejs.org) 22.18 이상과 로그인된 [Claude Code](https://code.claude.com/docs)입니다. 설치할 패키지는 없습니다.

```sh
git clone https://github.com/lsy860224/ai-colaboration.git
cd ai-colaboration
npm start
```

http://localhost:4310 을 열고 이름, 맡길 일, 저장소 폴더(선택)를 적으면 됩니다.

| 순서 | 하는 일 |
|---|---|
| 1. 계획 | Duet이 의뢰와 저장소를 읽고 누가 무엇을 할지 정합니다. 시작하기 전에 뺄 수 있습니다. |
| 2. 실행 | 서로 기다릴 필요가 없는 일은 동시에 합니다(최대 3개). |
| 3. 맞대어 보기 | Duet이 결과끼리 어긋난 점과 내가 정할 것을 정리합니다. 버튼을 누르면 담당 AI가 고칩니다. |
| 4. 승인 | 글, 일정, 메일 초안, 푸시를 실제로 나갈 모습으로 보고 승인합니다. |

## 역할과 연결

| AI | 맡는 일 | 연결 | 연결 전에는 |
|---|---|---|---|
| Duet | 계획, 맞대어 보기 | 이 컴퓨터의 Claude Code 로그인 | |
| Claude | 조사, 타당성·사업성 검토, 문서 | 같음 | |
| Claude Code | 앱·페이지·템플릿 개발 | 같음 | |
| Meta Muse | Threads·Instagram 글 | Meta Model API 키 | Claude가 대신 쓰고 화면에 그렇게 표시 |
| Gemini | 일정, 메일 준비 | Gemini API 키 | Claude가 대신 쓰고 화면에 그렇게 표시 |
| 다른 AI | 적어 준 역할 | OpenAI 호환 주소와 키 | |

| 채널 | 연결 | 연결 전에는 |
|---|---|---|
| Threads | 토큰 | 글이 채워진 Threads 작성 창을 열어 직접 올림 |
| Instagram | 토큰 | 내용을 복사해 직접 올림 |
| Google 캘린더 | claude.ai 커넥터 | 내용이 채워진 일정 등록 창을 열어 직접 추가 |
| Gmail(초안만) | claude.ai 커넥터 | 내용이 채워진 메일 작성 창을 열어 직접 작성 |
| Notion → Muse 앱 | claude.ai 커넥터 | |
| GitHub 푸시 | 이 컴퓨터의 git 로그인 | |

키와 토큰은 앱의 **연결** 화면에 넣습니다. `~/.duet-hub/settings.json`에 나만 읽을 수 있게 저장되고, AI 프로세스에는 넘기지 않습니다. 같은 이름의 환경 변수가 있으면 그 값을 먼저 씁니다.

**claude.ai 커넥터**는 claude.ai 설정에서 Google Calendar, Gmail, Notion을 연결하고 Claude Code에 같은 계정으로 로그인하면 따라옵니다. API 키로 로그인하면 따라오지 않습니다. `claude mcp list`로 확인하세요.

**Threads 토큰**은 이렇게 받습니다.

- [ ] [developers.facebook.com](https://developers.facebook.com)에서 앱을 만들고 사용 사례로 Threads API를 고른다
- [ ] 권한 `threads_basic`, `threads_content_publish`를 추가한다
- [ ] 앱 역할에서 내 계정을 Threads 테스터로 넣고, Threads 설정의 '웹사이트 권한'에서 수락한다
- [ ] Threads API 설정 화면에서 사용자 토큰을 만들어 앱에 넣는다. 60일짜리면 앱이 일주일마다 새로 바꾼다

## 휴대폰과 다른 노트북에서

앱을 켜 둔 컴퓨터와 다른 기기에 [Tailscale](https://tailscale.com)을 깔고 같은 계정으로 로그인한 뒤, 이렇게 켭니다.

```sh
HOST=0.0.0.0 npm start
```

터미널에 나온 `?key=`가 붙은 주소를 다른 기기에서 한 번 열면 그다음부터는 열쇠 없이 들어갑니다. 이 앱은 코드를 고치고 글을 올릴 수 있습니다. 공유기 포트를 열어 인터넷에 내놓지 마세요.

## Obsidian으로 보내기

**연결 > 설정 > 문서를 저장할 폴더**에 볼트 안의 폴더를 넣으면 결과가 속성(frontmatter)이 붙은 노트로 쌓입니다.

## 잘못 나가지 않게 하는 방법

- AI는 제안만 합니다. 승인은 화면에서 본 내용에 묶여, 한 글자라도 바뀌면 다시 승인해야 합니다.
- 보내다가 연결이 끊기면 '확인 필요'로 멈춥니다. 두 번 올라가지 않도록 자동으로 다시 보내지 않습니다.
- 캘린더, Gmail, Notion은 실제 호출 기록을 앱이 승인한 내용과 대조합니다.
- 개발은 별도 작업 폴더와 `duet/…` 브랜치에서 하고, 승인한 커밋만 푸시합니다. 기본 브랜치에 합치지 않습니다.
- 기본으로는 이 컴퓨터에서만 열리고, 다른 웹사이트가 브라우저를 통해 부르지 못하게 막습니다.

## 알아 둘 것

- **Claude Duet 앱과 직접 이어지지는 않습니다.** 외부 앱이 Duet에 일을 맡기는 공개 API를 찾지 못했습니다(2026년 12월). 이 앱의 Duet은 Claude Code로 만든 관제 역할입니다.
- **사진과 영상은 만들지 않습니다.** Notion 데이터베이스에 제작 의뢰를 올리면 Muse 앱이 이어받는 방식입니다.
- Meta Model API는 미국 개발자부터 열려, 한국에서는 키를 받지 못할 수 있습니다.
- 예약한 글은 그 시각에 앱이 켜져 있어야 올라갑니다. 30분 넘게 늦으면 올리지 않고 다시 묻습니다.
- Claude 구독 한도를 씁니다. 저장소를 읽는 할 일 4개짜리 프로젝트 하나가 API 요금으로 치면 5달러쯤이었습니다.

## 웹 앱 AI 관제실

Notion 작업함을 가운데 두고 여러 AI에게 일을 맡기는 앱입니다. 모든 프로젝트의 요청이 한 화면에 모이고, 승인은 사람만 합니다.

| 화면 | 하는 일 |
|---|---|
| 내 차례 | 결과 승인, 고칠 점 보내기, AI의 질문에 답하기, 오늘 올릴 글 게시 |
| 작업함 | 맡긴 일을 상태별로 보기, 고치기 |
| 콘텐츠 | SNS 게시물 일정과 기획 |
| 기본사항 | UI 컨셉, 색, 문구, 금지 사항처럼 모든 AI가 따를 기준 |
| 프로젝트 | 새 프로젝트 만들기, 뮤즈와 Duet에 넣을 지시문 복사, 데스크톱 앱으로 설치 |

맡긴 일은 이렇게 시작합니다.

| 종류 | 시작하는 방법 |
|---|---|
| 조사·검토, 문서 | 앱 안에서 Claude가 바로 처리하고 결과를 Notion에 씀 |
| 개발, 디자인 | 지시가 채워진 Claude Code 화면이 열림. 보내기는 사람이 누름 |
| 홍보, 일정·메일 | Duet과 뮤즈가 정한 시각에 작업함을 확인하고 이어받음 |

- 상태를 바꾸기 전에 Notion을 다시 읽고, 화면에서 본 내용과 다르면 멈춥니다. 바꾼 뒤에는 되돌릴 수 있습니다.
- 응답이 끊긴 쓰기는 다시 보내지 않고 Notion을 읽어 확인합니다.
- Notion의 저장된 보기로 읽습니다. 원본을 바로 조회하면 워크스페이스가 함께 쓰는 한도에 걸립니다. 거르지 않은 표 보기를 데이터베이스마다 하나씩 남겨 두세요.

**Notion에 있어야 하는 것**

| 데이터베이스 | 속성 |
|---|---|
| 프로젝트 | 프로젝트, 상태(준비·진행중·보류·종료), 한 줄 소개, 저장소, 홍보 작업함(URL). 템플릿 '새 프로젝트' 안에 아래 두 개 |
| [프로젝트] 작업 요청함 | 요청, 상태(요청·진행중·검수대기·수정요청·승인·완료), 종류, 담당, 우선순위, 마감, 요청 내용, 완료 기준, 결과 요약, 결과 링크, 고칠 점, 알림 보냄, 요청한 날 |
| [프로젝트] 기본사항 | 항목, 분류, 내용, 상태(확정·초안·미정), 쓰는 곳, 출처, 적을 것, 참고 이미지 |
| 콘텐츠(홍보 작업함) | 제목, 상태(기획중·제작대기·검수대기·수정요청·승인·게시완료), 형식, 게시일, 캡션, 결과물 링크, 게시 URL, 실제 화면 필요, 출처 |

```sh
node web/build.mjs   # web/dist/index.html 한 장으로 합침
```

이 파일을 claude.ai 아티팩트로 올리고 `mcp`(Notion의 `notion-query-data-sources`, `notion-fetch`, `notion-create-pages`, `notion-update-page`, `notion-update-data-source`), `sample`, `db`, `user`, `desktop`을 선언하면 됩니다. Notion 주소는 소스에 넣지 않고 앱을 처음 열 때 붙여 넣습니다.

## 개발

```sh
npm install      # 타입 검사에만 필요
npm run typecheck
npm test         # 가짜 Claude와 가짜 Threads 서버로 돌며 밖으로 아무것도 보내지 않음
```

| 위치 | 내용 |
|---|---|
| `src/hub.ts` | 실행 순서, 승인, 예약, 복구 |
| `src/planner.ts`, `src/review.ts` | Duet의 계획과 맞대어 보기 |
| `src/agents.ts` | AI별 역할과 할 수 있는 일 |
| `src/claude.ts`, `src/chat.ts` | Claude Code와 OpenAI 호환 API 부르기 |
| `src/connector.ts`, `src/meta.ts`, `src/git.ts` | 캘린더·Gmail·Notion, Threads·Instagram, 푸시 |
| `public/` | 화면. 빌드 없음 |
| `web/core.js`, `web/app.js` | 웹 앱의 규칙과 화면. `public/text.js`를 같이 씀 |

`DUET_HOME`으로 저장 위치를, `PORT`로 포트를 바꿀 수 있습니다.
