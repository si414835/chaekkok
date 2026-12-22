"""
책콕: 추가 데이터 수집 (정보나루)

1) (사용 안 함) 이달의 키워드 (monthlyKeywords) -> monthly_keywords
2) 연령·성별 인기대출 (loanItemSrch)     -> demo_popular (+ books)
3) 도서별 이용분석 (usageAnalysisList)   -> book_usage
   같이 빌린 책, 키워드, 월별 대출 추이, 연령·성별 대출 그룹

정보나루 서버가 자주 연결을 끊어서, 호출마다 재시도하고
한 부분이 실패해도 나머지는 계속 진행한다.
"""

import html
import os
import re
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

import requests
from supabase import create_client

KEY = os.environ["DATA4LIBRARY_KEY"]
NL_KEY = os.environ.get("NL_API_KEY")  # 국립중앙도서관 키 (출간예정 조회용, 없으면 그 단계만 건너뜀)
SEOJI_URL = "https://www.nl.go.kr/seoji/SearchApi.do"
supabase = create_client(os.environ["SUPABASE_URL"], os.environ["SUPABASE_KEY"])
import api_budget  # noqa: E402
from api_budget import BudgetExceeded  # noqa: E402
from isbn_util import fix_isbns  # noqa: E402
from text_util import strip_tags  # noqa: E402


class NoData(RuntimeError):
    """정보나루에 그 책 자료가 없음. 다시 불러도 같으니 재시도하지 않는다."""


NO_DATA_MARKERS = ("해당하는 도서가 없습니다",)
api_budget.init(supabase)
BASE = "http://data4library.kr/api/"
KST = timezone(timedelta(hours=9))

# 연령대: (이름, from_age, to_age). 'all'은 전체 연령
AGE_GROUPS = [("all", None, None), ("10", 10, 19), ("20", 20, 29), ("30", 30, 39),
              ("40", 40, 49), ("50", 50, 59), ("60", 60, 99)]
# 성별: 정보나루 gender 코드 그대로 저장 ('all'은 전체). 화면에서 남/여로 바꿔 보여준다.
GENDERS = ["all", "0", "1"]
DEMO_PAGE_SIZE = 100 if api_budget.proxy_on() else 50  # 연령·성별 순위 깊이 (11-26: 중계 서버면 100위까지, 호출 수는 같음)
_P = api_budget.proxy_on()
# 아래 수는 워크플로가 환경변수로 바꿀 수 있다 (새벽 수집은 블로그 초안이 늦지 않게 적당히, 오후·저녁 보충 수집은 넉넉히)
USAGE_LIMIT = int(os.environ.get("USAGE_LIMIT", "500" if _P else "160"))  # (11-26: 중계 서버면 800)  하루에 이용분석(키워드·같이 빌린 책·월별 대출)을 새로 받을 책 수 (11-23: 170→160, 7일 인기대출 7회에 양보)
USAGE_REFRESH_DAYS = 30    # 일반 책
USAGE_REFRESH_HOT_DAYS = 7 if _P else 30  # 단계가 붙은 책·7일 인기 책은 1주마다 새로 (월별 대출·함께 빌린 책이 빨리 바뀜, 11-26)
# 이 기간 안에 받은 책은 건너뜀 (월별 데이터. 11-26: 14→30일, 다시 받기에 쓰던 호출을 아직 없는 책에 돌림)
COLOAN_LIMIT = int(os.environ.get("COLOAN_LIMIT", "200" if _P else "30"))  # (11-26: 중계 서버면 200) 같이 빌린 책 중 책콕에 없는 책을 하루에 몇 권 정식으로 등록할지
DETAIL_LIMIT = int(os.environ.get("DETAIL_LIMIT", "300" if _P else "50"))  # (11-26: 중계 서버면 400)  도서 상세로 분류·책 소개를 하루에 몇 권 채울지 (화면에 보이는 책부터)
# 정보나루 호출 예산: 이 스크립트가 하루에 쓰는 최대 호출 수.
# 하루 합계는 api_budget.py가 DB에서 같이 센다 (IP 미등록 키는 하루 500건 넘으면 막힘, 2026-11-03 실제 확인).
CALL_BUDGET = int(os.environ.get("CALL_BUDGET", "6000" if _P else "280"))  # 중계 서버(등록 IP)면 넉넉히
_calls = 0
PAUSE = 0.2 if _P else 0.5  # 호출 사이 쉬는 시간(초)
# 이용분석·상세·함께 빌린 책은 정보나루를 여러 개 동시에 부른다 (중계 서버일 때만, 11-26).
# 정보나루 응답이 1~6초라 한 줄로 부르면 하루 몇천 권을 다 못 받는다. 너무 많이 겹치면 서버에 무리라 3개로.
WORKERS = int(os.environ.get("D4L_WORKERS", "3" if _P else "1"))
_lock = threading.Lock()


def run_parallel(items, fn):
    """items를 WORKERS개씩 동시에 fn으로 처리. fn이 BudgetExceeded를 내면 남은 것은 건너뛴다.
    돌려주는 값: (fn 결과 목록, 멈춘 이유 또는 None)"""
    stop = {"why": None}

    def wrap(it):
        if stop["why"]:
            return None
        try:
            return fn(it)
        except BudgetExceeded as e:
            stop["why"] = str(e)
            return None
        finally:
            time.sleep(PAUSE)

    if WORKERS <= 1:
        return [wrap(it) for it in items], stop["why"]
    with ThreadPoolExecutor(max_workers=WORKERS) as ex:
        return list(ex.map(wrap, items)), stop["why"]
_slow = 0          # 시간 초과·연결 실패가 연달아 난 수 (11-26: 정보나루가 느린 날 82권을 시간 초과로 날림)
SLOW_STOP = 3      # 연달아 이만큼 나면 서버가 느린 날로 보고 이번 실행은 정보나루를 그만 부른다 (남은 몫은 오후 보충 수집이 씀)


class ServerSlow(BudgetExceeded):
    pass


def now_kst():
    return datetime.now(KST)


def safe_err(e):
    """오류 메시지에 인증키가 찍히지 않게 가린다."""
    msg = re.sub(r"authKey=[^&\s'\"]+", "authKey=***", str(e))
    msg = re.sub(r"cert_key=[^&\s'\"]+", "cert_key=***", msg)
    return msg[:300]


def call(api, params, retries=(5, 15, 30), timeout=30, slow_retry=0):
    """slow_retry: 시간 초과가 나도 이만큼 더 해 본다. 연령·성별·지역 순위는 정보나루 쪽 집계가 무거워
    평소에도 15~25초 걸려(2026-12-22 확인) 30초 제한에 자주 걸렸다 → 그 두 단계만 timeout=60, slow_retry=1."""
    global _calls
    p = {"authKey": KEY, "format": "json", **params}
    last = None
    global _slow
    if _slow >= SLOW_STOP * WORKERS:  # 여러 개 동시에 부를 때는 그만큼 더 너그럽게
        raise ServerSlow(f"정보나루 응답이 느려 이번 실행은 멈춤(시간 초과 {_slow}번 연속) - 오후 보충 수집에서 이어 받음")
    slow_left = slow_retry
    for attempt, wait in enumerate((0,) + tuple(retries)):
        with _lock:
            if _calls >= CALL_BUDGET:  # 재시도도 한 번의 호출로 센다
                raise BudgetExceeded(f"이 스크립트 예산 {CALL_BUDGET}회를 다 씀")
            _calls += 1
        api_budget.spend()
        if wait:
            time.sleep(wait)
        try:
            try:
                res = api_budget.d4l_get(BASE + api, params=p, timeout=timeout)
            except (requests.Timeout, requests.ConnectionError) as e:
                # 시간 초과는 다시 불러도 대개 또 초과라 재시도하지 않는다 (호출 수만 버림). slow_retry를 준 곳만 예외
                if slow_left > 0:
                    slow_left -= 1
                    print(f"  [시간 초과, 한 번 더] {api}: {safe_err(e)[:80]}")
                    continue
                with _lock:
                    _slow += 1
                raise RuntimeError(f"시간 초과/연결 실패({_slow}번 연속): {safe_err(e)}")
            with _lock:
                _slow = 0
            res.raise_for_status()
            data = res.json()
            err = (data.get("response") or {}).get("error")
            if err:
                if api_budget.is_limit_error(err):
                    raise BudgetExceeded(f"정보나루 하루 한도: {err}")
                if any(m in str(err) for m in NO_DATA_MARKERS):
                    raise NoData(f"자료 없음: {err}")
                raise RuntimeError(f"API 오류: {err}")
            return fix_isbns(data)  # 'ISBN1 ISBN2' → 13자리 하나
        except (BudgetExceeded, NoData):
            raise
        except Exception as e:  # JSON 아님, API 오류는 재시도 (시간 초과는 위에서 바로 실패)
            if "시간 초과/연결 실패" in str(e):
                raise
            last = e
            print(f"  [재시도 {attempt + 1}] {api}: {safe_err(e)}")
    raise RuntimeError(safe_err(last))


def log_run(part, status, rows=0, error=None):
    try:
        supabase.table("collect_runs").insert({
            "run_date": now_kst().strftime("%Y-%m-%d"),
            "source": "extra",
            "part": part,
            "status": status,
            "rows_saved": rows,
            "error": safe_err(error) if error else None,
        }).execute()
    except Exception as e:
        print(f"  [기록 실패] {safe_err(e)}")


def find_dicts_with(obj, key):
    """응답 어디에 있든 key를 가진 dict를 모두 찾는다 (응답 구조 변화 대비)."""
    out = []
    if isinstance(obj, dict):
        if key in obj:
            out.append(obj)
        for v in obj.values():
            out.extend(find_dicts_with(v, key))
    elif isinstance(obj, list):
        for v in obj:
            out.extend(find_dicts_with(v, key))
    return out


def to_int(v):
    try:
        return int(str(v).replace(",", ""))
    except (TypeError, ValueError):
        return None


def doc_to_book(d):
    cls = d.get("class_nm")
    row = {
        "isbn13": d["isbn13"],
        "title": (d.get("bookname") or "").strip(),
        "author": d.get("authors"),
        "publisher": d.get("publisher"),
        "pub_year": d.get("publication_year"),
        "class_no": d.get("class_no") or None,
        "class_name": cls if cls and "null" not in cls else None,
        "cover_url": d.get("bookImageURL"),
        "detail_url": d.get("bookDtlUrl"),
        "addition_symbol": d.get("addition_symbol") or None,
    }
    # 권 번호 ("" = 권 구분 없음). 같은 제목의 1권·2권을 가르는 데 쓴다. 응답에 vol이 없으면 기존 값을 건드리지 않는다
    if "vol" in d:
        row["vol"] = (d.get("vol") or "").strip()
    return row


# ---------- 1. 이달의 키워드 ----------

def collect_keywords():
    today = now_kst()
    months = [today.strftime("%Y-%m"), (today.replace(day=1) - timedelta(days=1)).strftime("%Y-%m")]
    total = 0
    for m in months:
        try:
            data = call("monthlyKeywords", {"month": m})
            rows, seen = [], set()
            found = find_dicts_with(data, "word")
            if found:
                print(f"  [키워드 응답 예시] {sorted(found[0].keys())}")
            for d in found:
                word = str(d.get("word") or "").strip()
                if not word or word in seen:
                    continue
                seen.add(word)
                weight = next((to_int(d.get(k)) for k in ("weight", "frequency", "score", "count") if to_int(d.get(k)) is not None), None)
                # 응답 순서가 중요도 순이라고 보고 순번을 저장 (가중치가 없을 때 정렬 기준)
                rows.append({"month": m, "word": word, "weight": weight, "rank": len(rows) + 1})
            uniq = rows
            if uniq:
                supabase.table("monthly_keywords").upsert(list(uniq), on_conflict="month,word").execute()
            total += len(uniq)
            log_run(f"keywords {m}", "ok", len(uniq))
            print(f"[키워드] {m}: {len(uniq)}개")
        except Exception as e:
            log_run(f"keywords {m}", "failed", 0, e)
            print(f"::warning::이달의 키워드 {m} 실패: {safe_err(e)}")
    return total


# ---------- 2. 연령·성별 인기대출 ----------

def already_today(table, snapshot):
    """같은 날 두 번 돌 때(예약 실행이 늦게 와서 직접 돌린 뒤 등) 정보나루 호출을 아끼려고 건너뛴다."""
    try:
        return bool(supabase.table(table).select("isbn13").eq("snapshot_date", snapshot).limit(1).execute().data)
    except Exception:
        return False


def saved_today(table, snapshot, cols, key):
    """오늘 이미 저장된 그룹(연령·성별, 지역) 모음. 1위 줄만 보면 되므로 rank=1로 좁힌다."""
    try:
        rows = supabase.table(table).select(cols).eq("snapshot_date", snapshot).eq("rank", 1).execute().data or []
        return {key(r) for r in rows}
    except Exception:
        return set()


def collect_demographics():
    today = now_kst()
    snapshot = today.strftime("%Y-%m-%d")
    # 같은 날 다시 돌면(오후 보충 수집) 아침에 못 받은 그룹만 받는다 (2026-12-22, 전엔 하나라도 있으면 통째로 건너뜀)
    have = saved_today("demo_popular", snapshot, "age_group,gender", lambda r: (r["age_group"], r["gender"]))
    if len(have) >= len(AGE_GROUPS) * len(GENDERS) - 1:
        print("[연령·성별] 오늘 이미 받아서 건너뜀")
        return 0
    period = {
        "startDt": (today - timedelta(days=30)).strftime("%Y-%m-%d"),
        "endDt": (today - timedelta(days=1)).strftime("%Y-%m-%d"),
        "pageNo": 1,
        "pageSize": DEMO_PAGE_SIZE,
    }
    total = 0
    for age, lo, hi in AGE_GROUPS:
        for gender in GENDERS:
            if age == "all" and gender == "all":
                continue  # 전체 인기대출은 collect.py가 이미 모음
            if (age, gender) in have:
                continue
            params = dict(period)
            if lo is not None:
                params.update({"from_age": lo, "to_age": hi})
            if gender != "all":
                params["gender"] = gender
            part = f"demo {age}/{gender}"
            try:
                data = call("loanItemSrch", params, timeout=60, slow_retry=1)
                docs = [d for d in find_dicts_with(data, "isbn13") if d.get("bookname") and d.get("isbn13")]
                books, rows = {}, {}
                for d in docs:
                    isbn = d["isbn13"]
                    books[isbn] = {
                        "isbn13": isbn,
                        "title": (d.get("bookname") or "").strip(),
                        "author": d.get("authors"),
                        "publisher": d.get("publisher"),
                        "pub_year": d.get("publication_year"),
                        "class_no": d.get("class_no") or None,
                        "class_name": d.get("class_nm") if d.get("class_nm") and "null" not in d.get("class_nm") else None,
                        "cover_url": d.get("bookImageURL"),
                        "detail_url": d.get("bookDtlUrl"),
                        "addition_symbol": d.get("addition_symbol") or None,
                    }
                    rows[isbn] = {
                        "snapshot_date": snapshot, "age_group": age, "gender": gender,
                        "isbn13": isbn, "rank": to_int(d.get("ranking")),
                        "loan_count": to_int(d.get("loan_count")),
                    }
                if books:
                    supabase.table("books").upsert(list(books.values()), on_conflict="isbn13").execute()
                    supabase.table("demo_popular").upsert(
                        list(rows.values()), on_conflict="snapshot_date,age_group,gender,isbn13").execute()
                total += len(rows)
                log_run(part, "ok", len(rows))
                print(f"[연령·성별] {age}/{gender}: {len(rows)}권")
            except Exception as e:
                log_run(part, "failed", 0, e)
                print(f"::warning::연령·성별 {part} 실패: {safe_err(e)}")
            time.sleep(1)
    return total


# ---------- 2-1. 지역별 인기대출 (확산 판단용) ----------

# 정보나루 시·도 코드. 강원·전북은 특별자치도 전환 뒤 코드가 바뀌었을 수 있어 51·52도 함께 조회 (0건이면 저장 안 함)
REGION_PAGES = 2 if _P else 1  # 지역별 인기대출 쪽 수 (100위씩)
REGIONS = ["11", "21", "22", "23", "24", "25", "26", "29", "31", "32", "33", "34", "35", "36", "37", "38", "39", "51", "52"]


def collect_regions():
    today = now_kst()
    snapshot = today.strftime("%Y-%m-%d")
    have = saved_today("region_popular", snapshot, "region", lambda r: r["region"])
    if len(have) >= 15:  # 강원·전북은 코드 문제로 늘 비어 있어 15곳이면 다 받은 것
        print("[지역] 오늘 이미 받아서 건너뜀")
        return 0
    period = {
        "startDt": (today - timedelta(days=30)).strftime("%Y-%m-%d"),
        "endDt": (today - timedelta(days=1)).strftime("%Y-%m-%d"),
        "pageNo": 1,
        "pageSize": 100,
    }
    ok_regions, total = len(have), 0
    for code in REGIONS:
        if code in have:
            continue
        try:
            docs = []
            for page in range(1, REGION_PAGES + 1):  # 중계 서버면 200위까지 (11-26)
                data = call("loanItemSrchByLib", {**period, "region": code, "pageNo": page}, timeout=60, slow_retry=1)
                got = [d for d in find_dicts_with(data, "isbn13") if d.get("bookname") and d.get("isbn13")]
                docs += got
                if len(got) < 100:
                    break
            if not docs:
                continue
            books = {d["isbn13"]: doc_to_book(d) for d in docs}
            rows = {d["isbn13"]: {"snapshot_date": snapshot, "region": code, "isbn13": d["isbn13"],
                                  "rank": to_int(d.get("ranking"))} for d in docs}
            supabase.table("books").upsert(list(books.values()), on_conflict="isbn13").execute()
            supabase.table("region_popular").upsert(list(rows.values()),
                                                     on_conflict="snapshot_date,region,isbn13").execute()
            ok_regions += 1
            total += len(rows)
        except Exception as e:
            print(f"  [지역 {code} 실패] {safe_err(e)}")
        time.sleep(1)
    status = "ok" if ok_regions >= 12 else ("failed" if ok_regions == 0 else "partial")
    log_run("regions", status, total, None if status == "ok" else f"{ok_regions}개 지역만 성공")
    print(f"[지역별 인기대출] {ok_regions}개 지역 · {total}건")
    return total


# ---------- 2-2. 출간 예정 (요즘 뜨는 작가의 곧 나올 책) ----------

def clean_author_name(a):
    """'지은이: 황보름', '앨런 레비 지음 ;노지양 옮김' -> 첫 저자 이름만."""
    if not a:
        return None
    first = re.split(r"[;,]", a)[0]
    first = re.sub(r"^(지은이|글|저자|원작|지음|저)\s*:\s*", "", first)
    first = re.sub(r"\(.*?\)", "", first)
    first = re.sub(r"\s*(지음|저|글|동화|그림|옮김|엮음|편)$", "", first).strip()
    if len(first) < 2 or len(first) > 12 or "편집부" in first or "연구소" in first:
        return None
    return first


# 신작이 아니라 재출간·수험서 등인 경우를 거른다
UPCOMING_SKIP = re.compile(r"큰\s?글자|모의고사|문제집|기출|수험|교재|워크북|해설과 함께|세트|합본|오디오북|점자")


def content_class(add_code, class_no=None):
    """부가기호 '03810' -> 내용분류 첫 자리 '8' (없으면 KDC 첫 자리)."""
    a = str(add_code or "").strip()
    if re.fullmatch(r"\d{5}", a):
        return a[2]
    c = str(class_no or "").strip()
    return c[0] if c[:1].isdigit() else None


def author_role(author_field, name):
    """서지 AUTHOR '저자 : 메리 셸리;기획자 : 김경일;' 에서 그 이름의 역할과 전체 저자 수."""
    parts = [x.strip() for x in re.split(r"[;,]", author_field or "") if x.strip()]
    for x in parts:
        if name in x:
            return (x.split(":")[0].strip() if ":" in x else ""), len(parts)
    return None, len(parts)


def title_core(t):
    return re.sub(r"\s+", "", re.split(r"\s*[:=(]", t or "")[0])


def seoji(params, retries=(5, 15)):
    p = {"cert_key": NL_KEY, "result_style": "json", "page_no": 1, "page_size": 20, **params}
    last = None
    for wait in (0,) + tuple(retries):
        if wait:
            time.sleep(wait)
        try:
            res = requests.get(SEOJI_URL, params=p, timeout=40)
            res.raise_for_status()
            return res.json()
        except Exception as e:
            last = e
    raise RuntimeError(safe_err(last))


def collect_upcoming():
    if not NL_KEY:
        print("::warning::NL_API_KEY가 없어 출간예정 조회를 건너뜀")
        return 0
    rows = (supabase.table("v_book_state_latest").select("isbn13,momentum,stage")
            .order("momentum", desc=True).limit(200).execute().data or [])
    # 출간예정으로 들어온 책은 작가 출처에서 뺀다 (잘못 걸린 책이 다시 작가를 끌어오는 걸 막음)
    prior = {r["isbn13"] for r in (supabase.table("upcoming_books").select("isbn13").execute().data or [])}
    isbns = [r["isbn13"] for r in rows if r["isbn13"] not in prior][:150]
    authors = {}  # 작가 이름 -> 그 작가의 요즘 뜨는 책 (분야·제목으로 동명이인과 재출간을 거름)
    for i in range(0, len(isbns), 100):
        for b in (supabase.table("books").select("isbn13,author,title,class_no,addition_symbol")
                  .in_("isbn13", isbns[i:i + 100]).execute().data or []):
            if str(b.get("addition_symbol") or "").startswith("7"):
                continue  # 어린이 책 작가는 출간예정 출처에서 뺌
            name = clean_author_name(b.get("author"))
            cls = content_class(b.get("addition_symbol"), b.get("class_no"))
            if name and cls:
                a = authors.setdefault(name, {"kdc": set(), "titles": set()})
                a["kdc"].add(cls)
                a["titles"].add(title_core(b.get("title")))
    names = list(authors)[:50]
    run_started = datetime.now(timezone.utc).isoformat()
    today = now_kst()
    start = (today - timedelta(days=30)).strftime("%Y%m%d")
    end = (today + timedelta(days=60)).strftime("%Y%m%d")
    found, books, failed = {}, {}, 0
    for name in names:
        try:
            data = seoji({"author": name, "start_publish_date": start, "end_publish_date": end, "ebook_yn": "N"})
        except Exception as e:
            failed += 1
            print(f"  [출간예정 {name} 실패] {safe_err(e)}")
            continue
        docs = find_dicts_with(data, "EA_ISBN")
        if len(docs) > 8:
            continue  # 같은 이름으로 너무 많이 나오면 동명이인이 섞였다고 보고 건너뜀
        info = authors[name]
        for d in docs:
            isbn = str(d.get("EA_ISBN") or "").strip()
            date = str(d.get("PUBLISH_PREDATE") or "").strip()
            if len(isbn) != 13 or not re.fullmatch(r"\d{8}", date):
                continue
            role, n_authors = author_role(d.get("AUTHOR"), name)
            if role is None or re.search(r"기획|옮|역|번역|그림|감수|편", role) or n_authors > 5:
                continue  # 이름이 저자로 직접 올라 있지 않거나, 여러 명이 함께 쓴 보고서·교재
            add = str(d.get("EA_ADD_CODE") or "").strip()
            if not re.fullmatch(r"[012]\d{4}", add):
                continue  # 부가기호가 교양·실용·여성 독자용이 아니면 제외 (어린이·학습·전문서 등)
            pub = f"{date[:4]}-{date[4:6]}-{date[6:]}"
            title = (d.get("TITLE") or "").strip()
            if UPCOMING_SKIP.search(title) or title_core(title) in info["titles"]:
                continue  # 재출간·수험서, 또는 이미 뜨고 있는 그 책의 다른 판
            if add[2] not in info["kdc"]:
                continue  # 요즘 뜨는 그 작가의 책과 분야가 다르면 동명이인일 가능성이 큼
            found[isbn] = {"isbn13": isbn, "title": title, "author": d.get("AUTHOR"), "publisher": d.get("PUBLISHER"),
                           "publish_date": pub, "cover_url": d.get("TITLE_URL") or None, "matched_author": name}
            books[isbn] = {"isbn13": isbn, "title": title, "author": d.get("AUTHOR"), "publisher": d.get("PUBLISHER"),
                           "pub_year": date[:4], "class_no": (str(d.get("KDC")).strip() or None) if d.get("KDC") else None,
                           "cover_url": d.get("TITLE_URL") or None,
                           "addition_symbol": str(d.get("EA_ADD_CODE") or "").strip() or None}
        time.sleep(PAUSE)
    if found:
        # 이미 도서관 대출 순위에 오른 책은 실제로 나온 책이므로 '출간예정'에서 뺀다
        keys = list(found)
        loaned = set()
        for i in range(0, len(keys), 100):
            loaned |= {r["isbn13"] for r in (supabase.table("trend_scores").select("isbn13")
                       .in_("isbn13", keys[i:i + 100]).in_("trend_type", ["popular", "rising"]).execute().data or [])}
        for k in loaned:
            found.pop(k, None)
            books.pop(k, None)
        if loaned:
            print(f"  [출간예정] 이미 대출 기록이 있어 뺀 책 {len(loaned)}권")
    if books:
        # 이미 있는 책(정보나루 정보가 더 자세함)은 덮어쓰지 않고 새 책만 넣는다
        existing = set()
        keys = list(books)
        for i in range(0, len(keys), 100):
            existing |= {r["isbn13"] for r in (supabase.table("books").select("isbn13").in_("isbn13", keys[i:i + 100]).execute().data or [])}
        new_books = [b for k, b in books.items() if k not in existing]
        if new_books:
            supabase.table("books").upsert(new_books, on_conflict="isbn13").execute()
        # 예전에 찾아 둔 표지는 지우지 않는다
        had = {}
        for i in range(0, len(keys), 100):
            for r in supabase.table("upcoming_books").select("isbn13,cover_url").in_("isbn13", keys[i:i + 100]).execute().data or []:
                if r.get("cover_url"):
                    had[r["isbn13"]] = r["cover_url"]
        rows = [{**r, "cover_url": r["cover_url"] or had.get(r["isbn13"]), "updated_at": run_started} for r in found.values()]
        supabase.table("upcoming_books").upsert(rows, on_conflict="isbn13").execute()
    if names and failed <= len(names) // 5:
        # 이번 기준에 맞지 않게 된 예전 결과는 지운다
        supabase.table("upcoming_books").delete().lt("updated_at", run_started).execute()
    status = "ok" if failed == 0 else ("failed" if failed == len(names) else "partial")
    log_run("upcoming", status, len(found), None if status == "ok" else f"{failed}명 조회 실패")
    print(f"[출간예정] 작가 {len(names)}명 · 책 {len(found)}권 (실패 {failed})")
    fill_upcoming_covers()
    return len(found)


def https(u):
    u = (u or "").strip()
    return "https://" + u[7:] if u.startswith("http://") else (u or None)


def find_cover(isbn):
    """표지 찾기: 정보나루 도서 상세 -> 구글 도서 (둘 다 공개 API). 못 찾으면 None."""
    try:
        data = call("srchDtlList", {"isbn13": isbn, "loaninfoYN": "N"}, retries=(5,))
        for d in find_dicts_with(data, "bookImageURL"):
            if (d.get("bookImageURL") or "").strip():
                return https(d["bookImageURL"]), "정보나루"
    except Exception as e:
        print(f"  [표지 정보나루 {isbn}] {safe_err(e)}")
    try:
        res = requests.get("https://www.googleapis.com/books/v1/volumes", params={"q": f"isbn:{isbn}"}, timeout=20)
        if res.ok:
            for item in res.json().get("items") or []:
                links = (item.get("volumeInfo") or {}).get("imageLinks") or {}
                url = links.get("thumbnail") or links.get("smallThumbnail")
                if url:
                    return https(url).replace("&edge=curl", ""), "구글 도서"
    except Exception as e:
        print(f"  [표지 구글 {isbn}] {type(e).__name__}")
    return None, None


def fill_upcoming_covers():
    """표지가 아직 없는 출간예정 책은 매일 다시 찾아본다 (출간이 가까워지면 표지가 올라오는 경우가 많음)."""
    rows = (supabase.table("upcoming_books").select("isbn13,title").is_("cover_url", "null").limit(40).execute().data or [])
    got = 0
    for r in rows:
        url, src = find_cover(r["isbn13"])
        if url:
            supabase.table("upcoming_books").update({"cover_url": url}).eq("isbn13", r["isbn13"]).execute()
            supabase.table("books").update({"cover_url": url}).eq("isbn13", r["isbn13"]).is_("cover_url", "null").execute()
            got += 1
            print(f"  [표지] {r['title'][:20]} ← {src}")
        time.sleep(PAUSE)
    print(f"[출간예정 표지] 없던 {len(rows)}권 중 {got}권 찾음")


# ---------- 3. 정보나루 참여 도서관 목록 (주 1회) ----------

def to_float(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def collect_libraries():
    """'내 도서관' 고르기에 쓰는 도서관 목록. 자주 바뀌지 않으니 7일마다 새로 받는다."""
    since = (datetime.now(timezone.utc) - timedelta(days=7)).isoformat()
    fresh = supabase.table("libraries").select("lib_code").gte("updated_at", since).limit(1).execute().data
    if fresh:
        print("[도서관 목록] 최근에 받아서 건너뜀")
        return 0
    rows, page = {}, 1
    try:
        while page <= 20:
            data = call("libSrch", {"pageNo": page, "pageSize": 500})
            libs = [d for d in find_dicts_with(data, "libCode") if d.get("libName")]
            if not libs:
                break
            for d in libs:
                code = str(d["libCode"]).strip()
                rows[code] = {
                    "lib_code": code,
                    "name": d.get("libName", "").strip(),
                    "address": d.get("address"),
                    "tel": d.get("tel"),
                    "homepage": d.get("homepage"),
                    "latitude": to_float(d.get("latitude")),
                    "longitude": to_float(d.get("longitude")),
                    "updated_at": datetime.now(timezone.utc).isoformat(),
                }
            if len(libs) < 500:
                break
            page += 1
        items = list(rows.values())
        for i in range(0, len(items), 500):
            supabase.table("libraries").upsert(items[i:i + 500], on_conflict="lib_code").execute()
        log_run("libraries", "ok", len(items))
        print(f"[도서관 목록] {len(items)}곳")
        return len(items)
    except Exception as e:
        log_run("libraries", "failed", len(rows), e)
        print(f"::warning::도서관 목록 실패: {safe_err(e)}")
        return 0


# ---------- 4. 도서별 이용분석 ----------

def pick_usage_targets():
    """상세 데이터(이용분석)를 받을 책.
    ⓪ 최근 7일 순위의 새 책 ① 오늘 단계가 붙은 책(모멘텀 순) ② 종합 상위 ③ 급상승 ④ 분야별 인기.
    순서: 아직 한 번도 없는 책 → 다시 받을 책. 다시 받기는 ⓪①(뜨거운 책)은 USAGE_REFRESH_HOT_DAYS, 나머지는 USAGE_REFRESH_DAYS.
    (11-26 중계 서버로 하루 몫이 늘어 ⓪은 300권, ④는 화면에 보이는 인기 책 전부까지 넓힘)"""
    targets, hot = [], set()
    # ⓪ 최근 7일 순위의 책: 30일 순위에 들기 전에 미리 자료를 받아 둔다
    try:
        wk = supabase.table("loan_week").select("snapshot_date").order("snapshot_date", desc=True).limit(1).execute().data
        if wk:
            rows = (supabase.table("loan_week").select("isbn13").eq("snapshot_date", wk[0]["snapshot_date"])
                    .order("rank").limit(2000 if _P else 300).execute().data or [])
            ids = list(dict.fromkeys(r["isbn13"] for r in rows))
            if not _P:  # 예전 몫(500건)일 때는 아직 이용분석 없는 책만 40권
                known = set()
                for i in range(0, len(ids), 200):
                    known |= {r["isbn13"] for r in supabase.table("book_usage").select("isbn13").in_("isbn13", ids[i:i + 200]).execute().data or []}
                ids = [i for i in ids if i not in known][:40]
            targets += ids
            hot |= set(ids)
    except Exception as e:
        print(f"  [7일 순위 새 책 조회 실패] {safe_err(e)}")
    latest = supabase.table("book_state").select("snapshot_date").order("snapshot_date", desc=True).limit(1).execute().data
    if latest:
        d = latest[0]["snapshot_date"]
        staged = (supabase.table("book_state").select("isbn13").eq("snapshot_date", d).not_.is_("stage", "null")
                  .order("momentum", desc=True).limit(1000 if _P else 600).execute().data or [])
        targets += [r["isbn13"] for r in staged]
        hot |= {r["isbn13"] for r in staged}
    feed_limits = [("composite", "score", 1000, True), ("rising", "rank_diff", 200, True), ("popular", "rank", 3000, False)] if _P \
        else [("composite", "score", 150, True), ("rising", "rank_diff", 60, True), ("popular", "rank", 400, False)]
    for ttype, order, limit, desc in feed_limits:
        got = 0
        while got < limit:  # 한 번에 1000행까지만 와서 나눠 읽는다
            part = (supabase.table("v_feed_live").select("isbn13").eq("trend_type", ttype)
                    .order(order, desc=desc).range(got, min(got + 1000, limit) - 1).execute().data or [])
            targets += [r["isbn13"] for r in part]
            got += len(part)
            if len(part) < 1000:
                break
    # ⑤ 지역별 인기 책 (중계 서버일 때만): 지역 화면에 나오는 책도 함께 빌린 책·해시태그가 채워지게
    if _P:
        try:
            rd = supabase.table("region_popular").select("snapshot_date").order("snapshot_date", desc=True).limit(1).execute().data
            if rd:
                got = 0
                while True:
                    part = (supabase.table("region_popular").select("isbn13").eq("snapshot_date", rd[0]["snapshot_date"])
                            .order("rank").range(got, got + 999).execute().data or [])
                    targets += [r["isbn13"] for r in part]
                    got += len(part)
                    if len(part) < 1000:
                        break
        except Exception as e:
            print(f"  [지역 책 조회 실패] {safe_err(e)}")
    # ⑥ 대량 보충(USAGE_ALL=1)일 때: 책콕에 있는 모든 책 중 아직 이용분석이 없는 책
    # 인기 책(⓪~⑤)은 새로 받기·다시 받기 모두 이 책들보다 먼저 한다 (2026-11-30 '인기도서 위주로')
    popular = set(t for t in targets if t)
    if os.environ.get("USAGE_ALL") == "1":
        def all_ids(table):
            out, got = [], 0
            while True:
                part = supabase.table(table).select("isbn13").order("isbn13").range(got, got + 999).execute().data or []
                out += [r["isbn13"] for r in part]
                got += len(part)
                if len(part) < 1000:
                    return out
        have_any = set(all_ids("book_usage"))
        targets += [i for i in all_ids("books") if i not in have_any and len(i) == 13]
    targets = list(dict.fromkeys(t for t in targets if t))
    now = datetime.now(timezone.utc)
    since_hot = (now - timedelta(days=USAGE_REFRESH_HOT_DAYS)).isoformat()
    since_all = (now - timedelta(days=USAGE_REFRESH_DAYS)).isoformat()
    fresh, have = set(), set()
    for i in range(0, len(targets), 200):
        chunk = targets[i:i + 200]
        # 마니아·다독자 목록(2026-11-20 추가)이 아직 없는 책은 새로 받는다
        rows = (supabase.table("book_usage").select("isbn13,updated_at,mania_rec").in_("isbn13", chunk).execute().data or [])
        for r in rows:
            have.add(r["isbn13"])
            limit = since_hot if r["isbn13"] in hot else since_all
            if r.get("mania_rec") is not None and (r.get("updated_at") or "") >= limit:
                fresh.add(r["isbn13"])
        # 최근에 '자료 없음'이었던 책도 건너뜀 (매일 같은 책을 다시 부르던 문제)
        try:
            rows = (supabase.table("usage_nodata").select("isbn13").gte("checked_at", since_all)
                    .in_("isbn13", chunk).execute().data or [])
            fresh |= {r["isbn13"] for r in rows}
        except Exception as e:
            print(f"  [자료 없음 목록 조회 실패] {safe_err(e)}")
    # 아직 이용분석이 한 번도 없는 책(함께 빌린 책·소개가 비어 보이는 책)을 다시 받을 책보다 먼저
    todo = [t for t in targets if t not in fresh]
    todo = ([t for t in todo if t in popular and t not in have] + [t for t in todo if t in popular and t in have]
            + [t for t in todo if t not in popular and t not in have] + [t for t in todo if t not in popular and t in have])
    print(f"  [이용분석 대상] 인기 책 {len([t for t in todo if t in popular])}권 먼저 · 후보 {len(targets)}권 중 새로 {len([t for t in todo if t not in have])}권·다시 {len([t for t in todo if t in have])}권 → 오늘 {min(len(todo), USAGE_LIMIT)}권")
    return todo[:USAGE_LIMIT]


def parse_usage(data):
    resp = data.get("response", {})

    def items(key, inner):
        return [x.get(inner, x) for x in (resp.get(key) or []) if isinstance(x, dict)]

    keywords = [{"word": k.get("word"), "weight": to_int(k.get("weight"))}
                for k in items("keywords", "keyword") if k.get("word")][:20]
    def book_list(key):
        return [{"isbn13": b.get("isbn13"), "title": (b.get("bookname") or "").strip(),
                 "author": b.get("authors")}  # 출판사는 안 씀(12-10). books에 있는 책은 DB 트리거가 isbn13만 남김
                for b in items(key, "book") if b.get("bookname")][:10]

    co_loan = book_list("coLoanBooks")
    # 마니아·다독자 추천은 같은 응답에 들어 있어 추가 호출 없이 저장 (2026-11-20)
    mania = book_list("maniaRecBooks")
    reader = book_list("readerRecBooks")
    history = [{"month": h.get("month"), "loanCnt": to_int(h.get("loanCnt")),
                "ranking": to_int(h.get("ranking"))} for h in items("loanHistory", "loan")]
    groups = [{"age": g.get("age"), "gender": g.get("gender"),
               "loanCnt": to_int(g.get("loanCnt")), "ranking": to_int(g.get("ranking"))}
              for g in items("loanGrps", "loanGrp")]
    return keywords, co_loan, history, groups, mania, reader


def collect_usage():
    try:
        targets = pick_usage_targets()
    except Exception as e:
        log_run("usage", "failed", 0, e)
        print(f"::warning::이용분석 대상 조회 실패: {safe_err(e)}")
        return 0
    def one(isbn):
        try:
            data = call("usageAnalysisList", {"isbn13": isbn}, retries=(5,))
            keywords, co_loan, history, groups, mania, reader = parse_usage(data)
            supabase.table("book_usage").upsert({
                "isbn13": isbn, "keywords": keywords, "co_loan": co_loan,
                "mania_rec": mania, "reader_rec": reader,
                "loan_history": history, "loan_grps": groups,
                "updated_at": datetime.now(timezone.utc).isoformat(),
            }, on_conflict="isbn13").execute()
            # 이용분석 응답에도 책 소개가 들어 있어 추가 호출 없이 함께 저장 (아직 안 받은 책만)
            desc = clean_desc(((data.get("response") or {}).get("book") or {}).get("description"))
            if desc:
                supabase.table("books").update({"description": desc, "desc_checked_at": datetime.now(timezone.utc).isoformat()}) \
                    .eq("isbn13", isbn).is_("desc_checked_at", "null").execute()
            return "ok"
        except NoData:
            return "nodata"  # 실패가 아님: 정보나루에 이 책 이용 자료가 아직 없음
        except BudgetExceeded:
            raise
        except Exception as e:
            print(f"  [이용분석 실패] {isbn}: {safe_err(e)}")
            return "fail"

    res, why = run_parallel(targets, one)
    if why:
        print(f"  [이용분석] {why} - 남은 책은 다음 수집에서 받음")
    ok = sum(1 for r in res if r == "ok")
    nodata = [t for t, r in zip(targets, res) if r == "nodata"]
    if nodata:
        try:
            now = datetime.now(timezone.utc).isoformat()
            supabase.table("usage_nodata").upsert([{"isbn13": i, "checked_at": now} for i in nodata],
                                                  on_conflict="isbn13").execute()
        except Exception as e:
            print(f"  [자료 없음 기록 실패] {safe_err(e)}")
    failed = len(targets) - ok - len(nodata)
    status = "ok" if failed == 0 else ("failed" if ok == 0 and targets else "partial")
    note = [f"{len(nodata)}권 자료 없음(14일 뒤 다시 확인)"] if nodata else []
    if failed:
        note.insert(0, f"{failed}권 실패")
    # 흔한 책 보정용 이웃 등장 횟수 새로 고침 (실패해도 수집은 계속)
    # 2026-12-01: 한 번에 10초쯤 걸리는 무거운 계산이라 새벽 수집에서만 한다 (보충·대량 보충은 NEIGHBOR_REFRESH=0)
    if os.environ.get("NEIGHBOR_REFRESH", "1") == "1":
        try:
            supabase.rpc("refresh_neighbor_freq").execute()
        except Exception as e:
            print(f"  [이웃 등장 횟수 새로 고침 실패] {safe_err(e)}")
    log_run("usage", status, ok, ", ".join(note) or None)
    print(f"[이용분석] {ok}/{len(targets)}권, 자료 없음 {len(nodata)}권, 실패 {failed}권")
    return ok


def collect_coloan():
    """같이 빌린 책 중 책콕에 아직 없는 책을 정식으로 등록한다 (도서 상세 srchDtlList).
    등록되면 그 책도 표지·분야가 생기고, 다음 날부터 이용분석 대상이 될 수 있다."""
    # 2026-11-30: 이용분석이 4만5천 권이 되며 book_usage 전체 JSON을 받아 오는 조회가 시간 초과로 끊겨서
    # DB 함수 coloan_missing(supabase/sql/coloan_missing.sql)이 '책콕에 없는 책'만 골라 준다. 실패하면 예전 방식.
    try:
        todo = [r["isbn13"] for r in supabase.rpc("coloan_missing", {"n": COLOAN_LIMIT}).execute().data or []]
        want, have = todo, set()
    except Exception as e:
        print(f"  [coloan_missing 실패, 예전 방식으로] {safe_err(e)}")
        rows, start = [], 0
        while True:  # 한 번에 1000행까지만 와서 나눠 읽는다
            part = (supabase.table("book_usage").select("co_loan,mania_rec,reader_rec").order("updated_at", desc=True)
                    .range(start, start + 999).execute().data or [])
            rows += part
            if len(part) < 1000:
                break
            start += 1000
        # 함께 빌린 책 + 마니아·다독자 추천 책 (11-26: 추천 카드도 표지·소개가 나오게)
        want = list(dict.fromkeys(b.get("isbn13") for r in rows
                                  for b in (r.get("co_loan") or []) + (r.get("mania_rec") or []) + (r.get("reader_rec") or [])
                                  if b.get("isbn13")))
        have = set()
        for i in range(0, len(want), 200):
            have |= {r["isbn13"] for r in supabase.table("books").select("isbn13").in_("isbn13", want[i:i + 200]).execute().data or []}
        todo = [i for i in want if i not in have and len(i) == 13][:COLOAN_LIMIT]
    def one(isbn):
        try:
            data = call("srchDtlList", {"isbn13": isbn, "loaninfoYN": "N"}, retries=(5,))
            found = [d for d in find_dicts_with(data, "bookname") if d.get("isbn13") or d.get("bookname")]
            if not found:
                return None
            d = dict(found[0])
            d["isbn13"] = isbn
            row = doc_to_book(d)
            row["cover_url"] = https(row.get("cover_url")) if row.get("cover_url") else None
            # 같은 응답에 책 소개가 있으니 함께 저장 (나중에 상세를 다시 부르지 않게)
            row["description"] = clean_desc(d.get("description"))
            row["desc_checked_at"] = datetime.now(timezone.utc).isoformat()
            return row
        except BudgetExceeded:
            raise
        except Exception as e:
            print(f"  [같이 빌린 책 {isbn}] {safe_err(e)}")
            return None

    res, why = run_parallel(todo, one)
    if why:
        print(f"  [같이 빌린 책] {why}")
    added = [r for r in res if r]
    if added:
        supabase.table("books").upsert(added, on_conflict="isbn13", ignore_duplicates=True).execute()
    log_run("coloan", "ok", len(added))
    print(f"[같이 빌린 책] 없는 책 {len([i for i in want if i not in have])}권 중 {len(added)}권 등록")
    return len(added)


def clean_desc(t):
    """정보나루 책 소개: 태그·엔티티를 걷어내고 공백 정리 (화면에 그대로 보여 준다)"""
    # 제목 꺾쇠(<복자에게>)는 남기고 진짜 태그만 지운다 (2026-11-27, text_util 참고)
    t = strip_tags(t, keep_lines=True)
    t = re.sub(r"[ \t]+", " ", t)
    t = re.sub(r"\s*\n\s*", "\n", t).strip()
    return t or None


def collect_details():
    """도서 상세(srchDtlList) 한 번으로 분류(class_no)와 책 소개(description)를 함께 채운다.
    - 분류가 없으면 분야별 순위 비교·단계 판정에서 빠지고, 책 소개가 없으면 상세 화면에서 무슨 책인지 알기 어렵다.
    - 대상은 detail_targets(): 오늘 단계가 붙은 책 → 오늘 순위에 있는 책 → 나머지 순.
    - 분류가 정보나루에도 없으면 class_nodata에 적어 14일 건너뛰고, 소개는 없어도 desc_checked_at을 남겨 다시 부르지 않는다.
    (상세 화면을 열 때 library-info 함수도 소개를 받아 저장하므로 둘이 함께 채운다)"""
    todo = supabase.rpc("detail_targets", {"n": DETAIL_LIMIT}).execute().data or []
    if not todo:
        log_run("details", "ok", 0)
        return 0
    def one(t):
        isbn = t["isbn13"]
        upd, got_class, got_desc, no_class = {}, 0, 0, False
        try:
            data = call("srchDtlList", {"isbn13": isbn, "loaninfoYN": "N"}, retries=(5,))
            book = next(iter(find_dicts_with(data, "bookname")), None) or {}
            if t.get("need_class"):
                if (book.get("class_no") or "").strip():
                    row = doc_to_book({**book, "isbn13": isbn})
                    upd["class_no"] = row["class_no"]
                    if row.get("class_name"):
                        upd["class_name"] = row["class_name"]
                    got_class = 1
                else:
                    no_class = True
            if t.get("need_desc"):
                upd["description"] = clean_desc(book.get("description"))
                upd["desc_checked_at"] = datetime.now(timezone.utc).isoformat()
                got_desc = 1 if upd["description"] else 0
        except BudgetExceeded:
            raise
        except NoData:
            no_class = bool(t.get("need_class"))
            if t.get("need_desc"):
                upd["desc_checked_at"] = datetime.now(timezone.utc).isoformat()
        except Exception as e:
            print(f"  [상세 채우기 {isbn}] {safe_err(e)}")
        if upd:
            upd["updated_at"] = datetime.now(timezone.utc).isoformat()
            try:
                supabase.table("books").update(upd).eq("isbn13", isbn).execute()
            except Exception as e:
                print(f"  [상세 저장 {isbn}] {safe_err(e)}")
        return (got_class, got_desc, isbn if no_class else None)

    res, why = run_parallel(todo, one)
    if why:
        print(f"  [상세 채우기] {why}")
    res = [r for r in res if r]
    classes = sum(r[0] for r in res)
    descs = sum(r[1] for r in res)
    nodata = [r[2] for r in res if r[2]]
    if nodata:
        try:
            now = datetime.now(timezone.utc).isoformat()
            supabase.table("class_nodata").upsert([{"isbn13": i, "checked_at": now} for i in nodata],
                                                  on_conflict="isbn13").execute()
        except Exception as e:
            print(f"  [분류 없음 기록 실패] {safe_err(e)}")
    note = f"분류 {classes}권·소개 {descs}권 채움" + (f", 분류 없음 {len(nodata)}권" if nodata else "")
    log_run("details", "ok", classes + descs, note)
    print(f"[상세 채우기] {len(todo)}권 시도, {note}")
    return classes + descs


def main():
    # 정보나루 '이달의 키워드'는 어린이 책이 섞여 화면에서 쓰지 않으므로 수집하지 않는다 (홈 키워드는 v_home_keywords)
    steps = [collect_demographics, collect_regions, collect_libraries, collect_usage, collect_coloan,
             collect_details, collect_upcoming]
    only = sys.argv[1:]  # 예: python extra_collect.py upcoming  -> 그 단계만 실행
    if only:
        steps = [f for f in steps if f.__name__.replace("collect_", "") in only]
    for step in steps:
        try:
            step()
        except BudgetExceeded as e:
            print(f"::warning::{step.__name__}: {e}")
        except Exception as e:
            print(f"::warning::{step.__name__} 중단: {safe_err(e)}")


if __name__ == "__main__":
    main()
    print(f"[정보나루 호출] 이 스크립트에서 {_calls}회 (예산 {CALL_BUDGET})")
