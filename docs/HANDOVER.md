# 책콕 인수인계 (2026-12-10, claude.ai 채팅 → Claude Code)

새 대화는 이 파일과 `CLAUDE.md`만 읽으면 이어서 일할 수 있게 정리했다. 자세한 이력은 `docs/NOTES.md`(필요한 부분만 grep).

## 승환님과 일하는 방식
- 한국어, 부드럽고 밝은 말투, 아부 금지. 길게 쏟아내지 말고 표·짧은 목록으로.
- 출처가 분명한 자료만. 자료조사 답변은 문장 옆에 근거 원문을 붙인다. 불분명하면 불분명하다고 말한다.
- main에 바로 커밋. 키·비밀번호는 절대 출력·커밋하지 않는다.
- "점검해줘" = `select public.health_check();` 한 번 → 경고 있을 때만 `collect_runs` → 방문은 Vercel `aggregate_pageviews`(미국 = 구글 로봇이니 `country ne 'US'`로 사람만).

## 지금 상태 (12/10)
- DB 465MB / 무료 한도 500MB (12/10 점검, health_check 경고). 12/1 372MB → 9일간 +93MB, 대부분 책 추가(12/2~3 하루 1.2천 권, 지금은 하루 100권 안팎)로 book_usage 244MB가 커짐.
  book_usage 열별: 마니아 추천 60MB·다독자 추천 58MB·함께 빌린 책 57MB. 책 59,436권, 이용분석 6만 행.
- Vercel 방문 기록이 12/6 22시(KST)부터 로봇 포함 전부 0. 사이트는 정상(200), 12/7 배포보다 먼저 끊김. 원인 미확인(12/3 로봇 7.1만 뷰 뒤라 월 이벤트 한도 의심, 대시보드 Usage 확인 필요).
- 정보나루: 하루 상한 28,500(중계 서버). 대량 보충은 하루 1회·짧게만.
- 방문: 사람 하루 10명 안팎(휴대폰 63%), 유입은 네이버 검색 > 구글. 구글 로봇이 하루 수천~1만 페이지 렌더링.
- Search Console(12/4): 색인 1.13만 / 미색인 2.07만. 12/7에 대체 페이지·Soft 404 원인 고침(`api/page.js` canonical, 없는 책 404+noindex).

## 최근 바뀐 것 (12/1~12/7)
- 12/1 DB 반나절 멈춤 → 재시작. 무거운 계산 하루 1번, 캐시 새로 고침 10:17·21:17 KST, `coloan_missing`은 mv_neighbor_freq에서 10번 이상 나오는 책만.
- 로봇 차단 목록에 GoogleOther 등 추가(App.jsx `IS_BOT`, Edge Function `BOT`).
- 키워드 페이지 3초→3ms: `cache.keyword_books`(요즘 책만) + 드문 키워드 `keyword_books_all` RPC(GIN 색인).
- 홈 자료를 기기에 저장(`chaekkok.snap.*`, 14일) → DB가 멈춰도 홈이 뜸. 오류 문구 `LoadError`.
- 책 상세 '지금 확인'(`LiveCheck`): 수원시 도서관은 모바일 검색 결과로 바로, 나머지는 책 이름 복사 후 홈페이지. 누른 횟수 `live_check_clicks`.
- 블로그 초안 제목: `M월 D일 오늘의 책 추천 책1 책2 …` (쉼표·괄호 없이, 60자 넘으면 '외 N권').

## 승환님 결정 대기
1. 오라클 중계 VM 회수 대응(7일간 CPU·네트워크 20% 미만이면 회수 가능): 그대로 / 유료 계정 전환 / 일부러 부하 — 미정.
3. 날마다 쌓이는 표(trend_scores·book_state·region_popular·demo_popular, 하루 약 1MB) 보관 기간.

## 12/10 한 일
- DB 465MB → 319MB: 백업 표 2개 삭제, book_usage 244MB → 103MB.
  추천 목록(co_loan·mania_rec·reader_rec)은 books에 있는 책이면 `{isbn13}`만 저장(트리거 `book_usage_slim`, `supabase/sql/slim_usage.sql`).
  이름·저자는 읽을 때 books에서 붙임: `book_recs` RPC, `api/page.js`, `blog_draft.py`. 백업은 Actions 산출물 `book_usage-backup`(실행 48532931995, 30일).
- 로봇은 Vercel 방문 분석 이벤트를 안 보냄(`src/main.jsx` beforeSend). 12/6 밤부터 기록 0 = 한도 소진 추정(승환님도 그렇게 봄, 대시보드 미확인).
- 오라클 VM 회수 막기 스크립트 `scripts/oracle_keepalive.sh` — 승환님이 VM에서 `install` 해야 적용됨(이 세션엔 SSH 없음).
- 참고: books에 isbn13 '0000000000000' 행이 하나 있음(정리 후보).

## 12/11 한 일
- gh CLI 설치·로그인(si414835, repo·workflow 권한). Actions 수동 실행·로그 보기 가능.
- 비슷한 사이트 조사(책몇등·도서위키·일록·랭킹북스·bookmarking + Hardcover·교보·밀리) → 개선안 6개 중 1번 완료:
  연령·지역별 순위 페이지 `/rank`, `/rank/20대`…`/rank/60대`, `/rank/서울`…(강원·전북 제외 15곳). 서버 렌더 `api/page.js rankPage`, 화면 `App.jsx RankPage`, sitemap 22개 추가.
- 2번 완료: 계산 방법·자주 묻는 질문 `/about`. 글은 `src/about.js` 한 곳(화면 AboutPage·로봇용 aboutPage가 같이 씀).
  **가중치를 다시 맞추면(refit_weights.py → score_config) about.js의 SCORE_PARTS·SCORE_NOTE도 고칠 것.** 마이 화면의 옛 설명(사서 추천·검색 5점)은 지금 값(0점)으로 고침.
- 3번 완료: 첫 화면 자료(feed·states·home·keywords)를 `api/snap.js`(Vercel 캐시 30분 + stale-while-revalidate)로.
  트렌드 화면은 Supabase 직접 호출 0건 확인(12/11). 캐시 실패 시 화면이 예전처럼 Supabase에서 바로 받음.
  로봇이 책·키워드·도서관·about을 그릴 때는 트렌드 목록 전체를 안 받음. 홈의 지역 지도·취향 패널(v_region_books·v_region_map·taste_top)은 아직 직접 호출.
  수집 직후 화면 반영이 최대 30분 늦을 수 있음(정상).
- 4번 완료: 책 상세 '우리 동네 몇 등' 카드(`RegionRank`, v_region_books를 책 하나로, 로봇 제외). 내 지역(chaekkok.region)이 맨 앞.
- 5번 완료: 주간 순위 보관 `rank_weekly`(`supabase/sql/rank_weekly.sql`). 연령 6·지역 15의 100위를 월~일 주마다 ISBN 배열로.
  pg_cron `save_rank_weekly` 매일 11:30 KST(이번 주·지난주 다시 저장). 11/2 주부터 채움(6주 127행, 232KB). 순위 페이지에 '최신 / 지난 주' 버튼(?w=월요일).
  rank_weekly에 전북(35) 11/30 주 1건이 섞여 있음(정보나루가 12/2에 1건 줌, 화면엔 안 나옴).
  개선안 5개 모두 끝. 결정 대기 3번(보관 기간)은 이제 demo_popular·region_popular를 줄여도 주간 순위는 남음.

## 12/22 한 일
- UI 수정 시안(Design 캔버스 'UI 수정 시안')과 직접 써 보며 불편한 점 조사(ego-browser, 휴대폰 크기).
- 검색 고침(7e29e69). DB 함수 `search_books`(`supabase/sql/search_books.sql`), 화면 `useBookSearch`·`Search`.
  | 전 | 후 |
  |---|---|
  | 뒤로 가면 검색어 사라짐 | 주소 `/search?q=`에 남음 |
  | '한강' 치면 소년이 온다 12번째 | 제목·저자 똑같은 책 먼저, 대출 많은 순 → 1위 |
  | '해리포터' 같은 줄 20개 | 판본 묶어 1줄('판본 2개'), 부제로 구분 |
  | 빈 화면 | 띄어쓰기 힌트·최근 검색 8개·키워드 칩 |
  - 띄어쓰기 없이도 찾음('소년이온다'). 함수가 실패하면 화면이 예전 검색으로 대신함.
  - 속도: 3글자 이상은 pg_trgm 색인(띄어쓰기 뺀 제목 19MB·저자 6.5MB), 1~2글자는 그냥 훑기. **한글에 lower()를 쓰면 6만 줄에 2.3초** → 한글은 lower 없이(0.05초).
  - 함수를 바꾼 직후 첫 호출이 3초 제한(anon)에 걸려 500이 한 번 났음 → 그 뒤 정상. 따뜻할 때 0.01~0.07초.
  - DB 379MB(12/22).
- 책 상세 정리(11756ef): 도서관·서점 칸이 보이면 아래 고정 버튼 숨김, 그래프 넘김 머리글 한 줄로, '책 소개' 제목 한 번만, 분야 없으면 빵가루에서 뺌.
- 중계 서버 '시간 초과' 원인: 중계 서버가 아니라 **정보나루 연령·성별·지역 순위 집계가 평소에도 15~25초** 걸려 30초 제한에 걸린 것
  (같은 시각 이용분석 호출은 정상). 12/16·12/21에 몰려 남(12/21 지역 5곳·연령 10그룹만).
  → `extra_collect.py`: 그 두 단계만 제한 60초 + 시간 초과 때 한 번 더. 같은 날 다시 돌면 **빠진 그룹·지역만** 받음(rank=1 줄로 확인).
  → `catchup.yml`(13:02·20:02)에 `demographics regions` 추가: 아침에 다 받았으면 조회 2번만 하고 끝(정보나루 호출 0).

## 할 일 후보
- **12/23 점검 때 확인**: 12/22 20:02 보충 수집이 빠졌던 연령·성별 'all/1'을 채웠는지 (`collect_runs` 12/22 part='demo all/1' 두 번째 줄 ok, demo_popular 12/22 그룹 20개).
- UX 조사에서 나온 것: 책 상세 빌리기·사기 버튼 두 번, '책 소개' 제목 두 번, 급상승 숫자에 단위 없음, 모바일에 '마우스를 올리면' 문구.
- 블로그 초안 보완 (승환님이 내용 알려 주기로 함).
- 12/14쯤 Search Console 색인 화면 다시 비교(승환님이 캡처 보내 줌).
- 제안했지만 아직 안 한 것: '오늘의 책 추천' 날짜별 모음 페이지, 책 상세 검색 제목 다듬기, 책 대결·푸시(거의 안 쓰임) 숨기기.
