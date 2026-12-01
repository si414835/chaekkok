-- 2026-11-30: 이용분석이 4만5천 권으로 늘며 수집 스크립트(service_role)의 조회가 8초(authenticator 기본)를 넘어 끊김.
-- service_role만 2분으로 늘린다 (anon 3s·authenticated 8s는 그대로).
alter role service_role set statement_timeout = '120s';

-- 함께 빌린 책·마니아·다독자 추천 중 책콕에 없는 책을 골라 준다.
-- 2026-12-01: 무료 DB가 반나절 멈춘 뒤 바꿈.
--  · book_usage JSON 전체를 매번 다시 세던 것(30초, 디스크 115MB 읽기) → 새벽 수집이 하루 한 번 새로 고치는 mv_neighbor_freq를 읽음(0.6초)
--  · 여러 책 목록에 min_cnt(기본 10)번 이상 나오는 책만 등록. 한 두 번 나오는 긴 꼬리 책(5만여 권)까지 넣으면 DB 500MB 한도를 넘김.
--    12-01 기준 남은 책: 10번 이상 2,233권 · 5번 이상 15,313권 · 3번 이상 33,771권.
-- PostgREST는 한 번에 1000행까지라 수집 한 번에 1000권씩 받는다.
create or replace function public.coloan_missing(n int default 8000, min_cnt int default 10)
returns table(isbn13 text)
language sql stable
set search_path = public
as $$
  select f.isbn13 from mv_neighbor_freq f
  where f.n >= coloan_missing.min_cnt and length(f.isbn13) = 13
    and not exists (select 1 from books b where b.isbn13 = f.isbn13)
  order by f.n desc, f.isbn13
  limit coloan_missing.n
$$;
drop function if exists public.coloan_missing(int);
revoke all on function public.coloan_missing(int, int) from public, anon, authenticated;
grant execute on function public.coloan_missing(int, int) to service_role;

notify pgrst, 'reload schema';

-- 화면용 캐시 새로 고침: 매시간 → 하루 2번(10:17·21:17 KST). 수집 워크플로 끝에서도 한 번 한다.
-- select cron.alter_job((select jobid from cron.job where jobname='refresh-cached-views'), schedule := '17 1,12 * * *');
