# 책콕 작업 메모 (Claude용, 짧게 유지)

답변은 한국어, main에 바로 커밋. 키(authKey, cert_key, VAPID 개인키, 비밀번호 등)는 절대 출력·커밋하지 않는다.
자세한 설계·역사·'정상인데 이상해 보이는 것'은 `docs/NOTES.md` — 필요할 때 해당 부분만 grep해서 읽는다(통째로 읽지 않기).
이 채팅에서 넘어왔으면 `docs/HANDOVER.md`(현재 상태·결정 대기·할 일)를 먼저 읽는다.

## 위치
- 사이트 https://chaekkok.vercel.app (React+Vite `src/App.jsx`, 서버 렌더 `api/page.js`, 사이트맵 `api/sitemap.js`)
- Vercel project `prj_41K6zw66W2KTFveQoAHxIAaoxn9M`, team `team_NAqeSLXJYaGk5V8xxRUrWH8E`
- Supabase `dksazvdyezxokcbjuqvp` (무료 Nano: CPU 공유, 메모리 0.5GB, DB 500MB 한도 / SQL 원본 `supabase/sql/`)
- GitHub `si414835/chaekkok`(공개 저장소라 Actions 무료). 수동 실행은 REST로:
  `gh api -X POST repos/si414835/chaekkok/actions/workflows/<file>.yml/dispatches -f ref=main`
- 정보나루 중계 서버: 오라클 무료 VM 168.107.1.200 tinyproxy :8888 (정보나루에 IP 등록됨). 비밀값 `D4L_PROXY`.

## 하루 흐름
- 04:12·07:02 KST pg_cron `kick_collect()` → collect.yml (10:30 전에 끝나야 함, 승환님이 점심에 블로그 올림). GitHub 예약 2개는 예비.
- 13:02·20:02 KST pg_cron → catchup.yml (보충 수집).
- 화면용 캐시 `refresh_cached_views()`: 수집 끝에 1번 + pg_cron 하루 2번.
- 정보나루 하루 상한 28,500(중계 서버), 화면 몫 3,000.

## 점검 (토큰 아끼는 순서)
1. `select public.health_check();` 한 번. warnings가 비면 끝. (0시~04:30에는 '수집 기록 없음' 등 3개가 정상)
2. 경고가 있을 때만 `collect_runs`(run_date, source, part, status, error) → 그래도 모르면 Actions 로그를 grep으로 좁혀 본다.
3. 로그 전체·큰 표 전체를 읽지 않는다. 긴 대기는 백그라운드 + 완료 알림으로.

## 무료 서버 지키기 (2026-12-01 DB 멈춤 뒤 정함)
- 11/30 대량 보충(하루 2.8만 호출) + 구글 로봇 책 상세 대량 렌더링이 겹쳐 DB가 반나절 멈춤 → 프로젝트 재시작으로 복구.
- 대량 보충(bulk.yml)은 하루 1회·짧게. 같은 날 다른 무거운 작업과 겹치지 않게.
- 무거운 계산은 하루 1번만: `refresh_neighbor_freq`(새벽 수집에서만), 캐시 새로 고침(하루 3번).
- 검색 로봇(App.jsx `IS_BOT`)에게는 정보나루도, 책 상세 부가 자료(순위 기록·영상·함께 빌린 책)도 부르지 않는다.
- 첫 화면 자료는 `api/snap.js`(Vercel 캐시 30분)로 받는다. 화면 쿼리를 바꾸면 snap.js 쿼리도 같이 바꾼다.
- 책 수 늘리기: '함께 빌린 책' 등록은 여러 목록에 자주 나오는 책만(`coloan_missing`의 최소 등장 수).
- DB 용량은 `health_check`나 `pg_database_size`로 가끔 확인. 400MB를 넘으면 정리부터.
- 수집이 도는 동안(04~10시, 13시·20시 보충) 마이그레이션·`notify pgrst` 하지 않기: PostgREST가 스키마를 다시 읽는 사이
  수집이 PGRST002로 끊김(12/1 인기대출 3분야에서 멈춤). 끊기면 Actions '종합 점수만 다시 계산'(composite.yml, with_loans=true)로 인기대출만 다시.

## 오라클 VM 주의
- Always Free VM은 7일 동안 CPU(95%)·네트워크 사용률이 20% 미만이면 회수될 수 있다(오라클 문서 'Reclamation of Idle Compute Instances').
  조건이 모두 참일 때만 유휴(12/10 원문 확인) → `scripts/oracle_keepalive.sh install`(VM에서, 매시 12분 CPU)로 막음.
  회수되면 IP가 바뀌어 정보나루에 다시 등록해야 함. 점검: Actions '중계 서버 점검 (수동)'(proxytest.yml).
