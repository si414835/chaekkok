-- 2026-12-04: '지금 확인'(App.jsx LiveCheck)을 어느 도서관에서 눌렀는지 날짜별로 센다 (개인정보 없음: 도서관 코드·날짜·횟수만)
-- 많이 눌린 지역부터 그 지역 도서관 사이트의 검색 결과 주소 형식을 받아 searchUrlOf에 더한다.
-- 보기: select l.name, sum(c.n) from live_check_clicks c left join libraries l on l.lib_code = c.lib_code group by 1 order by 2 desc;
create table if not exists public.live_check_clicks (
  day date not null default ((now() at time zone 'Asia/Seoul')::date),
  lib_code text not null,
  n int not null default 0,
  primary key (day, lib_code)
);
alter table public.live_check_clicks enable row level security;
revoke all on public.live_check_clicks from anon, authenticated;

create or replace function public.log_live_check(p_lib text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_lib !~ '^\d{3,10}$' then return; end if;
  insert into live_check_clicks (day, lib_code, n) values ((now() at time zone 'Asia/Seoul')::date, p_lib, 1)
  on conflict (day, lib_code) do update set n = live_check_clicks.n + 1
  where live_check_clicks.n < 10000;
end $$;
revoke all on function public.log_live_check(text) from public;
grant execute on function public.log_live_check(text) to anon, authenticated, service_role;
