-- '누가 빌렸나' 분야 비교용: 같은 대분류(class_name 첫 칸) 책들의 연령·성별 대출 비율 평균
-- 책마다 비율을 먼저 내고 평균 → 대형 베스트셀러 한 권이 좌우하지 않게. child = 어린이 책(부가기호 7)
-- 정보나루는 그 책이 순위에 든 그룹만 주므로 그룹이 8개 이상인 책만 쓴다.
-- 2026-12-23: 부를 때마다 계산하니 문학에서 시간 초과(500) → 하루 1번(10:47 KST) 미리 계산해 두고 읽기만 한다.
set local statement_timeout = '120s';
create materialized view if not exists cache.field_demo as
with src as (
  select split_part(b.class_name, ' > ', 1) as cat, coalesce(b.addition_symbol, '') like '7%' as child,
         u.isbn13, g->>'age' as age, coalesce(g->>'gender', '') as gender, greatest((g->>'loanCnt')::numeric, 0) as n
  from public.book_usage u
  join public.books b on b.isbn13 = u.isbn13
  cross join lateral jsonb_array_elements(u.loan_grps) g
  where jsonb_typeof(u.loan_grps) = 'array' and jsonb_array_length(u.loan_grps) >= 8
    and coalesce(b.class_name, '') <> '' and coalesce(g->>'age', '') <> ''
), w as (
  select *, sum(n) over (partition by isbn13) as t, count(*) over (partition by isbn13) as k from src
), ok as (select * from w where t >= 30 and k >= 8),
nb as (select cat, child, count(distinct isbn13)::int as books from ok group by 1, 2)
select o.cat, o.child, o.age, o.gender, round(sum(o.n / o.t) / nb.books * 100, 1) as share, nb.books
from ok o join nb on nb.cat = o.cat and nb.child = o.child
group by o.cat, o.child, o.age, o.gender, nb.books;
create unique index if not exists field_demo_key on cache.field_demo (cat, child, age, gender);
revoke all on cache.field_demo from anon, authenticated;

create or replace function public.field_demo(p_cat text, p_child boolean default false)
returns table (age text, gender text, share numeric, books int)
language sql stable security definer set search_path = public as $$
  select f.age, f.gender, f.share, f.books from cache.field_demo f
  where f.cat = p_cat and f.child = coalesce(p_child, false)
  order by f.share desc;
$$;
grant execute on function public.field_demo(text, boolean) to anon, authenticated;

select cron.schedule('refresh-field-demo', '47 1 * * *', 'refresh materialized view concurrently cache.field_demo');
