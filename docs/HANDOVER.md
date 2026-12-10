# 책콕 인수인계 (2026-12-10, claude.ai 채팅 → Claude Code)

새 대화는 이 파일과 `CLAUDE.md`만 읽으면 이어서 일할 수 있게 정리했다. 자세한 이력은 `docs/NOTES.md`(필요한 부분만 grep).

## 승환님과 일하는 방식
- 한국어, 부드럽고 밝은 말투, 아부 금지. 길게 쏟아내지 말고 표·짧은 목록으로.
- 출처가 분명한 자료만. 자료조사 답변은 문장 옆에 근거 원문을 붙인다. 불분명하면 불분명하다고 말한다.
- main에 바로 커밋. 키·비밀번호는 절대 출력·커밋하지 않는다.
- "점검해줘" = `select public.health_check();` 한 번 → 경고 있을 때만 `collect_runs` → 방문은 Vercel `aggregate_pageviews`(미국 = 구글 로봇이니 `country ne 'US'`로 사람만).

## 지금 상태 (12/10)
- DB 약 400MB / 무료 한도 500MB. 책 약 5.6만 권, 이용분석 약 5.3만 권.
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
2. 백업 표 `_backup_book_state_1110`, `_backup_spotted_1110`(약 6MB) 삭제 여부.
3. 날마다 쌓이는 표(trend_scores·book_state·region_popular·demo_popular, 하루 약 1MB) 보관 기간.

## 할 일 후보
- 12/14쯤 Search Console 색인 화면 다시 비교(승환님이 캡처 보내 줌).
- `live_check_clicks`에 시험 행 lib_code '999999'가 있으면 지우기(12/4 확인 못 함).
- 연령·성별 순위(demo)가 매일 1~2그룹 중계 서버 응답 시간 초과(30초) — 재시도 보강 검토.
- 제안했지만 아직 안 한 것: '오늘의 책 추천' 날짜별 모음 페이지, 책 상세 검색 제목 다듬기, 책 대결·푸시(거의 안 쓰임) 숨기기.
