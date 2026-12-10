"""book_usage 한 번 줄이기 (2026-12-10, supabase/sql/slim_usage.sql 참고)

dump    : book_usage 전체를 backup/book_usage.jsonl.gz로 내려받는다 (Actions 산출물로 보관)
restore : 그 파일을 다시 넣는다. 저장 직전에 DB 트리거(book_usage_slim)가 추천 목록을 줄인다.
가운데의 '표 비우기(truncate)'는 백업 행 수를 확인한 뒤 사람이(Claude가) SQL로 한다.
"""
import gzip, json, os, sys, time
from supabase import create_client

sb = create_client(os.environ["SUPABASE_URL"], os.environ["SUPABASE_KEY"])
PATH = "backup/book_usage.jsonl.gz"
COLS = "isbn13,keywords,co_loan,loan_history,loan_grps,updated_at,mania_rec,reader_rec"


def dump():
    os.makedirs("backup", exist_ok=True)
    n, last = 0, ""
    with gzip.open(PATH, "wt", encoding="utf-8") as f:
        while True:  # isbn13 순서로 1000행씩 (offset 대신 키로 넘겨 빠짐·중복 없이)
            rows = sb.table("book_usage").select(COLS).gt("isbn13", last).order("isbn13").limit(1000).execute().data or []
            for r in rows:
                f.write(json.dumps(r, ensure_ascii=False) + "\n")
            n += len(rows)
            if len(rows) < 1000:
                break
            last = rows[-1]["isbn13"]
    total = sb.table("book_usage").select("isbn13", count="exact").limit(1).execute().count
    print(f"백업 {n}행 / 표 {total}행")
    if n != total:
        sys.exit(f"::error::행 수가 다름 (백업 {n}, 표 {total})")


def restore():
    rows = [json.loads(line) for line in gzip.open(PATH, "rt", encoding="utf-8")]
    print(f"다시 넣을 행 {len(rows)}")
    for i in range(0, len(rows), 300):
        for attempt in range(4):
            try:
                # 비운 사이 화면(Edge Function)이 새로 받아 넣은 행이 있으면 그쪽이 최신이므로 건너뛴다
                sb.table("book_usage").upsert(rows[i:i + 300], on_conflict="isbn13", ignore_duplicates=True).execute()
                break
            except Exception as e:
                if attempt == 3:
                    raise
                print(f"  {i}행부터 다시 ({type(e).__name__})")
                time.sleep(5 * (attempt + 1))
        if i % 6000 == 0:
            print(f"  {i + 300}행")
    total = sb.table("book_usage").select("isbn13", count="exact").limit(1).execute().count
    print(f"표 {total}행 (백업 {len(rows)}행)")
    if total < len(rows):
        sys.exit("::error::다시 넣은 행이 모자람")


{"dump": dump, "restore": restore}[sys.argv[1]]()
