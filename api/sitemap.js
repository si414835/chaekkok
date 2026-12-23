// 책콕: 사이트 지도(sitemap.xml)를 매번 최신 데이터로 만든다.
// 홈·트렌드 탭 + 요즘 단계가 붙은 책 + 이달의 키워드 페이지
const SITE = 'https://chaekkok.vercel.app'
const SB_URL = process.env.VITE_SUPABASE_URL
const SB_KEY = process.env.VITE_SUPABASE_ANON_KEY

async function sb(path, fail = []) {
  if (!SB_URL || !SB_KEY) return fail
  try {
    const res = await fetch(`${SB_URL}/rest/v1/${path}`, {
      headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` },
      signal: AbortSignal.timeout(5000),
    })
    return res.ok ? await res.json() : fail
  } catch (_e) {
    return fail
  }
}

// PostgREST는 한 번에 1000행까지라 나눠 읽는다 (2026-12-23, 전엔 limit=3000이 1000에서 잘려 책 692권이 빠졌다)
// 중간에 하나라도 못 읽으면 ok=false → 덜 채운 사이트맵을 6시간 캐시하지 않는다
async function sbAll(path, max = 10000) {
  const rows = []
  for (let from = 0; from < max; from += 1000) {
    const part = await sb(`${path}&offset=${from}&limit=1000`, null)
    if (!Array.isArray(part)) return { rows, ok: false }
    rows.push(...part)
    if (part.length < 1000) break
  }
  return { rows, ok: true }
}

const RANK_SLUGS = ['10대', '20대', '30대', '40대', '50대', '60대', '서울', '경기', '인천', '부산', '대구', '광주', '대전', '울산', '세종', '충북', '충남', '전남', '경북', '경남', '제주']

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export default async function handler(req, res) {
  const [states, popular, keywords] = await Promise.all([
    sbAll('v_book_state_latest?select=isbn13,snapshot_date&order=isbn13'),
    sbAll('v_feed?select=isbn13,snapshot_date&order=isbn13,trend_type,snapshot_date'),
    sb('v_home_keywords?select=word&order=rank&limit=30'),
  ])
  const today = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10)
  const books = new Map()
  for (const r of [...states.rows, ...popular.rows]) {
    if (!r?.isbn13 || !/^\d{10,13}$/.test(r.isbn13)) continue
    const d = r.snapshot_date || today
    if (!books.has(r.isbn13) || books.get(r.isbn13) < d) books.set(r.isbn13, d)
  }
  const urls = [
    { loc: `${SITE}/`, lastmod: today, freq: 'daily', pri: '1.0' },
    ...['composite', 'popular', 'rising', 'recommended'].map((t) => ({ loc: `${SITE}/trend/${t}`, lastmod: today, freq: 'daily', pri: '0.8' })),
    { loc: `${SITE}/hits`, lastmod: today, freq: 'weekly', pri: '0.5' },
    // 연령·지역별 순위 (api/page.js RANK_AGES·RANK_REGIONS와 같게)
    { loc: `${SITE}/rank`, lastmod: today, freq: 'daily', pri: '0.7' },
    { loc: `${SITE}/about`, lastmod: '2026-12-11', freq: 'monthly', pri: '0.5' },
    ...RANK_SLUGS.map((s) => ({ loc: `${SITE}/rank/${encodeURIComponent(s)}`, lastmod: today, freq: 'daily', pri: '0.7' })),
    ...(keywords || []).map((k) => ({ loc: `${SITE}/keyword/${encodeURIComponent(k.word)}`, lastmod: today, freq: 'weekly', pri: '0.6' })),
    ...[...books.entries()].map(([isbn, d]) => ({ loc: `${SITE}/book/${isbn}`, lastmod: d, freq: 'weekly', pri: '0.7' })),
  ]
  const body =
    '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    urls.map((u) => `  <url><loc>${xml(u.loc)}</loc><lastmod>${u.lastmod}</lastmod><changefreq>${u.freq}</changefreq><priority>${u.pri}</priority></url>`).join('\n') +
    '\n</urlset>\n'
  res.setHeader('Content-Type', 'application/xml; charset=utf-8')
  res.setHeader('Cache-Control', states.ok && popular.ok ? 'public, max-age=0, s-maxage=21600, stale-while-revalidate=86400' : 'no-store')
  res.statusCode = 200
  res.end(body)
}
