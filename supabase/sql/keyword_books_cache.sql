-- 2026-12-03: 키워드 페이지(v_keyword_books)가 book_usage 5.6만 권의 키워드 JSON을 매번 펼쳐서 한 번에 약 3초 →
-- anon 시간 제한(3초)에 걸려 하루 1천 번쯤 500 오류(대부분 구글 로봇·api/page.js).
-- '요즘 책'(최근 60일 단계 스냅샷·30일 순위·7일 인기에 든 책, 약 2.7천 권)만 cache.keyword_books에 미리 펼쳐 둔다(약 9MB, 조회 3ms).
-- 캐시에 없는 드문 키워드는 화면이 keyword_books_all(전체 책, GIN 색인, 약 0.3초)로 다시 찾는다.
create or replace view public.v_keyword_books_live with (security_invoker = true) as
 select k.value ->> 'word' as word, u.isbn13, (k.value ->> 'weight')::numeric as weight,
        b.title, b.author, b.class_name, b.cover_url, b.addition_symbol, s.momentum, s.stage
   from book_usage u
   join books b using (isbn13)
   cross join lateral jsonb_array_elements(coalesce(u.keywords, '[]'::jsonb)) k(value)
   left join v_book_state_latest s on s.isbn13 = u.isbn13
  where coalesce(b.addition_symbol, '') not like '7%'
    and k.value ->> 'word' is not null
    and u.isbn13 in (select isbn13 from book_state where snapshot_date > current_date - 60
                     union select isbn13 from trend_scores where snapshot_date > current_date - 30
                     union select isbn13 from loan_week);

create materialized view cache.keyword_books as select * from public.v_keyword_books_live;
create unique index keyword_books_key on cache.keyword_books (word, isbn13);
create index keyword_books_isbn on cache.keyword_books (isbn13);
grant select on cache.keyword_books to anon, authenticated, service_role;

create or replace view public.v_keyword_books with (security_invoker = true) as select * from cache.keyword_books;
grant select on public.v_keyword_books to anon, authenticated, service_role;

-- refresh_cached_views()에 'refresh materialized view concurrently cache.keyword_books;' 추가함 (cache_views.sql 참고)
create or replace function public.refresh_cached_views()
 returns timestamptz language plpgsql security definer set search_path = public as $$
begin
  refresh materialized view concurrently cache.feed;
  refresh materialized view cache.hit_stats;
  refresh materialized view concurrently cache.home_keywords;
  refresh materialized view concurrently cache.keyword_books;
  return now();
end $$;

-- 드문 키워드용 (색인 약 10MB)
create index if not exists book_usage_keywords_gin on public.book_usage using gin (keywords jsonb_path_ops);
create or replace function public.keyword_books_all(p_word text, p_limit int default 80)
returns table(word text, isbn13 text, weight numeric, title text, author text, class_name text, cover_url text, addition_symbol text, momentum numeric, stage text)
language sql stable security invoker set search_path = public as $$
  select p_word, u.isbn13,
         (select (k.value->>'weight')::numeric from jsonb_array_elements(u.keywords) k(value) where k.value->>'word' = p_word limit 1),
         b.title, b.author, b.class_name, b.cover_url, b.addition_symbol, null::numeric, null::text
    from book_usage u join books b using (isbn13)
   where u.keywords @> jsonb_build_array(jsonb_build_object('word', p_word))
     and coalesce(b.addition_symbol, '') not like '7%'
   limit least(greatest(p_limit, 1), 100)
$$;
grant execute on function public.keyword_books_all(text, int) to anon, authenticated, service_role;
