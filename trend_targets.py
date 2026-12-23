"""
책콕: 유튜브·구글 트렌드 수집이 함께 쓰는 '오늘 볼 책' 고르기 (2026-12-23)

예전에는 trend_scores를 최신 날짜순으로 한 번에 읽었다. PostgREST는 한 번에 1000행까지만 주는데
오늘의 인기대출만 2000행쯤이라, 날짜가 하루 이른 급상승(rising)이 한 권도 안 들어왔다.
→ 종류마다 가장 최근 날짜를 찾고, 그 날짜의 상위만 따로 읽는다.
"""

_COLS = "isbn13, trend_type, snapshot_date, rank_diff, loan_count, books(isbn13, title, author, addition_symbol)"


def latest_top(supabase, trend_type, order_col, limit=1000):
    """그 종류의 가장 최근 날짜에서 order_col이 큰 순서로. 값이 없는 줄은 뺀다."""
    last = (supabase.table("trend_scores").select("snapshot_date").eq("trend_type", trend_type)
            .order("snapshot_date", desc=True).limit(1).execute().data or [])
    if not last:
        return []
    return (supabase.table("trend_scores").select(_COLS).eq("trend_type", trend_type)
            .eq("snapshot_date", last[0]["snapshot_date"]).not_.is_(order_col, "null")
            .order(order_col, desc=True).limit(limit).execute().data or [])


def rising_then_popular(supabase):
    """급상승(많이 오른 순) 다음 인기대출(대출 많은 순)."""
    rows = latest_top(supabase, "rising", "rank_diff") + latest_top(supabase, "popular", "loan_count")
    return [r for r in rows if r["books"]]
