-- 책콕: 주간 순위 보관 (2026-12-11)
-- 연령별(성별 전체 6개)·지역별(시도) 인기대출 100위를 주마다(월~일) 그 주 마지막 자료 날짜로 남긴다.
-- 날마다 쌓이는 demo_popular·region_popular를 나중에 줄여도 주간 순위는 계속 볼 수 있게 (ISBN 배열이라 1년에 약 3MB).
-- 화면: /rank/20대·/rank/서울 의 '지난 주' 보기 (App.jsx RankPage)
-- 매일 11:30 KST에 이번 주·지난주를 다시 저장한다 (수집 04~10:30, 캐시 10:17, 보충 13:02와 겹치지 않게).

create table if not exists public.rank_weekly (
  week_start date not null,          -- 그 주 월요일
  kind text not null check (kind in ('age', 'region')),
  key text not null,                 -- age: '10'~'60' / region: '11' 등 정보나루 지역 코드
  snapshot_date date not null,       -- 실제로 쓴 날짜 (그 주 안에서 가장 늦은 자료)
  isbn13s text[] not null,           -- 1위부터 순서대로
  ranks int[] not null,              -- isbn13s와 같은 순서의 순위
  loans int[],                       -- 연령별만: 대출 횟수
  primary key (week_start, kind, key)
);
alter table public.rank_weekly enable row level security;
drop policy if exists rank_weekly_read on public.rank_weekly;
create policy rank_weekly_read on public.rank_weekly for select using (true);
grant select on public.rank_weekly to anon, authenticated;

create or replace function public.save_rank_weekly(p_week_start date)
 returns integer
 language plpgsql
 set search_path to 'public'
as $function$
declare
  ws date := p_week_start - (extract(isodow from p_week_start)::int - 1); -- 월요일로 맞춤
  we date := ws + 6;
  n int := 0;
  m int;
begin
  -- 연령별 (성별 전체): 연령마다 그 주 마지막 날짜
  insert into rank_weekly (week_start, kind, key, snapshot_date, isbn13s, ranks, loans)
  select ws, 'age', d.age_group, d.snapshot_date,
         array_agg(d.isbn13 order by d.rank), array_agg(d.rank order by d.rank), array_agg(d.loan_count order by d.rank)
  from demo_popular d
  join (select age_group, max(snapshot_date) as sd from demo_popular
        where gender = 'all' and age_group in ('10','20','30','40','50','60') and snapshot_date between ws and we
        group by age_group) l on l.age_group = d.age_group and l.sd = d.snapshot_date
  where d.gender = 'all' and d.rank <= 100
  group by d.age_group, d.snapshot_date
  on conflict (week_start, kind, key) do update
    set snapshot_date = excluded.snapshot_date, isbn13s = excluded.isbn13s, ranks = excluded.ranks, loans = excluded.loans;
  get diagnostics m = row_count; n := n + m;

  -- 지역별: 지역마다 그 주 마지막 날짜
  insert into rank_weekly (week_start, kind, key, snapshot_date, isbn13s, ranks, loans)
  select ws, 'region', r.region, r.snapshot_date,
         array_agg(r.isbn13 order by r.rank), array_agg(r.rank order by r.rank), null
  from region_popular r
  join (select region, max(snapshot_date) as sd from region_popular
        where snapshot_date between ws and we group by region) l on l.region = r.region and l.sd = r.snapshot_date
  where r.rank <= 100
  group by r.region, r.snapshot_date
  on conflict (week_start, kind, key) do update
    set snapshot_date = excluded.snapshot_date, isbn13s = excluded.isbn13s, ranks = excluded.ranks, loans = excluded.loans;
  get diagnostics m = row_count; n := n + m;
  return n;
end
$function$;

-- 매일 11:30 KST (02:30 UTC): 이번 주와 지난주를 다시 저장 (월요일 아침 자료가 늦게 와도 지난주가 맞게)
select cron.unschedule(jobid) from cron.job where jobname = 'save_rank_weekly';
select cron.schedule('save_rank_weekly', '30 2 * * *',
  $$select public.save_rank_weekly((now() at time zone 'Asia/Seoul')::date); select public.save_rank_weekly((now() at time zone 'Asia/Seoul')::date - 7);$$);
