import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from './lib/supabase'
import { STAGE_GUIDE, STAGE_ORDER_NOTE, SCORE_PARTS, SCORE_NOTE, CONFIDENCE_TEXT, FAQ } from './about.js'

/* ================= 설정 ================= */

// 쿠팡 파트너스: 최종 승인 전에는 API를 못 써서, 파트너스 화면에서 직접 만든 링크를 책별로 넣는다.
// 예: { '9791140712250': 'https://link.coupang.com/a/xxxx' }
// 여기 있는 책은 구매 버튼이 제휴 링크로 바뀌고, 공정위 표기 문구가 자동으로 나타난다.
// (최종 승인 후에는 파트너스 API로 모든 책을 자동 연결할 예정)
const COUPANG_LINKS = {}
// 쿠팡 파트너스 '배너 생성'(로켓 도서, 728x90)에서 받은 HTML 태그의 링크와 이미지
const COUPANG_BANNER = {
  href: 'https://link.coupang.com/a/indTOETos0',
  img: 'https://ads-partners.coupang.com/banners/1046134?trackingCode=AF4146233&subId=&traceId=V0-301-f5c692db558def48-I1046134&w=728&h=90',
  w: 728,
  h: 90,
  alt: '쿠팡 로켓 도서 — 한 권만 사도 무료배송',
}
const COUPANG_AFFILIATE = Object.keys(COUPANG_LINKS).length > 0 || !!COUPANG_BANNER
const AFFILIATE_NOTICE =
  '이 페이지는 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다.'

// 정보나루 성별 코드 -> 화면 표시 (수집 결과로 확인: 0=남성, 1=여성)
const GENDER_LABEL = { all: '전체', 1: '여성', 0: '남성' }
const AGE_OPTIONS = [
  { id: '10', label: '10대' },
  { id: '20', label: '20대' },
  { id: '30', label: '30대' },
  { id: '40', label: '40대' },
  { id: '50', label: '50대' },
  { id: '60', label: '60대 이상' },
]
const GENDER_OPTIONS = ['all', '1', '0']

const CATEGORIES = ['전체', '어린이', '총류', '철학', '사회과학', '자연과학', '기술과학', '예술', '문학', '역사']
const CATEGORY_MERGE = { 언어: '문학', 종교: '철학' }

const TABS = [
  { id: 'composite', label: '종합', desc: '종합 점수순' },
  { id: 'popular', label: '꾸준한 인기', desc: '최근 30일 대출순' },
  { id: 'rising', label: '급상승', desc: '2주 사이 순위가 크게 오른 책' },
  { id: 'comeback', label: '역주행', desc: '2년 넘은 책 중 다시 오르는 책' },
  { id: 'recommended', label: '사서 추천', desc: '국립중앙도서관 사서 추천 (최근 6개월)' },
]

const LIST_SIZE = 30
const today = new Date()
// 기기·검색 로봇의 시간대와 상관없이 한국 날짜로 표시 (데이터는 한국 시간 아침에 갱신)
const KST_NOW = new Date(Date.now() + 9 * 3600 * 1000)
const DATE_LABEL = `${KST_NOW.getUTCMonth() + 1}월 ${KST_NOW.getUTCDate()}일 기준`

/* ================= 작은 도우미 ================= */

function isChildBook(b) {
  return !!(b.additionSymbol && b.additionSymbol.startsWith('7'))
}
function topCategory(cls) {
  if (!cls) return null
  const top = cls.split('>')[0].trim()
  return CATEGORY_MERGE[top] || top
}
function categoryLabel(cls) {
  return topCategory(cls) || '미분류'
}
// 어린이 책(ISBN 부가기호 7로 시작)은 순위 노이즈가 커서 '어린이 책' 분야에서만 보여준다
function matchesCategory(b, cat) {
  if (cat === '어린이') return isChildBook(b)
  if (cat === '전체') return !isChildBook(b)
  if (isChildBook(b)) return false
  return topCategory(b.classNameFull) === cat
}
const TITLE_CUT = /\s*:\s*|\s+=\s*|\s+\/\s*/
function shortTitle(t) {
  // 정보나루 제목은 "본제 :부제 =대등표제 /영문 제목" 꼴이라 본제만 남긴다 (AI/IT처럼 붙은 /는 그대로)
  return (t || '').split(TITLE_CUT)[0].trim() || t
}
// 권 번호: 정보나루 vol ("" = 권 구분 없음, null = 아직 모름)
function volLabel(v) {
  const t = (v || '').trim()
  if (!t) return ''
  return /^\d+$/.test(t) ? `${t}권` : t
}
// "서리꽃 :조정래 장편소설" + vol 2 -> "서리꽃 2권 :조정래 장편소설" (부제를 떼도 권이 남게)
function withVol(title, vol) {
  const l = volLabel(vol)
  if (!l || !title) return title
  const i = title.search(TITLE_CUT)
  const main = (i < 0 ? title : title.slice(0, i)).trim()
  const num = l.replace(/권$/, '')
  if (new RegExp(`(^|\\s)${num.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}권?$`).test(main)) return title // 제목에 이미 권 번호가 있음
  return i < 0 ? `${main} ${l}` : `${main} ${l}${title.slice(i)}`
}
// 같은 책(제목·저자·권까지 같은데 ISBN만 다른 판)이 목록에 두 번 나오지 않게 첫 번째만 남긴다.
// 권 번호를 아직 모르는 책(vol null)은 서리꽃 1·2권처럼 다른 권일 수 있어 합치지 않는다.
function dedupeSame(list) {
  const seen = new Set()
  const norm = (t) => (t || '').toLowerCase().replace(/[^가-힣a-z0-9]/g, '')
  return list.filter((b) => {
    const key = b.vol == null ? `isbn:${b.isbn13}` : `${norm(b.title)}|${norm(cleanAuthor(b.author))}|${b.vol}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
function cleanAuthor(a) {
  if (!a) return ''
  return a
    .split(/[;,]/)[0]
    .replace(/^(지은이|글|저자|원작|지음)\s*:\s*/, '')
    .replace(/\s*(지음|저|글|동화|그림|옮김)$/, '')
    .trim()
}
function firstIsbn(isbn) {
  return (isbn || '').split(/\s+/)[0]
}
// 검색엔진 로봇(구글이 화면을 그려 볼 때 등)이면 정보나루를 쓰는 함수를 부르지 않는다.
// 2026-11-23: 구글 로봇이 책 상세를 그리며 하루 정보나루 호출을 다 써서 수집·소장 확인이 막혔다.
const IS_BOT =
  typeof navigator !== 'undefined' &&
  (/bot|crawl|spider|slurp|yeti|daum|bingpreview|facebookexternalhit|headlesschrome|lighthouse|google-inspectiontool|googleother|mediapartners|feedfetcher|google-read-aloud|duplexweb|petalbot/i.test(navigator.userAgent || '') || navigator.webdriver === true)
// 정보나루 홈페이지 값 중 http가 빠진 것이 있어 링크가 책콕 안 주소로 잘못 열리는 것을 막는다
function hpUrl(u) {
  const v = (u || '').trim()
  if (!v) return ''
  return /^https?:\/\//i.test(v) ? v : `http://${v.replace(/^\/+/, '')}`
}
function demoLabel(prefs) {
  const age = AGE_OPTIONS.find((a) => a.id === prefs.age)?.label ?? ''
  const g = prefs.gender === 'all' ? '' : ` ${GENDER_LABEL[prefs.gender]}`
  return age + g
}

// 로컬 저장 (사생활 모드 등에서 막혀도 앱은 동작하게)
function load(key, fallback) {
  try {
    const v = localStorage.getItem(key)
    return v ? JSON.parse(v) : fallback
  } catch {
    return fallback
  }
}
function save(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* 저장 불가 환경은 무시 */
  }
}
// 기기 번호 (로그인이 없어서 기기마다 무작위 번호 하나를 만들어 둔다) — 좋아요 집계에 쓴다
function deviceId() {
  let id = load('chaekkok.device', null)
  if (!id || !/^[0-9a-f-]{36}$/.test(id)) {
    id =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random() * 16).toString(16))
    save('chaekkok.device', id)
  }
  return id
}
function useStored(key, fallback) {
  const [v, setV] = useState(() => load(key, fallback))
  useEffect(() => save(key, v), [key, v])
  return [v, setV]
}
// 홈 자료를 이 기기에 저장해 두고 다음에 열 때 먼저 보여 준다 (2026-12-04)
// 12/1처럼 DB가 멈춰도 빈 화면 대신 마지막으로 받은 목록을 보여 주고, 새 자료가 오면 바꾼다.
const SNAP_MAX_DAYS = 14
function snapGet(key) {
  try {
    const r = JSON.parse(localStorage.getItem(`chaekkok.snap.${key}`) || 'null')
    if (!r || !r.at || Date.now() - r.at > SNAP_MAX_DAYS * 86400000) return null
    return r
  } catch {
    return null
  }
}
function snapSet(key, v) {
  try {
    localStorage.setItem(`chaekkok.snap.${key}`, JSON.stringify({ at: Date.now(), v }))
  } catch {
    /* 저장 공간이 꽉 찼거나 막힌 환경 */
  }
}
// 서버 캐시(api/snap.js, 30분)에서 첫 화면 자료를 받는다. 실패하면 null → 예전처럼 Supabase에서 바로 받는다.
// (2026-12-11: 방문마다 DB에 10여 개 쿼리를 보내던 것을 줄임)
async function snapLoad(name) {
  try {
    const res = await fetch(`/api/snap?name=${name}`, { signal: AbortSignal.timeout(8000) })
    if (!res.ok) return null
    const j = await res.json()
    return j && j.data != null ? j.data : null
  } catch {
    return null
  }
}
const snapLabel = (at) => {
  const d = new Date(at)
  return `${d.getMonth() + 1}월 ${d.getDate()}일 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

// 화면 주소: /  /trend/탭  /book/ISBN  /keyword/단어  /rank/20대·서울  /wish  /my  /alerts  /hits  /search
// (책·키워드 주소는 검색 로봇이 각각 다른 페이지로 읽을 수 있게 #이 없는 진짜 주소로 쓴다)
const ROUTES = ['trend', 'book', 'keyword', 'wish', 'my', 'alerts', 'hits', 'search', 'library', 'draft', 'taste', 'rank', 'about']
function parsePath() {
  // 예전 주소(#/book/…)로 들어오면 새 주소로 바꿔 준다 (공유된 링크·알림 호환)
  if (window.location.hash.startsWith('#/')) {
    window.history.replaceState(null, '', window.location.hash.slice(1) || '/')
  }
  const parts = window.location.pathname.replace(/^\/+/, '').split('/')
  const name = ROUTES.includes(parts[0]) ? parts[0] : 'home'
  let param = null
  try {
    param = parts[1] ? decodeURIComponent(parts[1]) : null
  } catch (_e) {
    param = parts[1] || null
  }
  return { name, param }
}
const NAV_EVENT = 'chaekkok:nav'
const SITE_URL = 'https://chaekkok.vercel.app'
const DEFAULT_TITLE = typeof document !== 'undefined' ? document.title : '책콕'
// 화면마다 브라우저 제목과 대표 주소(canonical)를 맞춘다
function setPageMeta(title, path) {
  try {
    document.title = title || DEFAULT_TITLE
    const link = document.querySelector('link[rel="canonical"]')
    if (link) link.setAttribute('href', SITE_URL + (path || '/'))
  } catch (_e) {
    // 무시
  }
}
const go = (path) => {
  if (path === window.location.pathname + window.location.search) return
  window.history.pushState(null, '', path)
  window.dispatchEvent(new Event(NAV_EVENT))
}
function useRoute() {
  const [route, setRoute] = useState(parsePath)
  useEffect(() => {
    const on = () => {
      const next = parsePath()
      setRoute((prev) => {
        // 같은 화면 안 탭 전환이 아니면 맨 위로
        if (prev.name !== next.name || next.name === 'book' || next.name === 'keyword') window.scrollTo(0, 0)
        return next
      })
    }
    // 앱 안 링크(<a href="/…">)는 새로고침 없이 화면만 바꾼다
    const onClick = (e) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      const a = e.target.closest && e.target.closest('a[href]')
      if (!a || a.target || a.hasAttribute('download')) return
      const href = a.getAttribute('href')
      if (!href || !href.startsWith('/') || href.startsWith('//')) return
      e.preventDefault()
      go(href)
    }
    window.addEventListener('popstate', on)
    window.addEventListener(NAV_EVENT, on)
    document.addEventListener('click', onClick)
    return () => {
      window.removeEventListener('popstate', on)
      window.removeEventListener(NAV_EVENT, on)
      document.removeEventListener('click', onClick)
    }
  }, [])
  return route
}

/* ================= 모션 도우미 ================= */

// '동작 줄이기'를 켠 기기에서는 애니메이션 없이 바로 최종 값을 보여준다
// PC·노트북처럼 넓은 화면인지 (이 폭부터 왼쪽 메뉴 레이아웃)
const WIDE_Q = '(min-width: 1100px)'
function useWide() {
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(WIDE_Q).matches)
  useEffect(() => {
    const m = window.matchMedia?.(WIDE_Q)
    if (!m) return
    const f = () => setWide(m.matches)
    f()
    m.addEventListener?.('change', f)
    return () => m.removeEventListener?.('change', f)
  }, [])
  return wide
}

const reduceMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

// 숫자가 0부터 올라가는 카운트업 (key가 바뀌면 다시 시작)
function useCountUp(key, ms = 1100) {
  const [p, setP] = useState(() => (reduceMotion() ? 1 : 0))
  useEffect(() => {
    if (reduceMotion()) return setP(1)
    let raf
    let start = null
    setP(0)
    const tick = (t) => {
      if (start == null) start = t
      const k = Math.min(1, (t - start) / ms)
      setP(1 - Math.pow(1 - k, 3))
      if (k < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [key, ms])
  return p
}

// 애니메이션 시작 시점을 엇갈리게 (목록이 길면 앞쪽 몇 개만)
const delay = (i, base = 0, step = 0.05, max = 10) => ({ animationDelay: `${base + Math.min(i, max) * step}s` })

// 책별 최신 트렌드 단계·이유 (book_state). 목록·상세 어디서든 꺼내 쓴다.
const StateCtx = createContext(new Map())
const useBookState = (isbn) => useContext(StateCtx).get(isbn)

const STAGES = ['포착', '떠오름', '확산', '스테디']
const STAGE_TONE = { 포착: 'spot', 떠오름: 'rise', 확산: 'spread', 스테디: 'steady' }

function StageBadge({ stage }) {
  if (!stage) return null
  return <span className={`stage stage--${STAGE_TONE[stage] || 'steady'}`}>{stage}</span>
}

function fmtDate(d) {
  if (!d) return ''
  const [, m, day] = String(d).split('-')
  return `${Number(m)}월 ${Number(day)}일`
}

function Eyebrow({ children, tone }) {
  return <span className={`eyebrow${tone ? ' eyebrow--' + tone : ''}`}>{children}</span>
}

function Delta({ value }) {
  return (
    <span className="delta num">
      <svg width="9" height="9" viewBox="0 0 10 10" aria-hidden="true">
        <path d="M5 1l4 7H1z" fill="currentColor" />
      </svg>
      {value}
    </span>
  )
}

/* ================= 아이콘 ================= */

const GINKGO_LEAF = 'M12 15.8C11 13 5.9 9.8 2.8 8C2.2 7.2 2.4 6.1 3.3 5.4C5.4 3.8 8.4 2.9 10.7 3L12 5.3L13.3 3C15.6 2.9 18.6 3.8 20.7 5.4C21.6 6.1 21.8 7.2 21.2 8C18.1 9.8 13 13 12 15.8Z'
const Icon = {
  taste: (on) => (
    <svg width="22" height="22" viewBox="0 0 24 24" fill={on ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 20s-7-4.4-7-10a4 4 0 017-2.6A4 4 0 0119 10c0 5.6-7 10-7 10z" />
    </svg>
  ),
  gear: () => (
    <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z" />
    </svg>
  ),
  menu: () => (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M5 7h14M5 12h14M5 17h14" /></svg>
  ),
  home: (on) => (
    <svg width="22" height="22" viewBox="0 0 24 24" fill={on ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true"><path d="M4 10l8-6 8 6v10H4z" /></svg>
  ),
  trend: (on) => (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={on ? 2.6 : 2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 17l6-6 4 4 8-8" /><path d="M15 7h6v6" /></svg>
  ),
  // 콕(은행잎): 꺼짐 = 윤곽선, 켜짐 = 노랗게 차오름
  ginkgo: (on, size = 22) => (
    <svg className={`ginkgo${on ? ' is-on' : ''}`} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={on ? '#A8341F' : 'currentColor'} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {on && <path className="ginkgo__fill" d={GINKGO_LEAF} fill="#C2412D" stroke="none" />}
      {on && <path className="ginkgo__veins" d="M12 14.4V7.4M12 14.2 6.6 7.6M12 14.2 17.4 7.6" stroke="#F2C9C0" strokeWidth=".9" />}
      <path d={GINKGO_LEAF} />
      <path d="M12 15.8C12.1 17.8 11.8 19.7 11.1 21.5" />
    </svg>
  ),
  bell: (dot) => (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 10a6 6 0 0112 0c0 5 2 6.5 2 6.5H4S6 15 6 10z" />
      <path d="M10 20a2.2 2.2 0 004 0" />
      {dot && <circle cx="18.5" cy="5.5" r="3.2" fill="#ff4d5e" stroke="#fff" strokeWidth="1.6" />}
    </svg>
  ),
  user: (on) => (
    <svg width="22" height="22" viewBox="0 0 24 24" fill={on ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="8" r="4" /><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" /></svg>
  ),
  back: () => (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6" /></svg>
  ),
  chev: (dir = 'right') => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={dir === 'left' ? 'M15 6l-6 6 6 6' : 'M9 6l6 6-6 6'} /></svg>
  ),
  search: () => (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-4-4" /></svg>
  ),
  filter: () => (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4" /></svg>
  ),
}

/* ================= 공통 컴포넌트 ================= */

// http 표지(국립중앙도서관 등)는 https 사이트에서 막히므로 https로 바꾸고, 실패하면 이미지 프록시로 재시도
function coverCandidates(src) {
  if (!src) return []
  if (src.startsWith('http://')) {
    const rest = src.slice(7)
    return ['https://' + rest, 'https://wsrv.nl/?url=' + encodeURIComponent(rest)]
  }
  return [src]
}
function Cover({ src, alt, className = '', title }) {
  const list = useMemo(() => coverCandidates(src), [src])
  const [i, setI] = useState(0)
  useEffect(() => setI(0), [src])
  if (i >= list.length)
    return (
      <span className={`cover cover--empty ${className}`} aria-hidden="true">
        {title && <span className="cover__title">{shortTitle(title)}</span>}
      </span>
    )
  return (
    <img
      key={list[i]}
      src={list[i]}
      alt={alt}
      className={`cover ${className}`}
      loading="lazy"
      draggable="false"
      onError={() => setI((n) => n + 1)}
    />
  )
}

const NAV_ITEMS = [
  { id: 'home', label: '홈', icon: Icon.home, path: '/' },
  { id: 'trend', label: '트렌드', icon: Icon.trend, path: '/trend' },
  { id: 'taste', label: '취향', icon: Icon.taste, path: '/taste' },
  { id: 'wish', label: '콕', icon: Icon.ginkgo, path: '/wish' },
  { id: 'my', label: '마이', icon: Icon.user, path: '/my' },
]

// 넓은 화면 전용 왼쪽 메뉴 (폰에서는 CSS로 숨기고 하단 탭을 쓴다)
function SideNav({ current, unread, mini, onToggle }) {
  return (
    <aside className="sidenav">
      <div className="sidenav__head">
        <a className="logo sidenav__logo" href="/" aria-label="책콕 홈">
          책콕
          <i className="logo__dot" aria-hidden="true" />
        </a>
        <button type="button" className="iconbtn sidenav__toggle" onClick={onToggle} aria-expanded={!mini} aria-label={mini ? '메뉴 펼치기' : '메뉴 접기'} title={mini ? '메뉴 펼치기' : '메뉴 접기'}>
          {Icon.menu()}
        </button>
      </div>
      {mini ? (
        <a className="sidenav__search" href="/search" title="책 검색" aria-label="책 검색">
          {Icon.search()}
        </a>
      ) : (
        <SideSearch />
      )}
      <nav className="sidenav__menu" aria-label="주요 메뉴">
        {NAV_ITEMS.map((it) => {
          const on = it.id === current
          return (
            <a key={it.id} href={it.path} className={`sidenav__item${on ? ' is-on' : ''}`} aria-current={on ? 'page' : undefined} title={it.label}>
              <span className="sidenav__icon">{it.icon(on)}</span>
              <span>{it.label}</span>
            </a>
          )
        })}
      </nav>
      <div className="sidenav__foot">
        <a className={`sidenav__alert${unread ? ' has-new' : ''}${current === 'alerts' ? ' is-on' : ''}`} href="/alerts" title="알림" aria-label={unread ? `알림 ${unread}개` : '알림'}>
          {Icon.bell(unread > 0)}
          <span>알림{unread ? ` ${unread}` : ''}</span>
        </a>
        <span className="sub small">{DATE_LABEL} 데이터</span>
      </div>
    </aside>
  )
}

function BottomNav({ current }) {
  const items = NAV_ITEMS
  return (
    <nav className="tabbar" aria-label="주요 메뉴">
      {items.map((it) => {
        const on = it.id === current
        return (
          <a key={it.id} href={it.path} className={`tabbar__item${on ? ' is-on' : ''}`} aria-current={on ? 'page' : undefined}>
            <span className={`tabbar__icon${on ? ' hop' : ''}`}>{it.icon(on)}</span>
            <span>{it.label}</span>
          </a>
        )
      })}
    </nav>
  )
}

function BookRow({ rank, book, value, valueTone, order = 0 }) {
  const st = useBookState(book.isbn13)
  return (
    <a className="row rise" style={delay(order, 0.05, 0.04)} href={`/book/${encodeURIComponent(book.isbn13)}`}>
      {rank != null && <span className={`row__rank num${rank === 1 ? ' is-first' : ''}${rank <= 3 ? ' is-top' : ''}`}>{rank}</span>}
      <Cover src={book.cover_url} alt="" className="row__cover" title={book.title} />
      <span className="row__info">
        <span className="row__title">{book.displayTitle || shortTitle(book.title)}</span>
        <span className="row__meta">
          {book.categoryLabel} · {cleanAuthor(book.author)}
          {book.editions > 1 ? ` · 판본 ${book.editions}개` : ''}
        </span>
        {st?.reason && (
          <span className="row__reason">
            <StageBadge stage={st.stage} />
            <span>{st.reason}</span>
          </span>
        )}
      </span>
      {valueTone === 'up' ? (
        <Delta value={String(value).replace('▲', '')} />
      ) : (
        <span className={`row__value num${valueTone ? ' row__value--' + valueTone : ''}`}>{value}</span>
      )}
    </a>
  )
}

function Loading() {
  return <p className="state">불러오는 중이에요…</p>
}

/* ================= 홈 ================= */

const keywordHref = (w) => `/keyword/${encodeURIComponent(w)}`

function KeywordHero({ keywords }) {
  const [wiggle, setWiggle] = useState(null)
  if (!keywords || keywords.words.length === 0) return null
  const [top, ...rest] = keywords.words
  const letters = [...top.word]
  const after = 0.25 + letters.length * 0.12
  // 살짝 흔들고 나서 키워드 페이지로
  const open = (e, w) => {
    e.preventDefault()
    setWiggle(w)
    setTimeout(() => go(`/keyword/${encodeURIComponent(w)}`), 220)
  }
  return (
    <section className="kw">
      <span className="kw__label pop" style={{ animationDelay: '0.05s' }}>
        <i aria-hidden="true" />
        {keywords.monthLabel}의 키워드
      </span>
      <h2 className="kw__heading">
      <a className={`kw__main${wiggle === top.word ? ' jelly' : ''}`} href={keywordHref(top.word)} onClick={(e) => open(e, top.word)} aria-label={`${top.word} 관련 책 보기`}>
        <span className="kw__mark grow" style={{ animationDelay: `${after}s` }} aria-hidden="true" />
        {letters.map((ch, i) => (
          <span key={i} className="drop" style={{ animationDelay: `${0.15 + i * 0.12}s` }} aria-hidden="true">
            {ch}
          </span>
        ))}
      </a>
      </h2>
      <p className="kw__desc rise" style={{ animationDelay: `${after + 0.1}s` }}>
        요즘 뜨는 책{top.books ? <> <b className="hl">{top.books}권</b></> : ''}에서
        <br />
        가장 많이 나온 단어예요 · 누르면 관련 책을 보여줘요
      </p>
      <div className="kw__tags">
        {rest.slice(0, 8).map((k, i) => (
          <a
            key={k.word}
            href={keywordHref(k.word)}
            className={`tag tag--btn pop${i < 3 ? ' tag--strong' : ''}`}
            style={delay(i, after + 0.15, 0.06)}
            onClick={(e) => open(e, k.word)}
          >
            <span className={wiggle === k.word ? 'jelly' : ''}>
              <span className="tag__hash">#</span>
              {k.word}
            </span>
          </a>
        ))}
      </div>
    </section>
  )
}

function Carousel({ books }) {
  const stateMap = useContext(StateCtx)
  const n = books.length
  const [idx, setIdx] = useState(0)
  const start = useRef(null)
  const swiped = useRef(false)
  const move = (to) => setIdx(((to % n) + n) % n)
  if (n === 0) return null
  const cur = books[Math.min(idx, n - 1)]
  const curState = stateMap.get(cur?.isbn13)

  const onDown = (e) => {
    start.current = e.clientX
    swiped.current = false
  }
  const onUp = (e) => {
    if (start.current == null) return
    const dx = e.clientX - start.current
    start.current = null
    if (Math.abs(dx) > 30) {
      swiped.current = true
      move(dx < 0 ? idx + 1 : idx - 1)
    }
  }

  return (
    <section className="card rise" style={{ animationDelay: '0.5s' }}>
      <div className="card__head">
        <div className="titlegroup">
          <Eyebrow>TODAY&apos;S KOK</Eyebrow>
          <h2 className="h2 display">
            오늘의 콕 <em>TOP {n}</em>
          </h2>
        </div>
        <span className="sub">밀어서 넘기기 →</span>
      </div>
      <div className="carousel" onPointerDown={onDown} onPointerUp={onUp} onPointerCancel={() => (start.current = null)}>
        {books.map((b, i) => {
          let o = (i - idx + n) % n
          if (o > n / 2) o -= n
          const a = Math.abs(o)
          const scale = [1, 0.78, 0.6][Math.min(a, 2)]
          const x = [0, 98, 162][Math.min(a, 2)] * Math.sign(o)
          const rot = [0, 7, 11][Math.min(a, 2)] * Math.sign(o)
          const onClick = () => {
            if (swiped.current) {
              swiped.current = false
              return
            }
            if (o === 0) go(`/book/${encodeURIComponent(b.isbn13)}`)
            else move(i)
          }
          return (
            <button
              key={b.isbn13}
              className={`carousel__card${o === 0 ? ' is-center' : ''}`}
              style={{ transform: `translateX(${x}px) scale(${scale}) rotate(${rot}deg)`, zIndex: 10 - a, opacity: a >= 2 ? 0.5 : 1 }}
              onClick={onClick}
              aria-label={o === 0 ? `${shortTitle(b.title)} 상세 보기` : `${i + 1}위 ${shortTitle(b.title)}`}
            >
              <span className={`carousel__inner${o === 0 ? ' bob' : ''}`}>
                <Cover src={b.cover_url} alt="" className="carousel__cover" title={b.title} />
                <span className="spine" aria-hidden="true" />
                {o === 0 && <span className="carousel__rank pop num">{i + 1}</span>}
              </span>
            </button>
          )
        })}
      </div>
      <div className="carousel__caption pop" key={idx}>
        <strong>{shortTitle(cur.title)}</strong>
        <span>
          {cleanAuthor(cur.author)} · <b className="num">{cur.score ?? '-'}</b>
          <small>점</small>
        </span>
        {curState?.reason && (
          <span className="carousel__reason">
            <StageBadge stage={curState.stage} />
            {curState.reason}
          </span>
        )}
      </div>
      <div className="carousel__nav">
        <button className="round" onClick={() => move(idx - 1)} aria-label="이전 책">{Icon.chev('left')}</button>
        <div className="dots">
          {books.map((b, i) => (
            <span key={b.isbn13} className={`dot${i === idx ? ' is-on' : ''}`} />
          ))}
        </div>
        <button className="round" onClick={() => move(idx + 1)} aria-label="다음 책">{Icon.chev('right')}</button>
      </div>
    </section>
  )
}

function TopGrid({ books }) {
  if (!books.length) return null
  return (
    <section className="card topgrid">
      <div className="card__head">
        <div className="titlegroup">
          <Eyebrow>TODAY&apos;S KOK</Eyebrow>
          <h2 className="h2 display">
            오늘의 콕 <em>TOP {books.length}</em>
          </h2>
          <span className="sub">여러 신호를 합쳐 지금 가장 빠르게 뜨는 책이에요</span>
        </div>
        <a className="sub" href="/trend">
          트렌드 전체 보기 →
        </a>
      </div>
      <div className="topgrid__list">
        {books.map((b, i) => (
          <GalleryItem key={b.isbn13} book={b} rank={i + 1} value={['']} />
        ))}
      </div>
    </section>
  )
}

// 책냥이: 책콕 고양이. 삐뚤빼뚤 쌓인 책 위에 엎드려 자며 꼬리를 살랑인다.
// svg 아래 끝 = 맨 아래 책의 바닥이라, 선 위에 bottom 0으로 놓으면 책이 선에 딱 붙는다.
function KokCat({ className = '' }) {
  return (
    <svg className={`kokcat ${className}`} viewBox="0 0 200 156" role="img" aria-label="책 위에서 자는 책냥이" focusable="false">
      <rect x="6" y="139" width="188" height="17" rx="3" fill="#1c2b48" />
      <rect x="18" y="146" width="164" height="2" fill="#fff" opacity=".3" />
      <rect x="20" y="124" width="160" height="15" rx="3" fill="#fff" stroke="#141414" strokeWidth="2.5" transform="rotate(-1.6 100 131)" />
      <rect x="12" y="107" width="172" height="17" rx="3" fill="#1f4a38" transform="rotate(1.8 98 115)" />
      <rect x="24" y="114" width="148" height="2" fill="#fff" opacity=".3" transform="rotate(1.8 98 115)" />
      <rect x="28" y="91" width="148" height="16" rx="3" fill="#d7d7d4" transform="rotate(-2.4 102 99)" />
      <path d="M148 98 L148 128 L153 123 L158 128 L158 97 Z" fill="#c2412d" />
      <path className="kokcat__tail" d="M154 84 C186 88 196 66 180 54" fill="none" stroke="#141414" strokeWidth="11" strokeLinecap="round" />
      <g className="kokcat__body">
        <path d="M20 93 C12 55 48 29 92 31 C136 33 164 57 160 93 Z" fill="#141414" />
        <circle cx="42" cy="57" r="28" fill="#141414" />
        <path d="M20 41 L22 11 L40 33 Z M48 31 L64 9 L66 41 Z" fill="#141414" />
        <path d="M28 61 q6 6 12 0 M46 61 q6 6 12 0" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" />
      </g>
    </svg>
  )
}

// 홈의 책냥이: 노란 스탠드 불빛(가끔 깜빡) 아래 책 더미 위에서 자고, 옆 머그잔에서 김이 모락모락
function KokCatScene({ className = '' }) {
  return (
    <svg className={`kokscene ${className}`} viewBox="30 100 520 420" role="img" aria-label="스탠드 불빛 아래 책 더미 위에서 자는 책냥이" focusable="false">
      <defs>
        <linearGradient id="kokLight" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffd666" stopOpacity=".75" />
          <stop offset="1" stopColor="#ffe9a8" stopOpacity=".25" />
        </linearGradient>
      </defs>
      <g className="kokscene__light">
        <polygon points="250,178 330,178 470,520 110,520" fill="url(#kokLight)" />
        <ellipse cx="290" cy="184" rx="34" ry="7" fill="#ffd23f" />
      </g>
      <rect x="60" y="508" width="90" height="12" rx="6" fill="#141414" />
      <path d="M105 508 L150 300 L262 168" fill="none" stroke="#141414" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="150" cy="300" r="9" fill="#141414" />
      <path d="M236 128 L344 128 L366 186 L214 186 Z" fill="#1f4a38" />
      <rect x="270" y="112" width="40" height="18" rx="4" fill="#1f4a38" />
      <rect x="190" y="472" width="250" height="48" rx="4" fill="#1c2b48" />
      <rect x="204" y="482" width="222" height="3" fill="#fff" opacity=".35" />
      <rect x="206" y="428" width="222" height="44" rx="4" fill="#fff" stroke="#141414" strokeWidth="3" transform="rotate(-1.5 317 450)" />
      <rect x="222" y="440" width="30" height="20" fill="#e4e4e2" transform="rotate(-1.5 317 450)" />
      <rect x="182" y="388" width="236" height="40" rx="4" fill="#1f4a38" transform="rotate(1.6 300 408)" />
      <rect x="196" y="398" width="208" height="3" fill="#fff" opacity=".35" transform="rotate(1.6 300 408)" />
      <rect x="214" y="352" width="196" height="36" rx="4" fill="#d7d7d4" transform="rotate(-2 312 370)" />
      <path d="M372 356 L372 446 L380 438 L388 446 L388 354 Z" fill="#c2412d" />
      <path className="kokscene__tail" d="M376 344 C404 348 412 330 398 318" fill="none" stroke="#141414" strokeWidth="12" strokeLinecap="round" />
      <g className="kokscene__body">
        <path d="M240 354 C232 316 268 290 312 292 C356 294 384 318 380 354 Z" fill="#141414" />
        <circle cx="262" cy="318" r="28" fill="#141414" />
        <path d="M240 302 L242 272 L260 294 Z M268 292 L284 270 L286 302 Z" fill="#141414" />
        <path d="M248 322 q6 6 12 0 M266 322 q6 6 12 0" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" />
      </g>
      <g className="kokscene__z">
        <text x="300" y="262" fontFamily="'Noto Serif KR', serif" fontSize="26" fill="#8c8c89">z</text>
        <text x="322" y="236" fontFamily="'Noto Serif KR', serif" fontSize="20" fill="#b9b9b5">z</text>
      </g>
      <rect x="452" y="456" width="56" height="64" rx="8" fill="#fff" stroke="#141414" strokeWidth="3" />
      <path d="M508 472 c22 0 22 30 0 30" fill="none" stroke="#141414" strokeWidth="3" />
      <path className="kokscene__steam" d="M470 444 c-8 -12 8 -18 0 -30" fill="none" stroke="#b9b9b5" strokeWidth="3" strokeLinecap="round" />
      <path className="kokscene__steam kokscene__steam--2" d="M490 444 c-8 -12 8 -18 0 -30" fill="none" stroke="#b9b9b5" strokeWidth="3" strokeLinecap="round" />
    </svg>
  )
}

// 키워드 페이지: 책냥이가 도도하게 걸어오다 기지개를 켜고, 끝의 스탠드 아래 책 더미로 가서 자리 잡는다 (한 번만)
function CatWalk() {
  return (
    <div className="catwalk" aria-hidden="true">
      <div className="catwalk__lane">
        <div className="catwalk__walker">
          <svg viewBox="0 0 124 84" className="catwalk__svg">
            <g className="cw-walk">
              <path className="cw-tail" d="M32 40 C14 34 12 14 22 4" fill="none" stroke="#141414" strokeWidth="8" strokeLinecap="round" />
              <rect className="cw-leg cw-leg--a" x="30" y="48" width="7" height="34" rx="3.5" fill="#141414" />
              <rect className="cw-leg cw-leg--b" x="41" y="48" width="7" height="34" rx="3.5" fill="#141414" />
              <rect className="cw-leg cw-leg--b" x="73" y="48" width="7" height="34" rx="3.5" fill="#141414" />
              <rect className="cw-leg cw-leg--a" x="84" y="48" width="7" height="34" rx="3.5" fill="#141414" />
              <g className="cw-bob">
                <ellipse cx="58" cy="44" rx="32" ry="15" fill="#141414" />
                <circle cx="94" cy="30" r="14" fill="#141414" />
                <path d="M84 21 L86 4 L96 17 Z M98 17 L107 3 L108 22 Z" fill="#141414" />
                <ellipse cx="100" cy="28" rx="2.6" ry="3.3" fill="#fff" />
              </g>
            </g>
            <g className="cw-stretch">
              <path d="M30 34 C20 22 24 6 36 2" fill="none" stroke="#141414" strokeWidth="8" strokeLinecap="round" />
              <rect x="30" y="38" width="7" height="44" rx="3.5" fill="#141414" />
              <rect x="40" y="38" width="7" height="44" rx="3.5" fill="#141414" />
              <ellipse cx="60" cy="50" rx="33" ry="13" fill="#141414" transform="rotate(16 60 50)" />
              <path d="M84 66 L118 80" stroke="#141414" strokeWidth="7" strokeLinecap="round" />
              <path d="M80 70 L112 82" stroke="#141414" strokeWidth="7" strokeLinecap="round" />
              <circle cx="96" cy="62" r="13" fill="#141414" />
              <path d="M86 54 L86 38 L96 50 Z M100 50 L108 37 L109 56 Z" fill="#141414" />
              <path d="M95 63 q4 4 8 0" fill="none" stroke="#fff" strokeWidth="2.5" strokeLinecap="round" />
            </g>
          </svg>
        </div>
      </div>
      <KokCatScene className="catwalk__scene" />
    </div>
  )
}

// ===== 홈 (단정한 서점, 2026-11-20) =====
// 대표 책 1권 → 오늘의 서가 → 대출 급상승 → 도서관(초록)·서점(남색) → 키워드 · 취향 찾기 → 사람들이 고른 책
function PSec({ title, note, more, children, className = '', cat }) {
  return (
    <section className={`psec ${className}`}>
      <div className="psec__head">
        {cat && <KokCatScene className="kokscene--head" />}
        <h2>{title}</h2>
        {more ? (
          <a href={more.href} className="psec__more">
            {more.label}
          </a>
        ) : (
          note && <span>{note}</span>
        )}
      </div>
      {children}
    </section>
  )
}

function Featured({ book }) {
  const st = useBookState(book.isbn13)
  const href = `/book/${encodeURIComponent(book.isbn13)}`
  const line = [st?.rank_now != null && st?.cat ? `${st.cat} 대출 순위 ${st.rank_now}위` : null, st?.reason].filter(Boolean).join(' · ')
  return (
    <section className="feat">
      <a className="feat__stage" href={href}>
        <Cover src={book.cover_url} alt={shortTitle(book.title)} className="feat__cover" title={book.title} />
      </a>
      <div className="feat__text">
        <p className="feat__label">
          <span className="num">01</span> · {DATE_LABEL} 1위{st?.stage ? <b> · {st.stage}</b> : null}
        </p>
        <h1 className="feat__title">
          <a href={href}>{shortTitle(book.title)}</a>
        </h1>
        <p className="feat__by">
          {cleanAuthor(book.author)}
          {book.publisher ? ` · ${book.publisher}` : ''}
        </p>
        {line && <p className="feat__why">{line}</p>}
        <div className="feat__go">
          <a className="pbtn pbtn--lib" href={href + '#lib'}>
            도서관에서 빌리기
          </a>
          <a className="pbtn pbtn--shop" href={href + '#buy'}>
            서점에서 사기
          </a>
        </div>
      </div>
    </section>
  )
}

// 폰 홈: TOP 5가 돌아가며 나오는 회전 진열 (4초마다 넘어가고, 밀어서·눌러서도 넘김)
function TopCarousel({ books, wide = false }) {
  const stateMap = useContext(StateCtx)
  const n = books.length
  const [idx, setIdx] = useState(0)
  const [hold, setHold] = useState(false)
  const start = useRef(null)
  const swiped = useRef(false)
  const move = (to) => setIdx(((to % n) + n) % n)
  useEffect(() => {
    if (n < 2 || hold) return
    const t = setInterval(() => setIdx((i) => (i + 1) % n), 4000)
    return () => clearInterval(t)
  }, [n, hold])
  if (n === 0) return null
  const cur = books[Math.min(idx, n - 1)]
  const st = stateMap.get(cur?.isbn13)
  const href = `/book/${encodeURIComponent(cur.isbn13)}`
  const onDown = (e) => {
    start.current = e.clientX
    swiped.current = false
    setHold(true)
  }
  const onUp = (e) => {
    if (start.current == null) return
    const dx = e.clientX - start.current
    start.current = null
    if (Math.abs(dx) > 30) {
      swiped.current = true
      move(dx < 0 ? idx + 1 : idx - 1)
    }
  }
  return (
    <div className="tcar">
      <div className="tcar__stage" onPointerDown={onDown} onPointerUp={onUp} onPointerCancel={() => (start.current = null)}>
        {books.map((b, i) => {
          let o = (i - idx + n) % n
          if (o > n / 2) o -= n
          const a = Math.abs(o)
          const scale = [1, 0.74, 0.56][Math.min(a, 2)]
          const x = (wide ? [0, 230, 410] : [0, 104, 172])[Math.min(a, 2)] * Math.sign(o)
          const onClick = () => {
            if (swiped.current) {
              swiped.current = false
              return
            }
            if (o === 0) go(`/book/${encodeURIComponent(b.isbn13)}`)
            else move(i)
          }
          return (
            <button
              key={b.isbn13}
              className={`tcar__card${o === 0 ? ' is-center' : ''}`}
              style={{ transform: `translateX(${x}px) scale(${scale})`, zIndex: 10 - a, opacity: a >= 2 ? 0.45 : a === 1 ? 0.85 : 1 }}
              onClick={onClick}
              aria-label={o === 0 ? `${i + 1}위 ${shortTitle(b.title)} 상세 보기` : `${i + 1}위 ${shortTitle(b.title)}`}
            >
              <Cover src={b.cover_url} alt="" className="tcar__cover" title={b.title} />
            </button>
          )
        })}
      </div>
      <div className="tcar__text" key={idx}>
        <p className="feat__label">
          <span className="num">{String(idx + 1).padStart(2, '0')}</span> · {DATE_LABEL} {idx + 1}위{st?.stage ? <b> · {st.stage}</b> : null}
        </p>
        <h3 className="tcar__title">
          <a href={href}>{shortTitle(cur.title)}</a>
        </h3>
        <p className="feat__by">
          {cleanAuthor(cur.author)}
          {cur.publisher ? ` · ${cur.publisher}` : ''}
        </p>
        {st?.reason && <p className="tcar__why">{st.reason}</p>}
      </div>
      <div className="tcar__nav">
        <button onClick={() => (setHold(true), move(idx - 1))} aria-label="이전 책">
          {Icon.chev('left')}
        </button>
        <div className="tcar__dots">
          {books.map((b, i) => (
            <button key={b.isbn13} className={i === idx ? 'is-on' : ''} onClick={() => (setHold(true), move(i))} aria-label={`${i + 1}위`} />
          ))}
        </div>
        <button onClick={() => (setHold(true), move(idx + 1))} aria-label="다음 책">
          {Icon.chev('right')}
        </button>
      </div>
      <div className="feat__go">
        <a className="pbtn pbtn--lib" href={href + '#lib'}>
          도서관에서 빌리기
        </a>
        <a className="pbtn pbtn--shop" href={href + '#buy'}>
          서점에서 사기
        </a>
      </div>
    </div>
  )
}

function ShelfItem({ book, num }) {
  const st = useBookState(book.isbn13)
  return (
    <a className="shelfi" href={`/book/${encodeURIComponent(book.isbn13)}`}>
      <Cover src={book.cover_url} alt="" className="shelfi__cover" title={book.title} />
      {num != null && <span className="shelfi__num num">{String(num).padStart(2, '0')}</span>}
      <b className="shelfi__title">{shortTitle(book.title)}</b>
      <span className="shelfi__by">
        {cleanAuthor(book.author)}
        {st?.stage ? ` · ${st.stage}` : book.categoryLabel ? ` · ${book.categoryLabel}` : ''}
      </span>
    </a>
  )
}

function RiseList({ books }) {
  return (
    <ol className="plist">
      {books.map((b, i) => (
        <li key={b.isbn13}>
          <a href={`/book/${encodeURIComponent(b.isbn13)}`}>
            <span className="plist__n num">{i + 1}</span>
            <Cover src={b.cover_url} alt="" className="plist__cover" title={b.title} />
            <span className="plist__t">
              <b>{shortTitle(b.title)}</b>
              <small>
                {cleanAuthor(b.author)}
                {b.categoryLabel ? ` · ${b.categoryLabel}` : ''}
              </small>
            </span>
            {b.rank_diff > 0 && <span className="plist__up num">▲{b.rank_diff}</span>}
          </a>
        </li>
      ))}
    </ol>
  )
}

// 도서관 면 (초록): 고른 지역 공공도서관에서 순위가 오른 책 + 내 도서관
function LibPanel({ libs }) {
  const [region, setRegion] = useStored('chaekkok.region', regionOfAddr(libs[0]?.address))
  const [rows, setRows] = useState(null)
  useEffect(() => {
    if (!region) return setRows(null)
    let off = false
    setRows(null)
    supabase
      .from('v_region_books')
      .select('isbn13,rank,prev_rank,rank_diff,new_entry,region_count,region_total,snapshot_date,prev_date,title,author,cover_url,class_name,addition_symbol')
      .eq('region', region)
      .limit(100)
      .then(({ data }) => !off && setRows(data || []))
    return () => {
      off = true
    }
  }, [region])
  const name = REGION_LIST.find(([c]) => c === region)?.[1]
  const picks = (rows || [])
    .filter((b) => !(b.addition_symbol || '').startsWith('7') && (b.rank_diff > 0 || b.new_entry))
    .sort((a, b) => (b.new_entry ? 100 - b.rank : b.rank_diff) - (a.new_entry ? 100 - a.rank : a.rank_diff))
    .slice(0, 4)
  return (
    <section className="ppanel ppanel--lib">
      <div className="ppanel__top">
        <span className="ppanel__kind">도서관</span>
        <label className="ppanel__select">
          <span className="sr-only">지역</span>
          <select value={region || ''} onChange={(e) => setRegion(e.target.value || null)}>
            <option value="">지역 선택</option>
            {REGION_LIST.map(([c, n]) => (
              <option key={c} value={c}>
                {n}
              </option>
            ))}
          </select>
        </label>
      </div>
      <h3>{name ? `${name} 도서관에서 요즘 많이 빌리는 책` : '우리 동네 도서관에서 요즘 많이 빌리는 책'}</h3>
      <p className="ppanel__sub">{name ? `${name} 공공도서관 인기대출 순위에서 지난번보다 오른 책` : '지역을 고르면 그 지역 공공도서관에서 순위가 오르는 책을 보여 드려요'}</p>
      {region && rows === null && <p className="ppanel__sub">불러오는 중이에요…</p>}
      {picks.length > 0 && (
        <div className="ppanel__books">
          {picks.map((b) => (
            <a key={b.isbn13} href={`/book/${encodeURIComponent(b.isbn13)}`}>
              <Cover src={b.cover_url} alt="" className="ppanel__cover" title={b.title} />
              <b>{shortTitle(b.title)}</b>
              <small>
                {cleanAuthor(b.author)} · {b.new_entry ? 'NEW' : `▲${b.rank_diff}`}
              </small>
            </a>
          ))}
        </div>
      )}
      {region && rows && picks.length === 0 && <p className="ppanel__sub">아직 비교할 기록이 부족해요. 며칠 뒤에 다시 보여 드릴게요.</p>}
      <div className="ppanel__foot">
        {RANK_REGIONS.some((r) => r.code === region) && <a href={rankHref(name)}>{name} 인기 책 100위 →</a>}
        {libs.length > 0 ? (
          libs.slice(0, 3).map((l) => (
            <a key={l.libCode} href={`/library/${l.libCode}`}>
              {l.name} 인기 책 · 운영시간 →
            </a>
          ))
        ) : (
          <a href="/my">내 도서관 정하고 대출 가능 여부 보기 →</a>
        )}
      </div>
    </section>
  )
}

// 지역 면 (남색, 2026-11-26): 대한민국 지도. 지역에 마우스를 올리면 그 지역 인기 책 3권, 누르면 30위까지 목록.
// 자료: 정보나루 지역별 인기대출(region_popular) → v_region_map (지역마다 자기 최신 날짜의 30위까지)
// 강원(32)·전북(35)은 정보나루 지역 인기대출이 비어 있다 (11-26 확인: 32·35는 결과 0건, 51·52는 '지역코드를 확인'). 지도에는 점선으로.
const REGION_NO_DATA = new Set(['32', '35'])
function RegionMapPanel() {
  const [shape, setShape] = useState(null)
  const [rows, setRows] = useState(null)
  const [sel, setSel] = useStored('chaekkok.region', '11')
  const [hover, setHover] = useState(null) // { code, x, y }
  const wrapRef = useRef(null)
  const listRef = useRef(null)
  useEffect(() => {
    let off = false
    import('./koreaMap.js').then((m) => !off && setShape(m))
    supabase
      .from('v_region_map')
      .select('region,rank,isbn13,title,author,cover_url,addition_symbol')
      .order('rank')
      .limit(1000)
      .then(({ data }) => !off && setRows(data || []))
    return () => {
      off = true
    }
  }, [])
  const byRegion = useMemo(() => {
    const m = {}
    for (const r of rows || []) {
      if ((r.addition_symbol || '').startsWith('7')) continue // 어린이 책은 뺀다 (다른 면과 같게)
      ;(m[r.region] ||= []).push(r)
    }
    return m
  }, [rows])
  const nameOf = (c) => REGION_LIST.find(([k]) => k === c)?.[1] || ''
  const onMove = (code) => (e) => {
    const box = wrapRef.current?.getBoundingClientRect()
    if (!box) return
    setHover({ code, x: e.clientX - box.left, y: e.clientY - box.top, w: box.width })
  }
  const pick = (code) => {
    setSel(code)
    setHover(null)
    if (listRef.current) listRef.current.scrollTop = 0
  }
  const selList = byRegion[sel] || []
  const tip = hover && (byRegion[hover.code] || [])
  return (
    <section className="ppanel ppanel--shop ppanel--map">
      <div className="ppanel__top">
        <span className="ppanel__kind">지역</span>
      </div>
      <h3>지역별 인기 책</h3>
      <p className="ppanel__sub">지역에 마우스를 올리면 인기 책 3권, 누르면 그 지역 순위를 보여 드려요</p>
      <div className="rmap">
        <div className="rmap__map" ref={wrapRef} onMouseLeave={() => setHover(null)}>
          {shape ? (
            <svg viewBox={shape.KOREA_VIEWBOX} role="img" aria-label="대한민국 시·도 지도">
              {Object.entries(shape.KOREA_PATHS).map(([code, d]) => {
                const none = REGION_NO_DATA.has(code)
                return (
                  <path
                    key={code}
                    d={d}
                    className={`rmap__r${none ? ' is-none' : ''}${sel === code ? ' is-sel' : ''}${hover?.code === code ? ' is-hover' : ''}`}
                    onMouseMove={onMove(code)}
                    onClick={() => !none && pick(code)}
                    tabIndex={none ? -1 : 0}
                    role="button"
                    aria-label={`${nameOf(code)}${none ? ' (자료 없음)' : ''}`}
                    onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && !none && (e.preventDefault(), pick(code))}
                  />
                )
              })}
            </svg>
          ) : (
            <div className="rmap__ph" />
          )}
          {hover && (
            <div
              className={`rmap__tip${hover.y < 170 ? ' is-below' : ''}`}
              style={{ left: Math.min(Math.max(hover.x, 106), Math.max(hover.w - 106, 106)), top: hover.y }}
            >
              <b>{nameOf(hover.code)}</b>
              {REGION_NO_DATA.has(hover.code) ? (
                <small>정보나루에 이 지역 대출 자료가 없어요</small>
              ) : tip.length ? (
                <ol>
                  {tip.slice(0, 3).map((b, i) => (
                    <li key={b.isbn13}>
                      <span className="num">{i + 1}</span>
                      <Cover src={b.cover_url} alt="" className="rmap__tipcover" title={b.title} />
                      <span>{shortTitle(b.title)}</span>
                    </li>
                  ))}
                </ol>
              ) : (
                <small>{rows === null ? '불러오는 중이에요…' : '오늘은 자료가 없어요'}</small>
              )}
            </div>
          )}
        </div>
        <div className="rmap__side">
          <p className="rmap__name">
            {nameOf(sel)} <small>공공도서관 인기대출</small>
          </p>
          {rows === null ? (
            <p className="ppanel__sub">불러오는 중이에요…</p>
          ) : selList.length ? (
            <ol className="rmap__list" ref={listRef}>
              {selList.map((b, i) => (
                <li key={b.isbn13}>
                  <a href={`/book/${encodeURIComponent(b.isbn13)}`}>
                    <span className="num">{i + 1}</span>
                    <span className="rmap__t">
                      <b>{shortTitle(b.title)}</b>
                      <small>{cleanAuthor(b.author)}</small>
                    </span>
                  </a>
                </li>
              ))}
            </ol>
          ) : (
            <p className="ppanel__sub">이 지역은 오늘 자료가 없어요.</p>
          )}
        </div>
      </div>
      <div className="ppanel__foot">
        <span>최근 30일 대출 기준 · 어린이 책 제외 · 강원·전북은 정보나루에 지역 자료가 없어요</span>
        <span className="rmap__credit">
          지도:{' '}
          <a href="https://mapsvg.com/maps/south-korea" target="_blank" rel="noopener noreferrer">
            MapSVG
          </a>{' '}
          (CC BY 4.0)
        </span>
      </div>
    </section>
  )
}

function PlainKeyword({ keywords }) {
  if (!keywords || !keywords.words.length) return null
  const [top, ...rest] = keywords.words
  return (
    <PSec title={`${keywords.monthLabel}의 키워드`} note="요즘 뜨는 책 소개 기준" className="pkw">
      <div className="pkw__body">
        <a className="pkw__word" href={keywordHref(top.word)}>
          {top.word}
        </a>
        <p>
          요즘 뜨는 책{top.books ? ` ${top.books}권` : ''}의 소개에 가장 많이 나온 말이에요.
          <br />
          {rest.slice(0, 6).map((k, i) => (
            <span key={k.word}>
              {i > 0 && ' · '}
              <a href={keywordHref(k.word)}>#{k.word}</a>
            </span>
          ))}
        </p>
      </div>
    </PSec>
  )
}

// 불러오기 실패 안내 (2026-12-04): 기술 오류 원문 대신 쉬운 말 + 다시 시도
function LoadError({ what = '책 목록' }) {
  return (
    <div className="state state--error loaderr" role="alert">
      <p>지금 {what}을 불러오지 못했어요. 잠시 뒤 다시 시도해 주세요.</p>
      <button type="button" className="btn btn--soft" onClick={() => window.location.reload()}>
        다시 시도
      </button>
    </div>
  )
}
function StaleNote({ at }) {
  if (!at) return null
  return (
    <p className="state stalenote" role="status">
      새 자료를 불러오는 중이 늦어지고 있어요. <b>{at}</b>에 받아 둔 목록을 먼저 보여 드려요.
    </p>
  )
}

function Home({ feed, keywords, loading, error, stale, upcoming, hitStats, unread, libs }) {
  const wide = useWide()
  const top5 = dedupeSame(feed.composite.filter((b) => !isChildBook(b))).slice(0, 5)
  const topKeys = new Set(top5.map((b) => shortTitle(b.title)))
  const rising = dedupeSame(feed.rising.filter((b) => !isChildBook(b) && !topKeys.has(shortTitle(b.title)))).slice(0, 5)
  return (
    <>
      <header className="topbar">
        <span className="logo">
          책콕
          <i className="logo__dot" aria-hidden="true" />
        </span>
        <span className="topbar__right">
          <a className={`iconbtn bellbtn${unread ? ' has-new' : ''}`} href="/alerts" aria-label={unread ? `새 알림 ${unread}개` : '알림'}>
            {Icon.bell(unread > 0)}
          </a>
          <a className="iconbtn" href="/search" aria-label="책 검색">
            {Icon.search()}
          </a>
        </span>
      </header>
      <div className="phome">
        {loading && <Loading />}
        {error && <LoadError />}
        <StaleNote at={stale} />
        <p className="phome__slogan">
          도서관과 서점 사이, <b>책콕</b>
        </p>
        {!loading && !error && top5.length > 0 && (
          <>
            <PlainKeyword keywords={keywords} />
            {/* 오늘의 콕 TOP 5: 넓은 화면도 폰처럼 돌아가는 표지 넘기기 (2026-11-26) */}
            <PSec title="오늘의 콕 TOP 5" more={{ href: '/trend', label: '트렌드 전체 →' }} className="ptop5" cat>
              <TopCarousel books={top5} wide={wide} />
            </PSec>
            {/* 도서관·지역 지도 두 면: TOP 5 바로 아래로 (2026-11-26) */}
            <div className="phome__panels">
              <LibPanel libs={libs || []} />
              <RegionMapPanel />
            </div>
            <div className="phome__row phome__row--half">
              <PSec title="대출 급상승" note="지난주 대비" className="phome__rise">
                <RiseList books={rising} />
              </PSec>
              <PSec title="내 취향 찾기" note="1분이면 돼요" className="ptaste">
                <p>끌리는 표지 다섯 권을 고르면, 지금 뜨는 책 가운데 취향에 맞는 책을 골라 드려요.</p>
                <a className="plink" href="/taste">
                  시작하기 →
                </a>
              </PSec>
            </div>
            <TasteTop />
            {hitStats?.matured_total ? (
              <a className="phit" href="/hits">
                책콕이 먼저 알아본 책은 실제로 떴을까요? <b>적중 기록 보기 →</b>
              </a>
            ) : null}
          </>
        )}
      </div>
    </>
  )
}

// 오늘(한국 시간) 기준 남은 날짜. 이미 나온 책은 null
function daysUntil(ymd) {
  if (!ymd) return null
  const now = new Date(Date.now() + 9 * 3600 * 1000)
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  const [y, m, d] = ymd.split('-').map(Number)
  const diff = Math.round((Date.UTC(y, m - 1, d) - todayUtc) / 86400000)
  return diff > 0 ? diff : null
}

// 우리 동네에서 뜨는 책: 시·도별 인기대출(전 분야 100위)의 순위 변화
function LocalRising({ libs }) {
  const [region, setRegion] = useStored('chaekkok.region', regionOfAddr(libs[0]?.address))
  const [only, setOnly] = useStored('chaekkok.regionOnly', false)
  const [rows, setRows] = useState(null)
  useEffect(() => {
    if (!region) return setRows(null)
    let off = false
    setRows(null)
    supabase
      .from('v_region_books')
      .select('isbn13,rank,prev_rank,rank_diff,new_entry,region_count,region_total,snapshot_date,prev_date,title,author,cover_url,class_name,addition_symbol')
      .eq('region', region)
      .limit(100)
      .then(({ data }) => !off && setRows(data || []))
    return () => {
      off = true
    }
  }, [region])
  const name = REGION_LIST.find(([c]) => c === region)?.[1]
  const adult = (rows || []).filter((b) => !(b.addition_symbol || '').startsWith('7'))
  const picks = adult
    .filter((b) => b.rank_diff > 0 || b.new_entry)
    // '이 지역에서만': 인기대출 순위권에 든 지역이 3곳 이하인 책만 (전국에서 다 뜨는 책은 뺀다)
    .filter((b) => !only || (b.region_count != null && b.region_count <= 3))
    .sort((a, b) => (b.new_entry ? 100 - b.rank : b.rank_diff) - (a.new_entry ? 100 - a.rank : a.rank_diff))
    .slice(0, 5)
  const first = rows?.[0]
  const gap = first?.prev_date ? Math.round((Date.parse(first.snapshot_date) - Date.parse(first.prev_date)) / 86400000) : null
  return (
    <section className="card card--list rise local" style={{ animationDelay: '0.7s' }}>
      <div className="card__head">
        <div className="titlegroup">
          <Eyebrow tone="up">NEAR ME</Eyebrow>
          <h2 className="h2 display">{name ? `${name}에서 뜨는 책` : '우리 동네에서 뜨는 책'}</h2>
        </div>
        <label className="local__region">
          <span className="sr-only">지역</span>
          <select value={region || ''} onChange={(e) => setRegion(e.target.value || null)}>
            <option value="">지역 선택</option>
            {REGION_LIST.map(([c, n]) => (
              <option key={c} value={c}>
                {n}
              </option>
            ))}
          </select>
        </label>
      </div>
      {!region && <p className="sub local__lead">지역을 고르면 그 지역 공공도서관에서 요즘 순위가 오르는 책을 보여드려요.</p>}
      {region && rows === null && <Loading />}
      {region && rows && (
        <>
          <p className="sub local__lead">
            {name} 공공도서관 인기대출 100위 · {gap ? `${gap}일 전보다 순위가 오른 책` : '순위가 오른 책'}
          </p>
          <div className="local__filter">
            <button className={`chip${only ? ' is-on' : ''}`} aria-pressed={only} onClick={() => setOnly(!only)}>
              이 지역에서만 뜨는 책
            </button>
          </div>
          {picks.length === 0 && (
            <p className="state">{only ? '지금은 이 지역에서만 뜨는 책이 없어요.' : '아직 비교할 기록이 부족해요. 며칠 뒤에 다시 보여드릴게요.'}</p>
          )}
          {picks.map((b, i) => (
            <a key={b.isbn13} className="row rise" style={delay(i, 0.05, 0.04)} href={`/book/${encodeURIComponent(b.isbn13)}`}>
              <span className={`row__rank num${i === 0 ? ' is-first' : ''}${i < 3 ? ' is-top' : ''}`}>{i + 1}</span>
              <Cover src={b.cover_url} alt="" className="row__cover" title={b.title} />
              <span className="row__info">
                <span className="row__title">{shortTitle(b.title)}</span>
                <span className="row__meta">
                  {b.new_entry ? `${name} ${b.rank}위로 새로 진입` : `${name} ${b.prev_rank}위 → ${b.rank}위`}
                </span>
                {b.region_count != null && b.region_count <= 3 && (
                  <span className="row__reason">
                    <span className="local__only">이 지역에서 특히</span>
                    <span>
                      {b.region_total}곳 중 {b.region_count}곳만
                    </span>
                  </span>
                )}
              </span>
              {b.new_entry ? <span className="row__value num row__value--accent">NEW</span> : <Delta value={String(b.rank_diff)} />}
            </a>
          ))}
          {RANK_REGIONS.some((r) => r.code === region) && (
            <a className="sub small local__note" href={rankHref(name)}>
              {name} 인기 책 100위 전체 보기 →
            </a>
          )}
          {gap != null && gap < 7 && <p className="sub small local__note">지역 기록을 모은 지 얼마 안 돼서 {gap}일 전과 비교했어요. 일주일이 지나면 7일 전과 비교해요.</p>}
        </>
      )}
      <div className="mylibs">
        <p className="mylibs__label">내 도서관</p>
        {libs.length > 0 ? (
          <div className="mylibs__list">
            {libs.map((l) => (
              <a key={l.libCode} className="mylibs__item press" href={`/library/${l.libCode}`}>
                <span>
                  <b>{l.name}</b>
                  <small>이 도서관 인기 책 · 운영시간 보기</small>
                </span>
                {Icon.chev()}
              </a>
            ))}
          </div>
        ) : (
          <a className="mylibs__item mylibs__item--empty press" href="/my">
            <span>
              <b>자주 가는 도서관을 찜해 보세요</b>
              <small>그 도서관 인기 책·운영시간을 보고, 책마다 대출 가능 여부를 바로 확인해요</small>
            </span>
            {Icon.chev()}
          </a>
        )}
      </div>
    </section>
  )
}

function Upcoming({ list: all }) {
  // 출간일이 지난 책은 '곧 나올 책'에서 뺀다 (서버에서도 거르지만 날짜가 바뀐 직후를 대비)
  const list = (all || []).filter((b) => daysUntil(b.publish_date) != null)
  // 3권보다 적으면 칸만 덩그러니 남아서 숨긴다
  if (list.length < 3) return null
  return (
    <section className="card card--bleed rise upcoming" style={{ animationDelay: '0.8s' }}>
      <div className="upcoming__head">
        <Eyebrow tone="spot">COMING SOON</Eyebrow>
        <h2 className="h2 display">곧 나올 책</h2>
        <p className="sub">요즘 뜨는 작가의 신작 · 출간 전 예약 판매도 해요</p>
      </div>
      <div className="hscroll">
        {list.slice(0, 10).map((b) => (
          <a key={b.isbn13} className="mini" href={`/book/${encodeURIComponent(b.isbn13)}`}>
            <span className="mini__coverwrap">
              <Cover src={b.cover_url} alt="" className="mini__cover" title={b.title} />
              <span className="mini__date num">D-{daysUntil(b.publish_date)}</span>
            </span>
            <span className="mini__text">
              <span className="mini__title">{shortTitle(b.title)}</span>
              <span className="mini__author">
                {b.matched_author || cleanAuthor(b.author)} · {fmtDate(b.publish_date)} 출간 예정
              </span>
            </span>
          </a>
        ))}
      </div>
    </section>
  )
}

function HitTeaser({ stats }) {
  if (!stats || !stats.matured_total) return null
  return (
    <a className="card hitteaser rise press" style={{ animationDelay: '0.5s' }} href="/hits">
      <div className="titlegroup">
        <Eyebrow>TRACK RECORD</Eyebrow>
        <strong className="display">책콕 적중 기록</strong>
        <span className="sub">
          {stats.base?.spot_up20 != null ? (
            <>
              포착한 책이 2주 뒤 크게 오른 비율 <b className="hl num">{Math.round(stats.base.spot_up20)}%</b> · 전체 평균 {Math.round(stats.base.base_up20)}%
            </>
          ) : (
            <>
              책콕이 먼저 알아본 책 <b className="hl num">{stats.top10_hits}권</b>이 분야 TOP10에 들었어요
            </>
          )}
        </span>
      </div>
      <span className="hitteaser__go">{Icon.chev()}</span>
    </a>
  )
}

/* ================= 적중 기록 ================= */

// 책콕이 포착한 책 vs 아무 책(같은 기간 분야 100위 안): 2주 뒤 순위를 비교
function HitCompare({ b }) {
  const rows = [
    { label: '2주 뒤 순위가 더 높음', spot: b.spot_up, base: b.base_up },
    { label: '2주 뒤 20% 넘게 오름', spot: b.spot_up20, base: b.base_up20 },
  ]
  const times = b.base_up20 > 0 ? Math.round((b.spot_up20 / b.base_up20) * 10) / 10 : null
  return (
    <section className="card rise compare" style={{ animationDelay: '0.1s' }}>
      <Eyebrow>VS AVERAGE</Eyebrow>
      <h2 className="h2 display">아무 책이나 고를 때보다 나을까요?</h2>
      <p className="sub">
        같은 기간 분야 100위 안의 모든 책과, 책콕이 포착한 책의 2주 뒤 순위를 비교했어요.
        {times && times > 1 && (
          <>
            {' '}크게 오른 비율이 <b className="hl">약 {times}배</b>예요.
          </>
        )}
      </p>
      {rows.map((r) => (
        <div key={r.label} className="compare__row">
          <span className="compare__label">{r.label}</span>
          <div className="compare__bars">
            <div className="compare__bar">
              <span className="compare__who">책콕</span>
              <span className="compare__track">
                <i className="is-spot" style={{ width: `${Math.min(100, r.spot)}%` }} />
              </span>
              <b className="num">{Math.round(r.spot)}%</b>
            </div>
            <div className="compare__bar">
              <span className="compare__who">전체</span>
              <span className="compare__track">
                <i style={{ width: `${Math.min(100, r.base)}%` }} />
              </span>
              <b className="num">{Math.round(r.base)}%</b>
            </div>
          </div>
        </div>
      ))}
      <p className="sub small">
        책콕 {b.spot_n.toLocaleString()}권 · 전체 {b.base_n.toLocaleString()}건(책×날짜) 기준 · 매일 다시 계산해요. 책콕이 고른 책은 2주 뒤 순위 밖으로 밀려난 비율도 {Math.round(b.spot_drop)}%(전체 {Math.round(b.base_drop)}%)로 더 높아서, 변동이 큰 책이 많아요.
      </p>
    </section>
  )
}

// 빗나간 예측: 포착한 책의 2주 뒤 결과를 네 가지로 나눠 보여준다
function HitMisses({ b, index }) {
  const [list, setList] = useState(null)
  useEffect(() => {
    supabase
      .from('v_spot_result')
      .select('isbn13,first_spotted,first_stage,rank_at_spot,rank_after,outcome,title,cover_url')
      .in('outcome', ['down', 'out'])
      .order('first_spotted', { ascending: false })
      .limit(5)
      .then(({ data }) => setList(data || []))
  }, [])
  const flat = Math.max(0, 100 - b.spot_up - b.spot_drop)
  const rows = [
    { label: '20% 넘게 오름', v: b.spot_up20, tone: 'spot' },
    { label: '조금 오름', v: Math.max(0, b.spot_up - b.spot_up20), tone: 'spot' },
    { label: '제자리·내림', v: flat },
    { label: '순위 밖으로', v: b.spot_drop },
  ]
  const miss = Math.round(flat + b.spot_drop)
  return (
    <section className="card card--list rise misses" style={{ animationDelay: '0.12s' }}>
      <div className="misses__head">
        <Eyebrow>MISSES</Eyebrow>
        <h2 className="h2 display">빗나간 예측도 있어요</h2>
        <p className="sub">
          포착한 책 {b.spot_n.toLocaleString()}권의 2주 뒤 결과예요. <b className="hl">{miss}%</b>는 오르지 않았어요.
        </p>
        <div className="rates">
          {rows.map((r) => (
            <div key={r.label} className="rates__row">
              <span className="rates__label">{r.label}</span>
              <span className="compare__track">
                <i className={r.tone === 'spot' ? 'is-spot' : ''} style={{ width: `${Math.min(100, r.v)}%` }} />
              </span>
              <b className="num">{Math.round(r.v)}%</b>
            </div>
          ))}
        </div>
      </div>
      {list && list.length > 0 && <p className="misses__sub">최근에 빗나간 책</p>}
      {list &&
        list.map((m) => (
          <a key={m.isbn13} className="row" href={`/book/${encodeURIComponent(m.isbn13)}`}>
            <Cover src={m.cover_url || index.get(m.isbn13)?.cover_url} alt="" className="row__cover" title={m.title} />
            <span className="row__info">
              <span className="row__title">{shortTitle(m.title)}</span>
              <span className="row__meta row__meta--wrap">
                {fmtDate(m.first_spotted)} {m.first_stage}({m.rank_at_spot}위) → 2주 뒤 {m.rank_after ? `${m.rank_after}위` : '순위 밖'}
              </span>
            </span>
          </a>
        ))}
    </section>
  )
}

// 단계·신뢰도·예보가 실제로 얼마나 맞았는지 (매일 다시 계산한 표를 그대로 보여준다)
function HitCalibration() {
  const [d, setD] = useState(null)
  useEffect(() => {
    Promise.all([supabase.from('hit_breakdown').select('*'), supabase.from('forecast_bins').select('*').order('lo')]).then(([a, b]) =>
      setD({ bd: a.data || [], bins: b.data || [] }),
    )
  }, [])
  if (!d || d.bd.length === 0) return null
  const pick = (kind, labels) => labels.map((l) => d.bd.find((r) => r.kind === kind && r.label === l)).filter(Boolean)
  const all = d.bd.find((r) => r.kind === 'all')
  const groups = [
    { title: '단계별', rows: pick('stage', ['확산', '떠오름', '포착', '단계 없음']) },
    { title: '신뢰도별', rows: pick('confidence', ['높음', '보통', '낮음']) },
  ]
  const binLabel = (b) => (Number(b.lo) === 0 ? '0점' : b.hi == null ? `${Math.round(b.lo)}점 이상` : `${Math.round(b.lo)}~${Math.round(b.hi)}점`)
  return (
    <section className="card rise calib" style={{ animationDelay: '0.14s' }}>
      <Eyebrow>CHECK</Eyebrow>
      <h2 className="h2 display">단계와 신뢰도는 믿을 만할까요?</h2>
      <p className="sub">
        그 단계·신뢰도였던 책이 2주 뒤 순위가 20% 넘게 오른 비율이에요.{all ? ` 순위권 책 전체로는 ${Number(all.rate)}%예요.` : ''}
      </p>
      {groups.map((g) => (
        <div key={g.title} className="calib__group">
          <span className="compare__label">{g.title}</span>
          <div className="rates">
            {g.rows.map((r) => (
              <div key={r.label} className="rates__row">
                <span className="rates__label">{r.label}</span>
                <span className="compare__track">
                  <i className={r.label === '단계 없음' ? '' : 'is-spot'} style={{ width: `${Math.min(100, r.rate)}%` }} />
                </span>
                <b className="num">{r.n < 10 ? '-' : `${Math.round(r.rate)}%`}</b>
                <small className="num">{r.n < 10 ? `${r.n}건뿐` : `${r.n.toLocaleString()}건`}</small>
              </div>
            ))}
          </div>
        </div>
      ))}
      {d.bins.length > 0 && (
        <div className="calib__group">
          <span className="compare__label">모멘텀 점수별 · 책 상세의 예보는 이 값이에요</span>
          <div className="rates">
            {d.bins.map((b) => (
              <div key={b.lo} className="rates__row">
                <span className="rates__label">{binLabel(b)}</span>
                <span className="compare__track">
                  <i className="is-spot" style={{ width: `${Math.min(100, b.rate)}%` }} />
                </span>
                <b className="num">{Math.round(b.rate)}%</b>
                <small className="num">{b.n.toLocaleString()}건</small>
              </div>
            ))}
          </div>
        </div>
      )}
      <p className="sub small">
        책×날짜 기준이라 같은 책이 여러 날 세어져요. 10건이 안 되는 칸은 비율을 적지 않았어요. 기록이 적은 점수대의 예보는 전체 평균 쪽으로 낮춰 잡아요.
      </p>
    </section>
  )
}

/* ================= 예보 ================= */

// 책 상세: 2주 뒤 순위가 20% 넘게 오를 확률(예보)
function Forecast({ st, compact }) {
  const f = st?.forecast != null ? Number(st.forecast) : null
  if (f == null || !st?.rank_now) return null
  const target = Math.floor(st.rank_now * 0.8)
  if (compact)
    return (
      <div className="fc fc--compact" title="같은 점수대였던 책이 실제로 오른 비율이에요">
        <span>
          2주 뒤 <b>{target}위 안</b>에 들 확률
        </span>
        <span className="fc__track" aria-hidden="true">
          <i style={{ width: `${Math.min(100, f)}%` }} />
        </span>
        <strong className="num">{Math.round(f)}%</strong>
      </div>
    )
  return (
    <div className="fc rise" style={{ animationDelay: '0.29s' }}>
      <div className="fc__head">
        <span className="fc__label">책콕 예보</span>
        <strong className="fc__num num">
          {Math.round(f)}
          <small>%</small>
        </strong>
      </div>
      <span className="fc__track" aria-hidden="true">
        <i style={{ width: `${Math.min(100, f)}%` }} />
      </span>
      <p className="fc__desc">
        2주 뒤 {st.cat || '분야'} <b>{target}위 안</b>으로 오를 확률이에요 (지금 {st.rank_now}위). 같은 점수대였던 책이 실제로 오른 비율이에요.
      </p>
    </div>
  )
}

function Hits({ stats, index }) {
  const [books, setBooks] = useState(null)
  useEffect(() => {
    supabase
      .from('v_hit_books')
      .select('*')
      .order('top10_date', { ascending: false })
      .limit(30)
      .then(({ data }) => setBooks((data || []).filter((b) => !(b.addition_symbol || '').startsWith('7'))))
  }, [])
  const s = stats
  return (
    <>
      <header className="pagehead">
        <Eyebrow>TRACK RECORD</Eyebrow>
        <h1 className="h1 display">책콕 적중 기록</h1>
        <span className="sub">책콕이 먼저 알아본 책은 실제로 떴을까요?</span>
      </header>
      <div className="stack">
        {!s && <section className="card"><Loading /></section>}
        {s && (
          <section className="card rise">
            <div className="hitgrid hitgrid--3">
              <div>
                <span>포착한 책</span>
                <strong className="num">
                  {s.spotted_total.toLocaleString()}
                  <small>권</small>
                </strong>
              </div>
              <div>
                <span>TOP10 진입</span>
                <strong className="num up">
                  {s.top10_hits}
                  <small>권</small>
                </strong>
              </div>
              <div>
                <span>먼저 안 날</span>
                <strong className="num">
                  {s.avg_lead_days ?? '-'}
                  <small>일</small>
                </strong>
              </div>
            </div>
            <p className="sub small">
              {fmtDate(s.since)}부터 기록 · TOP10 진입은 포착 당시 분야 10위 밖이던 책 기준이에요.
            </p>
          </section>
        )}
        {s?.base?.spot_n > 0 && <HitCompare b={s.base} />}
        {s?.base?.spot_n > 0 && <HitMisses b={s.base} index={index} />}
        <HitCalibration />

        <section className="card card--list rise" style={{ animationDelay: '0.15s' }}>
          <div className="card__head">
            <div className="titlegroup">
              <Eyebrow tone="up">HITS</Eyebrow>
              <h2 className="h2 display">먼저 알아본 책</h2>
            </div>
            <span className="sub">포착 → 분야 TOP10</span>
          </div>
          {books === null && <Loading />}
          {books && books.length === 0 && <p className="state">아직 기록이 없어요. 매일 쌓이고 있어요.</p>}
          {books &&
            books.map((b, i) => (
              <a key={b.isbn13} className="row rise" style={delay(i, 0.2, 0.04)} href={`/book/${encodeURIComponent(b.isbn13)}`}>
                <Cover src={b.cover_url || index.get(b.isbn13)?.cover_url} alt="" className="row__cover" title={b.title} />
                <span className="row__info">
                  <span className="row__title">{shortTitle(b.title)}</span>
                  <span className="row__meta row__meta--wrap">
                    {fmtDate(b.first_spotted)} {b.first_stage}({b.rank_at_spot ? `${b.rank_at_spot}위` : '순위 밖'}) → {fmtDate(b.top10_date)} TOP10
                  </span>
                </span>
                <span className="lead num">
                  <b>{b.lead_days}일</b>
                  <small>먼저 포착</small>
                </span>
              </a>
            ))}
        </section>

        <section className="card rise" style={{ animationDelay: '0.25s' }}>
          <h2 className="h3">어떻게 계산하나요</h2>
          <ul className="howto">
            <li>
              <b>포착</b>은 책이 처음으로 포착·떠오름·확산 단계가 된 날이에요.
            </li>
            <li>
              <b>더 오름</b>은 포착 뒤 2주 안에 분야 순위가 포착 때보다 올라간 경우예요.
            </li>
            <li>
              <b>TOP10 진입</b>은 포착 당시 분야 10위 밖이던 책이 그 뒤 10위 안에 든 경우예요.
            </li>
            <li>
              <b>예보</b>는 같은 점수대였던 책이 2주 뒤 실제로 20% 넘게 오른 비율이에요. 기록이 적은 점수대는 전체 평균 쪽으로 낮춰 잡아요.
            </li>
            <li>기록을 시작하기 전 기간은 같은 기준을 과거 대출 데이터에 적용해 계산했어요. 그 날짜에 알 수 있던 정보만 써요.</li>
            <li>점수 가중치는 이 기록으로 맞춘 값이라, 같은 기간으로 잰 적중률은 실제보다 조금 좋게 나올 수 있어요.</li>
          </ul>
          <p className="sub small">데이터 출처: 도서관 정보나루 인기대출·대출 급상승</p>
        </section>
      </div>
    </>
  )
}

/* ================= 트렌드 ================= */

function PrefsSheet({ prefs, interests, setInterests, onOpenFilter, onClose }) {
  const toggle = (c) => setInterests(interests.includes(c) ? interests.filter((x) => x !== c) : [...interests, c])
  return (
    <Sheet label="내 취향" onClose={onClose}>
      <div className="sheet__head">
        <div>
          <h2 className="h2">내 취향</h2>
          <p className="sub">트렌드 순위를 나에게 맞게 볼 수 있어요</p>
        </div>
      </div>
      <button
        className="line"
        onClick={() => {
          onClose()
          onOpenFilter()
        }}
      >
        <span>연령대·성별</span>
        <span className="line__value">
          {prefs.on ? demoLabel(prefs) : '설정 안 함'} {Icon.chev()}
        </span>
      </button>
      <p className="label">관심 분야</p>
      <div className="chips chips--wrap">
        {CATEGORIES.filter((c) => c !== '전체').map((c) => (
          <button key={c} className={`chip${interests.includes(c) ? ' is-picked' : ''}`} aria-pressed={interests.includes(c)} onClick={() => toggle(c)}>
            {c === '어린이' ? '어린이 책' : c}
          </button>
        ))}
      </div>
      <p className="sub small">관심 분야는 분야 버튼 앞쪽에 먼저 보이고, 새로 포착된 책 알림에도 쓰여요.</p>
      <button className="btn btn--primary btn--full" onClick={onClose}>
        완료
      </button>
    </Sheet>
  )
}

// 넓은 화면 트렌드: 갤러리형 (순위는 표지 왼쪽, 표지는 그림자만)
function GalleryItem({ book, rank, value }) {
  const st = useBookState(book.isbn13)
  const m = /(\d+)위 → (\d+)위/.exec(st?.reason || '')
  const from = m ? Number(m[1]) : null
  const to = m ? Number(m[2]) : null
  const up = from != null ? from - to : book.rank_diff || null
  return (
    <a className="gitem rise" style={delay(rank, 0.03, 0)} href={`/book/${encodeURIComponent(book.isbn13)}`}>
      <span className={`gitem__rank${rank <= 3 ? ' is-top' : ''}`}>
        <b className="num">{rank}</b>
        <i aria-hidden="true" />
        {up > 0 && <span className="num">▲{up}</span>}
      </span>
      <span className="gitem__body">
        <Cover src={book.cover_url} alt="" className="gitem__cover" title={book.title} />
        <span className="gitem__title">{shortTitle(book.title)}</span>
        <span className="gitem__meta">
          {book.categoryLabel} · {cleanAuthor(book.author)}
        </span>
        {from != null && (
          <span className="gitem__move">
            <s>{from}위</s>
            <span aria-hidden="true">→</span>
            <b className="num">{to}위</b>
          </span>
        )}
        <span className={`gitem__stage gitem__stage--${STAGE_TONE[st?.stage] || 'none'}`}>
          {[st?.stage, value[0]].filter(Boolean).join(' · ')}
        </span>
      </span>
    </a>
  )
}

function Trend({ tab, feed, loading, error, stale, prefs, interests, setInterests, onOpenFilter, demo }) {
  const wide = useWide()
  const [cat, setCat] = useState('전체')
  const [more, setMore] = useState(false)
  useEffect(() => setMore(false), [tab, cat])
  const [menu, setMenu] = useState(false)
  const demoActive = tab === 'popular' && prefs.on

  const cats = useMemo(() => {
    const fav = CATEGORIES.filter((c) => interests.includes(c))
    return ['전체', ...fav, ...CATEGORIES.filter((c) => c !== '전체' && !fav.includes(c))]
  }, [interests])

  const list = useMemo(() => {
    let src = demoActive ? demo.list : feed[tab]
    // 급상승은 책 수가 적어 분야 구분 없이 모아서 보여준다 (어린이 책만 제외)
    if (tab === 'rising') src = src.filter((b) => !isChildBook(b))
    else if (tab !== 'recommended') src = src.filter((b) => matchesCategory(b, cat))
    return dedupeSame(src).slice(0, LIST_SIZE)
  }, [feed, tab, cat, demoActive, demo.list])

  const value = (b) => {
    if (tab === 'composite') return [`${b.score ?? 0}점`]
    if (tab === 'rising') return [`▲${b.rank_diff ?? 0}`, 'up']
    if (tab === 'popular') return [`${(b.loan_count ?? 0).toLocaleString()}회`]
    if (tab === 'comeback') return [b.pubYear ? `${b.pubYear}년 출간` : '다시 오르는 중']
    return [b.snapshotDate ? `${Number(b.snapshotDate.slice(5, 7))}월 추천` : '사서 추천', 'accent']
  }
  const desc = demoActive ? `${demoLabel(prefs)} 최근 30일 대출순` : TABS.find((t) => t.id === tab).desc
  const waiting = loading || (demoActive && demo.loading)

  if (wide) {
    const shown = list.slice(0, more ? LIST_SIZE : 12)
    return (
      <section className="card gal">
        <i className="gal__line" aria-hidden="true" />
        <div className="gal__bar">
          <div>
            <h1 className="gal__title">뜨는 책</h1>
            <p className="sub gal__desc">
              {DATE_LABEL} · {desc}
            </p>
          </div>
          <div className="gal__tabs" role="tablist">
            {TABS.map((t) => (
              <a key={t.id} role="tab" aria-selected={tab === t.id} className={`gal__tab${tab === t.id ? ' is-on' : ''}`} href={`/trend/${t.id}`}>
                {t.label}
              </a>
            ))}
          </div>
        </div>
        <div className="gal__cats">
          {tab !== 'recommended' && tab !== 'rising' && (
            <>
              {tab === 'popular' && (
                <button className={`gal__cat${prefs.on ? ' is-on' : ''}`} onClick={onOpenFilter}>
                  {prefs.on ? demoLabel(prefs) : '연령·성별'}
                </button>
              )}
              {cats.map((c) => (
                <button key={c} className={`gal__cat${cat === c ? ' is-on' : ''}`} aria-pressed={cat === c} onClick={() => setCat(c)}>
                  {c === '전체' ? '전체 분야' : c === '어린이' ? '어린이 책' : c}
                </button>
              ))}
            </>
          )}
          <button className={`gal__prefs${prefs.on || interests.length ? ' has-set' : ''}`} onClick={() => setMenu(true)}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0" />
              <circle cx="16" cy="6" r="2" />
              <circle cx="10" cy="12" r="2" />
              <circle cx="18" cy="18" r="2" />
            </svg>
            {prefs.on || interests.length ? '내 취향 적용 중' : '내 취향 설정'}
          </button>
        </div>
        {menu && <PrefsSheet prefs={prefs} interests={interests} setInterests={setInterests} onOpenFilter={onOpenFilter} onClose={() => setMenu(false)} />}
        {waiting && <Loading />}
        {error && <LoadError />}
        <StaleNote at={stale} />
        {!waiting && !error && list.length === 0 && (
          <p className="state">{demoActive ? '이 조건의 데이터가 아직 없어요. 다음 수집 후 채워져요.' : '이 분야는 아직 데이터가 없어요.'}</p>
        )}
        {!waiting && !error && list.length > 0 && (
          <div className="gal__grid">
            {shown.map((b, i) => (
              <GalleryItem key={tab + cat + b.isbn13} book={b} rank={i + 1} value={value(b)} />
            ))}
          </div>
        )}
        {!waiting && !error && !more && list.length > 12 && (
          <button className="gal__more" onClick={() => setMore(true)}>
            More +
          </button>
        )}
        <p className="foot">
          <a href="/rank">연령별·지역별 인기 책 순위 모아 보기 →</a>
        </p>
      </section>
    )
  }

  return (
    <div className="split">
      <div className="split__main">
      <header className="pagehead pagehead--withmenu">
        <Eyebrow>TREND</Eyebrow>
        <h1 className="h1 display">트렌드</h1>
        <span className="sub">{DATE_LABEL} · 전국 공공도서관 대출 데이터</span>
        <button className={`iconbtn menubtn${prefs.on || interests.length ? ' has-set' : ''}`} onClick={() => setMenu(true)} aria-label="내 취향 설정">
          {Icon.menu()}
        </button>
      </header>
      {menu && <PrefsSheet prefs={prefs} interests={interests} setInterests={setInterests} onOpenFilter={onOpenFilter} onClose={() => setMenu(false)} />}
      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <a key={t.id} role="tab" aria-selected={tab === t.id} className={`tabs__item${tab === t.id ? ' is-on' : ''}`} href={`/trend/${t.id}`}>
            {t.label}
          </a>
        ))}
      </div>
      {tab !== 'recommended' && tab !== 'rising' && (
        <div className="chips">
          {tab === 'popular' && (
            <button className={`chip chip--filter${prefs.on ? ' is-on' : ''}`} onClick={onOpenFilter}>
              {Icon.filter()} {prefs.on ? demoLabel(prefs) : '연령·성별'}
            </button>
          )}
          {cats.map((c) => (
            <button key={c} className={`chip${cat === c ? ' is-on' : ''}`} aria-pressed={cat === c} onClick={() => setCat(c)}>
              {c === '전체' ? '전체 분야' : c === '어린이' ? '어린이 책' : c}
            </button>
          ))}
        </div>
      )}
      <p className="listdesc">{desc}</p>
      <div className="list">
        {waiting && <Loading />}
        {error && <LoadError />}
        <StaleNote at={stale} />
        {!waiting && !error && list.length === 0 && (
          <p className="state">{demoActive ? '이 조건의 데이터가 아직 없어요. 다음 수집 후 채워져요.' : '이 분야는 아직 데이터가 없어요.'}</p>
        )}
        {!waiting &&
          list.map((b, i) => {
            const [v, tone] = value(b)
            return <BookRow key={tab + cat + b.isbn13 + i} rank={i + 1} order={i} book={b} value={v} valueTone={tone} />
          })}
      </div>
      <p className="foot">
        <a href="/rank">연령별·지역별 인기 책 순위 모아 보기 →</a>
      </p>
      </div>
    </div>
  )
}

/* ================= 연령·성별 시트 ================= */

function FilterSheet({ prefs, onApply, onClose }) {
  const [draft, setDraft] = useState(prefs)
  useLockBody()
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="sheet" role="dialog" aria-modal="true" aria-label="연령·성별로 보기">
      <button className="sheet__dim" aria-label="닫기" onClick={onClose} />
      <div className="sheet__panel">
        <span className="sheet__grip" aria-hidden="true" />
        <div className="sheet__head">
          <div>
            <h2 className="h2">연령·성별로 보기</h2>
            <p className="sub">이 사람들이 많이 빌린 책 순서로 보여줘요</p>
          </div>
          <button
            className={`switch${draft.on ? ' is-on' : ''}`}
            role="switch"
            aria-checked={draft.on}
            aria-label="연령·성별 필터"
            onClick={() => setDraft({ ...draft, on: !draft.on })}
          >
            <i />
          </button>
        </div>
        <div className={`sheet__body${draft.on ? '' : ' is-off'}`}>
          <p className="label">연령대</p>
          <div className="grid3">
            {AGE_OPTIONS.map((a) => (
              <button key={a.id} className={`opt${draft.on && draft.age === a.id ? ' is-on' : ''}`} onClick={() => setDraft({ ...draft, on: true, age: a.id })}>
                {a.label}
              </button>
            ))}
          </div>
          <p className="label">성별</p>
          <div className="seg">
            {GENDER_OPTIONS.map((g) => (
              <button key={g} className={`seg__item${draft.on && draft.gender === g ? ' is-on' : ''}`} onClick={() => setDraft({ ...draft, on: true, gender: g })}>
                {GENDER_LABEL[g]}
              </button>
            ))}
          </div>
        </div>
        <div className="sheet__actions">
          <button className="btn btn--soft" onClick={() => setDraft({ on: false, age: '20', gender: 'all' })}>초기화</button>
          <button className="btn btn--primary" onClick={() => onApply(draft)}>
            {draft.on ? `${demoLabel(draft)} 순위 보기` : '전체 순위 보기'}
          </button>
        </div>
      </div>
    </div>
  )
}

/* ================= 책 상세 ================= */

function useBook(isbn, index) {
  const [extra, setExtra] = useState({ base: null, usage: null, coCovers: {}, deepRank: null, loading: true })
  const known = index.get(isbn)
  useEffect(() => {
    let off = false
    async function run() {
      setExtra({ base: null, usage: null, coCovers: {}, deepRank: null, loading: true })
      const [bookRes, usageRes, deepRes] = await Promise.all([
        supabase.from('books').select('*').eq('isbn13', isbn).maybeSingle(),
        supabase.from('book_usage').select('*').eq('isbn13', isbn).maybeSingle(),
        // 분야 201~1000위 (화면 표시용, 2026-11-26)
        supabase.from('loan_rank_deep').select('rank,kdc,snapshot_date').eq('isbn13', isbn).order('snapshot_date', { ascending: false }).order('rank').limit(1),
      ])
      let usage = usageRes.data
      // 이용분석이 아직 없는 책은 그 자리에서 받아 온다 (library-info가 받아서 book_usage에 저장, 2026-11-26)
      if (!usage && !IS_BOT) {
        try {
          const { data } = await supabase.functions.invoke('library-info', { body: { action: 'usage', isbn } })
          if (data?.usage) usage = data.usage
        } catch {
          /* 못 받으면 예전처럼 안내 문구 */
        }
      }
      const deepRank = deepRes.data?.[0] || null
      let coCovers = {}
      const coIsbns = (usage?.co_loan || []).map((c) => c.isbn13).filter(Boolean).slice(0, 10)
      if (coIsbns.length) {
        const { data } = await supabase.from('books').select('isbn13,cover_url').in('isbn13', coIsbns)
        coCovers = Object.fromEntries((data || []).filter((r) => r.cover_url).map((r) => [r.isbn13, r.cover_url]))
      }
      // 책콕에 없는 책(같이 빌린 책 등)이나 표지가 없는 책은 정보나루 도서 상세에서 보강
      let base = bookRes.data
      if (base) base = { ...base, title: withVol(base.title, base.vol) }
      // 책 소개를 아직 받아 본 적 없는 책도 함께 묻는다 (library-info가 받아서 books에 저장해 두므로 처음 한 번만)
      const needDesc = base && !base.desc_checked_at
      const need = [...((base && !needDesc) || (!base && index.get(isbn)) ? [] : [isbn]), ...coIsbns.filter((i) => !coCovers[i] && !index.get(i)?.cover_url)]
      if (need.length && !IS_BOT) {
        const { data } = await supabase.functions.invoke('library-info', { body: { action: 'books', isbns: need.slice(0, 12) } })
        for (const b of data?.books || []) {
          if (!b.found) continue
          if (b.cover) coCovers[b.isbn13] = b.cover
          if (b.isbn13 === isbn && base && needDesc) base = { ...base, description: b.description || null }
          if (b.isbn13 === isbn && !base) {
            base = {
              isbn13: b.isbn13,
              title: b.title,
              author: b.author,
              publisher: b.publisher,
              class_name: b.className,
              cover_url: b.cover,
              addition_symbol: b.additionSymbol,
              description: b.description,
              external: true,
            }
          }
        }
      }
      if (!off) setExtra({ base, usage, coCovers, deepRank, loading: false })
    }
    run()
    return () => {
      off = true
    }
  }, [isbn])
  const base = extra.base
  const book =
    known ||
    (base && {
      isbn13: base.isbn13,
      title: base.title,
      author: base.author,
      classNameFull: base.class_name,
      categoryLabel: categoryLabel(base.class_name),
      cover_url: base.cover_url,
      detail_url: base.detail_url,
      additionSymbol: base.addition_symbol,
      description: base.description,
      external: !!base.external,
    })
  return { book: book && { ...book, description: book.description || base?.description || null }, ...extra, base }
}

/* ================= 순위 기록 · 콕 적중 ================= */

const DAY_MS = 86400000
const kstToday = () => new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10)
const dayDiff = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY_MS)
const STAGE_COLOR = { 포착: '#b9b9b5', 떠오름: '#8c8c89', 확산: '#141414', 스테디: '#555553' }

// 콕한 날 (예전 기록은 'M/D'만 있어서 올해 날짜로 바꾼다)
function savedOnOf(w) {
  if (!w) return null
  if (w.savedOn) return w.savedOn
  const m = /^(\d{1,2})\/(\d{1,2})$/.exec(w.savedAt || '')
  if (!m) return null
  const today = kstToday()
  let y = Number(today.slice(0, 4))
  const iso = (yy) => `${yy}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`
  if (iso(y) > today) y -= 1
  return iso(y)
}

// 적중: 콕할 때 분야 10위 밖(또는 순위 밖)이던 책이, 콕한 뒤 분야 TOP10에 들어간 경우
function evalHit(rows, savedOn) {
  if (!savedOn) return null
  const before = rows.filter((r) => r.snapshot_date <= savedOn && dayDiff(r.snapshot_date, savedOn) <= 7)
  const atSave = before.length ? before[before.length - 1].rank_now : null
  const after = rows.filter((r) => r.snapshot_date > savedOn && r.rank_now != null)
  const top = after.find((r) => r.rank_now <= 10)
  const hit = !!top && (atSave == null || atSave > 10)
  const best = after.reduce((m, r) => (m == null || r.rank_now < m ? r.rank_now : m), null)
  return {
    savedOn,
    atSave,
    best,
    hit,
    top10Date: hit ? top.snapshot_date : null,
    leadDays: hit ? dayDiff(savedOn, top.snapshot_date) : null,
    rose: atSave != null && best != null && best < atSave ? atSave - best : null,
  }
}

// 콕한 책들의 순위 기록을 한 번에 받아 적중 여부를 계산
function useWishHits(wish) {
  const [map, setMap] = useState(new Map())
  const key = wish.map((w) => w.isbn13 + '@' + (savedOnOf(w) || '')).join(',')
  useEffect(() => {
    const list = wish.map((w) => ({ isbn: w.isbn13, on: savedOnOf(w) })).filter((x) => x.on)
    if (!list.length) {
      setMap(new Map())
      return
    }
    let off = false
    const minOn = list.reduce((m, x) => (x.on < m ? x.on : m), list[0].on)
    const from = new Date(Date.parse(minOn) - 8 * DAY_MS).toISOString().slice(0, 10)
    ;(async () => {
      const ids = list.map((x) => x.isbn)
      const rows = []
      for (let i = 0; i < ids.length; i += 100) {
        for (let start = 0; start < 10000; start += 1000) {
          const { data, error } = await supabase
            .from('book_state')
            .select('isbn13,snapshot_date,rank_now')
            .in('isbn13', ids.slice(i, i + 100))
            .gte('snapshot_date', from)
            .order('snapshot_date', { ascending: true })
            .range(start, start + 999)
          if (error || !data) break
          rows.push(...data)
          if (data.length < 1000) break
        }
      }
      if (off) return
      const by = new Map()
      rows.forEach((r) => {
        if (!by.has(r.isbn13)) by.set(r.isbn13, [])
        by.get(r.isbn13).push(r)
      })
      const out = new Map()
      list.forEach((x) => out.set(x.isbn, evalHit(by.get(x.isbn) || [], x.on)))
      setMap(out)
    })()
    return () => {
      off = true
    }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  return map
}

// 같은 화면에서 여러 칸이 같은 데이터를 부를 때 한 번만 받는다 (5분 동안 기억)
const _shared = new Map()
function shared(key, fn) {
  const hit = _shared.get(key)
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.p
  const p = Promise.resolve(fn()).catch((e) => {
    _shared.delete(key)
    throw e
  })
  _shared.set(key, { at: Date.now(), p })
  if (_shared.size > 200) _shared.delete(_shared.keys().next().value)
  return p
}

function useRankHistory(isbn) {
  const [rows, setRows] = useState(null)
  useEffect(() => {
    let off = false
    setRows(null)
    if (IS_BOT) return setRows([]) // 2026-12-01: 구글 로봇이 책 상세를 대량으로 그리며 DB를 멈추게 해서 로봇에겐 부가 자료를 안 부른다
    shared(`hist:${isbn}`, () =>
      supabase
        .from('book_state')
        .select('snapshot_date,rank_now,stage,list_size,cat')
        .eq('isbn13', isbn)
        .order('snapshot_date', { ascending: false })
        .limit(45)
        .then(({ data }) => data || []),
    )
      .then((data) => {
        if (!off) setRows([...data].reverse())
      })
    return () => {
      off = true
    }
  }, [isbn])
  return rows
}

// 책 소개: 처음엔 3줄, '더 보기'로 펼친다. 접힌 상태에선 '★★ 수상 ★★' 같은 홍보 줄을 빼고 본문부터 보여 준다
function BookIntro({ text, label = true }) {
  const [open, setOpen] = useState(false)
  if (!text) return null
  const body = text
    .split('\n')
    .filter((l) => !/^\s*[★☆■□◆◇●○▶▷※#]/.test(l))
    .join(' ')
    .trim() || text
  const long = text.length > 110
  return (
    <div className={`intro rise${open ? ' is-open' : ''}`} style={{ animationDelay: '0.26s' }}>
      {label && <h2 className="intro__label">책 소개</h2>}
      <p className="intro__text">{open ? text : body}</p>
      {long && (
        <button type="button" className="intro__more" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          {open ? '접기' : '더 보기'}
        </button>
      )}
      {open && <p className="intro__src">출처: 도서관 정보나루 책 소개</p>}
    </div>
  )
}

// 분야 순위 그래프 (2026-11-18 재설계)
// - 화면 실제 폭으로 1:1 그린다 (예전엔 폭 320으로 그려 통째로 확대해서 태블릿에서 글씨·선이 3배로 커져 겹쳤다)
// - 눈금은 왼쪽 여백에만, 그래프 안에는 글씨를 두지 않는다 (TOP10은 옅은 띠 + 범례)
// - 마지막 점 옆에 지금 순위, 그래프를 짚으면 그날 날짜·순위를 보여 준다
function useBoxWidth(fallback = 320) {
  const ref = useRef(null)
  const [w, setW] = useState(fallback)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => setW(Math.max(240, Math.round(el.getBoundingClientRect().width)))
    measure()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    ro?.observe(el)
    return () => ro?.disconnect()
  })
  return [ref, w]
}

function RankChart({ isbn, firstSpotted, hit, embedded }) {
  const rows = useRankHistory(isbn)
  const [boxRef, W] = useBoxWidth()
  const [hover, setHover] = useState(null)
  if (!rows) return null
  const ranked = rows.filter((r) => r.rank_now != null)
  if (ranked.length < 2) return null
  const minR = Math.min(...ranked.map((r) => r.rank_now))
  const maxR = Math.max(...ranked.map((r) => r.rank_now))
  const flat = maxR - minR <= 3 // 거의 그대로면 그래프를 낮게
  const H = flat ? 110 : W < 480 ? 180 : 210
  const L = 40 // 왼쪽 눈금 칸
  const R = 44 // 오른쪽: 지금 순위 글씨 칸
  const T = 14
  const B = 28
  // 세로축: 15위 안에 닿았으면 1위부터(TOP10 띠), 아니면 실제 범위에 여유를 조금
  const lo0 = minR <= 15 ? 1 : Math.max(1, minR - Math.max(3, Math.round((maxR - minR) * 0.3)))
  const lo = lo0 <= 10 ? 1 : lo0
  const showBand = lo === 1
  const top = Math.max(lo + 4, Math.ceil((maxR + Math.max(2, Math.round((maxR - minR) * 0.2))) / 5) * 5, showBand ? 12 : 0)
  // 폭이 크면(1위~127위) 제곱근 눈금으로 상위권을 넓힌다
  const f = showBand && top > 30 ? Math.sqrt : (v) => v
  const y = (rank) => T + ((f(rank) - f(lo)) * (H - T - B)) / Math.max(f(top) - f(lo), 1e-6)
  const x = (i) => L + (rows.length === 1 ? 0 : (i * (W - L - R)) / (rows.length - 1))
  // 눈금: 1위·10위(띠 경계)·아래 끝, 서로 14px보다 가까우면 뺀다
  const ticks = []
  for (const v of showBand ? [1, 10, top] : [lo, Math.round((lo + top) / 10) * 5, top]) {
    if (ticks.every((t) => Math.abs(y(t) - y(v)) >= 14)) ticks.push(v)
  }
  const segs = []
  let cur = []
  rows.forEach((r, i) => {
    if (r.rank_now == null) {
      if (cur.length) segs.push(cur)
      cur = []
    } else cur.push([x(i), y(r.rank_now)])
  })
  if (cur.length) segs.push(cur)
  const changes = []
  let prevStage = null
  rows.forEach((r, i) => {
    if (r.rank_now == null || !r.stage) return
    if (r.stage !== prevStage) changes.push({ ...r, i })
    prevStage = r.stage
  })
  const first = ranked[0]
  const last = ranked[ranked.length - 1]
  const lastIdx = rows.indexOf(last)
  const top10 = rows.find((r) => r.rank_now != null && r.rank_now <= 10 && (!firstSpotted || r.snapshot_date >= firstSpotted))
  const savedIdx = hit?.savedOn ? rows.findIndex((r) => r.snapshot_date >= hit.savedOn) : -1
  const cat = last.cat || first.cat || '분야'
  const diff = first.rank_now - last.rank_now
  const Wrap = embedded ? 'div' : 'section'
  // 짚은 위치에서 가장 가까운 '순위가 있는 날'
  const pick = (e) => {
    const box = e.currentTarget.getBoundingClientRect()
    const px = ((e.clientX - box.left) / box.width) * W
    let best = null
    rows.forEach((r, i) => {
      if (r.rank_now == null) return
      if (best == null || Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i
    })
    setHover(best)
  }
  const hv = hover != null ? rows[hover] : null
  const tipX = hv ? Math.min(Math.max(x(hover), 58), W - 58) : 0 // 말풍선(폭 112)이 양옆으로 잘리지 않게
  return (
    <Wrap className={`${embedded ? 'rankcard rankcard--embedded' : 'card rankcard'} rise`} style={{ animationDelay: '0.34s' }}>
      <h2 className="h3 rankcard__title">순위 흐름</h2>
      <p className="sub">
        {cat} 인기대출 · {fmtDate(first.snapshot_date)} <b className="num">{first.rank_now}위</b> → {fmtDate(last.snapshot_date)}{' '}
        <b className={`num${diff > 0 ? ' up' : ''}`}>{last.rank_now}위</b>
        {diff > 0 ? ` (▲${diff})` : diff < 0 ? ` (▼${-diff})` : ' · 순위 그대로'}
      </p>
      {hit?.hit && (
        <p className="hitline">
          {Icon.ginkgo(true, 18)}
          <span>
            내가 <b>{fmtDate(hit.savedOn)}</b>에 콕한 책이 <b>{hit.leadDays}일 뒤</b> TOP10에 들었어요
          </span>
        </p>
      )}
      <div ref={boxRef} className="rankchart__box">
        <svg
          className="rankchart"
          width={W}
          height={H}
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={`${cat} 순위 ${first.rank_now}위에서 ${last.rank_now}위로`}
          onPointerMove={pick}
          onPointerDown={pick}
          onPointerLeave={() => setHover(null)}
        >
          {showBand && <rect x={L} y={y(1) - 6} width={W - L - R + 8} height={y(10) - y(1) + 12} rx="8" className="rankchart__band" />}
          {ticks.map((v) => (
            <g key={v}>
              <line x1={L} x2={W - R + 8} y1={y(v)} y2={y(v)} className="rankchart__grid" />
              <text x={L - 10} y={y(v) + 4} textAnchor="end" className="rankchart__tick num">
                {v}위
              </text>
            </g>
          ))}
          {savedIdx >= 0 && (
            <g>
              <line x1={x(savedIdx)} x2={x(savedIdx)} y1={T - 6} y2={H - B + 4} className="rankchart__saved" />
              <text x={x(savedIdx) + 5} y={T + 4} className="rankchart__savedlabel">내가 콕</text>
            </g>
          )}
          {segs.map((pts, k) => (
            <polyline key={k} points={pts.map((p) => p.join(',')).join(' ')} className="rankchart__line" pathLength="1" />
          ))}
          {changes.map((c) => (
            <circle key={c.snapshot_date} cx={x(c.i)} cy={y(c.rank_now)} r="5" fill={STAGE_COLOR[c.stage] || '#4e5968'} className="rankchart__dot" />
          ))}
          {top10 && <circle cx={x(rows.indexOf(top10))} cy={y(top10.rank_now)} r="5" fill="#c2412d" className="rankchart__dot" />}
          <circle cx={x(lastIdx)} cy={y(last.rank_now)} r="6.5" className="rankchart__now" />
          <text x={x(lastIdx) + 11} y={y(last.rank_now) + 5} className="rankchart__nowlabel num">
            {last.rank_now}위
          </text>
          {hv && (
            <g className="rankchart__hover" pointerEvents="none">
              <line x1={x(hover)} x2={x(hover)} y1={T - 6} y2={H - B + 4} />
              <circle cx={x(hover)} cy={y(hv.rank_now)} r="5" />
              <rect x={tipX - 56} y={Math.max(y(hv.rank_now) - 40, 0)} width="112" height="26" rx="8" />
              <text x={tipX} y={Math.max(y(hv.rank_now) - 40, 0) + 17} textAnchor="middle">
                {fmtDate(hv.snapshot_date)} · {hv.rank_now}위
              </text>
            </g>
          )}
          <text x={L} y={H - 8} className="rankchart__date">{fmtDate(rows[0].snapshot_date)}</text>
          <text x={W - R} y={H - 8} textAnchor="end" className="rankchart__date">{fmtDate(rows[rows.length - 1].snapshot_date)}</text>
        </svg>
      </div>
      <div className="rankchart__legend">
        {showBand && (
          <span className="rankchart__mile">
            <i className="is-band" aria-hidden="true" />
            TOP10 구간
          </span>
        )}
        {[
          ...changes.map((c) => ({ d: c.snapshot_date, label: c.stage, color: STAGE_COLOR[c.stage] })),
          ...(top10 ? [{ d: top10.snapshot_date, label: 'TOP10 진입', top: true }] : []),
        ]
          .sort((a, b) => a.d.localeCompare(b.d))
          .map((m) => (
            <span key={m.label + m.d} className="rankchart__mile">
              <i className={m.top ? 'is-top' : ''} style={m.top ? undefined : { background: m.color }} aria-hidden="true" />
              {m.label} <b className="num">{fmtDate(m.d)}</b>
            </span>
          ))}
      </div>
      {!flat && <p className="sub small">점: 단계가 바뀐 날 · 그래프를 누르면 그날 순위</p>}
    </Wrap>
  )
}

function LoanChart({ history, motionKey, bare }) {
  const p = useCountUp(motionKey)
  const rows = (history || []).filter((h) => h.loanCnt != null).slice(-12)
  if (rows.length < 2) return null
  const max = Math.max(...rows.map((r) => r.loanCnt), 1)
  const last = rows[rows.length - 1]
  const prev = rows[rows.length - 2]
  const diff = last.loanCnt - prev.loanCnt
  return (
    <section className={`${bare ? 'bk-sub' : 'card'} rise`} style={{ animationDelay: '0.35s' }}>
      {!bare && <Eyebrow>LOAN TREND</Eyebrow>}
      <h2 className="h2 display">월별 대출 추이</h2>
      <p className="sub">최근 {rows.length}개월 · 정보나루 참여 공공도서관</p>
      <div className="bigstat">
        <strong className="num">
          {Math.round(last.loanCnt * p).toLocaleString()}
          <small>회</small>
        </strong>
        <span className={`chip-stat num ${diff >= 0 ? 'up' : 'down'}`}>
          지난달보다 {diff >= 0 ? '+' : ''}
          {diff.toLocaleString()}회
        </span>
      </div>
      <div className="bars" role="img" aria-label={`최근 ${rows.length}개월 대출 건수 막대그래프`}>
        {rows.map((r, i) => (
          <div key={r.month} className="bars__col">
            <div
              className={`bars__bar barup${i === rows.length - 1 ? ' is-last' : ''}`}
              style={{ height: `${Math.round((r.loanCnt / max) * 120)}px`, ...delay(i, 0.45, 0.04, 12) }}
              title={`${r.month} ${r.loanCnt}회`}
            />
            <span className={i === rows.length - 1 ? 'is-last' : ''}>{Number((r.month.match(/(\d+)월/) || [])[1])}월</span>
          </div>
        ))}
      </div>
    </section>
  )
}

const MIN_GROUP_LOANS = 50

// 대출 '횟수'로 줄 세우면 도서관 이용이 가장 많은 40대 여성이 거의 모든 책에서 1위가 된다.
// 그래서 '각 연령·성별 그룹 안에서 이 책이 몇 위인지'로 이 책을 특히 좋아하는 그룹을 고른다.
function Groups({ groups }) {
  const top = [...(groups || [])]
    // 이용자가 적은 그룹은 몇 번만 빌려도 순위가 튀어서, 대출 50회 이상인 그룹만 본다
    .filter((g) => g.ranking && g.age && g.age.trim() && (g.loanCnt ?? 0) >= MIN_GROUP_LOANS)
    .sort((a, b) => a.ranking - b.ranking)
    .slice(0, 3)
  if (top.length === 0) return null
  const best = top[0].ranking
  return (
    <section className="card rise" style={{ animationDelay: '0.45s' }}>
      <Eyebrow>WHO READS</Eyebrow>
      <h2 className="h2 display">누가 특히 많이 빌렸을까요</h2>
      <p className="sub">그 그룹이 빌린 책 중에서 이 책이 몇 위인지 비교했어요 (대출 {MIN_GROUP_LOANS}회 이상 그룹)</p>
      <p className="groups__lead">
        <b>
          {top[0].age} {top[0].gender}
        </b>
        이 빌린 책 중 <b>{top[0].ranking.toLocaleString()}위</b>예요
      </p>
      <div className="hbars">
        {top.map((g, i) => (
          <div
            key={g.age + g.gender}
            className="hbars__row"
            aria-label={`${g.age} ${g.gender}이 빌린 책 중 ${g.ranking}위, ${g.loanCnt}회 대출`}
          >
            <span className="hbars__label">
              {g.age} {g.gender}
            </span>
            <span className="hbars__track">
              <span
                className={`hbars__fill barx${i === 0 ? ' is-top' : ''}`}
                style={{ width: `${Math.max(12, Math.round((best / g.ranking) * 100))}%`, ...delay(i, 0.6, 0.08) }}
              />
            </span>
            <span className="hbars__num">
              <b className="num">
                {g.ranking.toLocaleString()}
                <i>위</i>
              </b>
              <small className="num">{g.loanCnt.toLocaleString()}회 대출</small>
            </span>
          </div>
        ))}
      </div>
    </section>
  )
}

function shopLinks(isbn) {
  const q = encodeURIComponent(firstIsbn(isbn))
  return [
    {
      id: 'coupang', name: '쿠팡', mark: '쿠', domain: 'coupang.com', sub: '로켓배송 도서', direct: !!(COUPANG_LINKS[isbn] || COUPANG_LINKS[firstIsbn(isbn)]),
      url: COUPANG_LINKS[isbn] || COUPANG_LINKS[firstIsbn(isbn)] || `https://www.coupang.com/np/search?q=${q}`,
    },
    // 교보문고·알라딘은 ISBN 주소가 그 책 상품 페이지로 바로 연결된다 (2026-11-03 확인)
    { id: 'kyobo', name: '교보문고', mark: '교', domain: 'kyobobook.co.kr', sub: '이 책 상품 페이지로 바로', direct: true, url: `http://www.kyobobook.co.kr/product/detailViewKor.laf?mallGb=KOR&ejkGb=KOR&barcode=${q}` },
    { id: 'aladin', name: '알라딘', mark: '알', domain: 'aladin.co.kr', sub: '이 책 상품 페이지로 바로', direct: true, url: `https://www.aladin.co.kr/shop/wproduct.aspx?ISBN=${q}` },
    // YES24·네이버는 ISBN으로 바로 가는 공개 주소가 없어 ISBN 검색 결과(보통 그 책 1권)로 연결한다
    { id: 'yes24', name: 'YES24', mark: 'Y', domain: 'yes24.com', sub: 'ISBN으로 정확히 검색', direct: false, url: `https://www.yes24.com/Product/Search?domain=BOOK&query=${q}` },
    { id: 'naver', name: '네이버 도서', mark: 'N', domain: 'naver.com', sub: '여러 판매처 가격 비교', direct: false, url: `https://search.shopping.naver.com/book/search?query=${q}` },
  ]
}

// 서점 로고: 각 사이트가 직접 쓰는 아이콘(파비콘)을 불러온다. 못 불러오면 글자 아이콘으로.
function ShopLogo({ shop }) {
  const [fail, setFail] = useState(false)
  if (fail || !shop.domain) return <span className={`shop__mark shop__mark--${shop.id}`}>{shop.mark}</span>
  return (
    <span className="shop__logo">
      <img src={`https://www.google.com/s2/favicons?domain=${shop.domain}&sz=128`} alt="" width="32" height="32" loading="lazy" onError={() => setFail(true)} />
    </span>
  )
}

// 블로그 초안 (/draft): 매일 아침 자동으로 만든 네이버 블로그 글. 검색에는 안 나오게 한다.
function CopyBtn({ text, label }) {
  const [done, setDone] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setDone(true)
      setTimeout(() => setDone(false), 1600)
    } catch (_e) {
      // 복사가 막힌 브라우저: 길게 눌러 직접 복사
    }
  }
  return (
    <button type="button" className={`btn ${done ? 'btn--primary' : 'btn--soft'} draft__copy`} onClick={copy} aria-live="polite">
      {done ? '복사했어요 ✓' : label}
    </button>
  )
}

// '내 생각'을 그 책 문단 끝에 끼운다. 비워 두면 본문은 그대로 (2026-12-23 애드포스트 준비)
function withNotes(body, notes) {
  return (body || '')
    .split('\n\n\n')
    .map((part) => {
      const n = part.match(/^(\d)\. 『/)?.[1]
      const note = n && (notes[n - 1] || '').trim()
      return note ? `${part}\n\n${note}` : part
    })
    .join('\n\n\n')
}
const NOTES_KEY = 'chaekkok.draft.notes'
function readNotes() {
  try {
    return JSON.parse(localStorage.getItem(NOTES_KEY)) || {}
  } catch (_e) {
    return {}
  }
}

function Drafts() {
  const [notes, setNotes] = useState(readNotes)
  const [list, setList] = useState(null)
  const [i, setI] = useState(0)
  useEffect(() => {
    setPageMeta('블로그 초안 | 책콕', '/draft')
    const m = document.createElement('meta')
    m.name = 'robots'
    m.content = 'noindex, nofollow'
    document.head.appendChild(m)
    supabase
      .from('blog_drafts')
      .select('*')
      .order('day', { ascending: false })
      .limit(14)
      .then(({ data }) => setList(data || []))
    return () => m.remove()
  }, [])
  const d = list?.[i]
  const mine = (d && notes[d.day]) || []
  const body = d ? withNotes(d.body, mine) : ''
  const written = mine.filter((t) => (t || '').trim()).length
  const setNote = (n, text) => {
    const row = [...mine]
    row[n] = text
    const days = Object.entries({ ...notes, [d.day]: row }).sort((a, b) => (a[0] < b[0] ? 1 : -1)).slice(0, 14)
    const next = Object.fromEntries(days)
    setNotes(next)
    try {
      localStorage.setItem(NOTES_KEY, JSON.stringify(next))
    } catch (_e) {
      // 저장이 막힌 브라우저: 화면에만 남는다
    }
  }
  return (
    <>
      <header className="pagehead">
        <Eyebrow>BLOG DRAFT</Eyebrow>
        <h1 className="h1 display">블로그 초안</h1>
        <span className="sub">매일 아침 데이터가 들어오면 자동으로 만들어져요. 복사해서 네이버 블로그에 붙여 넣으세요.</span>
      </header>
      <div className="stack">
        {!list && <section className="card"><Loading /></section>}
        {list && list.length === 0 && <section className="card"><p className="state">아직 만들어진 초안이 없어요.</p></section>}
        {list && list.length > 0 && (
          <section className="card draft">
            <div className="draft__days">
              {list.map((x, n) => (
                <button key={x.day} type="button" className={`pill pill--btn${n === i ? ' is-on' : ''}`} onClick={() => setI(n)}>
                  {fmtDate(x.day)}
                </button>
              ))}
            </div>
            <p className="label">1. 제목</p>
            <p className="draft__title">{d.title}</p>
            <CopyBtn text={d.title} label="제목 복사" />
            {d.book_titles?.length > 0 && (
              <>
                <p className="sub small">책 이름이 앞에 오는 제목 (선택): {d.book_titles[0]} 책 추천 도서관 대출 늘어난 책 {d.book_titles.length}권</p>
                <CopyBtn text={`${d.book_titles[0]} 책 추천 도서관 대출 늘어난 책 ${d.book_titles.length}권`} label="이 제목 복사" />
              </>
            )}
            {d.book_titles?.length > 0 && (
              <>
                <p className="label">책 첨부할 때 검색어 (선택 · 글감 → 책)</p>
                <div className="draft__books">
                  {d.book_titles.map((t) => (
                    <CopyBtn key={t} text={t} label={`『${t}』 복사`} />
                  ))}
                </div>
                <p className="sub small">본문은 붙여 넣기만 해도 완성이에요. 책을 첨부하고 싶으면 각 책 번호 줄(1. 『…』) 아래에 넣어 주세요(선택).</p>
              </>
            )}
            {d.book_titles?.length > 0 && (
              <>
                <p className="label">내 생각 ({written}/{d.book_titles.length}권 적음)</p>
                <p className="sub small">
                  한 권이라도 두세 문장 직접 써 주세요. 왜 눈에 들어왔는지, 누구에게 권하고 싶은지면 충분해요. 읽지 않은 책은 읽은 것처럼 쓰지 마세요.
                  적은 글은 아래 본문의 그 책 끝에 바로 들어가고, 이 기기에만 저장돼요.
                </p>
                {d.book_titles.map((t, n) => (
                  <textarea
                    key={`${d.day}-${n}`}
                    className="draft__note"
                    rows={3}
                    aria-label={`『${t}』 내 생각`}
                    placeholder={`『${t}』에 대한 내 생각`}
                    value={mine[n] || ''}
                    onChange={(e) => setNote(n, e.target.value)}
                  />
                ))}
              </>
            )}
            <p className="label">2. 본문</p>
            <pre className="draft__body">{body}</pre>
            <CopyBtn text={body} label="본문 복사" />
            <p className="label">3. 태그</p>
            <p className="draft__tags">{d.tags}</p>
            <CopyBtn text={d.tags} label="태그 복사" />
            {d.poll && (
              <>
                <p className="label">4. 유튜브 커뮤니티 투표 (선택)</p>
                <p className="sub small">유튜브 스튜디오 → 게시물 → 설문 조사에서 본문과 옵션 3개를 넣고, 옵션마다 책 표지 이미지를 올려 주세요.</p>
                <pre className="draft__body">{d.poll.text}</pre>
                <CopyBtn text={d.poll.text} label="투표 본문 복사" />
                <div className="draft__books">
                  {d.poll.options.map((t, n) => (
                    <CopyBtn key={t} text={t} label={`옵션 ${n + 1} 복사`} />
                  ))}
                </div>
                <ol className="sub small">
                  {d.poll.options.map((t) => (
                    <li key={t}>{t}</li>
                  ))}
                </ol>
                <p className="sub small">
                  정답 공개는 {fmtDate(d.poll.answer_on)}쯤이에요. 그날 비교할 지금 순위:{' '}
                  {d.poll.baseline.map((b) => `${b.title} ${b.cat} ${b.rank}위`).join(' · ')}
                </p>
              </>
            )}
            <p className="sub small">책 표지 사진은 저작권 문제가 생길 수 있어서 넣지 않았어요. 사진이 필요하면 책콕 화면을 캡처해서 넣어 주세요.</p>
          </section>
        )}
      </div>
    </>
  )
}

function CopyIsbn({ isbn }) {
  const [done, setDone] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(isbn)
      setDone(true)
      setTimeout(() => setDone(false), 1600)
    } catch (_e) {
      // 복사가 막힌 브라우저
    }
  }
  return (
    <button type="button" className={`pill pill--btn isbncopy${done ? ' is-on' : ''}`} onClick={copy} aria-live="polite">
      {done ? '복사했어요' : 'ISBN 복사'}
    </button>
  )
}

// 도서관 홈페이지에서 지금 대출 상태 확인 (2026-12-04)
// 정보나루 대출 여부는 '어제' 상태라, 누르면 책 이름을 복사해 두고 그 도서관 홈페이지를 새 창으로 연다.
// 검색 결과 주소 형식을 아는 도서관은 searchUrlOf가 검색 결과로 바로 보낸다 (서버에서 읽어 오지 않고 사용자가 직접 연다).
// 수원시 도서관 모바일 검색 결과 주소 (2026-12-04 승환님이 보내 준 주소 그대로, 검색어만 바꿈). manageCode는 수원시 도서관 전체.
const SUWON_LIBS = '141025,141549,141572,141552,141093,141542,141550,141092,141537,141551,141301,141595,141596,141612,141085,141086,141087,141064,141138,341147,141107,141108,741159'
function searchUrlOf(home, title) {
  if (/suwonlib\.go\.kr/i.test(home || '') && title) {
    const q = new URLSearchParams({
      historyChk: 'Y', isSearchType: 'normal', searchTxt: title, searchKind: 'book', manageCode: SUWON_LIBS,
      isInnerSearch: 'F', keywordSearch: 'false', displayNo: '10', orderbyItem: 'ACCURACY_SORT', orderby: 'DESC', pageNo: '1',
    })
    return `https://mob.suwonlib.go.kr/search?${q}`
  }
  return '' // 다른 도서관은 검색 주소 형식을 알게 되면 여기에 더한다
}
// 수원시 도서관은 휴대폰에서 모바일 사이트를 연다 (2026-12-04 확인: 상세 주소 /detail/ISBN/자료번호는 자료번호 없이는 404,
// 자료번호는 정보나루에 없어 검색 결과로 바로 보내지는 못함)
function homeFor(home) {
  const narrow = typeof window !== 'undefined' && window.matchMedia?.('(max-width: 760px)').matches
  if (narrow && /suwonlib\.go\.kr/i.test(home)) return 'https://mob.suwonlib.go.kr/'
  return home
}
function LiveCheck({ name, home, title, libCode }) {
  const [done, setDone] = useState(false)
  const direct = searchUrlOf(home, title)
  const url = direct || homeFor(home)
  const go = async () => {
    // 어느 도서관에서 눌렀는지만 센다 (live_check_clicks, 개인정보 없음) → 많이 눌린 지역부터 바로 가기 주소를 더한다
    if (!IS_BOT && libCode) supabase.rpc('log_live_check', { p_lib: String(libCode) }).then(() => {}, () => {})
    if (direct) return
    try {
      await navigator.clipboard.writeText(title)
      setDone(true)
      setTimeout(() => setDone(false), 4000)
    } catch (_e) {
      // 복사가 막힌 브라우저: 홈페이지만 연다
    }
  }
  return (
    <a className={`pill pill--btn lib__hp lib__live${done ? ' is-on' : ''}`} href={url} target="_blank" rel="noopener noreferrer" onClick={go}
      aria-label={direct ? `${name} 홈페이지에서 이 책 검색 결과 열기 (새 창)` : `${name} 홈페이지에서 지금 대출 상태 확인 (새 창, 책 이름 복사)`}
      title={direct ? '도서관 홈페이지의 이 책 검색 결과를 열어요.' : '책 이름을 복사해 두고 홈페이지를 열어요. 검색창에 붙여 넣으세요.'}>
      {done ? '책 이름 복사됨' : '지금 확인'}
    </a>
  )
}

// 왜 뜨는지: 5가지 근거 중 이 책에 해당하는 것만 보여준다 (신뢰도는 2026-11-15부터 예보 확률로 정한다)
// (꾸준한 상승·지난달 대출 증가는 2주 뒤 결과와 관계가 없어서 2026-11-10에 근거에서 뺐다)
function useEvidence(isbn) {
  const [ev, setEv] = useState(null)
  useEffect(() => {
    let off = false
    shared(`ev:${isbn}`, () =>
      supabase
        .from('v_book_state_latest')
        .select('rank_now,rank_prev,rank_mid,rank_change_ratio,new_entry,hot_diff,rise_steady,loan_growth,regions,demo_groups,librarian,yt_spike,gt_spike,cat,sources,list_size')
        .eq('isbn13', isbn)
        .maybeSingle()
        .then(({ data }) => data || null),
    ).then((data) => !off && setEv(data))
    return () => {
      off = true
    }
  }, [isbn])
  return ev
}

// 책 상세 '이 책을 이야기한 영상' (book_videos, 2026-11-24). 유튜브 검색은 새벽 수집에서만 하고 화면은 저장된 것만 읽는다
function useBookVideos(isbn) {
  const [rows, setRows] = useState([])
  useEffect(() => {
    let off = false
    setRows([])
    if (IS_BOT) return
    shared(`vid:${isbn}`, () =>
      supabase
        .from('book_videos')
        .select('video_id,title,channel,thumb')
        .eq('isbn13', isbn)
        .order('rank')
        .limit(3)
        .then(({ data }) => data || []),
    )
      .then((data) => !off && setRows(data))
      .catch(() => {})
    return () => {
      off = true
    }
  }, [isbn])
  return rows
}

// 썸네일만 먼저 보여 주고, 누르면 그 자리에서 유튜브 플레이어를 연다 (쿠키 적은 youtube-nocookie)
function BookVideo({ videos, playing, setPlaying }) {
  const [i, setI] = useState(0)
  const v = videos[Math.min(i, videos.length - 1)]
  if (!v) return null
  const thumb = v.thumb || `https://i.ytimg.com/vi/${v.video_id}/hqdefault.jpg`
  return (
    <figure className={`pvid${playing ? ' is-playing' : ''}`}>
      <div className="pvid__frame">
        {playing ? (
          <iframe
            src={`https://www.youtube-nocookie.com/embed/${v.video_id}?autoplay=1&rel=0&playsinline=1`}
            title={v.title || '책 소개 영상'}
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
          />
        ) : (
          <button className="pvid__play" onClick={() => setPlaying(true)} aria-label={`영상 재생: ${v.title || ''}`}>
            <img src={thumb} alt="" loading="lazy" />
            <span className="pvid__btn" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="22" height="22"><path d="M8 5.5v13l11-6.5z" fill="currentColor" /></svg>
            </span>
          </button>
        )}
      </div>
      <figcaption className="pvid__cap">
        <span className="pvid__title">{v.title}</span>
        <span className="pvid__meta">
          {v.channel && <span className="pvid__src">{v.channel}</span>}
          <span className="pvid__yt">{v.channel ? '· ' : ''}YouTube</span>
          {videos.length > 1 && (
            <span className="pvid__nav">
              {videos.map((x, k) => (
                <button
                  key={x.video_id}
                  className={k === i ? 'is-on' : ''}
                  onClick={() => {
                    setI(k)
                    setPlaying(false)
                  }}
                  aria-label={`${k + 1}번째 영상`}
                />
              ))}
            </span>
          )}
        </span>
      </figcaption>
    </figure>
  )
}

function evidenceOf(e) {
  if (!e) return []
  const cat = e.cat || '분야'
  const out = []
  const rcr = Number(e.rank_change_ratio)
  if (rcr >= 0.2 && e.rank_prev && e.rank_now)
    out.push({ title: `순위 ${Math.round(rcr * 100)}% 상승`, desc: `${cat} ${e.rank_prev}위 → ${e.rank_now}위, 일주일 동안` })
  if (e.new_entry) out.push({ title: '새로 진입', desc: `지난주엔 ${cat} 인기대출 목록에 없다가 ${e.rank_now}위로 들어왔어요` })
  if (e.hot_diff > 0) out.push({ title: '전국 대출 급상승', desc: `전국 공공도서관 대출 급상승 목록 ▲${e.hot_diff}` })
  if (e.regions >= 3 || e.demo_groups >= 3) {
    const parts = [e.regions >= 3 && `${e.regions}개 지역`, e.demo_groups >= 3 && `${e.demo_groups}개 연령·성별 목록`].filter(Boolean)
    out.push({ title: '여러 곳에서 인기', desc: `${parts.join(' · ')}에서 인기대출 순위에 올랐어요` })
  }
  const ext = [e.librarian && '국립중앙도서관 사서 추천', e.yt_spike && '유튜브 언급 급증', e.gt_spike && '검색 관심 급증'].filter(Boolean)
  if (ext.length) out.push({ title: '도서관 밖 신호', desc: ext.join(' · ') })
  return out
}

function WhyRising({ isbn }) {
  const ev = useEvidence(isbn)
  const list = evidenceOf(ev)
  const [open, setOpen] = useState(false)
  useEffect(() => setOpen(false), [isbn])
  if (!list.length) return null
  const peek = list.slice(0, 2).map((x) => x.title).join(' · ') + (list.length > 2 ? ` 외 ${list.length - 2}개` : '')
  return (
    <div className={`why${open ? ' is-open' : ''}`}>
      <button type="button" className="why__head" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span className="why__text">
          <span className="why__title">
            왜 뜨나요 <span>근거 {list.length}개</span>
          </span>
          {!open && <span className="why__peek">{peek}</span>}
        </span>
        <span className="why__chev" aria-hidden="true">{Icon.chev()}</span>
      </button>
      {open && <ul className="why__list">
        {list.map((x) => (
          <li key={x.title}>
            <span className="why__check" aria-hidden="true">✓</span>
            <span>
              <b>{x.title}</b>
              <small>{x.desc}</small>
            </span>
          </li>
        ))}
      </ul>}
    </div>
  )
}


/* ================= 책 상세 (2026-11-18 '따뜻한 서재 × 책콕 블루' 시안) ================= */

// 'A :부제', 'A =부제 /English' 에서 부제만
// 정보나루 제목 "본제 :부제 =대등표제(영문) /책임표시"에서 부제만. 대등표제(= 뒤)는 버린다
// 예: "시대예보 :수고인류의 시간 =Forecast of the times : the time of sugo sapiens" → "수고인류의 시간"
function subtitleOf(t) {
  if (!t) return null
  const i = t.indexOf(':')
  if (i < 0) return null
  const sub = t.slice(i + 1).split(/\s=|\s\//)[0].trim()
  return sub && sub !== shortTitle(t) && !/^[\x00-\x7F]+$/.test(sub) ? sub : null
}

// 정보나루 키워드 중 책 성격을 말해 주지 않는 말은 칩에서 뺀다
const TAG_SKIP = new Set(['올해', '수천', '과정', '방법', '시대', '오늘', '지금', '하나', '정도', '부분', '경우', '내용', '모든', '이번', '이유', '사실', '자신', '우리', '저자', '작가', '출간', '책'])
function cleanKeywords(list) {
  return (list || []).filter((k) => k?.word && !TAG_SKIP.has(k.word) && k.word.length <= 12)
}

// 최근 2주 안에서 가장 낮았던 순위 → 지금 순위 ('12일 만에 127위 → 1위')
function rankJourney(rows) {
  const r = (rows || []).filter((x) => x.rank_now != null)
  if (r.length < 2) return null
  const now = r[r.length - 1]
  const recent = r.filter((x) => dayDiff(x.snapshot_date, now.snapshot_date) <= 14)
  const worst = recent.reduce((a, b) => (b.rank_now > a.rank_now ? b : a), recent[0])
  const days = dayDiff(worst.snapshot_date, now.snapshot_date)
  if (!days || worst.rank_now - now.rank_now < 5) return null
  return `${now.cat || '분야'} ${now.rank_now}위 · ${days}일 만에 ${worst.rank_now}위 → ${now.rank_now}위`
}

// 책 상세 한 줄 요약: 순위 흐름 · 단계 · 대출 증가 · 많이 빌린 독자를 한 문장으로 (2026-11-24)
// 예: "사회과학 166위에서 14일 만에 41위로 오른 떠오름 단계 책으로, 10월 대출이 9월의 약 14배로 늘었고 40대 여성이 가장 많이 빌려요."
function bookOneLiner({ cat, rankNow, journey, stage, lastM, prevM, monthOf, topGrp }) {
  const j = journey && journey.match(/(\d+)일 만에 (\d+)위 → (\d+)위/)
  const head = j
    ? `${cat} ${j[2]}위에서 ${j[1]}일 만에 ${j[3]}위로 오른`
    : rankNow != null
      ? `${cat} ${rankNow}위인`
      : ''
  const kind = stage ? `${stage} 단계 책` : '책'
  const parts = []
  if (lastM?.loanCnt && prevM?.loanCnt) {
    const r = lastM.loanCnt / prevM.loanCnt
    const a = monthOf(lastM)
    const b = monthOf(prevM)
    if (r >= 2) parts.push(`${a}월 대출이 ${b}월의 약 ${Math.round(r)}배로 늘었고`)
    else if (r >= 1.1) parts.push(`${a}월 대출이 ${b}월보다 ${Math.round((r - 1) * 100)}% 늘었고`)
  }
  if (topGrp) parts.push(`${grpLab(topGrp)}이 가장 많이 빌려요`)
  if (!head && !parts.length) return null
  const lead = `${head ? head + ' ' : ''}${kind}`
  if (!parts.length) return `${lead}이에요.`
  const tail = parts.join(' ').replace(/늘었고$/, '늘었어요')
  return `${lead}으로, ${tail}.`
}

// 책 상세: 4단계(포착 → 떠오름 → 확산 → 스테디) 한 줄 그래프에 지금 단계 표시 (2026-11-24)
const STAGE_NOTE = { 포착: '대출이 막 오르기 시작', 떠오름: '순위가 빠르게 오르는 중', 확산: '여러 지역·독자층으로 퍼지는 중', 스테디: '오래 꾸준히 빌리는 책' }
function StageLine({ stage }) {
  const i = STAGES.indexOf(stage)
  if (i < 0) return null
  return (
    <div className="stline" role="img" aria-label={`트렌드 단계 ${STAGES.join(', ')} 가운데 지금 ${stage} 단계`}>
      <div className="stline__track" style={{ '--p': i / (STAGES.length - 1) }}>
        <i className="stline__fill" aria-hidden="true" />
        {STAGES.map((s, k) => (
          <div key={s} className={`stline__step${k < i ? ' is-past' : ''}${k === i ? ' is-now' : ''}`}>
            <i className="stline__dot" aria-hidden="true" />
            <span>{s}</span>
          </div>
        ))}
      </div>
      <p className="stline__note">
        지금 <b>{stage}</b> 단계 · {STAGE_NOTE[stage]}
      </p>
    </div>
  )
}

function BkShareIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
      <circle cx="6" cy="12" r="2.5" />
      <circle cx="18" cy="6" r="2.5" />
      <circle cx="18" cy="18" r="2.5" />
      <path d="M8.2 11l7.6-3.8M8.2 13l7.6 3.8" />
    </svg>
  )
}

// 누가 빌렸나: 연령대 비율 + 성별 비율 + '가장 많이 빌린 그룹 / 그룹 안 순위가 가장 높은 그룹'
// 누가 빌렸나: 성별·연령 나비 그래프 + 가장 많이 빌린 그룹 1·2위 + 같은 분야와 비교
const AGE_ORDER = ['영유아', '유아', '초등', '청소년', '20대', '30대', '40대', '50대', '60대이상']
const ageLab = (a) => (a === '60대이상' ? '60대~' : a)
const grpLab = (x) => `${ageLab(x.age)} ${x.gender}`

function useFieldDemo(cat, child) {
  const [rows, setRows] = useState(null)
  useEffect(() => {
    let off = false
    setRows(null)
    if (!cat) return
    supabase.rpc('field_demo', { p_cat: cat, p_child: !!child }).then(({ data }) => !off && setRows(data || []))
    return () => {
      off = true
    }
  }, [cat, child])
  return rows
}

function WhoBorrowed({ groups, bare, cat, child }) {
  const field = useFieldDemo(cat, child)
  const g = (groups || []).filter((x) => x.age && x.age.trim() && x.loanCnt > 0 && (x.gender === '남성' || x.gender === '여성'))
  const total = g.reduce((a, x) => a + x.loanCnt, 0)
  if (!total) return null
  const cell = (age, gender) => {
    const r = g.find((x) => x.age === age && x.gender === gender)
    return r ? (r.loanCnt * 100) / total : 0
  }
  // 어른 연령대는 늘 보이고, 어린이 연령대는 기록이 있을 때만
  const ages = AGE_ORDER.filter((a) => ['청소년', '20대', '30대', '40대', '50대', '60대이상'].includes(a) || g.some((x) => x.age === a))
  const rows = ages.map((a) => ({ age: a, m: cell(a, '남성'), f: cell(a, '여성') }))
  const mx = Math.max(...rows.flatMap((r) => [r.m, r.f]), 1)
  const fmt = (v) => (v >= 10 ? v.toFixed(1) : v > 0 ? v.toFixed(1) : '0')
  const ranked = [...g].sort((a, b) => b.loanCnt - a.loanCnt)
  const top = ranked[0]
  const second = ranked[1]
  const fem = g.filter((x) => x.gender === '여성').reduce((a, x) => a + x.loanCnt, 0)
  const femPct = Math.round((fem * 100) / total)
  const fieldOk = field && field.length && field[0].books >= 5
  const fTop = fieldOk ? field[0] : null
  const same = fTop && top && fTop.age === top.age && fTop.gender === top.gender
  return (
    <section className={`${bare ? 'bk-sub' : 'card bk-card'} bk-who rise`} style={{ animationDelay: '0.4s' }}>
      <h2 className="h2 display">성별 · 연령별 인기 분포</h2>
      <p className="sub">최근 대출 {total.toLocaleString()}건 기준</p>
      <div className="bk-who__grid">
        <div className="bk-fly" role="table" aria-label="성별·연령별 대출 비율">
          {rows.map((r, i) => (
            <div key={r.age} className="bk-fly__row" role="row" aria-label={`${ageLab(r.age)} 남성 ${fmt(r.m)}%, 여성 ${fmt(r.f)}%`}>
              <span className="bk-fly__side bk-fly__side--m">
                <em className="num">{fmt(r.m)}</em>
                <i style={{ width: `${r.m > 0 ? Math.max(2, (r.m / mx) * 100) : 0}%`, ...delay(i, 0.45, 0.05) }} />
              </span>
              <span className="bk-fly__age">{ageLab(r.age)}</span>
              <span className="bk-fly__side bk-fly__side--f">
                <i style={{ width: `${r.f > 0 ? Math.max(2, (r.f / mx) * 100) : 0}%`, ...delay(i, 0.45, 0.05) }} />
                <em className="num">{fmt(r.f)}</em>
              </span>
            </div>
          ))}
          <div className="bk-fly__legend">
            <span>
              남성 <i className="dot dot--m" />
            </span>
            <span>
              <i className="dot dot--f" /> 여성
            </span>
            <span className="bk-fly__unit">(단위: %)</span>
          </div>
        </div>
        <div className="bk-who__side">
          <div className="bk-who__top">
            <p>이 책을 가장 많이 빌린 사람</p>
            <div>
              {top && (
                <span>
                  <b>1위</b> {grpLab(top)}
                </span>
              )}
              {second && (
                <span>
                  <b>2위</b> {grpLab(second)}
                </span>
              )}
            </div>
          </div>
          <div className="bk-who__cmp">
            {fTop && top ? (
              same ? (
                <p>
                  <b>{cat} 분야</b>는 <b>{grpLab(fTop)}</b>이 가장 즐겨 보는데,
                  <br />이 책도 <b>{grpLab(top)}</b>이 가장 많이 보고 있어요
                </p>
              ) : (
                <p>
                  <b>{cat} 분야</b>는 <b>{grpLab(fTop)}</b>이 가장 즐겨 보는데,
                  <br />이 책은 <b>{grpLab(top)}</b>이 많이 보고 있어요
                </p>
              )
            ) : (
              <p>
                여성 <b>{femPct}%</b> · 남성 <b>{100 - femPct}%</b>가 빌렸어요
              </p>
            )}
            {fTop && <small>분야 기준: 책콕이 모은 {cat} 책 {fTop.books}권의 대출 비율 평균</small>}
          </div>
        </div>
      </div>
    </section>
  )
}

// 이 책의 키워드가 붙은 다른 책 (첫 키워드부터, 3권 이상 나오는 키워드)
function useKeywordBooks(isbn, words) {
  const [res, setRes] = useState(null)
  const key = words.slice(0, 4).join('|')
  useEffect(() => {
    let off = false
    setRes(null)
    const ws = words.slice(0, 4)
    if (!ws.length) return
    supabase
      .from('v_keyword_books')
      .select('word,isbn13,title,author,cover_url,stage,momentum,addition_symbol')
      .in('word', ws)
      .neq('isbn13', isbn)
      .order('momentum', { ascending: false, nullsFirst: false })
      .limit(80)
      .then(({ data }) => {
        if (off) return
        for (const w of ws) {
          const seen = new Set()
          const list = (data || []).filter((r) => r.word === w && !isChildBook({ additionSymbol: r.addition_symbol }) && !seen.has(shortTitle(r.title)) && seen.add(shortTitle(r.title)))
          if (list.length >= 3) return setRes({ word: w, list: list.slice(0, 8) })
        }
        setRes({ word: null, list: [] })
      })
    return () => {
      off = true
    }
  }, [isbn, key]) // eslint-disable-line react-hooks/exhaustive-deps
  return res
}

// 다음에 읽을 책: 함께 빌린 · 깊게 읽는 독자 · #키워드를 선반 하나에 탭으로 (책결처럼 한 번에 하나만)
function NextReads({ isbn, co, coverOf, recs, words }) {
  const kw = useKeywordBooks(isbn, words)
  const [tab, setTab] = useState('co')
  useEffect(() => setTab('co'), [isbn])
  const coKeys = new Set(co.map((c) => shortTitle(c.title)))
  const deepSeen = new Set(coKeys)
  const deep = [...(recs?.mania || []), ...(recs?.reader || [])].filter((b) => b.title && !deepSeen.has(shortTitle(b.title)) && deepSeen.add(shortTitle(b.title))).slice(0, 8)
  const tabs = [
    co.length && { id: 'co', label: '함께 빌린 책', note: '이 책을 빌린 사람들이 같이 빌린 책', list: co.slice(0, 8).map((c) => ({ ...c, cover_url: coverOf(c) })) },
    deep.length && { id: 'deep', label: '깊게 읽는 독자', note: '이 분야를 많이 읽는 사람들이 함께 고른 책', list: deep },
    kw?.word && { id: 'kw', label: `#${kw.word}`, note: '같은 키워드 책 중 요즘 뜨는 순', list: kw.list, more: keywordHref(kw.word) },
  ].filter(Boolean)
  const cur = tabs.find((t) => t.id === tab) || tabs[0]
  // 옆으로 넘기기 버튼: 더 넘길 쪽에만 보이고, 표지 높이 가운데에 둔다
  const scRef = useRef(null)
  const [nav, setNav] = useState({ prev: false, next: false, top: 70 })
  const measure = () => {
    const el = scRef.current
    if (!el) return
    const cover = el.querySelector('.bk-shelf__cover')
    setNav({ prev: el.scrollLeft > 4, next: el.scrollLeft + el.clientWidth < el.scrollWidth - 4, top: cover ? cover.offsetTop + cover.offsetHeight / 2 : 70 })
  }
  useEffect(() => {
    const el = scRef.current
    if (!el) return
    measure()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    ro?.observe(el)
    const t = setTimeout(measure, 400)
    return () => {
      ro?.disconnect()
      clearTimeout(t)
    }
  }, [cur?.id, cur?.list?.length])
  const slide = (dir) => scRef.current?.scrollBy({ left: dir * scRef.current.clientWidth * 0.8, behavior: 'smooth' })
  if (!tabs.length) return null
  return (
    <section className="bk-shelf bk-next rise" style={{ animationDelay: '0.3s' }}>
      <div className="bk-next__head">
        <h2 className="h2 display">다음에 읽을 책</h2>
        <div className="bk-deep__tabs" role="tablist">
          {tabs.map((t) => (
            <button key={t.id} role="tab" aria-selected={cur.id === t.id} className={cur.id === t.id ? 'is-on' : ''} onClick={() => setTab(t.id)}>
              {t.label}
            </button>
          ))}
        </div>
      </div>
      <p className="sub">
        {cur.note}
        {cur.more && (
          <>
            {' · '}
            <a className="bk-more" href={cur.more}>
              전체 보기 →
            </a>
          </>
        )}
      </p>
      <div className="shelfnav__wrap">
      {nav.prev && (
        <button className="shelfnav shelfnav--prev" style={{ top: nav.top }} onClick={() => slide(-1)} aria-label="앞의 책 보기">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
        </button>
      )}
      {nav.next && (
        <button className="shelfnav shelfnav--next" style={{ top: nav.top }} onClick={() => slide(1)} aria-label="다음 책 보기">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M9 5l7 7-7 7" /></svg>
        </button>
      )}
      <div className="bk-shelf__scroll" style={{ '--n': cur.list.length }} key={cur.id} ref={scRef} onScroll={measure}>
        <div className="bk-shelf__row">
          {cur.list.map((c) => (
            <a key={c.isbn13 || c.title} className="bk-shelf__item" href={`/book/${encodeURIComponent(c.isbn13)}`}>
              <Cover src={c.cover_url} alt="" className="bk-shelf__cover" title={c.title} />
            </a>
          ))}
        </div>
        <div className="bk-shelf__plank" aria-hidden="true" />
        <div className="bk-shelf__row bk-shelf__row--text">
          {cur.list.map((c) => (
            <a key={c.isbn13 || c.title} className="bk-shelf__item" href={`/book/${encodeURIComponent(c.isbn13)}`} tabIndex={-1}>
              <b>{shortTitle(c.title)}</b>
              <small>{cleanAuthor(c.author)}</small>
            </a>
          ))}
        </div>
      </div>
      </div>
    </section>
  )
}

// 넓은 화면에서는 상세를 왼쪽·오른쪽 칸으로 묶고, 폰에서는 그대로 이어 붙인다
// 우리 동네 몇 등 (2026-12-11): 시도별 인기대출 100위 안에 든 지역과 순위. 내 지역은 맨 앞에.
// 자료: v_region_books (지역마다 최신 날짜, ▲는 일주일 전보다 오른 계단). 로봇에겐 부르지 않는다(DB 지키기).
function RegionRank({ isbn, libs }) {
  const [region] = useStored('chaekkok.region', regionOfAddr(libs?.[0]?.address))
  const [rows, setRows] = useState(null)
  useEffect(() => {
    if (IS_BOT) return
    let off = false
    setRows(null)
    supabase
      .from('v_region_books')
      .select('region,rank,rank_diff,new_entry,region_total,snapshot_date')
      .eq('isbn13', isbn)
      .then(({ data }) => !off && setRows(data || []))
    return () => {
      off = true
    }
  }, [isbn])
  if (!rows || rows.length === 0) return null
  const nameOf = (c) => REGION_LIST.find(([k]) => k === c)?.[1] || c
  const list = rows.slice().sort((a, b) => (a.region === region ? -1 : b.region === region ? 1 : a.rank - b.rank))
  const mine = rows.find((r) => r.region === region)
  const total = rows[0].region_total || RANK_REGIONS.length
  const d = rows[0].snapshot_date
  return (
    <section className="card regionrank">
      <h2 className="h3">{mine ? `${nameOf(region)}에서는 ${mine.rank}위` : '우리 동네에서는 몇 등?'}</h2>
      <p className="sub small">
        시도별 공공도서관 인기대출 100위 기준 · {total}곳 중 {rows.length}곳에서 순위권
        {d ? ` · ${Number(d.slice(5, 7))}월 ${Number(d.slice(8, 10))}일` : ''}
        {!mine && region ? ` · ${nameOf(region)}${(nameOf(region).charCodeAt(nameOf(region).length - 1) - 0xac00) % 28 ? '은' : '는'} 100위 밖` : ''}
      </p>
      <div className="chips chips--wrap" style={{ marginTop: 8 }}>
        {list.map((r) => (
          <a key={r.region} className={`chip${r.region === region ? ' is-on' : ''}`} href={rankHref(nameOf(r.region))}>
            {nameOf(r.region)} {r.rank}위{r.new_entry ? ' NEW' : r.rank_diff > 0 ? ` ▲${r.rank_diff}` : ''}
          </a>
        ))}
      </div>
    </section>
  )
}

function DetailSide({ wide, children }) {
  return wide ? <div className="detail__side">{children}</div> : children
}
function DetailMain({ wide, children }) {
  return wide ? <div className="detail__main">{children}</div> : children
}

function Detail({ isbn, index, wish, toggleWish, libs, setLibs, onPickLibrary, hits }) {
  const wide = useWide()
  const { book, usage, coCovers, loading, base, deepRank } = useBook(isbn, index)
  const ev = useEvidence(isbn)
  const rankHist = useRankHistory(isbn)
  const recs = useBookRecs(isbn)
  const videos = useBookVideos(isbn)
  const [vidPlaying, setVidPlaying] = useState(false)
  const [chartPage, setChartPage] = useState(0)
  useEffect(() => { setVidPlaying(false); setChartPage(0) }, [isbn])
  const keywords = cleanKeywords(usage?.keywords).slice(0, 8)
  const libRef = useRef(null)
  const actRef = useRef(null)
  const [shared, setShared] = useState(false)
  const [barOn, setBarOn] = useState(false)
  const [page, setPage] = useState(0)
  const [pageH, setPageH] = useState(null)
  const pageEls = useRef([])
  const pagesRef = useRef(null)
  useEffect(() => setPage(0), [isbn])
  useEffect(() => {
    const el = pageEls.current[page]
    if (!wide || !el || typeof ResizeObserver === 'undefined') return setPageH(null)
    const ro = new ResizeObserver(() => setPageH(el.offsetHeight))
    ro.observe(el)
    setPageH(el.offsetHeight)
    return () => ro.disconnect()
  }, [page, wide, isbn, !!book])
  useEffect(() => {
    const el = actRef.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    // 위쪽 버튼이 지나가면 아래 고정 버튼을 띄우고, 도서관·서점 칸이 화면에 보이면 다시 숨긴다 (같은 버튼이 두 번 보이지 않게)
    const seen = { act: true, lib: false, buy: false }
    const io = new IntersectionObserver((ents) => {
      for (const e of ents) {
        const k = e.target === el ? 'act' : e.target === libRef.current ? 'lib' : 'buy'
        seen[k] = k === 'act' ? e.isIntersecting || e.boundingClientRect.top >= 0 : e.isIntersecting
      }
      setBarOn(!seen.act && !seen.lib && !seen.buy)
    })
    io.observe(el)
    if (libRef.current) io.observe(libRef.current)
    if (buyRef.current) io.observe(buyRef.current)
    return () => io.disconnect()
  }, [book?.isbn13])
  useEffect(() => {
    if (book) setPageMeta(`${shortTitle(book.title)}${cleanAuthor(book.author) ? ' — ' + cleanAuthor(book.author) : ''} | 책콕`, `/book/${book.isbn13}`)
  }, [book])
  const buyRef = useRef(null)
  const [libOpen, setLibOpen] = useState(false)
  const [heartKey, setHeartKey] = useState(0)
  const p = useCountUp(isbn)
  const stateMap = useContext(StateCtx)
  const back = () => (window.history.length > 1 ? window.history.back() : go('/'))
  // 홈에서 '빌리기/사기'로 들어오면 그 칸으로 바로 내려간다
  const jumpRef = useRef(false)
  useEffect(() => {
    if (jumpRef.current || !book) return
    const h = window.location.hash
    const el = h === '#lib' ? libRef.current : h === '#buy' ? buyRef.current : null
    if (el) {
      jumpRef.current = true
      setTimeout(() => el.scrollIntoView({ behavior: 'smooth', block: 'start' }), 300)
    }
  })
  if (!book) {
    return (
      <div className="detail">
        <header className="detail__bar">
          <button className="iconbtn" onClick={back} aria-label="뒤로">{Icon.back()}</button>
        </header>
        {loading ? <Loading /> : <p className="state">책 정보를 찾지 못했어요.</p>}
      </div>
    )
  }
  const saved = wish.some((w) => w.isbn13 === book.isbn13)
  // 함께 빌린 책: 흔한 책 보정 순(book_recs)이 있으면 그 순서, 없으면 정보나루 순서
  const coSrc = recs?.co?.length ? recs.co : usage?.co_loan || []
  const co = coSrc.filter((c, i, a) => c.title && a.findIndex((x) => shortTitle(x.title) === shortTitle(c.title)) === i).slice(0, 10)
  const st = stateMap.get(book.isbn13)
  const cat = st?.cat || ev?.cat || '분야'
  const rankNow = st?.rank_now ?? ev?.rank_now
  const subtitle = subtitleOf(book.title)
  const pub = base?.publisher || book.publisher
  const year = base?.pub_year || book.pub_year
  const hist = (usage?.loan_history || []).filter((h) => h.loanCnt != null)
  const lastM = hist[hist.length - 1]
  const prevM = hist[hist.length - 2]
  const monthOf = (m) => Number((m?.month?.match(/(\d+)월/) || [])[1])
  const journey = rankJourney(rankHist)
  const topGrp = [...(usage?.loan_grps || [])].filter((x) => x.age && x.gender && x.loanCnt > 0).sort((a, b) => b.loanCnt - a.loanCnt)[0]
  const statItems = [
    rankNow != null
      ? { k: `${cat} 순위`, v: `${rankNow}위`, s: ev?.rank_prev ? `지난주 ${ev.rank_prev}위` : '' }
      : { k: '분야 순위', v: '순위 밖', s: '인기대출 목록에 없어요' },
    lastM
      ? {
          k: `${monthOf(lastM)}월 대출`,
          v: `${lastM.loanCnt.toLocaleString()}회`,
          s: prevM?.loanCnt ? `${monthOf(prevM)}월보다 ${lastM.loanCnt >= prevM.loanCnt ? '+' : ''}${Math.round((lastM.loanCnt / prevM.loanCnt - 1) * 100)}%` : '',
        }
      : book.loan_count != null
        ? { k: '30일 대출', v: `${Math.round(book.loan_count * p).toLocaleString()}회`, s: '' }
        : null,
    topGrp ? { k: '많이 빌린 사람', v: grpLab(topGrp), s: '', text: true } : ev?.regions ? { k: '인기 지역', v: `${ev.regions}곳`, s: '' } : null,
  ].filter(Boolean)
  const onHeart = () => {
    toggleWish(book)
    setHeartKey((k) => k + 1)
  }
  const onShare = async () => {
    const url = `${window.location.origin}/book/${encodeURIComponent(book.isbn13)}`
    try {
      if (navigator.share) await navigator.share({ title: `${shortTitle(book.title)} | 책콕`, url })
      else {
        await navigator.clipboard.writeText(url)
        setShared(true)
        setTimeout(() => setShared(false), 1800)
      }
    } catch {
      /* 공유 취소 */
    }
  }
  // 넓은 화면은 흰 박스를 3쪽(개요 → 데이터 → 빌리기·사기)으로 넘기고, 폰은 위에서 아래로 이어 붙인다
  const goPage = (n) => {
    setPage(n)
    const el = pagesRef.current
    if (el && el.getBoundingClientRect().top < 0) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }
  const openLib = () => (wide ? goPage(2) : setLibOpen(true))
  const toBuy = () => (wide ? goPage(2) : buyRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
  const stageIdx = st?.stage ? STAGES.indexOf(st.stage) : -1
  const PAGES = ['한눈에', '데이터로 보기', '빌리기 · 사기']
  const pageProps = (i) => ({
    ref: (el) => (pageEls.current[i] = el),
    'aria-hidden': wide && page !== i ? true : undefined,
    inert: wide && page !== i ? '' : undefined,
  })
  const hasData = hist.length > 1 || (usage?.loan_grps || []).length > 0

  const scrollTo = (r) => r.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  const facts = [
    rankNow != null ? ['분야 순위', <>{cat} {rankNow}위{journey ? <span className="pd__dim">{journey.split(' · ')[1]}</span> : ev?.rank_prev ? <span className="pd__dim">지난번 {ev.rank_prev}위</span> : null}</>] : deepRank ? ['분야 순위', <>{cat} {deepRank.rank}위<span className="pd__dim">최근 30일 대출</span></>] : ['분야 순위', <span className="pd__dim">1000위 밖</span>],
    lastM ? [`${monthOf(lastM)}월 대출`, <>{lastM.loanCnt.toLocaleString()}회{prevM?.loanCnt ? <span className="pd__dim">{monthOf(prevM)}월보다 {lastM.loanCnt >= prevM.loanCnt ? '+' : ''}{Math.round((lastM.loanCnt / prevM.loanCnt - 1) * 100).toLocaleString()}%</span> : null}</>] : null,
    topGrp ? ['많이 빌린 독자', grpLab(topGrp)] : null,
    st?.stage ? ['트렌드 단계', <>{st.stage}{st.reason ? <span className="pd__dim">{st.reason}</span> : null}</>] : null,
    st?.first_spotted ? ['책콕이 처음 포착', fmtDate(st.first_spotted)] : null,
  ].filter(Boolean)
  const oneLiner = bookOneLiner({ cat, rankNow, journey, stage: st?.stage, lastM, prevM, monthOf, topGrp })
  const BuyList = (
    <div className="pd__buy" id="buy" ref={buyRef}>
      <p className="pd__kind">서점</p>
      <h2 className="pd__h">새 책으로 사기</h2>
      <p className="pd__note">도서정가제로 값은 같아요. 배송과 적립만 비교하세요.</p>
      <div className="pd__shops">
        {shopLinks(book.isbn13).map((sh) => (
          <a key={sh.id} href={sh.url} target="_blank" rel="noopener noreferrer sponsored">
            <span>{sh.name}</span>
            <span className="pd__dim">{sh.direct ? '바로가기 →' : '검색 →'}</span>
          </a>
        ))}
      </div>
      <p className="pd__isbn">
        ISBN {firstIsbn(book.isbn13)} <CopyIsbn isbn={firstIsbn(book.isbn13)} />
      </p>
      {COUPANG_BANNER && (
        <a className="adbanner" href={COUPANG_BANNER.href} target="_blank" rel="noopener sponsored" referrerPolicy="unsafe-url">
          <img src={COUPANG_BANNER.img} alt={COUPANG_BANNER.alt} width={COUPANG_BANNER.w} height={COUPANG_BANNER.h} loading="lazy" />
        </a>
      )}
      {COUPANG_AFFILIATE && <p className="pd__fine">{AFFILIATE_NOTICE}</p>}
    </div>
  )

  return (
    <div className="detail pd">
      <header className="detail__bar pd__bar">
        <button className="iconbtn" onClick={back} aria-label="뒤로">{Icon.back()}</button>
      </header>

      <div className="pd__grid">
        <aside className="pd__side">
          <div className="pd__stage">
            <Cover src={book.cover_url} alt={shortTitle(book.title)} className="pd__cover" title={book.title} />
            <KokCat className="kokcat--stage" />
            <div className="pd__quick">
              <button className={saved ? 'is-on' : ''} onClick={onHeart} aria-pressed={saved} aria-label={saved ? '콕 했어요' : '콕 하기'} title={saved ? '콕 했어요' : '콕 하기'}>
                {Icon.ginkgo(saved, 20)}
              </button>
              <button onClick={onShare} aria-label={shared ? '링크를 복사했어요' : '공유'} title={shared ? '링크를 복사했어요' : '공유'}>
                {shared ? <span className="bk-round__done">✓</span> : <BkShareIcon />}
              </button>
            </div>
          </div>
          <div className="pd__acts" ref={actRef}>
            <button className="pbtn pbtn--lib" onClick={() => scrollTo(libRef)}>
              도서관에서 빌리기
            </button>
            <button className="pbtn pbtn--shop" onClick={() => scrollTo(buyRef)}>
              서점에서 사기
            </button>
          </div>
          {wide && BuyList}
        </aside>

        <div className="pd__main">
          <div className={`pd__head${videos.length ? ' has-vid' : ''}${vidPlaying ? ' is-playing' : ''}`}>
            <div className="pd__headtxt">
              <p className="pd__crumb">
                <a href="/trend">트렌드</a>{cat !== '분야' ? ` / ${cat}` : ''}
                {st?.stage && (
                  <>
                    {' '}/ <span className="pd__stagel">{st.stage} 단계</span>
                  </>
                )}
              </p>
              <h1 className="pd__title">{shortTitle(book.title)}</h1>
              {subtitle && <p className="pd__sub">{subtitle}</p>}
              <p className="pd__by">
                {cleanAuthor(book.author)}
                {pub ? ` · ${pub}` : ''}
                {year ? ` · ${year}` : ''}
              </p>
              {keywords.length > 0 && (
                <p className="pd__tags">
                  {keywords.slice(0, 5).map((k) => (
                    <a key={k.word} href={keywordHref(k.word)}>
                      #{k.word}
                    </a>
                  ))}
                </p>
              )}
            </div>
            {videos.length > 0 && <BookVideo key={isbn} videos={videos} playing={vidPlaying} setPlaying={setVidPlaying} />}
          </div>
          {/* 한 줄 요약: 제목·영상 줄 아래에 가로로 꽉 차게 (영상 밑까지 이어지게) */}
          {oneLiner && <p className="pd__oneline">{oneLiner}</p>}

          <div className="pd__stack">
            <section className="pd__intro">
              <div className="psec__head">
                <h2>책 소개</h2>
              </div>
              {book.description ? (
                <BookIntro text={book.description} label={false} key={'d' + isbn} />
              ) : (
                <p className="pd__dim">{loading ? '책 소개를 불러오고 있어요…' : '아직 책 소개가 없어요.'}</p>
              )}
              {book.external && <p className="pd__fine">아직 책콕 순위 기록이 없는 책이에요. 기본 정보와 표지는 도서관 정보나루 도서 정보예요.</p>}
            </section>
            {/* 상세 정보: 가로 한 줄 (2026-11-24) */}
            <section className="pd__facts pd__facts--row">
              <dl>
                {facts.map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
              <div className="pd__factsub">
                <StageLine stage={st?.stage} />
                <div className="pd__factside">
                  {st?.stage && st.stage !== '스테디' && <WhyRising isbn={book.isbn13} />}
                  <Forecast st={st} compact />
                </div>
              </div>
            </section>
          </div>

          {/* 1쪽: 성별·연령별 인기, 2쪽(그 뒤): 순위 흐름 | 월별 대출 좌우 반반. ‹ › 로 넘긴다 (2026-11-24) */}
          {(() => {
            const who = (usage?.loan_grps || []).length > 0
            const pair = (
              <div className="pd__two pd__data pd__data--pair">
                <RankChart embedded isbn={book.isbn13} firstSpotted={st?.first_spotted} hit={hits?.get(book.isbn13)} />
                {hist.length > 1 && <LoanChart bare history={usage?.loan_history} motionKey={isbn + (usage ? 'u' : '') + chartPage} />}
              </div>
            )
            if (!who) return pair
            const page = chartPage === 1 ? 1 : 0
            return (
              <div className="pd__data pd__data--pager">
                <div className="fpager" aria-label="그래프 넘겨 보기">
                  <span className="fpager__label">{page === 0 ? '다음 쪽: 순위 흐름 · 월별 대출' : '앞 쪽: 성별 · 연령별 인기'}</span>
                  <span className="fpager__dots" aria-hidden="true">
                    <i className={page === 0 ? 'is-on' : ''} />
                    <i className={page === 1 ? 'is-on' : ''} />
                  </span>
                  <button className="fpager__btn" onClick={() => setChartPage(0)} disabled={page === 0} aria-label="이전: 성별 · 연령별 인기">
                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
                  </button>
                  <button className="fpager__btn" onClick={() => setChartPage(1)} disabled={page === 1} aria-label="다음: 순위 흐름 · 월별 대출">
                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M9 5l7 7-7 7" /></svg>
                  </button>
                </div>
                {page === 0 ? (
                  <div className="fpager__page" key="who">
                    <WhoBorrowed bare groups={usage?.loan_grps} cat={(book.classNameFull || '').split('>')[0].trim()} child={isChildBook(book)} />
                  </div>
                ) : (
                  <div className="fpager__page" key="pair">{pair}</div>
                )}
              </div>
            )
          })()}
          {!hasData && !loading && <p className="pd__fine">정보나루에 이 책의 월별 대출·이용자 기록이 아직 없어요.</p>}

          <RegionRank isbn={book.isbn13} libs={libs} />

          <NextReads isbn={book.isbn13} co={co} recs={recs} words={keywords.map((k) => k.word)} coverOf={(c) => c.cover_url || coCovers[c.isbn13] || index.get(c.isbn13)?.cover_url} />

          <section className="pd__lib" id="lib" ref={libRef}>
            <div className="pd__libhead">
              <p className="pd__kind">도서관</p>
              <h2 className="pd__h">내 도서관에 있을까요?</h2>
              <p className="pd__note">자주 가는 도서관을 정하면 소장 여부와 어제 기준 대출 가능 여부를 보여 드려요.</p>
            </div>
            <div className="pd__libbody">
              <LibraryStatusSheet key={book.isbn13} inline book={book} libs={libs} setLibs={setLibs} onClose={() => {}} onPick={onPickLibrary} />
            </div>
          </section>
          {!wide && BuyList}
          <p className="pd__source">자료: 도서관 정보나루{st?.snapshot_date ? ` · ${fmtDate(st.snapshot_date)} 수집` : ''}</p>
        </div>
      </div>

      {!wide && (
        <div className={`actionbar pd__bar2${barOn ? ' is-on' : ''}`} aria-hidden={!barOn}>
          <button className="pbtn pbtn--lib" onClick={() => scrollTo(libRef)} tabIndex={barOn ? 0 : -1}>
            도서관에서 빌리기
          </button>
          <button className="pbtn pbtn--shop" onClick={() => scrollTo(buyRef)} tabIndex={barOn ? 0 : -1}>
            서점에서 사기
          </button>
        </div>
      )}
      {libOpen && (
        <LibraryStatusSheet
          key={book.isbn13}
          book={book}
          libs={libs}
          setLibs={setLibs}
          onClose={() => setLibOpen(false)}
          onPick={() => {
            setLibOpen(false)
            onPickLibrary()
          }}
        />
      )}
    </div>
  )
}

/* ================= 취향 찾기 (2026-11-20, 책결 비교 후) =================
   표지를 보고 좋아요·별로·모르겠어요를 고르면, 좋아한 책의 함께 빌린·마니아·다독자 목록을 합쳐
   '내 취향 중 지금 뜨는 책'을 보여 준다. AI·유료 API 없이 DB 함수(taste_recs)만 쓴다.
   좋아요는 기기 번호로 익명 집계해 홈의 '모두가 콕한 책'에 쓴다. */

const TASTE_NEED = 5
// 받침에 따라 '과/와' (한글이 아니면 '과')
const gwa = (w) => {
  const c = (w || '').trim().slice(-1).charCodeAt(0) - 0xac00
  return c >= 0 && c <= 11171 && c % 28 === 0 ? '와' : '과'
}
const TASTE_KEY = 'chaekkok.taste'

function sendVote(isbn13, vote, source = 'taste') {
  try {
    supabase.rpc('taste_vote', { p_device: deviceId(), p_isbn: isbn13, p_vote: vote, p_source: source }).then(() => {})
  } catch {
    /* 집계 실패는 화면에 영향 없음 */
  }
}

// 시드로 섞는 난수 (같은 시드 = 같은 순서라 새로고침해도 이어서 고를 수 있다)
function seededRand(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
// 표지 후보: 지금 순위권 어른 책을 분야별로 돌아가며 섞는다 (한 분야만 연달아 나오지 않게)
// '처음부터 다시'를 누르면 시드가 바뀌어 다른 순서로 나오고, 지난번에 본 책은 맨 뒤로 간다 (같은 책이 돌고 돌던 문제, 2026-11-24)
function tastePool(feed, seed = 1, prev = []) {
  const seen = new Set()
  const all = [...(feed.popular || []), ...(feed.composite || []), ...(feed.rising || [])].filter((b) => {
    const k = shortTitle(b.title)
    if (!b.cover_url || isChildBook(b) || seen.has(k)) return false
    seen.add(k)
    return true
  })
  const rnd = seededRand(seed)
  const shuffle = (arr) => {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1))
      ;[arr[i], arr[j]] = [arr[j], arr[i]]
    }
    return arr
  }
  const before = new Set(prev)
  const groups = {}
  for (const b of all) (groups[b.categoryLabel || '기타'] ||= []).push(b)
  // 분야 안에서는 순위 위쪽 절반 안에서 섞고, 지난번에 본 책은 뒤로
  for (const k of Object.keys(groups)) {
    const g = groups[k]
    const fresh = g.filter((b) => !before.has(b.isbn13))
    const old = g.filter((b) => before.has(b.isbn13))
    const half = Math.ceil(fresh.length / 2)
    groups[k] = [...shuffle(fresh.slice(0, half)), ...shuffle(fresh.slice(half)), ...shuffle(old)]
  }
  const keys = shuffle(Object.keys(groups))
  const out = []
  for (let i = 0; out.length < all.length; i++) {
    for (const k of keys) if (groups[k][i]) out.push(groups[k][i])
    if (i > 400) break
  }
  return out
}

function TastePage({ feed, loading }) {
  const [votes, setVotes] = useStored(TASTE_KEY, {})
  const [seed, setSeed] = useStored('chaekkok.taste.seed', Date.now() % 1e9)
  const [prevSeen, setPrevSeen] = useStored('chaekkok.taste.prev', [])
  const pool = useMemo(() => tastePool(feed, seed, prevSeen), [feed, seed, prevSeen])
  const queue = pool.filter((b) => !(b.isbn13 in votes))
  const cur = queue[0]
  const likes = Object.entries(votes).filter(([, v]) => v.v === 1)
  const dislikes = Object.entries(votes).filter(([, v]) => v.v === -1)
  // 좋아요·별로로 5권을 분류하면 바로 결과를 보여 준다 (모르겠어요는 세지 않음, 좋아요가 1권은 있어야 함)
  const sortedAll = likes.length + dislikes.length
  // '마음에 드는 책이 없어요'를 누르면 새 판: 그때까지 고른 수를 기억해 두고 거기서 5권을 더 고른다
  const [roundAt, setRoundAt] = useStored('chaekkok.taste.round', 0)
  const [skipRecs, setSkipRecs] = useStored('chaekkok.taste.skiprecs', [])
  const sorted = Math.max(0, sortedAll - Math.min(roundAt, sortedAll))
  const ready = sorted >= TASTE_NEED && likes.length > 0
  const show = ready
  const [recs, setRecs] = useState(null)
  const resRef = useRef(null)
  const wasReady = useRef(ready)
  useEffect(() => {
    if (ready && !wasReady.current) setTimeout(() => resRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 120)
    wasReady.current = ready
  }, [ready])

  const vote = (v) => {
    if (!cur) return
    setVotes((m) => ({ ...m, [cur.isbn13]: { v, t: shortTitle(cur.title), c: cur.cover_url } }))
    if (v !== 0) sendVote(cur.isbn13, v)
  }
  useEffect(() => {
    const onKey = (e) => {
      if (e.target.closest('input,textarea,select')) return
      if (e.key === 'ArrowRight') vote(1)
      else if (e.key === 'ArrowLeft') vote(-1)
      else if (e.key === 'ArrowDown') vote(0)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  const likeKey = likes.map(([k]) => k).join(',') + '|' + dislikes.map(([k]) => k).join(',')
  useEffect(() => {
    if (!show || likes.length < 1) return
    let off = false
    supabase
      .rpc('taste_recs', { p_like: likes.map(([k]) => k), p_dislike: dislikes.map(([k]) => k), p_seen: [...Object.keys(votes), ...skipRecs], p_limit: 40 })
      .then(({ data }) => !off && setRecs(data || []))
    return () => {
      off = true
    }
  }, [show, likeKey, skipRecs.length]) // eslint-disable-line react-hooks/exhaustive-deps
  const deckRef = useRef(null)
  const reset = () => {
    setPrevSeen(Object.keys(votes).slice(-200))
    setSeed(Date.now() % 1e9)
    setVotes({})
    setRoundAt(0)
    setSkipRecs([])
    setRecs(null)
  }
  const seenT = new Set()
  const uniq = (recs || []).filter((r) => !seenT.has(shortTitle(r.title)) && seenT.add(shortTitle(r.title)))
  // 지금 뜨는 = 포착·떠오름·확산 (스테디는 꾸준한 인기라 아래 추천으로)
  const isUp = (r) => ['포착', '떠오름', '확산'].includes(r.stage)
  // 추천 10권: 지금 뜨는 책 먼저, 나머지는 놓치기 쉬운 책 순서 그대로
  const ten = [...uniq.filter(isUp), ...uniq.filter((r) => !isUp(r))].slice(0, 10)
  const viaTitle = (isbn) => votes[isbn]?.t
  // 마음에 드는 책이 없어요 → 이번 10권은 다음 추천에서 빼고, 고르기 화면으로 올라가 5권을 새로 고른다
  const again = () => {
    setSkipRecs((a) => [...a, ...ten.map((r) => r.isbn13)].slice(-300))
    setRoundAt(sortedAll)
    setRecs(null)
    setTimeout(() => (deckRef.current || document.body).scrollIntoView({ behavior: 'smooth', block: 'start' }), 60)
  }


  // 추천 카드: 큰 표지 + 제목·저자 + 한 줄(뜨는 책은 단계·순위, 나머지는 어떤 책 덕분인지)
  const RecRow = ({ r }) => {
    const via = r.via && viaTitle(r.via)
    return (
      <a className="taste__rec" href={`/book/${encodeURIComponent(r.isbn13)}`} title={via ? `좋아한 「${via}」${gwa(via)} 함께 읽힌 책` : undefined}>
        <Cover src={r.cover_url} alt="" className="taste__reccover" title={r.title} />
        <b className="taste__rectitle">{shortTitle(r.title)}</b>
        <small className="taste__recby">{cleanAuthor(r.author)}</small>
        {isUp(r) ? (
          <span className="taste__stage">
            <StageBadge stage={r.stage} />
            {r.rank_now ? <span>분야 {r.rank_now}위</span> : null}
          </span>
        ) : via ? (
          <span className="taste__via">‘{via}’ 좋아하셨다면</span>
        ) : null}
      </a>
    )
  }

  return (
    <div className="taste">
      <header className="pagehead">
        <Eyebrow>MY TASTE</Eyebrow>
        <h1 className="h1 display">내 취향 찾기</h1>
        <span className="sub">표지를 보고 끌리면 좋아요, 아니면 별로를 눌러 주세요. 읽지 않은 책도 괜찮아요.</span>
      </header>

      <section className="card taste__deck" ref={deckRef}>
        <KokCat className="kokcat--deck" />
        <div className="taste__progress">
          <span>
            분류 <b className="num">{Math.min(sorted, TASTE_NEED)}</b> / {TASTE_NEED}
          </span>
          <span className="taste__bar">
            <i style={{ width: `${Math.min(100, (sorted / TASTE_NEED) * 100)}%` }} />
          </span>
        </div>
        {loading && !cur && <Loading />}
        {cur ? (
          <div className="taste__card" key={cur.isbn13}>
            <Cover src={cur.cover_url} alt={shortTitle(cur.title)} className="taste__cover" title={cur.title} />
            <div className="taste__meta">
              <strong>{shortTitle(cur.title)}</strong>
              <span className="sub">
                {cleanAuthor(cur.author)}
                {cur.categoryLabel ? ` · ${cur.categoryLabel}` : ''}
              </span>
            </div>
            <div className="taste__btns">
              <button className="taste__btn taste__btn--no" onClick={() => vote(-1)}>
                <span aria-hidden="true">←</span> 별로예요
              </button>
              <button className="taste__btn taste__btn--skip" onClick={() => vote(0)}>
                모르겠어요
              </button>
              <button className="taste__btn taste__btn--yes" onClick={() => vote(1)}>
                좋아요 <span aria-hidden="true">→</span>
              </button>
            </div>
            <p className="sub small taste__keys">키보드 ← 별로 · ↓ 모르겠어요 · → 좋아요</p>
          </div>
        ) : (
          !loading && <p className="state">준비한 표지를 다 봤어요. 아래 결과를 확인해 보세요.</p>
        )}
        <div className="taste__acts">
          {!ready && (
            <p className="sub small taste__hint">
              {sorted >= TASTE_NEED && !likes.length
                ? '좋아요가 한 권은 있어야 추천할 수 있어요. 끌리는 표지에 좋아요를 눌러 주세요.'
                : `${TASTE_NEED - sorted}권 더 고르면 바로 추천이 나와요 · 모르겠어요는 세지 않아요`}
            </p>
          )}
          {ready && (
            <button className="btn btn--primary" onClick={() => resRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>
              추천 결과로 가기 ↓
            </button>
          )}
          {Object.keys(votes).length > 0 && (
            <button className="btn btn--soft" onClick={reset}>
              처음부터 다시
            </button>
          )}
        </div>
      </section>

      {show && (
        <section className="card taste__result" ref={resRef}>
          <h2 className="h2 display">내 취향 추천 10권</h2>
          <p className="sub">좋아한 책과 함께 읽힌 책이에요. 지금 뜨는 책이 먼저 나와요.</p>
          {recs === null && <Loading />}
          {ten.length > 0 && (
            <div className="taste__ten">
              {ten.map((r) => (
                <RecRow key={r.isbn13} r={r} />
              ))}
            </div>
          )}
          {recs && ten.length === 0 && <p className="state">좋아한 책의 대출 기록이 아직 적어요. 몇 권 더 골라 주세요.</p>}
          <div className="taste__again">
            <button className="btn btn--soft" onClick={again}>
              마음에 드는 책이 없어요
            </button>
          </div>
          <p className="sub small">근거: 도서관 정보나루 이용분석(함께 빌린 책·마니아·다독자 추천). 좋아요는 이름 없이 집계돼 홈의 '모두가 콕한 책'에 쓰여요.</p>
        </section>
      )}
    </div>
  )
}

// 홈: 모두가 콕한 책 (최근 30일 좋아요 많은 순, 익명 집계)
function TasteTop() {
  const [rows, setRows] = useState(null)
  useEffect(() => {
    supabase.rpc('taste_top', { p_days: 30, p_limit: 10 }).then(({ data }) => setRows(data || []))
  }, [])
  const list = (rows || []).filter((r, i, a) => a.findIndex((x) => shortTitle(x.title) === shortTitle(r.title)) === i).slice(0, 6)
  return (
    <PSec title="모두가 콕한 책" more={{ href: '/taste', label: '나도 고르기 →' }} className="tastetop">
      {rows === null && <Loading />}
      {rows && list.length === 0 && <p className="psec__empty">아직 모으는 중이에요. 취향 찾기에서 첫 좋아요를 남겨 주세요.</p>}
      {list.length > 0 && (
        <div className="shelfgrid shelfgrid--6">
          {list.map((r) => (
            <a key={r.isbn13} className="shelfi" href={`/book/${encodeURIComponent(r.isbn13)}`}>
              <Cover src={r.cover_url} alt="" className="shelfi__cover" title={r.title} />
              <b className="shelfi__title">{shortTitle(r.title)}</b>
              <span className="shelfi__by">
                <span className="shelfi__like">♥ {r.likes}</span> · {cleanAuthor(r.author)}
              </span>
            </a>
          ))}
        </div>
      )}
    </PSec>
  )
}

// 책 한 권의 함께 빌린 · 마니아 · 다독자 목록 (흔한 책 보정 순)
function useBookRecs(isbn) {
  const [recs, setRecs] = useState(null)
  useEffect(() => {
    let off = false
    setRecs(null)
    if (IS_BOT) return setRecs({})
    supabase.rpc('book_recs', { p_isbn: isbn }).then(({ data }) => !off && setRecs(data || {}))
    return () => {
      off = true
    }
  }, [isbn])
  return recs
}

/* ================= 검색 ================= */

// 같은 책 판본을 알아보는 열쇠: 띄어쓰기·괄호·기호를 뺀 본제 + 권 + 저자 (DB search_books와 같은 규칙)
function titleKey(b) {
  const t = shortTitle(b.title || '').replace(/\([^)]*\)/g, '').replace(/[^0-9A-Za-z가-힣]/g, '').toLowerCase()
  const a = cleanAuthor(b.author || '').replace(/[^0-9A-Za-z가-힣]/g, '').toLowerCase()
  return `${t}|${(b.vol || '').trim()}|${a}`
}
// 검색 결과에 보일 제목: 본제가 같은 줄이 여럿이면 부제를 붙이고('해리포터 : 비밀의 방'), 권 번호도 붙인다
function searchTitles(list) {
  const cnt = new Map()
  for (const b of list) cnt.set(shortTitle(b.title), (cnt.get(shortTitle(b.title)) || 0) + 1)
  return list.map((b) => {
    const main = shortTitle(b.title)
    const sub = cnt.get(main) > 1 ? ((b.title || '').split(TITLE_CUT)[1] || '').trim() : ''
    const vol = volLabel(b.vol)
    return { ...b, displayTitle: [main + (sub ? ` : ${sub}` : ''), vol].filter(Boolean).join(' ') }
  })
}

// 책콕이 모은 책에서 제목·저자로 찾기 (검색 화면과 PC 사이드바 검색칸이 같이 쓴다)
// remote: 책콕 DB에 없는 책도 정보나루 도서 검색(library-info 'search')으로 이어서 찾는다 (2026-11-29, '괴수대백과' 제보)
function useBookSearch(q, { min = 2, limit = 40, wait = 300, remote = false } = {}) {
  const [res, setRes] = useState({ list: [], loading: false, done: false })
  useEffect(() => {
    const term = q.replace(/[%,()*]/g, ' ').trim()
    if (term.length < min) return setRes({ list: [], loading: false, done: false })
    let off = false
    setRes((r) => ({ ...r, loading: true }))
    const t = setTimeout(async () => {
      // DB 함수 search_books (2026-12-21): 제목·저자가 똑같은 책 먼저, 같은 칸에서는 대출 많은 순, 같은 책 판본은 한 줄로
      let { data, error } = await supabase.rpc('search_books', { p_q: term, p_limit: limit })
      if (error) {
        ;({ data } = await supabase
          .from('books')
          .select('isbn13,title,author,class_name,cover_url,addition_symbol')
          .or(`title.ilike.%${term}%,author.ilike.%${term}%`)
          .limit(limit))
      }
      if (off) return
      const list = searchTitles(
        (data || []).map((r) => ({
          isbn13: r.isbn13,
          title: r.title,
          author: r.author,
          vol: r.vol,
          editions: r.editions || 1,
          classNameFull: r.class_name,
          additionSymbol: r.addition_symbol,
          categoryLabel: isChildBook({ additionSymbol: r.addition_symbol }) ? '어린이 책' : categoryLabel(r.class_name),
          cover_url: r.cover_url,
        })),
      )
      if (!remote || IS_BOT || term.length < 2) return setRes({ list, loading: false, done: true })
      // 책콕 결과를 먼저 보여 주고, 정보나루 결과를 뒤에 붙인다
      setRes({ list, loading: list.length === 0, done: list.length > 0, more: true })
      const { data: rd } = await supabase.functions.invoke('library-info', { body: { action: 'search', q: term } }).catch(() => ({ data: null }))
      if (off) return
      // 책콕에 이미 있는 책(다른 판본 포함)은 빼고 붙인다
      const have = new Set(list.map((b) => b.isbn13))
      const keys = new Set(list.map((b) => titleKey(b)))
      const seenExtra = new Set()
      const extra = (rd?.books || [])
        .filter((b) => {
          const k = titleKey(b)
          if (have.has(b.isbn13) || keys.has(k) || seenExtra.has(k)) return false
          seenExtra.add(k)
          return true
        })
        .map((b) => ({
          isbn13: b.isbn13,
          title: b.title,
          author: b.author,
          additionSymbol: b.additionSymbol,
          categoryLabel: isChildBook({ additionSymbol: b.additionSymbol }) ? '어린이 책' : b.pubYear ? `${b.pubYear}년` : '도서관 책',
          cover_url: b.cover,
        }))
      setRes({ list: [...list, ...searchTitles(extra)], loading: false, done: true, failed: !!rd?.error && list.length === 0 })
    }, wait)
    return () => {
      off = true
      clearTimeout(t)
    }
  }, [q, min, limit, wait, remote])
  return res
}

// 검색어와 같은 부분을 형광펜으로
function Mark({ text, term }) {
  const t = term.trim()
  const i = t ? text.toLowerCase().indexOf(t.toLowerCase()) : -1
  if (i < 0) return text
  return (
    <>
      {text.slice(0, i)}
      <mark className="hlmark">{text.slice(i, i + t.length)}</mark>
      {text.slice(i + t.length)}
    </>
  )
}

// PC 사이드바 검색칸: 누르면 바로 입력, 쓰는 동안 아래에 관련 책을 띄운다
function SideSearch() {
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [sel, setSel] = useState(-1)
  const res = useBookSearch(q, { min: 1, limit: 30, wait: 180 })
  const items = res.list.slice(0, 7)
  const term = q.trim()
  const showAll = term.length >= 1
  const total = items.length + (showAll ? 1 : 0)
  useEffect(() => setSel(-1), [q])
  const pick = (i) => {
    if (i >= 0 && i < items.length) go(`/book/${encodeURIComponent(items[i].isbn13)}`)
    else if (term) go(`/search?q=${encodeURIComponent(term)}`)
    else return
    setOpen(false)
    setQ('')
  }
  const onKey = (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setOpen(true)
      setSel((v) => (total ? (v + 1) % total : -1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setSel((v) => (total ? (v - 1 + total) % total : -1))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      pick(sel >= 0 ? sel : items.length)
    } else if (e.key === 'Escape') {
      setOpen(false)
      e.currentTarget.blur()
    }
  }
  const shown = open && term.length >= 1
  return (
    <div className="sidesearch">
      <label className="sidenav__search">
        {Icon.search()}
        <span className="sr-only">책 제목, 작가 검색</span>
        <input
          type="search"
          value={q}
          placeholder="책 제목, 작가 검색"
          onChange={(e) => {
            setQ(e.target.value)
            setOpen(true)
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onKeyDown={onKey}
          role="combobox"
          aria-expanded={shown}
          aria-controls="sidesearch-list"
          aria-autocomplete="list"
          aria-activedescendant={sel >= 0 ? `sidesearch-${sel}` : undefined}
        />
      </label>
      {shown && (
        <div className="sidesearch__pop" id="sidesearch-list" role="listbox">
          {res.loading && items.length === 0 && <p className="sidesearch__state">찾는 중이에요…</p>}
          {!res.loading && res.done && items.length === 0 && <p className="sidesearch__state">책콕에 없는 책이에요. 아래 ‘모두 보기’를 누르면 전국 도서관 책에서도 찾아요.</p>}
          {items.map((b, i) => (
            <button
              key={b.isbn13}
              id={`sidesearch-${i}`}
              type="button"
              role="option"
              aria-selected={sel === i}
              className={`sidesearch__item${sel === i ? ' is-sel' : ''}`}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setSel(i)}
              onClick={() => pick(i)}
            >
              <Cover src={b.cover_url} alt="" className="sidesearch__cover" title={b.title} />
              <span className="sidesearch__text">
                <span className="sidesearch__title">
                  <Mark text={shortTitle(b.title)} term={term} />
                </span>
                <span className="sidesearch__meta">
                  <Mark text={cleanAuthor(b.author)} term={term} /> · {b.categoryLabel}
                </span>
              </span>
            </button>
          ))}
          {showAll && (
            <button
              type="button"
              id={`sidesearch-${items.length}`}
              role="option"
              aria-selected={sel === items.length}
              className={`sidesearch__all${sel === items.length ? ' is-sel' : ''}`}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setSel(items.length)}
              onClick={() => pick(items.length)}
            >
              ‘{term}’ 검색 결과 모두 보기 {Icon.chev()}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

// 검색어를 주소(?q=)에 담아 두어 책을 봤다가 뒤로 와도 결과가 남고, 주소를 공유할 수 있다 (2026-12-21)
const RECENT_KEY = 'chaekkok.recentSearch'
function Search() {
  const [q, setQ] = useState(() => new URLSearchParams(window.location.search).get('q') || '')
  const res = useBookSearch(q, { min: 1, remote: true })
  const kw = useKeywords()
  const [recent, setRecent] = useStored(RECENT_KEY, [])
  const term = q.trim()
  useEffect(() => {
    const t = setTimeout(() => {
      const next = term ? `/search?q=${encodeURIComponent(term)}` : '/search'
      if (window.location.pathname === '/search' && next !== window.location.pathname + window.location.search) window.history.replaceState(null, '', next)
      if (term) setPageMeta(`'${term}' 검색 | 책콕`, next)
    }, 400)
    return () => clearTimeout(t)
  }, [term])
  // PC 검색칸에서 다른 말로 다시 찾거나 앞으로/뒤로 오면 주소의 검색어를 따른다
  useEffect(() => {
    const on = () => {
      if (window.location.pathname !== '/search') return
      const u = new URLSearchParams(window.location.search).get('q') || ''
      setQ((cur) => (cur.trim() === u.trim() ? cur : u))
    }
    window.addEventListener('popstate', on)
    window.addEventListener(NAV_EVENT, on)
    return () => {
      window.removeEventListener('popstate', on)
      window.removeEventListener(NAV_EVENT, on)
    }
  }, [])
  // 결과를 눌러 들어가면 최근 검색어로 남긴다
  const remember = () => term && setRecent((r) => [term, ...(r || []).filter((x) => x !== term)].slice(0, 8))
  return (
    <>
      <header className="searchbar">
        <button className="iconbtn" onClick={() => (window.history.length > 1 ? window.history.back() : go('/'))} aria-label="뒤로">
          {Icon.back()}
        </button>
        <label className="search search--bar">
          <span className="sr-only">책 제목이나 저자</span>
          <input autoFocus type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="책 제목이나 저자" />
        </label>
      </header>
      <div className="list">
        {term.length < 1 && (
          <div className="searchhint">
            <p className="state">책 제목이나 저자를 입력해 주세요. 띄어쓰기는 빼도 돼요. 책콕이 모은 책과 전국 도서관 책에서 찾아요.</p>
            {recent?.length > 0 && (
              <>
                <p className="label">최근 검색</p>
                <div className="chips chips--wrap">
                  {recent.map((w) => (
                    <button key={w} className="chip" onClick={() => setQ(w)}>
                      {w}
                    </button>
                  ))}
                  <button className="chip" onClick={() => setRecent([])} aria-label="최근 검색어 모두 지우기">
                    지우기
                  </button>
                </div>
              </>
            )}
            {kw?.words?.length > 0 && (
              <>
                <p className="label">요즘 뜨는 책에 많이 나온 말</p>
                <div className="chips chips--wrap">
                  {kw.words.slice(0, 8).map((w) => (
                    <a key={w.word} className="chip" href={`/keyword/${encodeURIComponent(w.word)}`}>
                      #{w.word}
                    </a>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
        {res.loading && <Loading />}
        {!res.loading && res.done && res.list.length === 0 && (
          <p className="state">{res.failed ? '지금은 도서관 책 검색이 안 돼요. 잠시 뒤 다시 해 주세요.' : '찾는 책이 없어요. 다른 단어로 검색해 보세요.'}</p>
        )}
        {!res.loading && (
          <div onClick={remember}>
            {res.list.map((b) => (
              <BookRow key={b.isbn13} rank={null} book={b} value="" />
            ))}
          </div>
        )}
        {!res.loading && res.more && <p className="state">전국 도서관 책에서도 찾는 중이에요…</p>}
      </div>
    </>
  )
}

/* ================= 키워드 ================= */

function KeywordPage({ word, index }) {
  const wide = useWide()
  const [kwMore, setKwMore] = useState(false)
  const [res, setRes] = useState({ loading: true, list: [], related: [], error: null })
  useEffect(() => setPageMeta(`#${word} 관련 요즘 책 | 책콕`, `/keyword/${encodeURIComponent(word)}`), [word])
  const ready = index.size > 0
  useEffect(() => {
    let off = false
    setRes({ loading: true, list: [], related: [], error: null })
    async function run() {
      let { data, error } = await supabase
        .from('v_keyword_books')
        .select('isbn13,weight,title,author,class_name,cover_url,addition_symbol,momentum')
        .eq('word', word)
        .limit(80)
      // v_keyword_books는 요즘 책만 담은 캐시(2026-12-03). 거기 없는 드문 키워드는 전체 책에서 찾는다
      if (!error && !(data || []).length) ({ data, error } = await supabase.rpc('keyword_books_all', { p_word: word, p_limit: 80 }))
      if (off) return
      if (error) return setRes({ loading: false, list: [], related: [], error: error.message })
      const seen = new Set()
      const list = []
      for (const r of data || []) {
        if (seen.has(r.isbn13)) continue
        seen.add(r.isbn13)
        const live = index.get(r.isbn13)
        list.push({
          ...(live || {}),
          isbn13: r.isbn13,
          title: r.title,
          author: r.author,
          classNameFull: r.class_name,
          additionSymbol: r.addition_symbol,
          categoryLabel: categoryLabel(r.class_name),
          cover_url: r.cover_url,
          momentum: r.momentum != null ? Number(r.momentum) : null,
          weight: Number(r.weight) || 0,
        })
      }
      // 키워드 데이터가 아직 없는 요즘 책 중 제목에 이 단어가 들어간 책도 함께
      for (const b of index.values()) {
        if (list.length >= 40) break
        if (seen.has(b.isbn13) || isChildBook(b) || !(b.title || '').includes(word)) continue
        seen.add(b.isbn13)
        list.push({ ...b, momentum: b.score != null ? Number(b.score) : null, weight: 0, byTitle: true })
      }
      list.sort((a, b) => (b.momentum ?? -1) - (a.momentum ?? -1) || b.weight - a.weight)

      // 이 책들에 함께 나온 다른 키워드
      let related = []
      const ids = (data || []).map((r) => r.isbn13).slice(0, 40)
      if (ids.length > 1) {
        const rel = await supabase.from('v_keyword_books').select('word,isbn13').in('isbn13', ids).neq('word', word).limit(1000)
        if (off) return
        const cnt = new Map()
        const pairs = new Set()
        for (const r of rel.data || []) {
          const k = r.word + '|' + r.isbn13
          if (pairs.has(k)) continue
          pairs.add(k)
          cnt.set(r.word, (cnt.get(r.word) || 0) + 1)
        }
        related = [...cnt.entries()].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([w]) => w)
      }
      setRes({ loading: false, list, related, error: null })
    }
    run()
    return () => {
      off = true
    }
    // 피드가 늦게 오면 한 번 더 (제목 일치 책과 순위 정보를 붙이려고)
  }, [word, ready]) // eslint-disable-line react-hooks/exhaustive-deps
  const back = () => (window.history.length > 1 ? window.history.back() : go('/'))
  const tagged = res.list.filter((b) => !b.byTitle).length
  // 넓은 화면: 트렌드와 같은 갤러리형
  if (wide) {
    const n = res.list.length
    return (
      <section className="card gal kwgal">
        <button className="iconbtn kwgal__back" onClick={back} aria-label="뒤로">
          {Icon.back()}
        </button>
        <i className="gal__line" aria-hidden="true" />
        <div className="gal__bar">
          <div>
            <p className="kwgal__label">이 단어가 들어간 요즘 책</p>
            <h1 className="gal__title kwgal__title">
              <span className="kwgal__hash">#</span>
              <span className="kwgal__word">{word}</span>
            </h1>
            <p className="sub gal__desc">{res.loading ? '관련 책을 모으는 중이에요' : n ? `관련 책 ${n}권 · 요즘 뜨는 순서` : '아직 관련 책이 없어요'}</p>
          </div>
          <CatWalk key={word} />
        </div>
        {res.related.length > 0 && (
          <div className="gal__cats kwgal__related">
            <span className="kwgal__rlabel">함께 나온 키워드</span>
            {res.related.map((w) => (
              <a key={w} className="gal__cat" href={keywordHref(w)}>
                #{w}
              </a>
            ))}
          </div>
        )}
        {res.loading && <Loading />}
        {res.error && <p className="state state--error">책을 불러오지 못했어요. 잠시 뒤 다시 열어 주세요.</p>}
        {!res.loading && !res.error && n === 0 && (
          <div className="empty">
            <p>이 키워드로 모인 책이 아직 없어요.</p>
            <p className="sub">키워드는 매일 아침 새 데이터로 다시 모여요.</p>
            <a className="btn btn--soft" href="/trend">트렌드 보러 가기</a>
          </div>
        )}
        {!res.loading && n > 0 && (
          <div className="gal__grid">
            {res.list.slice(0, kwMore ? n : 15).map((b, i) => (
              <GalleryItem key={b.isbn13} book={b} rank={i + 1} value={[b.momentum != null ? `${Math.round(b.momentum)}점` : '']} />
            ))}
          </div>
        )}
        {!res.loading && !kwMore && n > 15 && (
          <button className="gal__more" onClick={() => setKwMore(true)}>
            More +
          </button>
        )}
      </section>
    )
  }
  return (
    <>
      <header className="detail__bar">
        <button className="iconbtn" onClick={back} aria-label="뒤로">{Icon.back()}</button>
      </header>
      <header className="pagehead pagehead--tight kwpage__head">
        <CatWalk key={word} />
        <Eyebrow>KEYWORD</Eyebrow>
        <h1 className="h1 display kwpage__title">
          <span className="tag__hash">#</span>
          {word}
        </h1>
        <span className="sub">
          {res.loading ? '관련 책을 모으는 중이에요' : res.list.length ? `관련 책 ${res.list.length}권 · 요즘 뜨는 순서` : '아직 관련 책이 없어요'}
        </span>
      </header>
      <div className="stack">
        {res.related.length > 0 && (
          <section className="card">
            <p className="label">함께 나온 키워드</p>
            <div className="chips chips--wrap">
              {res.related.map((w, i) => (
                <a key={w} className="tag tag--sm tag--btn pop" style={delay(i, 0.05, 0.04)} href={keywordHref(w)}>
                  <span className="tag__hash">#</span>
                  {w}
                </a>
              ))}
            </div>
          </section>
        )}
        <section className="card card--list">
          {res.loading && <Loading />}
          {res.error && <p className="state state--error">책을 불러오지 못했어요. 잠시 뒤 다시 열어 주세요.</p>}
          {!res.loading && !res.error && res.list.length === 0 && (
            <div className="empty">
              <p>이 키워드로 모인 책이 아직 없어요.</p>
              <p className="sub">키워드는 매일 아침 새 데이터로 다시 모여요.</p>
              <a className="btn btn--soft" href="/trend">트렌드 보러 가기</a>
            </div>
          )}
          {!res.loading &&
            res.list.map((b, i) => (
              <BookRow key={b.isbn13} rank={i + 1} order={i} book={b} value={b.momentum != null ? `${Math.round(b.momentum)}점` : ''} />
            ))}
        </section>
        {!res.loading && res.list.length > 0 && (
          <p className="foot">
            도서관 정보나루가 책마다 뽑은 핵심 키워드 기준이에요{tagged < res.list.length ? '. 제목에 이 단어가 들어간 요즘 책도 함께 보여줘요' : ''}. 점수는 모멘텀이에요.
          </p>
        )}
      </div>
    </>
  )
}

/* ================= 알림 ================= */

// 휴대폰 알림(Web Push) 공개키. 비밀키는 Supabase Vault에만 있다.
const PUSH_PUBLIC_KEY = 'BEGvGNmo3Wtc3LsB6VeR1lR9KV-xpAztk1HQVxVRblmJaOupnaCZKDpj1nF-XxK2vLQ8oaau2Sixkj5hPtQZ4sk'
const ALERT_TYPES = [
  { id: 'wish', label: '콕한 책 트렌드 알림', desc: '콕한 책이 떠오름·확산·스테디 단계로 올라가면' },
  { id: 'keyword', label: '이달의 키워드 알림', desc: '홈의 1위 키워드가 바뀌면' },
  { id: 'interest', label: '관심 분야 새 책 알림', desc: '관심 분야에서 새로 포착된 책이 생기면' },
]
const STAGE_RANK = { 포착: 1, 떠오름: 2, 확산: 3, 스테디: 4 }
// 받침에 맞는 조사: josa('사랑', '이', '가') -> '이'
function josa(word, withFinal, without) {
  const ch = String(word || '').trim().slice(-1)
  const code = ch.charCodeAt(0) - 0xac00
  if (code < 0 || code > 11171) return without
  const fin = code % 28
  if (withFinal === '으로' && fin === 8) return without // ㄹ 받침은 '로'
  return fin ? withFinal : without
}
const MAX_ALERTS = 50

function pushSupport() {
  try {
    const ok = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
    const ios = /iphone|ipad|ipod/i.test(navigator.userAgent)
    const standalone = window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true
    if (ios && !standalone) return 'ios-home'
    return ok ? 'ok' : 'no'
  } catch (_e) {
    return 'no'
  }
}
function b64ToBytes(b64) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4)
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(raw, (c) => c.charCodeAt(0))
}
async function currentSubscription() {
  if (!('serviceWorker' in navigator)) return null
  const reg = await navigator.serviceWorker.getRegistration('/')
  return reg ? reg.pushManager.getSubscription() : null
}
async function savePush(sub, extra) {
  const { error } = await supabase.functions.invoke('push-subscribe', { body: { subscription: sub.toJSON(), ...extra } })
  if (error) throw error
}

// 앱을 열 때마다, 지난번에 본 상태와 비교해 새 소식을 만든다 (이 기기에만 저장)
function useAlerts({ states, statesDate, keywords, wish, interests, index, feedReady }) {
  const [prefs, setPrefs] = useStored('chaekkok.alertPrefs', { wish: true, keyword: true, interest: true })
  const [alerts, setAlerts] = useStored('chaekkok.alerts', [])
  const [base, setBase] = useStored('chaekkok.alertBase', null)
  const topKw = keywords?.words?.[0]?.word || null

  useEffect(() => {
    if (!statesDate || !feedReady) return
    const stageOf = (i) => states.get(i)?.stage || ''
    if (!base) {
      setBase({ date: statesDate, keyword: topKw, stages: Object.fromEntries(wish.map((w) => [w.isbn13, stageOf(w.isbn13)])) })
      return
    }
    if (base.date === statesDate) {
      // 오늘 새로 콕한 책은 기준만 기록해 둔다 (소식 없음)
      const missing = wish.filter((w) => !(w.isbn13 in (base.stages || {})))
      if (missing.length || (!base.keyword && topKw)) {
        setBase({
          ...base,
          keyword: base.keyword || topKw,
          stages: { ...(base.stages || {}), ...Object.fromEntries(missing.map((w) => [w.isbn13, stageOf(w.isbn13)])) },
        })
      }
      return
    }
    if (base.date > statesDate) return
    const fresh = []
    const at = statesDate
    if (prefs.wish) {
      for (const w of wish) {
        if (!(w.isbn13 in (base.stages || {}))) continue
        const cur = stageOf(w.isbn13)
        const prev = base.stages[w.isbn13]
        if (['떠오름', '확산', '스테디'].includes(cur) && STAGE_RANK[cur] > (STAGE_RANK[prev] || 0)) {
          const st = states.get(w.isbn13)
          fresh.push({
            id: `${at}:wish:${w.isbn13}:${cur}`,
            type: 'wish',
            date: at,
            stage: cur,
            text: `『${shortTitle(w.title)}』${josa(shortTitle(w.title), '이', '가')} ${cur} 단계가 됐어요`,
            sub: st?.reason || '',
            url: `/book/${w.isbn13}`,
          })
        }
      }
    }
    if (prefs.keyword && topKw && base.keyword && topKw !== base.keyword) {
      fresh.push({
        id: `${at}:keyword:${topKw}`,
        type: 'keyword',
        date: at,
        text: `이달의 키워드가 #${topKw}${josa(topKw, '으로', '로')} 바뀌었어요`,
        sub: `지난번엔 #${base.keyword}${josa(base.keyword, '이었어요', '였어요')}`,
        url: `/keyword/${encodeURIComponent(topKw)}`,
      })
    }
    if (prefs.interest && interests.length) {
      const picks = []
      for (const [isbn, st] of states) {
        if (!st.stage || !st.first_spotted || st.first_spotted <= base.date || st.first_spotted > at) continue
        const b = index.get(isbn)
        if (!b) continue
        const cat = isChildBook(b) ? '어린이' : b.categoryLabel
        if (interests.includes(cat)) picks.push({ isbn13: isbn, title: b.title, cover_url: b.cover_url, cat })
      }
      if (picks.length) {
        const cats = [...new Set(picks.map((p) => p.cat))]
        fresh.push({
          id: `${at}:interest:${cats.join(',')}`,
          type: 'interest',
          date: at,
          text: `관심 분야에서 새로 포착된 책 ${picks.length}권`,
          sub: cats.join(' · '),
          books: picks.slice(0, 5),
          url: `/book/${picks[0].isbn13}`,
        })
      }
    }
    if (fresh.length) {
      setAlerts((list) => {
        const ids = new Set(list.map((a) => a.id))
        return [...fresh.filter((a) => !ids.has(a.id)).map((a) => ({ ...a, read: false })), ...list].slice(0, MAX_ALERTS)
      })
    }
    setBase({ date: statesDate, keyword: topKw || base.keyword, stages: Object.fromEntries(wish.map((w) => [w.isbn13, stageOf(w.isbn13)])) })
  }, [statesDate, feedReady, topKw, wish, interests, prefs, base]) // eslint-disable-line react-hooks/exhaustive-deps

  const unread = alerts.filter((a) => !a.read).length
  const markRead = () => setAlerts((list) => (list.some((a) => !a.read) ? list.map((a) => ({ ...a, read: true })) : list))
  const clear = () => setAlerts([])
  // 다른 곳(적중 계산 등)에서 만든 소식을 한 번만 넣는다
  const addAlerts = (items) =>
    setAlerts((list) => {
      const ids = new Set(list.map((a) => a.id))
      const fresh = items.filter((a) => !ids.has(a.id)).map((a) => ({ ...a, read: false }))
      return fresh.length ? [...fresh, ...list].slice(0, MAX_ALERTS) : list
    })
  return { prefs, setPrefs, alerts, unread, markRead, clear, addAlerts }
}

// 휴대폰 알림 켜기·끄기, 콕한 책·관심 분야가 바뀌면 서버의 구독 정보도 맞춰 둔다
function usePush({ prefs, wish, interests }) {
  const [on, setOn] = useStored('chaekkok.push', false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const support = useMemo(pushSupport, [])
  const payload = { prefs, wish: wish.map((w) => w.isbn13), interests }
  const key = JSON.stringify(payload)

  useEffect(() => {
    if (!on || support !== 'ok') return
    const t = setTimeout(async () => {
      try {
        const sub = await currentSubscription()
        if (!sub) return setOn(false) // 브라우저에서 알림 권한을 끈 경우
        await savePush(sub, payload)
      } catch (_e) {
        // 다음에 다시 맞춘다
      }
    }, 1500)
    return () => clearTimeout(t)
  }, [on, key]) // eslint-disable-line react-hooks/exhaustive-deps

  const enable = async () => {
    setBusy(true)
    setMsg('')
    try {
      const perm = await Notification.requestPermission()
      if (perm !== 'granted') {
        setMsg('알림 권한이 꺼져 있어요. 브라우저 설정에서 책콕 알림을 허용해 주세요.')
        return
      }
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' })
      await navigator.serviceWorker.ready
      const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(PUSH_PUBLIC_KEY) }))
      await savePush(sub, payload)
      setOn(true)
      setMsg('휴대폰 알림을 켰어요. 매일 아침 새 소식이 있을 때만 보내요.')
    } catch (_e) {
      setMsg('알림을 켜지 못했어요. 잠시 뒤 다시 시도해 주세요.')
    } finally {
      setBusy(false)
    }
  }
  const disable = async () => {
    setBusy(true)
    setMsg('')
    try {
      const sub = await currentSubscription()
      if (sub) {
        await supabase.functions.invoke('push-subscribe', { body: { action: 'unsubscribe', subscription: { endpoint: sub.endpoint } } })
        await sub.unsubscribe()
      }
    } catch (_e) {
      // 이미 해제된 경우
    } finally {
      setOn(false)
      setBusy(false)
      setMsg('휴대폰 알림을 껐어요.')
    }
  }
  return { on, busy, msg, support, enable, disable }
}

function Alerts({ alerts, markRead, clear }) {
  // 들어와서 보면 읽음 처리 (화면에는 이번에 새로 온 표시를 남겨 둠)
  const [fresh] = useState(() => new Set(alerts.filter((a) => !a.read).map((a) => a.id)))
  useEffect(() => {
    markRead()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const back = () => (window.history.length > 1 ? window.history.back() : go('/'))
  const TONE = { wish: 'ginkgo', hit: 'ginkgo', keyword: 'kw', interest: 'spot' }
  return (
    <>
      <header className="detail__bar">
        <button className="iconbtn" onClick={back} aria-label="뒤로">{Icon.back()}</button>
        <a className="pill pill--btn alerts__set" href="/my">알림 설정</a>
      </header>
      <header className="pagehead pagehead--tight">
        <Eyebrow>NOTIFICATIONS</Eyebrow>
        <h1 className="h1 display">알림</h1>
        <span className="sub">앱을 열 때마다 지난번과 비교해서 새 소식을 모아요</span>
      </header>
      <div className="stack">
        <section className="card card--list">
          {alerts.length === 0 && (
            <div className="empty">
              <p>아직 새 소식이 없어요.</p>
              <p className="sub">책을 콕하거나 관심 분야를 고르면, 단계가 오르거나 새 책이 포착될 때 여기로 알려드려요.</p>
              <a className="btn btn--soft" href="/my">알림 설정 보기</a>
            </div>
          )}
          {alerts.map((a, i) => (
            <a key={a.id} className={`alert rise${fresh.has(a.id) ? ' is-new' : ''}`} style={delay(i, 0.05, 0.04)} href={a.url}>
              <span className={`alert__icon alert__icon--${TONE[a.type] || 'kw'}`} aria-hidden="true">
                {a.type === 'wish' || a.type === 'hit' ? Icon.ginkgo(true, 20) : a.type === 'keyword' ? '#' : Icon.trend(true)}
              </span>
              <span className="alert__body">
                <span className="alert__text">{a.text}</span>
                {a.sub && <span className="alert__sub">{a.stage && <StageBadge stage={a.stage} />}{a.sub}</span>}
                {a.books?.length > 0 && (
                  <span className="alert__books">
                    {a.books.slice(0, 3).map((b) => shortTitle(b.title)).join(' · ')}
                    {a.books.length > 3 ? ` 외 ${a.books.length - 3}권` : ''}
                  </span>
                )}
                <span className="alert__date">{fmtDate(a.date)} 데이터 기준</span>
              </span>
              {fresh.has(a.id) && <i className="alert__dot" aria-label="새 소식" />}
            </a>
          ))}
        </section>
        {alerts.length > 0 && (
          <button className="btn btn--soft btn--full alerts__clear" onClick={clear}>
            알림 모두 지우기
          </button>
        )}
      </div>
    </>
  )
}

// 알림 설정: 마이 탭 오른쪽 위 톱니바퀴 → 항목 목록 → 항목을 누르면 설명과 켜기/끄기
function AlertSettingsSheet({ alertState, push, onClose }) {
  return (
    <Sheet label="알림 설정" onClose={onClose}>
      <div className="sheet__head">
        <div>
          <h2 className="h2">알림 설정</h2>
          <p className="sub">스위치를 밀어 켜고 끌 수 있어요</p>
        </div>
      </div>
      <AlertToggles alertState={alertState} push={push} />
    </Sheet>
  )
}

// 알림 스위치 목록 (시트와 넓은 화면 옆 칸에서 같이 쓴다)
function AlertToggles({ alertState, push }) {
  const { prefs, setPrefs } = alertState
  const pushDesc =
    push.support === 'ios-home'
      ? '아이폰은 Safari 공유 버튼 → 홈 화면에 추가한 뒤, 홈 화면의 책콕에서 켤 수 있어요.'
      : push.support === 'no'
        ? '이 브라우저는 휴대폰 알림을 지원하지 않아요. 알림은 앱 안 종 모양에서 볼 수 있어요.'
        : '매일 아침 새 소식이 있을 때만 한 번 보내요. 앱을 닫아 둬도 받을 수 있어요.'
  const items = [
    ...ALERT_TYPES.map((t) => ({ id: t.id, label: t.label, desc: t.desc + ' 알려드려요.', on: !!prefs[t.id], toggle: () => setPrefs({ ...prefs, [t.id]: !prefs[t.id] }), disabled: false, busy: false })),
    { id: 'push', label: '휴대폰 알림', desc: pushDesc, on: push.on, toggle: push.on ? push.disable : push.enable, disabled: push.support !== 'ok' || push.busy, busy: push.busy },
  ]
  return (
    <>
      <div className="setlist">
        {items.map((it) => (
          <div key={it.id} className="setrow">
            <div className="setrow__text">
              <span className="line__label">{it.label}</span>
              <span className="sub small">{it.busy ? '설정 중…' : it.desc}</span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={it.on}
              aria-label={it.label}
              aria-busy={it.busy}
              disabled={it.disabled}
              className={`switch${it.on ? ' is-on' : ''}${it.busy ? ' is-busy' : ''}`}
              onClick={it.toggle}
            >
              <i />
            </button>
          </div>
        ))}
      </div>
      {push.msg && <p className="sub small pushbox__msg">{push.msg}</p>}
    </>
  )
}

// 마이 ⚙: 오른쪽에서 밀려 들어오는 설정 화면
function SettingsPanel({ alertState, push, onClose }) {
  useLockBody()
  const [shown, setShown] = useState(false)
  const [alertsOpen, setAlertsOpen] = useState(false)
  useEffect(() => {
    const id = requestAnimationFrame(() => setShown(true))
    return () => cancelAnimationFrame(id)
  }, [])
  const close = () => {
    setShown(false)
    setTimeout(onClose, 280)
  }
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && !alertsOpen && close()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  const onCount = ALERT_TYPES.filter((t) => alertState.prefs[t.id]).length + (push.on ? 1 : 0)
  return (
    <div className={`settings${shown ? ' is-shown' : ''}`} role="dialog" aria-modal="true" aria-label="설정">
      <header className="settings__bar">
        <button className="iconbtn" onClick={close} aria-label="뒤로">{Icon.back()}</button>
        <h2 className="settings__title">설정</h2>
        <span className="settings__spacer" />
      </header>
      <div className="settings__body">
        <p className="label settings__group">알림</p>
        <div className="settings__card">
          <button type="button" className="line" onClick={() => setAlertsOpen(true)}>
            <span className="line__label">알림 설정</span>
            <span className="line__value">
              <span className="sub small">{onCount}개 켜짐</span>
              <span className="line__chev">{Icon.chev()}</span>
            </span>
          </button>
          <a className="line" href="/alerts" onClick={onClose}>
            <span className="line__label">받은 알림 보기</span>
            <span className="line__chev">{Icon.chev()}</span>
          </a>
        </div>
        <p className="label settings__group">저장</p>
        <div className="settings__card settings__note">
          <p className="sub small">콕한 책, 취향, 내 도서관은 로그인 없이 이 기기(브라우저)에만 저장돼요. 브라우저 기록을 지우면 함께 지워져요.</p>
        </div>
      </div>
      {alertsOpen && <AlertSettingsSheet alertState={alertState} push={push} onClose={() => setAlertsOpen(false)} />}
    </div>
  )
}

/* ================= 내 도서관 ================= */

const MAX_LIBS = 3

// 시트가 열려 있는 동안 뒤 화면이 같이 움직이지 않게 막는다
function useLockBody() {
  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = prev
    }
  }, [])
}

function Sheet({ label, onClose, children, className = '' }) {
  useLockBody()
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="sheet" role="dialog" aria-modal="true" aria-label={label}>
      <button className="sheet__dim" aria-label="닫기" onClick={onClose} />
      <div className={`sheet__panel ${className}`}>
        <span className="sheet__grip" aria-hidden="true" />
        {children}
      </div>
    </div>
  )
}

/* ================= 도서관 (근처 도서관 · 도서관 페이지) ================= */

const REGION_LIST = [
  ['11', '서울'], ['31', '경기'], ['23', '인천'], ['21', '부산'], ['22', '대구'], ['24', '광주'], ['25', '대전'], ['26', '울산'], ['29', '세종'],
  ['32', '강원'], ['33', '충북'], ['34', '충남'], ['35', '전북'], ['36', '전남'], ['37', '경북'], ['38', '경남'], ['39', '제주'],
]
const REGION_RE = [
  [/^서울/, '11'], [/^부산/, '21'], [/^대구/, '22'], [/^인천/, '23'], [/^광주/, '24'], [/^대전/, '25'], [/^울산/, '26'], [/^세종/, '29'],
  [/^경기/, '31'], [/^강원/, '32'], [/^(충북|충청북)/, '33'], [/^(충남|충청남)/, '34'], [/^(전북|전라북)/, '35'], [/^(전남|전라남)/, '36'],
  [/^(경북|경상북)/, '37'], [/^(경남|경상남)/, '38'], [/^제주/, '39'],
]
const regionOfAddr = (a) => REGION_RE.find(([re]) => re.test((a || '').trim()))?.[1] || null
const cityOfAddr = (a) => (a || '').trim().split(/\s+/)[1] || ''

/* ================= 연령·지역별 순위 페이지 (2026-12-11) ================= */
// /rank (모아 보기) · /rank/20대 · /rank/서울 — 검색으로 들어오는 입구. 로봇용 본문은 api/page.js rankPage가 같은 자료로 만든다.
// 강원·전북은 정보나루 지역 인기대출이 비어 있어 뺀다. api/page.js RANK_AGES·RANK_REGIONS와 같게 유지.
const RANK_AGES = AGE_OPTIONS.map((a) => ({ slug: a.label.replace(' 이상', ''), age: a.id, label: a.label }))
const RANK_REGIONS = REGION_LIST.filter(([c]) => c !== '32' && c !== '35').map(([code, name]) => ({ slug: name, code, label: name }))
const rankHref = (slug) => `/rank/${encodeURIComponent(slug)}`

function RankLinks({ current }) {
  return (
    <>
      <p className="label">연령별</p>
      <div className="chips chips--wrap">
        {RANK_AGES.map((a) => (
          <a key={a.slug} className={`chip${current === a.slug ? ' is-on' : ''}`} href={rankHref(a.slug)}>
            {a.label}
          </a>
        ))}
      </div>
      <p className="label" style={{ marginTop: 14 }}>
        지역별
      </p>
      <div className="chips chips--wrap">
        {RANK_REGIONS.map((r) => (
          <a key={r.slug} className={`chip${current === r.slug ? ' is-on' : ''}`} href={rankHref(r.slug)}>
            {r.label}
          </a>
        ))}
      </div>
    </>
  )
}

// 주간 순위 보관 (rank_weekly, 2026-12-11): 월~일을 한 주로, 그 주 마지막 자료. 주소 ?w=월요일 날짜
const weekLabel = (ws) => {
  const a = new Date(ws + 'T00:00:00Z')
  const b = new Date(a.getTime() + 6 * 86400000)
  return `${a.getUTCMonth() + 1}월 ${a.getUTCDate()}일~${b.getUTCMonth() + 1}월 ${b.getUTCDate()}일`
}
const thisMonday = () => {
  const d = new Date(Date.now() + 9 * 3600 * 1000) // 한국 날짜
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7))
  return d.toISOString().slice(0, 10)
}
const minusWeek = (ws) => new Date(new Date(ws + 'T00:00:00Z').getTime() - 7 * 86400000).toISOString().slice(0, 10)

function RankPage({ slug }) {
  const age = RANK_AGES.find((a) => a.slug === slug)
  const region = RANK_REGIONS.find((r) => r.slug === slug)
  const wq = new URLSearchParams(window.location.search).get('w')
  const week = wq && /^\d{4}-\d{2}-\d{2}$/.test(wq) ? wq : null
  const wkind = age ? 'age' : 'region'
  const wkey = age ? age.age : region?.code
  const [weeks, setWeeks] = useState([])
  useEffect(() => {
    if (!age && !region) return
    let off = false
    supabase
      .from('rank_weekly')
      .select('week_start')
      .eq('kind', wkind)
      .eq('key', wkey)
      .lt('week_start', thisMonday())
      .order('week_start', { ascending: false })
      .limit(12)
      .then(({ data }) => !off && setWeeks((data || []).map((r) => r.week_start)))
    return () => {
      off = true
    }
  }, [slug]) // eslint-disable-line react-hooks/exhaustive-deps
  const [res, setRes] = useState({ loading: true, list: [], date: null, error: null })
  const head = !slug ? '연령별·지역별 인기 책 순위' : age ? `${age.label}${age.label.endsWith('상') ? '이' : '가'} 요즘 많이 빌린 책` : region ? `${region.label} 도서관 인기 책` : '순위를 찾지 못했어요'
  useEffect(() => {
    setPageMeta(slug && (age || region) ? `${age ? age.label : region.label} 인기 책 순위 | 책콕` : '연령별·지역별 인기 책 순위 | 책콕', slug ? rankHref(slug) : '/rank')
  }, [slug]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!age && !region) return setRes({ loading: false, list: [], date: null, error: null })
    let off = false
    setRes({ loading: true, list: [], date: null, error: null })
    async function run() {
      if (week) {
        // 지난 주 순위: 그 주와 그 전 주를 같이 받아 계단 변화를 붙인다
        const { data, error } = await supabase
          .from('rank_weekly')
          .select('week_start,snapshot_date,isbn13s,ranks,loans')
          .eq('kind', wkind)
          .eq('key', wkey)
          .in('week_start', [week, minusWeek(week)])
        if (off) return
        if (error) return setRes({ loading: false, list: [], date: null, error: error.message })
        const cur = (data || []).find((r) => r.week_start === week)
        const prev = (data || []).find((r) => r.week_start !== week)
        if (!cur) return setRes({ loading: false, list: [], date: null, error: null })
        const before = new Map((prev?.isbn13s || []).map((x, i) => [x, prev.ranks[i]]))
        const b = await supabase.from('books').select('isbn13,title,author,cover_url,class_name').in('isbn13', cur.isbn13s)
        if (off) return
        const by = new Map((b.data || []).map((x) => [x.isbn13, x]))
        const list = cur.isbn13s
          .map((isbn, i) => {
            const x = by.get(isbn)
            if (!x) return null
            const rank = cur.ranks[i]
            const p = before.get(isbn)
            const diff = p != null ? p - rank : null
            return {
              ...x,
              rank,
              categoryLabel: categoryLabel(x.class_name),
              value: prev && p == null ? 'NEW' : diff > 0 ? `▲${diff}` : '',
              tone: prev && p == null ? 'accent' : diff > 0 ? 'up' : null,
            }
          })
          .filter(Boolean)
        return setRes({ loading: false, list, date: cur.snapshot_date, error: null })
      }
      if (age) {
        // 그날 시간 초과로 빠진 연령이 있어도 그 연령의 가장 최근 날짜를 쓴다
        const { data, error } = await supabase
          .from('demo_popular')
          .select('snapshot_date,rank,loan_count,isbn13')
          .eq('age_group', age.age)
          .eq('gender', 'all')
          .order('snapshot_date', { ascending: false })
          .order('rank', { ascending: true })
          .limit(100)
        if (off) return
        if (error) return setRes({ loading: false, list: [], date: null, error: error.message })
        const date = data?.[0]?.snapshot_date || null
        const cur = (data || []).filter((r) => r.snapshot_date === date)
        const b = cur.length
          ? await supabase.from('books').select('isbn13,title,author,cover_url,class_name').in('isbn13', cur.map((r) => r.isbn13))
          : { data: [] }
        if (off) return
        const by = new Map((b.data || []).map((x) => [x.isbn13, x]))
        const list = cur
          .filter((r) => by.has(r.isbn13))
          .map((r) => {
            const x = by.get(r.isbn13)
            return { ...x, rank: r.rank, categoryLabel: categoryLabel(x.class_name), value: r.loan_count ? `${r.loan_count}회` : '', tone: null }
          })
        setRes({ loading: false, list, date, error: null })
      } else {
        const { data, error } = await supabase
          .from('v_region_books')
          .select('isbn13,rank,rank_diff,new_entry,snapshot_date,title,author,cover_url,class_name')
          .eq('region', region.code)
          .order('rank', { ascending: true })
          .limit(100)
        if (off) return
        if (error) return setRes({ loading: false, list: [], date: null, error: error.message })
        const list = (data || []).map((r) => ({
          ...r,
          categoryLabel: categoryLabel(r.class_name),
          value: r.new_entry ? 'NEW' : r.rank_diff > 0 ? `▲${r.rank_diff}` : '',
          tone: r.new_entry ? 'accent' : r.rank_diff > 0 ? 'up' : null,
        }))
        setRes({ loading: false, list, date: data?.[0]?.snapshot_date || null, error: null })
      }
    }
    run()
    return () => {
      off = true
    }
  }, [slug]) // eslint-disable-line react-hooks/exhaustive-deps
  const back = () => (window.history.length > 1 ? window.history.back() : go('/'))
  const dateLabel = res.date ? `${Number(res.date.slice(5, 7))}월 ${Number(res.date.slice(8, 10))}일 기준` : ''
  return (
    <>
      <header className="detail__bar">
        <button className="iconbtn" onClick={back} aria-label="뒤로">
          {Icon.back()}
        </button>
      </header>
      <header className="pagehead pagehead--tight">
        <Eyebrow>RANKING</Eyebrow>
        <h1 className="h1 display">{head}</h1>
        <span className="sub">
          {week && (age || region)
            ? `${weekLabel(week)} 주간 순위${dateLabel ? ' · ' + dateLabel : ''} · ▲는 그 전 주보다 오른 계단`
            : !slug
            ? '공공도서관 인기대출 순위를 연령별·지역별로 모았어요. 매일 새로 바뀌어요.'
            : age
              ? `전국 공공도서관 ${age.label} 인기대출 100위${dateLabel ? ' · ' + dateLabel : ''}`
              : region
                ? `${region.label} 공공도서관 인기대출 100위${dateLabel ? ' · ' + dateLabel : ''} · ▲는 지난주보다 오른 계단`
                : '아래에서 보고 싶은 순위를 골라 주세요.'}
        </span>
      </header>
      <div className="stack">
        {(age || region) && weeks.length > 0 && (
          <div className="chips chips--wrap">
            <a className={`chip${!week ? ' is-on' : ''}`} href={rankHref(slug)}>
              최신
            </a>
            {weeks.map((w) => (
              <a key={w} className={`chip${week === w ? ' is-on' : ''}`} href={`${rankHref(slug)}?w=${w}`}>
                {weekLabel(w)}
              </a>
            ))}
          </div>
        )}
        {(age || region) && (
          <section className="card card--list">
            {res.loading && <Loading />}
            {res.error && <p className="state state--error">순위를 불러오지 못했어요. 잠시 뒤 다시 열어 주세요.</p>}
            {!res.loading && !res.error && res.list.length === 0 && <p className="state">아직 모인 순위가 없어요.</p>}
            {res.list.map((b, i) => (
              <BookRow key={b.isbn13} rank={b.rank} order={i} book={b} value={b.value} valueTone={b.tone} />
            ))}
          </section>
        )}
        <section className="card">
          <RankLinks current={slug} />
        </section>
        <p className="foot">자료: 도서관 정보나루 {age ? '연령별' : region ? '지역별' : ''} 인기대출 (공공도서관 대출 기록). 판매량이나 지금 빌릴 수 있는지와는 달라요. <a href="/about">계산 방법 보기</a></p>
      </div>
    </>
  )
}

/* ================= 계산 방법·자주 묻는 질문 (2026-12-11) ================= */
// 글은 src/about.js (로봇용 본문 api/page.js aboutPage와 같이 씀)
function AboutPage() {
  useEffect(() => setPageMeta('계산 방법·자주 묻는 질문 | 책콕', '/about'), [])
  const back = () => (window.history.length > 1 ? window.history.back() : go('/'))
  return (
    <>
      <header className="detail__bar">
        <button className="iconbtn" onClick={back} aria-label="뒤로">
          {Icon.back()}
        </button>
      </header>
      <header className="pagehead pagehead--tight">
        <Eyebrow>ABOUT</Eyebrow>
        <h1 className="h1 display">계산 방법·자주 묻는 질문</h1>
        <span className="sub">책콕 순위와 점수가 어떻게 만들어지는지 숨김없이 적어 둘게요.</span>
      </header>
      <div className="stack">
        <section className="card">
          <h2 className="h3">트렌드 단계</h2>
          <p className="sub">책이 뜨기 시작해서 자리 잡기까지를 네 단계로 나눠요.</p>
          <ol className="glossary">
            {STAGE_GUIDE.map((g) => (
              <li key={g.stage} className="glossary__item">
                <span className="glossary__head">
                  <StageBadge stage={g.stage} />
                  <strong>{g.title}</strong>
                </span>
                <span className="glossary__text">{g.body}</span>
              </li>
            ))}
          </ol>
          <p className="sub small">{STAGE_ORDER_NOTE}</p>
        </section>
        <section className="card">
          <h2 className="h3">모멘텀 점수 (0~100점)</h2>
          <p className="sub">책이 얼마나 빠르게 뜨고 있는지예요. 아래 항목 점수를 더해요.</p>
          <div className="aboutscore">
            {SCORE_PARTS.map(([name, pt, note]) => (
              <div key={name} className="line line--static">
                <span className="lib__info">
                  <strong>{name}</strong>
                  <span className="sub small">{note}</span>
                </span>
                <span className="num">최대 {pt}점</span>
              </div>
            ))}
          </div>
          <p className="sub small">{SCORE_NOTE}</p>
        </section>
        <section className="card">
          <h2 className="h3">신뢰도</h2>
          {CONFIDENCE_TEXT.map((t) => (
            <p key={t.slice(0, 12)} className="sub">
              {t}
            </p>
          ))}
          <a className="line" href="/hits">
            <span>책콕 적중 기록 보기</span>
            <span className="line__chev">{Icon.chev()}</span>
          </a>
        </section>
        <section className="card">
          <h2 className="h3">자주 묻는 질문</h2>
          {FAQ.map((f) => (
            <div key={f.q} style={{ marginTop: 14 }}>
              <strong>{f.q}</strong>
              {f.a.map((t) => (
                <p key={t.slice(0, 12)} className="sub">
                  {t}
                </p>
              ))}
            </div>
          ))}
        </section>
        <section className="card">
          <RankLinks />
        </section>
      </div>
    </>
  )
}
const mapLink = (l) => (l.lat && l.lng ? `https://map.kakao.com/link/map/${encodeURIComponent(l.name)},${l.lat},${l.lng}` : `https://map.kakao.com/link/search/${encodeURIComponent(l.name)}`)
const DAY_KO = { Sunday: '일', Monday: '월', Tuesday: '화', Wednesday: '수', Thursday: '목', Friday: '금', Saturday: '토' }
const hourLabel = (h) => (h === 0 ? '자정' : h < 12 ? `오전 ${h}시` : h === 12 ? '낮 12시' : `오후 ${h - 12}시`)

function libStatus(l) {
  if (l.hasBook === false) return ['확인 안 됨', 'muted']
  // 정보나루 loanAvailable은 '조회일 기준 전날 대출상태'라 실시간이 아니다 (정보나루 공지 2020-07-27, 2026-11-28 사용자 제보)
  if (l.loanAvailable === true) return ['어제 대출 가능', 'up']
  if (l.loanAvailable === false) return ['어제 대출 중', 'warn']
  return ['소장', 'muted'] // 소장 목록에는 있지만 지금 대출 가능한지는 확인 안 한 곳
}

// 한 줄 제목을 누르면 아래 내용이 펼쳐지는 칸
function Fold({ title, hint, open, onToggle, children }) {
  return (
    <div className={`fold${open ? ' is-open' : ''}`}>
      <button type="button" className="fold__head" onClick={onToggle} aria-expanded={open}>
        <span className="fold__text">
          <span className="fold__title">{title}</span>
          {hint && !open && <span className="fold__hint">{hint}</span>}
        </span>
        <span className="fold__chev" aria-hidden="true">{Icon.chev()}</span>
      </button>
      {open && <div className="fold__body">{children}</div>}
    </div>
  )
}

function NearbyLibraries({ book, libs, setLibs }) {
  const [region, setRegion] = useStored('chaekkok.region', regionOfAddr(libs[0]?.address))
  const [pos, setPos] = useState(null)
  const [locMsg, setLocMsg] = useState('')
  const [res, setRes] = useState({ loading: false, data: null, error: null })
  const [more, setMore] = useState(false)
  // 근처 도서관은 눌렀을 때만 펼치고 불러온다
  const [open, setOpen] = useState(false)
  const isbn = firstIsbn(book.isbn13)

  useEffect(() => {
    if (!open || (!pos && !region)) return
    let off = false
    setRes({ loading: true, data: null, error: null })
    supabase.functions
      .invoke('library-info', {
        body: pos
          ? { action: 'nearby', isbn, lat: pos.lat, lng: pos.lng }
          : { action: 'nearby', isbn, region, prefer: libs.map((l) => l.libCode), preferCities: [...new Set(libs.map((l) => cityOfAddr(l.address)).filter(Boolean))] },
      })
      .then(({ data, error }) => {
        if (off) return
        if (error || !data || data.error)
          return setRes({
            loading: false,
            data: null,
            error: data?.limit ? '오늘은 정보나루 조회 횟수를 다 써서 근처 도서관을 찾을 수 없어요. 내일 다시 시도해 주세요.' : '지금은 도서관 정보를 불러올 수 없어요. 잠시 뒤 다시 시도해 주세요.',
          })
        if (pos && data.region && data.region !== region) setRegion(data.region)
        setRes({ loading: false, data, error: null })
      })
    return () => {
      off = true
    }
  }, [isbn, region, pos, open]) // eslint-disable-line react-hooks/exhaustive-deps

  const locate = () => {
    if (!navigator.geolocation) return setLocMsg('이 기기에서는 위치를 쓸 수 없어요. 지역을 골라 주세요.')
    setLocMsg('위치를 확인하는 중이에요…')
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setLocMsg('')
        setPos({ lat: Math.round(p.coords.latitude * 1e4) / 1e4, lng: Math.round(p.coords.longitude * 1e4) / 1e4 })
      },
      () => setLocMsg('위치 권한이 꺼져 있어요. 지역을 골라 주시면 그 지역에서 찾아볼게요.'),
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 10 * 60 * 1000 },
    )
  }
  const toggleSave = (l) =>
    setLibs((cur) =>
      cur.some((x) => x.libCode === l.libCode)
        ? cur.filter((x) => x.libCode !== l.libCode)
        : cur.length >= MAX_LIBS
          ? cur
          : [...cur, { libCode: l.libCode, name: l.name, address: l.address, homepage: l.homepage }],
    )
  const d = res.data
  const list = d?.libs || []
  const FIRST = 5
  const shown = more ? list : list.slice(0, FIRST)
  const regionName = REGION_LIST.find(([c]) => c === (d?.region || region))?.[1]
  const sortLabel = d?.sortedBy === 'distance' ? '가까운 순' : d?.sortedBy === 'city' ? '내 도서관 근처 먼저' : '이름순'
  return (
    <Fold title="근처 도서관 찾기" hint="이 책이 있는 도서관과 대출 가능 여부" open={open} onToggle={() => setOpen(!open)}>
      <div className="nearby__controls">
        <button className={`pill pill--btn${pos ? ' is-on' : ''}`} onClick={locate}>
          내 위치로 찾기
        </button>
        <label className="nearby__region">
          <span className="sr-only">지역</span>
          <select
            value={pos ? '' : region || ''}
            onChange={(e) => {
              setPos(null)
              setRegion(e.target.value || null)
            }}
          >
            <option value="">{pos ? '내 위치 기준' : '지역 선택'}</option>
            {REGION_LIST.map(([c, n]) => (
              <option key={c} value={c}>
                {n}
              </option>
            ))}
          </select>
        </label>
      </div>
      {locMsg && <p className="nearby__note">{locMsg}</p>}
      {!pos && !region && <p className="nearby__note">내 위치를 켜거나 지역을 골라 주세요.</p>}
      {res.loading && <p className="state">찾는 중이에요…</p>}
      {res.error && <p className="state state--error">{res.error}</p>}
      {d && !res.loading && d.total === 0 && <p className="nearby__note">{regionName}에는 이 책을 가진 도서관이 없어요. 다른 지역을 골라 보세요.</p>}
      {d && !res.loading && d.total > 0 && (
        <>
          <p className="nearby__note">
            {regionName} <b>{d.total.toLocaleString()}곳</b> 소장 · {sortLabel}
          </p>
          <div className="libs">
            {shown.map((l) => {
              const [label, tone] = libStatus(l)
              const saved = libs.some((x) => x.libCode === l.libCode)
              return (
                <div key={l.libCode} className="lib lib--near">
                  <a className="lib__info" href={`/library/${l.libCode}`}>
                    <strong title={l.name}>{l.name}</strong>
                    <span className="sub">
                      {l.distanceKm != null ? `${l.distanceKm}km · ` : ''}
                      {l.closedToday ? '오늘 휴관 · ' : ''}
                      {l.address}
                    </span>
                  </a>
                  <span className="lib__acts">
                    <span className={`pill pill--${tone} lib__state`}>{label}</span>
                    <a className="pill pill--btn" href={mapLink(l)} target="_blank" rel="noopener noreferrer">지도</a>
                    <button className={`pill pill--btn${saved ? ' is-on' : ''}`} onClick={() => toggleSave(l)} disabled={!saved && libs.length >= MAX_LIBS} aria-pressed={saved}>
                      {saved ? '찜함' : '찜'}
                    </button>
                  </span>
                </div>
              )
            })}
          </div>
          {list.length > FIRST && !more && (
            <button className="btn btn--soft btn--full" onClick={() => setMore(true)}>
              {list.length - FIRST}곳 더 보기
            </button>
          )}
          <p className="nearby__note">대출 상태는 어제 기준이에요. 도서관을 찜하면 위 '내 도서관'의 <b>지금 확인</b>으로 홈페이지에서 바로 확인할 수 있어요.</p>
        </>
      )}
    </Fold>
  )
}

function useLibraryInfo(libCode) {
  const [res, setRes] = useState({ loading: true, data: null, error: null })
  useEffect(() => {
    let off = false
    setRes({ loading: true, data: null, error: null })
    if (IS_BOT) {
      setRes({ loading: false, data: null, error: null })
      return
    }
    supabase.functions.invoke('library-info', { body: { action: 'library', libCode } }).then(({ data, error }) => {
      if (off) return
      if (error || !data || data.error)
        return setRes({
          loading: false,
          data: null,
          error: data?.limit
            ? '오늘은 정보나루 조회 횟수를 다 써서 운영시간·인기 책을 불러오지 못했어요. 내일 다시 보여 드릴게요.'
            : '운영시간·인기 책을 불러오지 못했어요. 잠시 뒤 다시 시도해 주세요.',
        })
      setRes({ loading: false, data, error: null })
    })
    return () => {
      off = true
    }
  }, [libCode])
  return res
}

// 도서관 기본 정보(이름·주소·전화·홈페이지)는 책콕 DB에도 있어서, 정보나루가 막혀도 보여 줄 수 있다
function useLibraryRow(libCode) {
  const [row, setRow] = useState(null)
  useEffect(() => {
    let off = false
    supabase
      .from('libraries')
      .select('lib_code,name,address,tel,homepage,latitude,longitude')
      .eq('lib_code', libCode)
      .maybeSingle()
      .then(({ data }) => {
        if (off || !data) return
        setRow({
          libCode: data.lib_code,
          name: data.name,
          address: data.address,
          tel: data.tel || '',
          homepage: data.homepage || '',
          lat: data.latitude ? Number(data.latitude) : null,
          lng: data.longitude ? Number(data.longitude) : null,
          operatingTime: '',
          closed: '',
          closedToday: null,
        })
      })
    return () => {
      off = true
    }
  }, [libCode])
  return row
}

// 우리 DB에 있는 책은 책콕 상세로, 없는 책은 정보나루 상세로
function useKnownIsbns(isbns) {
  const [known, setKnown] = useState(new Set())
  const key = isbns.join(',')
  useEffect(() => {
    if (!isbns.length) return
    let off = false
    supabase
      .from('books')
      .select('isbn13')
      .in('isbn13', isbns.slice(0, 100))
      .then(({ data }) => {
        if (!off) setKnown(new Set((data || []).map((r) => r.isbn13)))
      })
    return () => {
      off = true
    }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  return known
}

function BarRow({ items, labelOf, unit = '%' }) {
  const max = Math.max(...items.map((x) => x.loan), 1)
  const top = items.reduce((a, b) => (b.loan > a.loan ? b : a), items[0])
  return (
    <div className="bars" role="img" aria-label={`가장 많이 빌리는 때: ${labelOf(top)}`}>
      {items.map((x, i) => (
        <span key={i} className={`bars__col${x === top ? ' is-top' : ''}`}>
          <span className="bars__val num">{x.loan ? `${x.loan}${unit}` : ''}</span>
          <span className="bars__bar barup" style={{ height: `${Math.max(4, (x.loan / max) * 72)}px`, animationDelay: `${0.2 + i * 0.03}s` }} />
          <span className="bars__label">{labelOf(x, true)}</span>
        </span>
      ))}
    </div>
  )
}

// 접혀 있을 때는 첫 줄만 흐리게 살짝 보이고, 누르면 아래로 펼쳐진다
function Accordion({ open, children }) {
  const ref = useRef(null)
  const [h, setH] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => setH(el.scrollHeight)
    measure()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    ro?.observe(el)
    return () => ro?.disconnect()
  }, [])
  return (
    <div className={`accordion${open ? ' is-open' : ''}`} style={{ maxHeight: open ? h || 'none' : 56 }}>
      <div ref={ref} aria-hidden={!open} onClickCapture={(e) => !open && e.preventDefault()}>
        {children}
      </div>
    </div>
  )
}

function LibraryPage({ libCode, libs, setLibs }) {
  const { loading, data, error } = useLibraryInfo(libCode)
  const row = useLibraryRow(libCode)
  const [noKids, setNoKids] = useState(true)
  const [more, setMore] = useState(false)
  const pop = (data?.popular || []).filter((b) => !noKids || !b.kids)
  const news = (data?.newBooks || []).filter((b) => !noKids || !b.kids)
  const known = useKnownIsbns([...pop.slice(0, 30), ...news.slice(0, 10)].map((b) => b.isbn13).filter(Boolean))
  const saved = libs.some((x) => x.libCode === libCode)
  const info = data?.info ? { ...data.info, homepage: data.info.homepage || row?.homepage || '' } : loading ? null : row
  useEffect(() => {
    if (info?.name) setPageMeta(`${info.name} | 책콕`, `/library/${libCode}`)
  }, [info?.name, libCode])
  const back = () => (window.history.length > 1 ? window.history.back() : go('/my'))
  const toggleSave = () =>
    setLibs((cur) =>
      cur.some((x) => x.libCode === libCode)
        ? cur.filter((x) => x.libCode !== libCode)
        : cur.length >= MAX_LIBS
          ? cur
          : [...cur, { libCode, name: info.name, address: info.address, homepage: info.homepage }],
    )
  const hours = (data?.hours || []).filter((h) => h.hour >= 6 && h.hour <= 23)
  const days = data?.days || []
  const topHour = hours.length ? hours.reduce((a, b) => (b.loan > a.loan ? b : a)) : null
  const topDay = days.length ? days.reduce((a, b) => (b.loan > a.loan ? b : a)) : null
  const pd = data?.periodDays
  const period = pd === 30 ? '최근 30일' : pd === 90 ? '최근 3개월' : pd === 365 ? '최근 1년' : pd ? `최근 ${pd}일` : ''
  const bookLink = (b) => (known.has(b.isbn13) ? { href: `/book/${b.isbn13}` } : b.url ? { href: b.url, target: '_blank', rel: 'noopener noreferrer' } : null)
  const BookLine = ({ b, i, meta }) => {
    const link = bookLink(b)
    const inner = (
      <>
        {i != null && <span className={`row__rank num${i === 0 ? ' is-first' : ''}`}>{i + 1}</span>}
        <Cover src={b.cover} alt="" className="row__cover" title={b.title} />
        <span className="row__info">
          <span className="row__title">{shortTitle(b.title)}</span>
          <span className="row__meta">{[cleanAuthor(b.author), meta].filter(Boolean).join(' · ')}</span>
        </span>
      </>
    )
    return link ? (
      <a className="row" {...link}>
        {inner}
      </a>
    ) : (
      <div className="row">{inner}</div>
    )
  }
  return (
    <div className="libpage">
      <section className="card libpage__head">
        <div className="libpage__bar">
          <button className="iconbtn" onClick={back} aria-label="뒤로">{Icon.back()}</button>
          {info && (
            <button className={`pill pill--btn libpage__save${saved ? ' is-on' : ''}`} onClick={toggleSave} disabled={!saved && libs.length >= MAX_LIBS} aria-pressed={saved}>
              {saved ? '내 도서관 ✓' : '도서관 찜하기'}
            </button>
          )}
        </div>
        {info && (
          <div className="libpage__titlebox">
            <Eyebrow>LIBRARY</Eyebrow>
            <h1 className="h1 display libpage__title">{info.name}</h1>
            <span className="sub">{info.address}</span>
            <span className="lib__badges">
              {info.closedToday && <span className="pill pill--warn">오늘 휴관</span>}
              {data?.fresh && <span className="pill pill--up">최근 데이터 있음</span>}
            </span>
          </div>
        )}
      </section>
      {loading && <section className="card"><Loading /></section>}
      {error && !info && <section className="card"><p className="state state--error">{error}</p></section>}
      {info && (
        <>
          <div className="stack libpage__stack">
            <section className="card rise">
              <div className="libpage__acts">
                <a className="btn btn--soft" href={mapLink(info)} target="_blank" rel="noopener noreferrer">지도 보기</a>
                {info.tel && <a className="btn btn--soft" href={`tel:${info.tel.replace(/[^\d-]/g, '')}`}>전화하기</a>}
                {info.homepage && <a className="btn btn--soft" href={hpUrl(info.homepage)} target="_blank" rel="noopener noreferrer">홈페이지</a>}
              </div>
              {error && <p className="notice notice--box">{error}</p>}
              {info.operatingTime && (
                <div className="libpage__row">
                  <span className="label">운영시간</span>
                  <p>{info.operatingTime}</p>
                </div>
              )}
              {info.closed && (
                <div className="libpage__row">
                  <span className="label">휴관일</span>
                  <p>{info.closed}</p>
                </div>
              )}
              {data?.bookCount != null && (
                <div className="libpage__row">
                  <span className="label">장서</span>
                  <p className="num">{data.bookCount.toLocaleString()}권</p>
                </div>
              )}
              <p className="sub small">운영 정보는 정보나루에 등록된 내용이에요. 공휴일·임시 휴관은 도서관 홈페이지에서 확인해 주세요.</p>
            </section>

            {data && !data.fresh && (
              <section className="card">
                <p className="notice notice--box">
                  {data.popular?.length > 0
                    ? `이 도서관은 최근 대출 기록이 정보나루에 충분히 올라오지 않았어요. 아래 인기 책은 기간을 넓혀${period ? `(${period})` : ''} 보여드려요.`
                    : '이 도서관은 최근 대출 기록이 정보나루에 올라오지 않아서 인기 책을 보여드릴 수 없어요. 운영시간과 위치는 위에서 확인해 주세요.'}
                </p>
              </section>
            )}

            {(hours.length > 0 || days.length > 0) && (
              <section className="card rise" style={{ animationDelay: '0.1s' }}>
                <Eyebrow>BUSY TIME</Eyebrow>
                <h2 className="h2 display">언제 많이 빌릴까요</h2>
                {topHour && (
                  <p className="sub">
                    {topDay && (
                      <>
                        요일은 <b>{DAY_KO[topDay.day] || topDay.day}요일</b>,{' '}
                      </>
                    )}
                    시간은 <b>{hourLabel(topHour.hour)}</b> 무렵에 대출이 가장 많아요. 한산할 때 가고 싶다면 이때를 피해 보세요.
                  </p>
                )}
                {hours.length > 0 && (
                  <>
                    <p className="label">시간대별</p>
                    <BarRow items={hours} labelOf={(x, short) => (short ? `${x.hour}` : hourLabel(x.hour))} />
                  </>
                )}
                {days.length > 0 && (
                  <>
                    <p className="label">요일별</p>
                    <BarRow items={days} labelOf={(x) => DAY_KO[x.day] || x.day} />
                  </>
                )}
                <p className="sub small">정보나루가 집계한 이 도서관의 전체 대출 중 시간대·요일별 비율(%)이에요.</p>
              </section>
            )}

            {data?.popular?.length > 0 && (
              <section className="card card--list rise" style={{ animationDelay: '0.15s' }}>
                <div className="card__head">
                  <div className="titlegroup">
                    <Eyebrow tone="up">POPULAR HERE</Eyebrow>
                    <h2 className="h2 display">이 도서관 인기 책</h2>
                  </div>
                  <label className="kidsswitch">
                    <span>어린이 책 제외</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={noKids}
                      aria-label="어린이 책 제외"
                      className={`switch${noKids ? ' is-on' : ''}`}
                      onClick={() => setNoKids(!noKids)}
                    >
                      <i />
                    </button>
                  </label>
                </div>
                <p className="sub libpage__lead">{period} 대출 순위예요 · 어린이 책 {noKids ? '빼고' : '포함해서'} 보는 중</p>
                {pop.slice(0, 5).map((b, i) => (
                  <BookLine key={b.isbn13 + i} b={b} i={i} />
                ))}
                {pop.length > 5 && (
                  <Accordion open={more}>
                    {pop.slice(5).map((b, i) => (
                      <BookLine key={b.isbn13 + i} b={b} i={i + 5} />
                    ))}
                  </Accordion>
                )}
                {pop.length > 5 && (
                  <button type="button" className="morebtn" onClick={() => setMore(!more)} aria-expanded={more}>
                    {more ? '접기' : `${pop.length - 5}권 더 보기`}
                    <span className={`morebtn__chev${more ? ' is-open' : ''}`} aria-hidden="true">⌄</span>
                  </button>
                )}
                {pop.length === 0 && <p className="state">어린이 책을 빼면 남는 책이 없어요. 스위치를 꺼서 어린이 책도 보세요.</p>}
              </section>
            )}

            {news.length > 0 && (
              <section className="card card--list rise" style={{ animationDelay: '0.2s' }}>
                <div className="card__head">
                  <div className="titlegroup">
                    <Eyebrow tone="spot">NEW ARRIVALS</Eyebrow>
                    <h2 className="h2 display">새로 들어온 책</h2>
                  </div>
                </div>
                {news.slice(0, 10).map((b, i) => (
                  <BookLine key={b.isbn13 + i} b={b} meta={b.regDate ? `${fmtDate(b.regDate)} 등록` : ''} />
                ))}
              </section>
            )}
            {data && <p className="foot">데이터 출처: 도서관 정보나루 · {fmtDate(data.checkedAt)} 확인</p>}
          </div>
        </>
      )}
    </div>
  )
}

// 이 책이 내 도서관에 있는지, 지금 빌릴 수 있는지 (Edge Function book-exist -> 정보나루 bookExist)
function LibraryStatusSheet({ book, libs, setLibs, onClose, onPick, inline = false, onBuy }) {
  const [state, setState] = useState({ loading: libs.length > 0 && !IS_BOT, results: {}, error: null })
  useEffect(() => {
    if (libs.length === 0 || IS_BOT) return
    let off = false
    setState({ loading: true, results: {}, error: null }) // 도서관을 더하거나 빼면 새 결과가 올 때까지 '확인 중'
    supabase.functions
      .invoke('book-exist', { body: { isbn13: firstIsbn(book.isbn13), libCodes: libs.map((l) => l.libCode) } })
      .then(({ data, error }) => {
        if (off) return
        if (error || !data?.results) return setState({ loading: false, results: {}, error: '지금은 소장 여부를 확인할 수 없어요. 도서관 홈페이지에서 검색해 주세요.' })
        setState({
          loading: false,
          results: Object.fromEntries(data.results.map((r) => [r.libCode, r])),
          error: data.limit ? '오늘은 정보나루 확인 횟수를 다 써서 소장 여부를 볼 수 없어요. 도서관 홈페이지에서 검색해 주세요(내일 다시 돼요).' : null,
        })
      })
    return () => {
      off = true
    }
  }, [book.isbn13, libs])
  // 예전에 찜한 도서관은 홈페이지 주소가 없을 수 있어 책콕 DB에서 채운다
  const [homes, setHomes] = useState({})
  const libKey = libs.map((l) => l.libCode).join(',')
  useEffect(() => {
    const codes = libs.filter((l) => !l.homepage).map((l) => l.libCode)
    if (!codes.length) return
    let off = false
    supabase
      .from('libraries')
      .select('lib_code,homepage')
      .in('lib_code', codes)
      .then(({ data }) => {
        if (!off) setHomes(Object.fromEntries((data || []).map((r) => [r.lib_code, r.homepage])))
      })
    return () => {
      off = true
    }
  }, [libKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const homeOf = (l) => hpUrl(l.homepage || homes[l.libCode])

  const status = (r) => {
    if (!r || r.error) return [r?.limit ? '확인 못 함' : '확인 실패', 'muted']
    if (!r.hasBook) return ['소장 안 함', 'muted']
    if (r.loanAvailable == null) return ['소장 중', 'up']
    // 정보나루 대출 여부는 전날 상태라 오늘 빌려 갔거나 상호대차 중이면 다를 수 있다 (2026-11-28)
    return r.loanAvailable ? ['어제 대출 가능', 'up'] : ['어제 대출 중', 'warn']
  }

  const [altOpen, setAltOpen] = useState(false)
  const Wrap = inline ? InlineCard : Sheet
  return (
    <Wrap label="어디서 빌릴까요" onClose={onClose} className="wsheet">
      <div className="wsheet__head">
        <h2 className="wsheet__title">어디서 빌릴까요?</h2>
        <p className="wsheet__book">
          <span className="hl">{shortTitle(book.title)}</span>
        </p>
      </div>
      {/* 넓은 화면 책 상세: 왼쪽 절반은 내 도서관, 오른쪽 절반은 근처 도서관 찾기·바로 못 빌린다면 (2026-11-26) */}
      <div className="wsheet__cols">
        <div className="wsheet__left">
        {libs.length === 0 ? (
          <p className="wsheet__empty">찜한 도서관이 없어요. 아래에서 근처 도서관을 찾아보세요.</p>
        ) : (
          <div className="libs wsheet__mine">
            <p className="wsheet__label">내 도서관</p>
            {state.error && <p className="state state--error">{state.error}</p>}
            {libs.map((l) => {
              const [label, tone] = status(state.results[l.libCode])
              return (
                <div key={l.libCode} className="lib">
                  <a className="lib__info" href={`/library/${l.libCode}`}>
                    <strong>{l.name}</strong>
                    <span className="sub">{l.address}</span>
                    <span className="lib__more">도서관 페이지 보기 →</span>
                  </a>
                  {state.loading ? <span className="pill">확인 중…</span> : <span className={`pill pill--${tone}`}>{label}</span>}
                  {homeOf(l) ? (
                    <LiveCheck name={l.name} home={homeOf(l)} title={shortTitle(book.title)} libCode={l.libCode} />
                  ) : (
                    <a className="lib__go" href={`/library/${l.libCode}`} aria-label={`${l.name} 도서관 정보`}>
                      {Icon.chev()}
                    </a>
                  )}
                </div>
              )
            })}
          </div>
        )}
        <p className="wsheet__foot">소장·대출 정보는 도서관 정보나루 기준이라 어제 상태예요. 가기 전에 <b>지금 확인</b>을 눌러 도서관 홈페이지에서 지금 상태를 확인해 주세요. 수원시 도서관은 이 책 검색 결과가 바로 열리고, 다른 도서관은 책 이름이 복사되니 검색창에 붙여 넣으면 돼요.</p>
        <div className={`sheet__actions${inline ? ' wsheet__actions' : ''}`}>
          <button className="btn btn--soft" onClick={onPick}>{libs.length > 0 ? '내 도서관 관리' : '도서관 이름으로 찾기'}</button>
          {inline && onBuy && (
            <button className="btn btn--primary" onClick={onBuy}>
              구매하기 {Icon.chev()}
            </button>
          )}
        </div>
        </div>
        <div className="wsheet__right">
        <NearbyLibraries book={book} libs={libs} setLibs={setLibs} />
        <Fold title="바로 못 빌린다면?" hint="책바다 · 희망도서 바로대출" open={altOpen} onToggle={() => setAltOpen(!altOpen)}>
          <div className="alt">
            <a className="alt__item press" href="https://books.nl.go.kr" target="_blank" rel="noopener noreferrer">
              <span>
                <b>책바다 (상호대차)</b>
                <small>다른 지역 책을 내 도서관으로 택배 배송</small>
              </span>
              {Icon.chev()}
            </a>
            {libs[0] && homeOf(libs[0]) && (
              <a className="alt__item press" href={homeOf(libs[0])} target="_blank" rel="noopener noreferrer">
                <span>
                  <b>희망도서 바로대출</b>
                  <small>없는 신간을 동네 서점에서 바로 빌리기</small>
                </span>
                {Icon.chev()}
              </a>
            )}
          </div>
        </Fold>
        </div>
      </div>
    </Wrap>
  )
}

// 넓은 화면 책 상세: 시트 대신 화면 안에 펼쳐 두는 칸
function InlineCard({ label, className = '', children }) {
  return (
    <section className={`card ${className} wsheet--inline`} id="borrow" aria-label={label}>
      {children}
    </section>
  )
}

function LibraryPicker({ libs, setLibs, onClose }) {
  const [q, setQ] = useState('')
  const [found, setFound] = useState({ list: [], loading: false, empty: false })
  useEffect(() => {
    const term = q.replace(/[%,()*]/g, ' ').trim()
    if (term.length < 2) return setFound({ list: [], loading: false, empty: false })
    let off = false
    setFound((f) => ({ ...f, loading: true }))
    const t = setTimeout(async () => {
      const { data } = await supabase
        .from('libraries')
        .select('lib_code,name,address,homepage')
        .or(`name.ilike.%${term}%,address.ilike.%${term}%`)
        .order('name')
        .limit(30)
      if (!off) setFound({ list: data || [], loading: false, empty: (data || []).length === 0 })
    }, 300)
    return () => {
      off = true
      clearTimeout(t)
    }
  }, [q])
  const has = (code) => libs.some((l) => l.libCode === code)
  const toggle = (r) =>
    setLibs((cur) =>
      cur.some((l) => l.libCode === r.lib_code)
        ? cur.filter((l) => l.libCode !== r.lib_code)
        : cur.length >= MAX_LIBS
          ? cur
          : [...cur, { libCode: r.lib_code, name: r.name, address: r.address, homepage: r.homepage }],
    )
  return (
    <Sheet label="도서관 찾기" onClose={onClose}>
      <div className="sheet__head">
        <div>
          <h2 className="h2">내 도서관 찜하기</h2>
          <p className="sub">
            최대 {MAX_LIBS}곳 · 지금 {libs.length}곳 찜함
          </p>
        </div>
      </div>
      <label className="search">
        <span className="sr-only">도서관 이름이나 지역</span>
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="도서관 이름이나 지역 (예: 수원, 선경)" />
      </label>
      <div className="libs libs--scroll">
        {found.loading && <p className="state">찾는 중…</p>}
        {found.empty && <p className="state">찾는 도서관이 없어요. 다른 이름으로 검색해 보세요.</p>}
        {!found.loading &&
          found.list.map((r) => {
            const on = has(r.lib_code)
            return (
              <div key={r.lib_code} className="lib">
                <div className="lib__info">
                  <strong>{r.name}</strong>
                  <span className="sub">{r.address}</span>
                </div>
                <button
                  className={`pill pill--btn${on ? ' is-on' : ''}`}
                  aria-pressed={on}
                  disabled={!on && libs.length >= MAX_LIBS}
                  onClick={() => toggle(r)}
                >
                  {on ? '찜함' : '찜하기'}
                </button>
              </div>
            )
          })}
      </div>
      <div className="sheet__actions">
        <button className="btn btn--primary" onClick={onClose}>완료</button>
      </div>
    </Sheet>
  )
}

/* ================= 콕한 책 ================= */

function Wish({ wish, index, toggleWish, hits, alertState, push, base }) {
  const wide = useWide()
  const items = wish.map((w) => ({ ...w, live: index.get(w.isbn13), hit: hits.get(w.isbn13) }))
  return (
    <div className="split">
      <div className="split__main">
      <header className="pagehead">
        <Eyebrow>MY BOOKS</Eyebrow>
        <h1 className="h1 display">콕한 책</h1>
        <span className="sub">이 기기에 저장돼요</span>
      </header>
      <div className="stack">
        <section className="card">
          <div className="statgrid">
            <div>
              <span>콕한 책</span>
              <strong>{items.length}권</strong>
            </div>
            <div>
              <span>콕 적중</span>
              <strong className="hl">{items.filter((w) => w.hit?.hit).length}권</strong>
            </div>
            <div>
              <span>콕한 뒤 오름</span>
              <strong className="up">{items.filter((w) => w.hit?.rose).length}권</strong>
            </div>
          </div>
        </section>
        <section className="card card--list wishlist">
          {items.length === 0 && (
            <div className="empty">
              <KokCat className="kokcat--empty" />
              <p>아직 콕한 책이 없어요.</p>
              <p className="sub">책 상세에서 '콕 하기'를 누르면 여기에 모여요.</p>
              <a className="btn btn--soft" href="/trend">트렌드 보러 가기</a>
            </div>
          )}
          {items.map((w) => (
            <div key={w.isbn13} className="row row--wish">
              <a className="row__link" href={`/book/${encodeURIComponent(w.isbn13)}`}>
                <Cover src={w.cover_url} alt="" className="row__cover" title={w.title} />
                <span className="row__info">
                  <span className="row__title">{shortTitle(w.title)}</span>
                  <span className="row__meta">
                    {cleanAuthor(w.author)} · {w.savedAt} 콕
                  </span>
                  <span className="row__meta">
                    {w.hit?.hit ? (
                      <span className="hitbadge">
                        {Icon.ginkgo(true, 14)}
                        적중 · 콕하고 {w.hit.leadDays}일 뒤 TOP10
                      </span>
                    ) : w.hit?.rose ? (
                      <b className="up">콕한 뒤 순위 ▲{w.hit.rose}</b>
                    ) : w.live?.rank_diff ? (
                      <b className="up">대출순위 ▲{w.live.rank_diff}</b>
                    ) : w.live?.score != null ? (
                      <b>종합 {w.live.score}점</b>
                    ) : (
                      '오늘 순위권 밖'
                    )}
                  </span>
                </span>
              </a>
              <button className="iconbtn is-saved" onClick={() => toggleWish(w)} aria-label={`${shortTitle(w.title)} 콕 해제`}>
                {Icon.ginkgo(true)}
              </button>
            </div>
          ))}
        </section>
        {!wide && (
          <section className="card">
            <h2 className="h2">콕한 책 소식 받기</h2>
            <p className="sub">콕한 책이 떠오름·확산·스테디 단계로 올라가면 알림으로 알려드려요.</p>
            <a className="btn btn--soft btn--block" href="/my">알림 설정 {Icon.chev()}</a>
          </section>
        )}
      </div>
      </div>
      {wide && (
        <aside className="side">
          <section className="card">
            <h2 className="h3">콕한 책 소식 받기</h2>
            <p className="sub">콕한 책이 떠오름·확산·스테디 단계로 올라가면 알려드려요.</p>
            <AlertToggles alertState={alertState} push={push} />
          </section>
          <section className="card">
            <h2 className="h3">적중은 어떻게 세나요</h2>
            <p className="sub">콕할 때 분야 10위 밖이던 책이 그 뒤 분야 TOP10에 들면 적중이에요. 콕한 날 이후 기록만 세요.</p>
          </section>
        </aside>
      )}
    </div>
  )
}

/* ================= 마이 ================= */

// STAGE_GUIDE는 src/about.js (계산 방법 페이지와 같이 씀)

function MyHits({ wish, hits }) {
  const list = wish.map((w) => ({ ...w, hit: hits.get(w.isbn13) }))
  const got = list.filter((w) => w.hit?.hit)
  const rose = list.filter((w) => w.hit?.rose)
  const avg = got.length ? Math.round(got.reduce((s, w) => s + w.hit.leadDays, 0) / got.length) : null
  const fastest = got.slice().sort((a, b) => a.hit.leadDays - b.hit.leadDays)[0]
  return (
    <section className="card myhits">
      <h2 className="h3">내 콕 적중 기록</h2>
      {wish.length === 0 && <p className="sub">요즘 뜰 것 같은 책을 콕해 두세요. 나중에 분야 TOP10에 들면 '적중'으로 기록돼요.</p>}
      {(
        <>
          <div className="hitgrid hitgrid--3">
            <div>
              <span>적중</span>
              <strong className="num">
                {got.length}
                <small>권</small>
              </strong>
            </div>
            <div>
              <span>평균 앞선 날</span>
              <strong className="num">
                {avg ?? '-'}
                {avg != null && <small>일</small>}
              </strong>
            </div>
            <div>
              <span>콕한 뒤 오름</span>
              <strong className="num up">
                {rose.length}
                <small>권</small>
              </strong>
            </div>
          </div>
          {wish.length === 0 ? null : fastest ? (
            <p className="hitline">
              {Icon.ginkgo(true, 18)}
              <span>
                가장 빨리 알아본 책: <b>{shortTitle(fastest.title)}</b> · 콕하고 {fastest.hit.leadDays}일 뒤 TOP10
              </span>
            </p>
          ) : (
            <p className="sub small">아직 적중한 책이 없어요. 콕한 책이 분야 TOP10에 들면 여기에 기록돼요.</p>
          )}
        </>
      )}
      <a className="line" href="/wish">
        <span>콕한 책 보기</span>
        <span className="line__chev">{Icon.chev()}</span>
      </a>
      <p className="sub small">콕할 때 분야 10위 밖이던 책이 그 뒤 분야 TOP10에 들면 적중이에요. 콕한 날 이후 기록만 세요.</p>
    </section>
  )
}

function My({ prefs, interests, setInterests, onOpenFilter, libs, setLibs, onPickLibrary, alertState, push, wish, hits }) {
  const wide = useWide()
  const [openInfo, setOpenInfo] = useState(null)
  const [settings, setSettings] = useState(false)
  const infos = [
    {
      id: 'stages',
      label: '트렌드 단계, 이렇게 읽어요',
      body: (
        <>
          <span className="glossary__lead">책이 뜨기 시작해서 자리 잡기까지를 네 단계로 나눠요.</span>
          <ol className="glossary">
            {STAGE_GUIDE.map((g) => (
              <li key={g.stage} className="glossary__item">
                <span className="glossary__head">
                  <StageBadge stage={g.stage} />
                  <strong>{g.title}</strong>
                </span>
                <span className="glossary__text">{g.body}</span>
              </li>
            ))}
          </ol>
          <span className="glossary__lead">{STAGE_ORDER_NOTE}</span>
        </>
      ),
    },
    {
      id: 'score',
      label: '모멘텀 점수와 신뢰도는 뭔가요?',
      body: (
        <>
          모멘텀은 책이 얼마나 빠르게 뜨고 있는지를 0~100점으로 나타낸 점수예요. 순위 상승({SCORE_PARTS[0][1]}점)과 새로 진입({SCORE_PARTS[1][1]}점)이 가장 크고, 올해 출간·전국 급상승·유튜브 언급·여러 지역·연령 인기를 더해요. 신뢰도는 같은 점수대 책이 2주 뒤 실제로 오른 비율로 정해요.{' '}
          <a href="/about">계산 방법 자세히 보기 →</a>
        </>
      ),
    },
    {
      id: 'source',
      label: '데이터는 어디서 오나요?',
      body: '도서관 정보나루(전국 공공도서관 대출 데이터), 국립중앙도서관 사서추천도서와 출간예정 도서 정보, 유튜브 언급량, 구글 검색 관심도를 매일 아침 모아서 보여줘요.',
    },
  ]
  return (
    <>
      <header className="pagehead pagehead--withmenu">
        <Eyebrow>MY PAGE</Eyebrow>
        <h1 className="h1 display">마이</h1>
        <button className="iconbtn menubtn" onClick={() => setSettings(true)} aria-label="설정">
          {Icon.gear()}
        </button>
      </header>
      {settings && !wide && <SettingsPanel alertState={alertState} push={push} onClose={() => setSettings(false)} />}
      <div className="split">
      <div className="stack my split__main">
        <section className="card profile">
          <span className="profile__avatar">{Icon.user(false)}</span>
          <div>
            <strong>로그인 없이 쓰는 중</strong>
            <p className="sub">콕한 책과 취향 설정은 이 기기에 저장돼요</p>
          </div>
        </section>

        <MyHits wish={wish} hits={hits} />

        <section className="card">
          <h2 className="h3">내 도서관</h2>
          {libs.length === 0 && <p className="sub">자주 가는 도서관을 찜하면 책 상세에서 바로 소장·대출 여부를 볼 수 있어요.</p>}
          {libs.map((l) => (
            <div key={l.libCode} className="line line--static">
              <a className="lib__info" href={`/library/${l.libCode}`}>
                <strong>{l.name}</strong>
                <span className="sub">{l.address} · 운영시간·인기 책 보기</span>
              </a>
              <button className="pill pill--btn" onClick={() => setLibs(libs.filter((x) => x.libCode !== l.libCode))}>
                삭제
              </button>
            </div>
          ))}
          {libs.length < MAX_LIBS && (
            <button className="btn btn--primary btn--full" onClick={onPickLibrary}>
              도서관 찜하기
            </button>
          )}
        </section>

        <section className="card">
          <a className="line" href="/hits">
            <span>책콕 적중 기록</span>
            <span className="line__chev">{Icon.chev()}</span>
          </a>
          <a className="line" href="/about">
            <span>계산 방법·자주 묻는 질문</span>
            <span className="line__chev">{Icon.chev()}</span>
          </a>
          {infos.map((it) => (
            <div key={it.id}>
              <button className="line" aria-expanded={openInfo === it.id} onClick={() => setOpenInfo(openInfo === it.id ? null : it.id)}>
                <span>{it.label}</span>
                <span className={`line__chev${openInfo === it.id ? ' is-open' : ''}`}>{Icon.chev()}</span>
              </button>
              {openInfo === it.id && <div className="line__body">{it.body}</div>}
            </div>
          ))}
        </section>
        <p className="foot">
          데이터 출처: 도서관 정보나루, 국립중앙도서관(사서추천·출간예정), 유튜브, 구글 트렌드
          {COUPANG_AFFILIATE && (
            <>
              <br />
              {AFFILIATE_NOTICE}
            </>
          )}
        </p>
      </div>
      {wide && (
        <aside className="side">
          <section className="card">
            <h2 className="h3">알림</h2>
            <AlertToggles alertState={alertState} push={push} />
            <a className="line" href="/alerts">
              <span className="line__label">받은 알림 보기</span>
              <span className="line__chev">{Icon.chev()}</span>
            </a>
          </section>
          <section className="card">
            <h2 className="h3">저장</h2>
            <p className="sub">콕한 책, 취향, 내 도서관은 로그인 없이 이 기기(브라우저)에만 저장돼요. 브라우저 기록을 지우면 함께 지워져요.</p>
          </section>
        </aside>
      )}
      </div>
    </>
  )
}

/* ================= 데이터 ================= */

function mapRow(r) {
  return {
    isbn13: r.isbn13,
    title: withVol(r.title, r.vol),
    vol: r.vol ?? null,
    author: r.author,
    publisher: r.publisher,
    classNameFull: r.class_name,
    additionSymbol: r.addition_symbol,
    categoryLabel: categoryLabel(r.class_name),
    cover_url: r.cover_url,
    detail_url: r.detail_url,
    rank_diff: r.rank_diff,
    loan_count: r.loan_count,
    rank: r.rank,
    score: r.score,
    snapshotDate: r.snapshot_date,
    trendType: r.trend_type,
  }
}

function useFeed(enabled = true) {
  const [state, setState] = useState(() => {
    const c = IS_BOT ? null : snapGet('feed')
    if (c) return { feed: c.v, loading: false, error: null, stale: null, cachedAt: c.at }
    return { feed: { composite: [], rising: [], popular: [], recommended: [], comeback: [] }, loading: true, error: null, stale: null }
  })
  useEffect(() => {
    let off = false
    // 6초가 지나도 새 자료가 안 오면(DB가 느릴 때) 저장해 둔 목록이 언제 것인지 알린다
    const slow = setTimeout(() => setState((s) => (s.cachedAt && !off ? { ...s, stale: snapLabel(s.cachedAt) } : s)), 6000)
    async function run() {
      // v_feed는 탭마다 '올바른 날짜'의 데이터만 준다. 한 번에 최대 1,000건이라 탭별로 나눠 받는다.
      const types = ['composite', 'rising', 'popular', 'recommended']
      // 먼저 서버 캐시에서 (api/snap.js가 같은 쿼리를 30분마다 한 번 돌린다)
      const snap = await snapLoad('feed')
      if (off) return
      // 역주행은 따로 받는다 (실패해도 다른 탭은 그대로 보여준다)
      const comebackReq = snap ? Promise.resolve({ data: snap.comeback }) : supabase.from('v_comeback').select('*').order('momentum', { ascending: false }).limit(300)
      const res = snap ? types.map((t) => ({ data: snap[t], error: null })) : await Promise.all(
        types.map((t) => {
          let q = supabase.from('v_feed').select('*').eq('trend_type', t)
          // 분야별 인기대출은 200위까지 모으지만 화면에는 분야마다 60위까지만 받는다 (한 번에 1,000건 제한)
          if (t === 'popular') q = q.lte('rank', 60).order('rank')
          else if (t === 'composite') q = q.order('score', { ascending: false })
          else q = q.order('snapshot_date', { ascending: false })
          return q.limit(1000)
        }),
      )
      if (off) return
      const bad = res.find((r) => r.error)
      // 저장해 둔 목록이 있으면 그대로 두고 '언제 기준'인지만 알린다
      if (bad) return setState((s) => (s.cachedAt ? { ...s, loading: false, stale: snapLabel(s.cachedAt) } : { ...s, loading: false, error: bad.error.message }))
      const feed = {}
      types.forEach((t, i) => {
        let rows = (res[i].data || []).map(mapRow)
        if (t === 'rising') {
          // 3일치라 같은 책이 겹칠 수 있음 -> 상승폭이 가장 큰 기록만
          const best = new Map()
          rows.forEach((b) => {
            const p = best.get(b.isbn13)
            if (!p || (b.rank_diff ?? 0) > (p.rank_diff ?? 0)) best.set(b.isbn13, b)
          })
          rows = [...best.values()].sort((a, b) => (b.rank_diff ?? 0) - (a.rank_diff ?? 0))
        } else if (t === 'composite') rows.sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
        else if (t === 'popular') rows.sort((a, b) => (b.loan_count ?? 0) - (a.loan_count ?? 0))
        else rows.sort((a, b) => (b.snapshotDate ?? '').localeCompare(a.snapshotDate ?? ''))
        feed[t] = rows
      })
      const cb = await comebackReq
      if (off) return
      feed.comeback = (cb.data || []).map((r) => ({ ...mapRow(r), score: r.momentum != null ? Number(r.momentum) : null, pubYear: r.pub_year, trendType: 'composite' }))
      setState({ feed, loading: false, error: null, stale: null, cachedAt: null })
      // 기기 저장은 화면에 먼저 보일 만큼만 (탭마다 앞쪽 300권, 역주행 100권)
      if (!IS_BOT) {
        const lite = {}
        for (const t of Object.keys(feed)) lite[t] = feed[t].slice(0, t === 'comeback' ? 100 : t === 'popular' ? 700 : 300)
        snapSet('feed', lite)
      }
    }
    if (!enabled) {
      clearTimeout(slow)
      setState((s) => (s.loading ? { ...s, loading: false } : s))
      return () => {}
    }
    run()
      .catch(() => setState((s) => (s.cachedAt ? { ...s, loading: false, stale: snapLabel(s.cachedAt) } : { ...s, loading: false, error: 'network' })))
      .finally(() => clearTimeout(slow))
    return () => {
      off = true
      clearTimeout(slow)
    }
  }, [enabled])
  return state
}

// 같은 책의 여러 탭 기록을 하나로 합친 색인 (상세·찜에서 사용)
function useIndex(feed) {
  return useMemo(() => {
    const m = new Map()
    for (const t of ['recommended', 'popular', 'rising', 'composite']) {
      for (const b of feed[t]) {
        const prev = m.get(b.isbn13) || {}
        m.set(b.isbn13, {
          ...prev,
          ...b,
          score: b.score ?? prev.score,
          rank_diff: b.rank_diff ?? prev.rank_diff,
          loan_count: b.loan_count ?? prev.loan_count,
          trendType: prev.trendType === 'recommended' ? 'recommended' : b.trendType,
        })
      }
    }
    return m
  }, [feed])
}

// 홈 키워드: 정보나루 '이달의 키워드'에는 어린이 책이 섞여 있어서,
// 어린이 책을 뺀 요즘 뜨는 책들의 키워드를 모은 v_home_keywords를 쓴다
// 최신 트렌드 단계·이유 (작은 표라 한 번에 받음)
function useBookStates(enabled = true) {
  const [map, setMap] = useState(() => {
    const c = IS_BOT ? null : snapGet('states')
    return c ? new Map(c.v.map((r) => [r.isbn13, r])) : new Map()
  })
  useEffect(() => {
    // 분야별 200위까지 모으면서 후보가 2천 권을 넘어, 1,000건씩 나눠 받는다
    if (!enabled) return
    let off = false
    ;(async () => {
      const snap = await snapLoad('states')
      if (off) return
      const all = snap || []
      for (let from = 0; !snap && from < 5000; from += 1000) {
        const { data, error } = await supabase
          .from('v_book_state_latest')
          .select('isbn13,snapshot_date,stage,reason,confidence,momentum,first_spotted,rank_now,cat,forecast')
          .order('isbn13')
          .range(from, from + 999)
        if (error || !data) break
        all.push(...data)
        if (data.length < 1000) break
      }
      if (!off && all.length) {
        setMap(new Map(all.map((r) => [r.isbn13, r])))
        if (!IS_BOT) snapSet('states', all)
      }
    })()
    return () => {
      off = true
    }
  }, [enabled])
  return map
}

function useHome() {
  const [d, setD] = useState(() => snapGet('home')?.v || { upcoming: [], hitStats: null })
  useEffect(() => {
    snapLoad('home').then((v) => {
      if (v) {
        setD(v)
        if (!IS_BOT) snapSet('home', v)
        return
      }
      return Promise.all([
      supabase.from('v_upcoming').select('*').order('publish_date', { ascending: true }).limit(20),
      supabase.from('v_hit_stats').select('*').maybeSingle(),
      supabase.from('hit_baseline').select('*').maybeSingle(),
    ]).then(([u, h, b]) => {
      if (u.error && h.error) return // 둘 다 실패면 저장해 둔 것을 그대로 둔다
      const v = { upcoming: u.data || [], hitStats: h.data ? { ...h.data, base: b.data || null } : null }
      setD(v)
      if (!IS_BOT) snapSet('home', v)
    })
    })
  }, [])
  return d
}

function useKeywords() {
  const [kw, setKw] = useState(() => snapGet('keywords')?.v || null)
  useEffect(() => {
    snapLoad('keywords')
      .then((words) => words ? { data: words } : supabase.from('v_home_keywords').select('word,books,rank').order('rank', { ascending: true }).limit(10))
      .then(({ data }) => {
        if (!data || data.length === 0) return
        const v = { monthLabel: `${today.getMonth() + 1}월`, words: data }
        setKw(v)
        if (!IS_BOT) snapSet('keywords', v)
      })
  }, [])
  return kw
}

function useDemo(prefs) {
  const [demo, setDemo] = useState({ list: [], loading: false })
  useEffect(() => {
    if (!prefs.on) return
    let off = false
    setDemo({ list: [], loading: true })
    supabase
      .from('v_demo_feed')
      .select('*')
      .eq('age_group', prefs.age)
      .eq('gender', prefs.gender)
      .order('rank', { ascending: true })
      .limit(100)
      .then(({ data }) => {
        if (!off) setDemo({ list: (data || []).map((r) => ({ ...mapRow(r), trendType: 'popular' })), loading: false })
      })
    return () => {
      off = true
    }
  }, [prefs.on, prefs.age, prefs.gender])
  return demo
}

/* ================= 앱 ================= */

export default function App() {
  const route = useRoute()
  useEffect(() => {
    if (route.name === 'book' || route.name === 'keyword' || route.name === 'rank' || route.name === 'about') return // 각 화면에서 정함
    const names = { trend: '트렌드 순위', wish: '콕한 책', my: '마이', alerts: '알림', hits: '적중 기록', search: '검색' }
    setPageMeta(names[route.name] ? `${names[route.name]} | 책콕` : DEFAULT_TITLE, window.location.pathname)
  }, [route.name, route.param])
  // 로봇이 책·키워드·도서관 페이지를 그릴 때는 트렌드 목록 전체(약 1MB)를 받지 않는다 (그 페이지는 자기 자료만 받는다)
  const full = !(IS_BOT && ['book', 'keyword', 'library', 'about'].includes(route.name))
  const { feed, loading, error, stale } = useFeed(full)
  const index = useIndex(feed)
  const keywords = useKeywords()
  const states = useBookStates(full)
  const home = useHome()
  const [prefs, setPrefs] = useStored('chaekkok.prefs', { on: false, age: '20', gender: 'all' })
  const [interests, setInterests] = useStored('chaekkok.interests', [])
  const [wish, setWish] = useStored('chaekkok.wish', [])
  const [navMini, setNavMini] = useStored('chaekkok.navMini', false)
  const [sheet, setSheet] = useState(false)
  const [libs, setLibs] = useStored('chaekkok.libs', [])
  const [libPicker, setLibPicker] = useState(false)
  const demo = useDemo(prefs)
  const statesDate = useMemo(() => {
    let d = null
    for (const r of states.values()) if (!d || r.snapshot_date > d) d = r.snapshot_date
    return d
  }, [states])
  const alertState = useAlerts({ states, statesDate, keywords, wish, interests, index, feedReady: !loading && !error })
  const push = usePush({ prefs: alertState.prefs, wish, interests })
  const hits = useWishHits(wish)
  // 콕한 책이 적중하면 알림함에 한 번 알려준다
  useEffect(() => {
    if (!alertState.prefs.wish || hits.size === 0) return
    const items = []
    for (const w of wish) {
      const h = hits.get(w.isbn13)
      if (!h?.hit) continue
      const t = shortTitle(w.title)
      items.push({
        id: `hit:${w.isbn13}`,
        type: 'hit',
        date: h.top10Date,
        text: `적중! 『${t}』${josa(t, '이', '가')} 콕하고 ${h.leadDays}일 만에 TOP10에 들었어요`,
        sub: `${fmtDate(h.savedOn)}에 콕 · 그때 ${h.atSave ? h.atSave + '위' : '순위 밖'}`,
        url: `/book/${w.isbn13}`,
      })
    }
    if (items.length) alertState.addAlerts(items)
  }, [hits]) // eslint-disable-line react-hooks/exhaustive-deps

  const toggleWish = (b) => {
    sendVote(b.isbn13, wish.some((w) => w.isbn13 === b.isbn13) ? 0 : 1, 'kok')
    setWish((list) =>
      list.some((w) => w.isbn13 === b.isbn13)
        ? list.filter((w) => w.isbn13 !== b.isbn13)
        : [
            {
              isbn13: b.isbn13,
              title: b.title,
              author: b.author,
              cover_url: b.cover_url,
              savedAt: `${today.getMonth() + 1}/${today.getDate()}`,
              savedOn: kstToday(),
            },
            ...list,
          ],
    )
  }

  const trendTab = TABS.some((t) => t.id === route.param) ? route.param : 'composite'
  const navTab = route.name === 'book' ? null : route.name
  return (
    <StateCtx.Provider value={states}>
    <div className={`app${navTab ? '' : ' app--detail'}${navMini ? ' nav-mini' : ''}`}>
      <SideNav current={navTab} unread={alertState.unread} mini={navMini} onToggle={() => setNavMini(!navMini)} />
      <main className={`page page--${route.name}`}>
        {route.name === 'home' && (
          <Home feed={feed} keywords={keywords} loading={loading} error={error} stale={stale} upcoming={home.upcoming} hitStats={home.hitStats} unread={alertState.unread} libs={libs} />
        )}
        {route.name === 'hits' && <Hits stats={home.hitStats} index={index} />}
        {route.name === 'taste' && <TastePage feed={feed} loading={loading} />}
        {route.name === 'draft' && <Drafts />}
        {route.name === 'trend' && (
          <Trend tab={trendTab} feed={feed} loading={loading} error={error} stale={stale} prefs={prefs} interests={interests} setInterests={setInterests} demo={demo} onOpenFilter={() => setSheet(true)} />
        )}
        {route.name === 'book' && route.param && <Detail isbn={route.param} index={index} wish={wish} toggleWish={toggleWish} libs={libs} setLibs={setLibs} onPickLibrary={() => setLibPicker(true)} hits={hits} />}
        {route.name === 'library' && route.param && <LibraryPage libCode={route.param} libs={libs} setLibs={setLibs} />}
        {route.name === 'wish' && <Wish wish={wish} index={index} toggleWish={toggleWish} hits={hits} alertState={alertState} push={push} base={home.hitStats?.base} />}
        {route.name === 'search' && <Search />}
        {route.name === 'keyword' && route.param && <KeywordPage word={route.param} index={index} />}
        {route.name === 'rank' && <RankPage key={(route.param || '') + window.location.search} slug={route.param} />}
        {route.name === 'about' && <AboutPage />}
        {route.name === 'alerts' && <Alerts alerts={alertState.alerts} markRead={alertState.markRead} clear={alertState.clear} />}
        {route.name === 'my' && <My prefs={prefs} interests={interests} setInterests={setInterests} onOpenFilter={() => setSheet(true)} libs={libs} setLibs={setLibs} onPickLibrary={() => setLibPicker(true)} alertState={alertState} push={push} wish={wish} hits={hits} />}
      </main>
      {navTab && <BottomNav current={navTab} />}
      {libPicker && <LibraryPicker libs={libs} setLibs={setLibs} onClose={() => setLibPicker(false)} />}
      {sheet && (
        <FilterSheet
          prefs={prefs}
          onClose={() => setSheet(false)}
          onApply={(next) => {
            setPrefs(next)
            setSheet(false)
            // 연령·성별 순위는 '꾸준한 인기' 탭에서 보여준다
            if (next.on && route.name !== 'my') go('/trend/popular')
          }}
        />
      )}
    </div>
    </StateCtx.Provider>
  )
}
