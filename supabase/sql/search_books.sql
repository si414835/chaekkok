-- 책콕: 책 검색 (2026-12-21)
-- 예전엔 화면이 books를 title/author ilike로 40권만 받아 순서 없이 보여 줌 → '한강'을 치면 작가 한강 책이 12번째,
-- '해리포터'는 부제가 잘려 같은 줄이 20개. 이 함수가 한 번에:
--   1) 순서: 제목이나 저자 이름이 똑같음 > 제목이 검색어로 시작 > 제목에 들어감 > 저자에 들어감, 같은 칸 안에서는 대출 많은 순
--   2) 판본 묶기: 띄어쓰기·괄호·기호를 뺀 제목 + 권 + 저자 첫 이름이 같으면 한 줄, 대출 가장 많은 판본을 대표로 (editions = 판본 수)
--   (띄어쓰기 없이 쳐도 찾음: '소년이온다')
--   3) 부제(subtitle)도 돌려줘서 '해리포터 : 마법사의 돌'처럼 구분
-- 대출 수(loans) = book_usage.loan_history(정보나루 월별 대출, 최근 12달)의 합. 없으면 0.
-- 화면: App.jsx useBookSearch. 정보나루 검색 결과(책콕에 없는 책)는 화면에서 뒤에 붙인다.

create or replace function public.search_books(p_q text, p_limit int default 40)
 returns table (isbn13 text, title text, author text, class_name text, cover_url text, addition_symbol text,
                vol text, pub_year text, loans int, editions int, tier int)
 language plpgsql
 stable
 set search_path to 'public', 'extensions'
as $function$
#variable_conflict use_column
declare
  t text := trim(regexp_replace(coalesce(p_q, ''), '[%_\\(),*]', ' ', 'g'));
  tn text := lower(regexp_replace(t, '\s+', '', 'g'));
  tre text := regexp_replace(t, '([.^$|?+\[\]{}])', '\\\1', 'g');
  ids text[];
begin
  if tn = '' then return; end if;
  -- 후보 600권: 3글자 이상은 글자 조각 색인(pg_trgm)으로, 1~2글자는 색인이 소용없어 그냥 훑는다
  -- (2글자에 색인을 쓰면 모든 줄을 다시 확인해 11초 걸림, 2026-12-22 측정)
  if length(tn) >= 3 then
    select array_agg(b.isbn13) into ids from (
      select b.isbn13 from books b
      where replace(b.title, ' ', '') ilike '%' || tn || '%' or b.author ilike '%' || t || '%'
      limit 600) b;
  elsif tn !~ '[a-z]' then
    -- 한글·숫자만: lower()를 빼야 빠름 (60,000줄에 lower()가 2.3초, 빼면 0.06초. 2026-12-22 측정)
    select array_agg(b.isbn13) into ids from (
      select b.isbn13 from books b
      where strpos(replace(b.title, ' ', ''), tn) > 0 or strpos(coalesce(b.author, ''), t) > 0
      limit 600) b;
  else
    select array_agg(b.isbn13) into ids from (
      select b.isbn13 from books b
      where strpos(lower(replace(b.title, ' ', '')), tn) > 0 or strpos(lower(coalesce(b.author, '')), lower(t)) > 0
      limit 600) b;
  end if;
  if ids is null then return; end if;
  return query
  with cand as (
    select b.*,
      lower(regexp_replace(regexp_replace(split_part(split_part(b.title, ' :', 1), ':', 1), '\([^)]*\)', '', 'g'), '[^0-9A-Za-z가-힣]', '', 'g')) as tkey,
      lower(regexp_replace(regexp_replace(split_part(split_part(coalesce(b.author, ''), ';', 1), ',', 1), '^\s*(지은이|글|저자|원작|지음)\s*:\s*', ''), '\s*(지음|지은이|글|저|원작|그림|옮김|엮음|외).*$|[^0-9A-Za-z가-힣]', '', 'g')) as akey,
      lower(regexp_replace(split_part(b.title, ':', 2), '[^0-9A-Za-z가-힣]', '', 'g')) as skey
    from books b where b.isbn13 = any(ids)
  ), scored as (
    select c.*,
      coalesce((select sum((e->>'loanCnt')::int) from jsonb_array_elements(u.loan_history) e), 0)::int as loans,
      case
        when c.tkey = tn or c.author ~ ('(^|[;,:]\s*)' || tre || '($|[\s;,(])') then 0
        when c.tkey like tn || '%' then 2
        when c.tkey like '%' || tn || '%' then 3
        else 4
      end as tier
    from cand c
    left join book_usage u on u.isbn13 = c.isbn13 and jsonb_typeof(u.loan_history) = 'array'
  ), grouped as (
    select s.*,
      count(*) over w as eds,
      row_number() over (w order by s.loans desc, s.pub_year desc nulls last, s.isbn13) as rn
    from scored s
    window w as (partition by s.tkey, coalesce(s.vol, ''), s.akey, s.skey)
  )
  select g.isbn13, g.title, g.author, g.class_name, g.cover_url, g.addition_symbol, g.vol, g.pub_year,
         g.loans, g.eds::int, g.tier
  from grouped g
  where g.rn = 1
  order by g.tier, g.loans desc, g.pub_year desc nulls last
  limit least(greatest(p_limit, 1), 80);
end
$function$;

grant execute on function public.search_books(text, int) to anon, authenticated;

-- 빠르게 찾는 색인 (2026-12-21, pg_trgm: 띄어쓰기 뺀 제목 19MB + 저자 6.5MB). 0.56초 → 0.04초
create extension if not exists pg_trgm with schema extensions;
create index if not exists idx_books_title_nosp_trgm on public.books using gin ((replace(title, ' ', '')) extensions.gin_trgm_ops);
create index if not exists idx_books_author_trgm on public.books using gin (author extensions.gin_trgm_ops);
