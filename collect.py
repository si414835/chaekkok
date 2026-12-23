"""
책콕 데이터 수집 스크립트 (정보나루 hotTrend + loanItemSrch, v3)

GitHub Actions에서 매일 자동 실행됩니다.
v3: 인기대출도서(loanItemSrch) 수집 추가 -> '꾸준한 인기' 탭 + 카테고리 필터용 데이터 확보
"""

import os
import time
from datetime import datetime, timedelta, timezone
import requests
from supabase import create_client
import api_budget
from api_budget import BudgetExceeded
from isbn_util import fix_isbns

DATA4LIBRARY_KEY = os.environ["DATA4LIBRARY_KEY"]
SUPABASE_URL = os.environ["SUPABASE_URL"]
SUPABASE_KEY = os.environ["SUPABASE_KEY"]

supabase = create_client(SUPABASE_URL, SUPABASE_KEY)
api_budget.init(supabase)

HOT_TREND_URL = "http://data4library.kr/api/hotTrend"
LOAN_ITEM_URL = "http://data4library.kr/api/loanItemSrch"


def kst_today():
    kst = timezone(timedelta(hours=9))
    return datetime.now(kst)


def kst_yesterday_str():
    return (kst_today() - timedelta(days=1)).strftime("%Y-%m-%d")


def kst_today_str():
    return kst_today().strftime("%Y-%m-%d")


# ---------- 공통 유틸 ----------

def get_with_retry(url, params, max_retries=4, timeout=60):
    """타임아웃, 연결 오류, 서버 오류(5xx), API 오류 응답까지 재시도한다.
    기존에는 연결 실패만 재시도해서, 응답이 느리면 그 자리에서 수집이 멈췄다."""
    last_error = None
    for attempt in range(1, max_retries + 1):
        if "data4library" in url:
            api_budget.spend()  # 한도를 넘으면 여기서 BudgetExceeded
        try:
            if "data4library" in url:
                res = api_budget.d4l_get(url, params=params, timeout=timeout)
            else:
                res = requests.get(url, params=params, timeout=timeout)
            res.raise_for_status()
            data = res.json()
            api_error = (data.get("response") or {}).get("error")
            if api_error:
                if api_budget.is_limit_error(api_error):
                    raise BudgetExceeded(f"정보나루 하루 한도: {api_error}")
                raise RuntimeError(f"API 오류 응답: {api_error}")
            return fix_isbns(data)  # 'ISBN1 ISBN2' → 13자리 하나
        except (requests.exceptions.RequestException, ValueError, RuntimeError) as e:
            last_error = e
            wait = [5, 15, 30, 60][attempt - 1]
            print(f"  [재시도 {attempt}/{max_retries}] {type(e).__name__}, {wait}초 후 재시도: {e}")
            time.sleep(wait)
    raise last_error


def log_run(source, part, status, rows_saved=0, error=None):
    """collect_runs 테이블에 소스·분야별 결과를 남긴다. 기록 실패는 수집을 막지 않는다."""
    try:
        supabase.table("collect_runs").insert({
            "run_date": kst_today_str(),
            "source": source,
            "part": part,
            "status": status,
            "rows_saved": rows_saved,
            "error": (str(error)[:500] if error else None),
        }).execute()
    except Exception as e:
        print(f"  [기록 실패] collect_runs: {e}")


def book_row_from_doc(doc):
    row = {
        "isbn13": doc.get("isbn13"),
        "title": (doc.get("bookname") or "").strip(),
        "author": doc.get("authors"),
        "publisher": doc.get("publisher"),
        "pub_year": doc.get("publication_year"),
        "class_no": doc.get("class_no") or None,
        "class_name": clean_class_nm(doc.get("class_nm")),
        "cover_url": doc.get("bookImageURL"),
        "detail_url": doc.get("bookDtlUrl"),
        "addition_symbol": doc.get("addition_symbol") or None,
    }
    # 권 번호 ("" = 권 구분 없음). 같은 제목의 1권·2권을 가르는 데 쓴다. 응답에 vol이 없으면 기존 값을 건드리지 않는다
    if "vol" in doc:
        row["vol"] = (doc.get("vol") or "").strip()
    return row


def bulk_upsert(table, rows, on_conflict, key_fields):
    """한 번에 저장한다. 같은 키가 한 묶음에 두 번 있으면 Postgres가 거부하므로 중복을 먼저 뺀다."""
    unique = {}
    for r in rows:
        unique[tuple(r[k] for k in key_fields)] = r
    rows = list(unique.values())
    # 키 구성이 다른 행이 섞이면(예: vol이 있는 응답·없는 응답) 빈 칸이 null로 덮이거나 거부되므로 나눠서 저장
    groups = {}
    for r in rows:
        groups.setdefault(tuple(sorted(r)), []).append(r)
    for part in groups.values():
        supabase.table(table).upsert(part, on_conflict=on_conflict).execute()
    return len(rows)


def clean_class_nm(class_nm):
    if class_nm and "null" in class_nm:
        return None
    return class_nm or None


# ---------- 1. 대출 급상승 도서 (hotTrend) ----------

def fetch_hot_trend():
    params = {
        "authKey": DATA4LIBRARY_KEY,
        "format": "json",
        "searchDt": kst_yesterday_str(),
    }
    return get_with_retry(HOT_TREND_URL, params)


def collect_hot_trend():
    data = fetch_hot_trend()
    results = data.get("response", {}).get("results", [])

    book_rows, trend_rows = [], []
    for result in results:
        date_block = result.get("result", {})
        snapshot_date = date_block.get("date")
        for item in date_block.get("docs", []):
            doc = item.get("doc", {})
            if not doc.get("isbn13"):
                continue
            book_rows.append(book_row_from_doc(doc))
            trend_rows.append({
                "isbn13": doc["isbn13"],
                "snapshot_date": snapshot_date,
                "rank_diff": doc.get("difference"),
                "base_week_rank": doc.get("baseWeekRank"),
                "past_week_rank": doc.get("pastWeekRank"),
                "trend_type": "rising",
            })
    bulk_upsert("books", book_rows, "isbn13", ["isbn13"])
    count = bulk_upsert("trend_scores", trend_rows, "isbn13,snapshot_date,trend_type",
                        ["isbn13", "snapshot_date", "trend_type"])
    print(f"[hotTrend] {count}건 저장")
    return count


# ---------- 2. 인기대출도서 (loanItemSrch) ----------

# KDC(도서 분류) 10개 대분류 전부 수집 - 탭마다 빈 곳이 없도록.
# 0=총류 1=철학 2=종교 3=사회과학 4=자연과학 5=기술과학 6=예술 7=언어 8=문학 9=역사
# 분야마다 200위까지 받는다 (100권씩 2쪽). 30위까지만 보면 순위가 막 오르기 시작한 책을
# 놓치고, 단계·신뢰도를 매길 근거도 부족했다. (2026-11 점검: pageSize 200까지는 응답,
# 300은 연결이 끊김 -> 100권씩 나눠 받는다)
# 호출 수: 분야 10개 x 2쪽 + 어린이 1 = 하루 21회
KDC_CODES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
PAGE_SIZE = 100
PAGES_PER_KDC = 2


def fetch_loan_items(page_no: int, page_size: int = 30, kdc=None, from_age=20, to_age=99, snapshot=None, days=30):
    # snapshot 날짜 기준 '전날까지 days일' 인기대출. snapshot을 주면 지난 날짜도 다시 만들 수 있다.
    base = datetime.strptime(snapshot, "%Y-%m-%d") if snapshot else kst_today()
    end_dt = (base - timedelta(days=1)).strftime("%Y-%m-%d")
    start_dt = (base - timedelta(days=days)).strftime("%Y-%m-%d")
    params = {
        "authKey": DATA4LIBRARY_KEY,
        "format": "json",
        "startDt": start_dt,
        "endDt": end_dt,
        "pageNo": page_no,
        "pageSize": page_size,
        "from_age": from_age,
        "to_age": to_age,
    }
    if kdc is not None:
        params["kdc"] = kdc
    return get_with_retry(LOAN_ITEM_URL, params)


def _save_loan_docs(docs, snapshot_date):
    book_rows, trend_rows = [], []
    for item in docs:
        doc = item.get("doc", {})
        if not doc.get("isbn13"):
            continue
        book_rows.append(book_row_from_doc(doc))
        trend_rows.append({
            "isbn13": doc["isbn13"],
            "snapshot_date": snapshot_date,
            "loan_count": doc.get("loan_count"),
            "rank": doc.get("ranking"),
            "trend_type": "popular",
        })
    bulk_upsert("books", book_rows, "isbn13", ["isbn13"])
    return bulk_upsert("trend_scores", trend_rows, "isbn13,snapshot_date,trend_type",
                       ["isbn13", "snapshot_date", "trend_type"])


def _collect_one_part(part, snapshot_date):
    """part = KDC 숫자(0~9) 또는 'child'. 저장 건수를 돌려준다."""
    if part == "child":
        data = fetch_loan_items(page_no=1, page_size=PAGE_SIZE, kdc=None, from_age=0, to_age=13, snapshot=snapshot_date)
        docs = data.get("response", {}).get("docs", [])
    else:
        docs = []
        for page in range(1, PAGES_PER_KDC + 1):
            data = fetch_loan_items(page_no=page, page_size=PAGE_SIZE, kdc=part, from_age=14, to_age=99, snapshot=snapshot_date)
            got = data.get("response", {}).get("docs", [])
            if not got:
                if page == 1:
                    break
                # 2쪽째가 비면 1쪽만으로는 저장하지 않는다 (분야 목록 길이가 날마다 달라지면 순위 비교가 틀어짐)
                raise RuntimeError(f"{page}쪽 응답이 0건")
            docs += got
            if len(got) < PAGE_SIZE:
                break
            time.sleep(1)
    if not docs:
        raise RuntimeError("응답에 도서가 0건")
    return _save_loan_docs(docs, snapshot_date)


def collect_loan_items(snapshot_date=None, with_child=True):
    """분야(KDC) 10개 + 어린이 목록을 하나씩 수집한다.
    한 분야가 실패해도 나머지는 계속 받고, 실패한 분야만 마지막에 한 번 더 시도한다.
    (예전에는 한 분야에서 오류가 나면 뒤 분야를 통째로 건너뛰어 '일부 분야만 저장된 날'이 생겼다.)"""
    snapshot_date = snapshot_date or kst_today_str()
    parts = KDC_CODES + (["child"] if with_child else [])
    total, failed = 0, []

    for round_no in (1, 2):
        todo = parts if round_no == 1 else failed
        if round_no == 2:
            if not failed:
                break
            print(f"[loanItemSrch] 실패한 {len(failed)}개 분야 60초 후 재시도: {failed}")
            time.sleep(60)
        failed = []
        for part in todo:
            try:
                count = _collect_one_part(part, snapshot_date)
                total += count
                log_run("popular", str(part), "ok", count)
                print(f"[loanItemSrch] {part}: {count}건 저장")
            except BudgetExceeded:
                raise
            except Exception as e:
                failed.append(part)
                print(f"[loanItemSrch] {part}: 실패 - {e}")
                if round_no == 2:
                    log_run("popular", str(part), "failed", 0, e)
            time.sleep(1)  # 정보나루 서버 부담 줄이기

    print(f"[loanItemSrch] 총 {total}건 저장, 최종 실패 분야: {failed or '없음'}")
    if failed:
        # 워크플로우 화면에 노란 경고로 표시 (다음 단계는 계속 실행)
        print(f"::warning::인기대출 수집 실패 분야 {failed}. 이 날짜는 앱에서 완성본으로 쓰이지 않습니다.")
    return failed


def backfill_shallow_days(max_days=2):
    """예전에는 분야별 30~100위까지만 받았다. 순위 비교(7일 전·3~4일 전)에 쓰는 지난 날짜가
    얕으면 200위 안쪽 책을 비교할 수 없으니, 최근 12일 중 얕은 날을 하루 max_days개씩 다시 받는다.
    (하루 20회 정도 호출. 몇 날 지나면 저절로 다 채워져 더는 호출하지 않는다)"""
    today = kst_today().date()
    # 내일·모레 순위 비교에 쓰일 날(약 7일 전)부터 차례로 채운다
    since = (today - timedelta(days=7)).isoformat()
    rows = (supabase.table("v_popular_complete_dates").select("snapshot_date").gte("snapshot_date", since)
            .lt("snapshot_date", today.isoformat()).order("snapshot_date").execute().data or [])
    done = 0
    for r in rows:
        d = r["snapshot_date"]
        deep = (supabase.table("trend_scores").select("isbn13", count="exact").eq("trend_type", "popular")
                .eq("snapshot_date", d).gt("rank", 150).limit(1).execute())
        if (deep.count or 0) >= 300:
            continue
        print(f"[되채우기] {d}: 200위까지 다시 받기")
        collect_loan_items(snapshot_date=d, with_child=False)
        done += 1
        if done >= max_days:
            break


# ---------- 2-0. 분야별 201~1000위 (화면 표시용, 2026-11-26) ----------
# 책 상세의 '분야 순위'가 200위 밖이면 '인기대출 목록 밖'으로만 나와서, 1000위까지 순위만 따로 받는다 (loan_rank_deep).
# trend_scores와 섞지 않아 피드·단계 판정은 그대로. 중계 서버(하루 30,000건)일 때만: 10개 분야 × 8쪽 = 하루 80회
DEEP_PAGES = range(3, 11)


def collect_loan_deep(snapshot_date=None):
    if not api_budget.proxy_on():
        return 0
    snapshot_date = snapshot_date or kst_today_str()
    done = supabase.table("loan_rank_deep").select("isbn13").eq("snapshot_date", snapshot_date).limit(1).execute().data
    if done:
        print("[201~1000위] 오늘 이미 받아서 건너뜀")
        return 0
    total = 0
    for kdc in KDC_CODES:
        rows = []
        try:
            for page in DEEP_PAGES:
                data = fetch_loan_items(page_no=page, page_size=PAGE_SIZE, kdc=kdc, from_age=14, to_age=99, snapshot=snapshot_date)
                got = data.get("response", {}).get("docs", [])
                rows += [{"snapshot_date": snapshot_date, "kdc": str(kdc), "isbn13": it["doc"]["isbn13"],
                          "rank": it["doc"].get("ranking"), "loan_count": it["doc"].get("loan_count")}
                         for it in got if it.get("doc", {}).get("isbn13") and it["doc"].get("ranking")]
                if len(got) < PAGE_SIZE:
                    break
            total += bulk_upsert("loan_rank_deep", rows, "snapshot_date,kdc,isbn13", ["snapshot_date", "kdc", "isbn13"])
        except BudgetExceeded:
            raise
        except Exception as e:
            print(f"::warning::201~1000위 {kdc} 실패: {e}")
    log_run("popular_deep", None, "ok", total)
    print(f"[201~1000위] {total}건 저장")
    return total


# ---------- 2-1. 최근 7일 인기대출 (새 책을 빨리 찾기) ----------
# 30일 순위는 한 달 동안 꾸준히 빌린 책이 위에 머물러, 새 책이 들어오기까지 몇 주 걸린다.
# 최근 7일 순위를 주요 분야만 따로 받아 새 책을 1~3주 빨리 책콕에 들인다 (loan_week 테이블, trend_scores와 섞지 않음).
# 호출 수: 문학 2쪽 + 사회과학·철학·총류·역사·기술과학 1쪽 = 하루 7회
WEEK_PARTS = [(8, 2), (3, 1), (1, 1), (0, 1), (9, 1), (5, 1)]
# 중계 서버(등록 IP, 하루 30,000건)를 쓰면 10개 분야 모두 200위까지 (하루 20회, 2026-11-26)
if api_budget.proxy_on():
    WEEK_PARTS = [(k, 2) for k in (8, 3, 1, 0, 9, 5, 4, 6, 7, 2)]


def _loan_week_part(kdc, pages, snapshot_date):
    """7일 인기대출 한 분야를 받아 저장. (저장 건수, 책콕에 처음 들어온 책 수)"""
    docs = []
    for page in range(1, pages + 1):
        data = fetch_loan_items(page_no=page, page_size=PAGE_SIZE, kdc=kdc, from_age=14, to_age=99,
                                snapshot=snapshot_date, days=7)
        got = data.get("response", {}).get("docs", [])
        docs += got
        if len(got) < PAGE_SIZE:
            break
        time.sleep(1)
    if not docs:
        raise RuntimeError("응답에 도서가 0건")
    book_rows = [book_row_from_doc(it.get("doc", {})) for it in docs if it.get("doc", {}).get("isbn13")]
    isbns = [b["isbn13"] for b in book_rows]
    have = set()
    for i in range(0, len(isbns), 200):
        have |= {r["isbn13"] for r in supabase.table("books").select("isbn13").in_("isbn13", isbns[i:i + 200]).execute().data or []}
    bulk_upsert("books", book_rows, "isbn13", ["isbn13"])
    rows = [{"isbn13": it["doc"]["isbn13"], "snapshot_date": snapshot_date, "kdc": str(kdc),
             "rank": it["doc"].get("ranking"), "loan_count": it["doc"].get("loan_count")}
            for it in docs if it.get("doc", {}).get("isbn13")]
    return bulk_upsert("loan_week", rows, "snapshot_date,kdc,isbn13", ["snapshot_date", "kdc", "isbn13"]), len(set(isbns) - have)


def collect_loan_week(snapshot_date=None):
    """오늘 아직 없는 분야만 받는다. 새벽에 실패한 분야는 오후 보충 수집(catchup.yml, --week)이 이어 받는다.
    (2026-12-23, 전엔 한 분야라도 있으면 통째로 건너뛰어 12/16에 한 분야가 빈 채로 남았다)"""
    snapshot_date = snapshot_date or kst_today_str()
    todo = [(kdc, pages) for kdc, pages in WEEK_PARTS
            if not supabase.table("loan_week").select("isbn13").eq("snapshot_date", snapshot_date)
            .eq("kdc", str(kdc)).limit(1).execute().data]
    if not todo:
        print("[7일 인기대출] 오늘 이미 받아서 건너뜀")
        return 0
    total, new_books = 0, 0
    for kdc, pages in todo:
        try:
            count, fresh = _loan_week_part(kdc, pages, snapshot_date)
            total += count
            new_books += fresh
            log_run("popular7", str(kdc), "ok", count)
        except BudgetExceeded:
            raise
        except Exception as e:
            log_run("popular7", str(kdc), "failed", 0, e)
            print(f"::warning::7일 인기대출 {kdc} 실패: {e}")
        time.sleep(1)
    print(f"[7일 인기대출] {total}건 저장, 책콕에 처음 들어온 책 {new_books}권")
    return total


def main():
    import sys
    # 예: python collect.py --backfill 2026-10-27 2026-10-28  -> 그 날짜들만 200위까지 다시 받기
    if "--deep" in sys.argv:  # 201~1000위만 (2026-11-26)
        collect_loan_deep()
        return
    if "--week" in sys.argv:  # 7일 인기대출 중 오늘 빠진 분야만 (오후 보충 수집, 2026-12-23)
        try:
            collect_loan_week()
        except BudgetExceeded as e:
            print(f"::warning::7일 인기대출 수집 중단 - {e}")
        return
    if "--backfill" in sys.argv:
        for d in sys.argv[sys.argv.index("--backfill") + 1:]:
            try:
                collect_loan_items(snapshot_date=d, with_child=False)
            except BudgetExceeded as e:
                print(f"::warning::되채우기 중단 - {e}")
                break
        return
    try:
        count = collect_hot_trend()
        log_run("rising", None, "ok", count)
    except Exception as e:
        log_run("rising", None, "failed", 0, e)
        print(f"::warning::hotTrend 수집 실패: {e}")

    try:
        done = (supabase.table("trend_scores").select("isbn13", count="exact").eq("trend_type", "popular")
                .eq("snapshot_date", kst_today_str()).gt("rank", 150).limit(1).execute())
        if (done.count or 0) >= 300:
            print("[loanItemSrch] 오늘 이미 200위까지 받아서 건너뜀")
        else:
            collect_loan_items()
    except BudgetExceeded as e:
        print(f"::warning::인기대출 수집 중단 - {e}")
        return
    try:
        collect_loan_week()
    except BudgetExceeded as e:
        print(f"::warning::7일 인기대출 수집 중단 - {e}")
    try:
        collect_loan_deep()
    except BudgetExceeded as e:
        print(f"::warning::201~1000위 수집 중단 - {e}")
    try:
        backfill_shallow_days()
    except Exception as e:
        print(f"::warning::지난 날짜 되채우기 멈춤: {e}")
    print("\n전체 수집 완료")


if __name__ == "__main__":
    main()
