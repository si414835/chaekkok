-- 2026-11-30: 이용분석이 4만5천 권으로 늘며 수집 스크립트(service_role)의 조회가 8초(authenticator 기본)를 넘어 끊김.
-- service_role만 2분으로 늘린다 (anon 3s·authenticated 8s는 그대로).
alter role service_role set statement_timeout = '120s';

-- 함께 빌린 책·마니아·다독자 추천 중 책콕에 없는 책을 DB 안에서 골라 준다 (예전엔 book_usage 전체 JSON을 받아 와서 느렸음)
create or replace function public.coloan_missing(n int default 8000)
returns table(isbn13 text)
language sql stable
set search_path = public
as $$
  select x.isbn from (
    select distinct on (e->>'isbn13') e->>'isbn13' as isbn, u.updated_at
    from book_usage u,
         jsonb_array_elements(coalesce(u.co_loan, '[]'::jsonb) || coalesce(u.mania_rec, '[]'::jsonb) || coalesce(u.reader_rec, '[]'::jsonb)) e
    where length(e->>'isbn13') = 13
    order by e->>'isbn13', u.updated_at desc
  ) x
  where not exists (select 1 from books b where b.isbn13 = x.isbn)
  order by x.updated_at desc
  limit n
$$;
revoke all on function public.coloan_missing(int) from public, anon, authenticated;
grant execute on function public.coloan_missing(int) to service_role;

notify pgrst, 'reload config';
