-- 2026-12-10 DB 465MB(무료 한도 500MB, 넘으면 읽기 전용) → book_usage 추천 목록 줄이기
-- 함께 빌린 책·마니아·다독자 추천 목록(각 10권)에 책 이름·저자·출판사를 통째로 들고 있었다(합계 약 175MB).
-- 목록 속 책의 87%는 이미 books에 있으므로, 그런 책은 isbn13만 남기고 이름·저자는 읽을 때 books에서 붙인다.
-- books에 없는 책만 이름·저자를 남긴다(출판사는 어디서도 안 써서 뺀다).
-- 쓰는 곳(extra_collect.py, Edge Function library-info)은 그대로 두어도 아래 트리거가 저장 직전에 줄인다.

create or replace function public.slim_rec_list(p jsonb) returns jsonb
language sql stable set search_path = public as $$
  select case
    when p is null or jsonb_typeof(p) <> 'array' then p
    else coalesce((
      select jsonb_agg(
               case when e.x ? 'isbn13' and exists (select 1 from books b where b.isbn13 = e.x->>'isbn13')
                    then jsonb_build_object('isbn13', e.x->>'isbn13')
                    else e.x - 'publisher' end
               order by e.ord)
      from jsonb_array_elements(p) with ordinality as e(x, ord)), '[]'::jsonb)
  end;
$$;

create or replace function public.book_usage_slim() returns trigger
language plpgsql set search_path = public as $$
begin
  new.co_loan := slim_rec_list(new.co_loan);
  new.mania_rec := slim_rec_list(new.mania_rec);
  new.reader_rec := slim_rec_list(new.reader_rec);
  return new;
end;
$$;

drop trigger if exists book_usage_slim on public.book_usage;
create trigger book_usage_slim before insert or update on public.book_usage
  for each row execute function public.book_usage_slim();

-- 작은 값도 행 안에서 압축되게(따로 떼어 두지 않고 압축만): 목록이 숫자(ISBN) 위주라 잘 줄어든다
alter table public.book_usage alter column co_loan set storage main;
alter table public.book_usage alter column mania_rec set storage main;
alter table public.book_usage alter column reader_rec set storage main;
alter table public.book_usage set (toast_tuple_target = 512);

-- 읽는 곳: 이름·저자가 빠진 책은 books에서 붙인다 (목록에 남은 값이 있으면 그것을 쓴다)
create or replace function public.book_recs(p_isbn text) returns jsonb
language sql stable security definer set search_path = public as $$
with u as (select * from book_usage where isbn13 = p_isbn),
-- 전체 권수는 어림값(통계)으로. 매번 세면 2~3초 걸려 시간 초과가 났다 (2026-12-23)
total as (select greatest(reltuples, 1)::numeric as t from pg_catalog.pg_class where oid = 'public.book_usage'::regclass),
lists as (
  select 'co' as kind, e.x, e.ord from u, jsonb_array_elements(coalesce(u.co_loan, '[]')) with ordinality as e(x, ord)
  union all
  select 'mania', e.x, e.ord from u, jsonb_array_elements(coalesce(u.mania_rec, '[]')) with ordinality as e(x, ord)
  union all
  select 'reader', e.x, e.ord from u, jsonb_array_elements(coalesce(u.reader_rec, '[]')) with ordinality as e(x, ord)
),
scored as (
  select l.kind,
         jsonb_strip_nulls(jsonb_build_object('title', b.title, 'author', b.author)) || l.x
           || jsonb_build_object('cover_url', b.cover_url, 'common', coalesce(f.n, 0), 'ord', l.ord) as item,
         (11 - least(l.ord, 10)) * greatest(ln((select t from total) / (1 + coalesce(f.n, 0))), 0.1) as score
  from lists l
  left join mv_neighbor_freq f on f.isbn13 = l.x->>'isbn13'
  left join books b on b.isbn13 = l.x->>'isbn13'
  where coalesce(l.x->>'isbn13', '') <> p_isbn
)
select coalesce(jsonb_object_agg(kind, items), '{}'::jsonb)
from (select kind, jsonb_agg(item order by score desc) as items from scored group by kind) z;
$$;

-- 한 번만: 이미 쌓인 6만 행 줄이기는 Actions '이용분석 표 줄이기'(slim_usage.yml)로
-- (백업 내려받기 → 비우기 → 다시 넣기. 제자리 UPDATE나 VACUUM FULL은 잠깐 500MB를 넘을 수 있어 쓰지 않음)
