// 책콕: 홈·트렌드 첫 화면 자료를 Vercel 캐시에 담아 두고 나눠 준다 (2026-12-11)
// 방문할 때마다 v_feed 등 10여 개 쿼리(약 1MB)를 DB에 보내던 것을, 30분에 한 번 정도로 줄인다.
// (12/1 DB 멈춤: 구글 로봇이 페이지를 그릴 때마다 이 쿼리들이 같이 돌았다)
// 화면(App.jsx snapLoad)은 여기서 못 받으면 예전처럼 Supabase에서 바로 받는다.
//   /api/snap?name=feed | states | home | keywords
// 쿼리는 App.jsx useFeed·useBookStates·useHome·useKeywords와 같게 유지할 것.
const SB_URL = process.env.VITE_SUPABASE_URL
const SB_KEY = process.env.VITE_SUPABASE_ANON_KEY

async function sb(path) {
  const res = await fetch(`${SB_URL}/rest/v1/${path}`, {
    headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` },
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) throw new Error(`${path.split('?')[0]} ${res.status}`)
  return res.json()
}

const LOADERS = {
  async feed() {
    const [composite, rising, popular, recommended, comeback] = await Promise.all([
      sb('v_feed?select=*&trend_type=eq.composite&order=score.desc&limit=1000'),
      sb('v_feed?select=*&trend_type=eq.rising&order=snapshot_date.desc&limit=1000'),
      sb('v_feed?select=*&trend_type=eq.popular&rank=lte.60&order=rank&limit=1000'),
      sb('v_feed?select=*&trend_type=eq.recommended&order=snapshot_date.desc&limit=1000'),
      sb('v_comeback?select=*&order=momentum.desc&limit=300').catch(() => []), // 역주행은 실패해도 나머지는 준다
    ])
    if (!composite.length && !popular.length) throw new Error('feed empty')
    return { composite, rising, popular, recommended, comeback }
  },
  async states() {
    const all = []
    for (let from = 0; from < 5000; from += 1000) {
      const rows = await sb(
        `v_book_state_latest?select=isbn13,snapshot_date,stage,reason,confidence,momentum,first_spotted,rank_now,rank_prev,cat,forecast&order=isbn13&offset=${from}&limit=1000`,
      )
      all.push(...rows)
      if (rows.length < 1000) break
    }
    if (!all.length) throw new Error('states empty')
    return all
  },
  async home() {
    const [upcoming, hit, base] = await Promise.all([
      sb('v_upcoming?select=*&order=publish_date.asc&limit=20').catch(() => null),
      sb('v_hit_stats?select=*&limit=1').catch(() => null),
      sb('hit_baseline?select=*&limit=1').catch(() => []),
    ])
    if (!upcoming && !hit) throw new Error('home failed')
    return { upcoming: upcoming || [], hitStats: hit?.[0] ? { ...hit[0], base: base?.[0] || null } : null }
  },
  async keywords() {
    const words = await sb('v_home_keywords?select=word,books,rank&order=rank.asc&limit=10')
    if (!words.length) throw new Error('keywords empty')
    return words
  },
}

export default async function handler(req, res) {
  const name = String(req.query.name || '')
  const load = LOADERS[name]
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  if (!load || !SB_URL || !SB_KEY) {
    res.statusCode = 404
    res.setHeader('Cache-Control', 'no-store')
    return res.end('{"error":"unknown"}')
  }
  try {
    const data = await load()
    // 30분 동안 캐시, 그 뒤에는 옛 자료를 주면서 뒤에서 새로 받는다 (수집·캐시 새로 고침은 하루 몇 번뿐)
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=1800, stale-while-revalidate=86400')
    res.statusCode = 200
    res.end(JSON.stringify({ at: new Date().toISOString(), data }))
  } catch (e) {
    // 실패는 캐시하지 않는다 → 화면이 Supabase에서 바로 받는다
    res.statusCode = 502
    res.setHeader('Cache-Control', 'no-store')
    res.end(JSON.stringify({ error: String(e?.message || e).slice(0, 200) }))
  }
}
