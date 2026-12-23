import { useEffect, useRef } from 'react'

// 책냥이 (2026-12-23 새로 그림): 홈 선반 위에 엎드린 모습(lie)과 책 상세에서 표지를 올려다보는 뒷모습(sit).
// CSS 애니메이션 대신 매 프레임 그려서 꼬리 물결·숨·고개·귀가 서로 조금씩 늦게 따라오게 한다.
// 누르면(button) 2.8초 동안 깨어난다. 화면 밖이거나 '동작 줄이기'를 켜면 멈춘다.
const K = '#171717'

// 꼬리: 16마디를 뿌리부터 이어 가며, 물결이 끝으로 갈수록 늦게 크게 전해진다
function tailPath(lie, t, stir, still = false) {
  const T = lie ? { x: 164, y: 72.5, len: 82, a0: 0.05, a1: 0.15, curl: 1.75, amp: 0.26 } : { x: 92, y: 139, len: 74, a0: 0.08, a1: 0.25, curl: 1.7, amp: 0.3 }
  const n = 16
  const left = []
  const right = []
  let { x, y } = T
  const swell = 0.62 + 0.38 * Math.sin(t * 0.37)
  for (let i = 0; i <= n; i++) {
    const s = i / n
    const rest = T.a0 - T.a1 * s - T.curl * Math.max(0, (s - 0.45) / 0.55)
    const wave = still ? 0 : (T.amp * swell + 0.28 * stir) * Math.pow(s, 1.25) * Math.sin(t * 1.55 - s * 2.5) + 0.05 * s * Math.sin(t * 0.71 + 1)
    const a = rest + wave
    const r = 6.4 - 1.9 * s
    const c = Math.cos(a)
    const d = Math.sin(a)
    left.push([x - d * r, y + c * r])
    right.unshift([x + d * r, y - c * r])
    if (i === n) {
      const k = r * 1.3
      left.push([x - d * r * 0.72 + c * k * 0.72, y + c * r * 0.72 + d * k * 0.72], [x + c * k, y + d * k], [x + d * r * 0.72 + c * k * 0.72, y - c * r * 0.72 + d * k * 0.72])
    }
    x += (c * T.len) / n
    y += (d * T.len) / n
  }
  const pts = left.concat(right)
  const mid = (p, q) => `${((p[0] + q[0]) / 2).toFixed(2)} ${((p[1] + q[1]) / 2).toFixed(2)}`
  let o = `M${mid(pts[0], pts[1])}`
  for (let i = 1; i <= pts.length; i++) {
    const p = pts[i % pts.length]
    o += `Q${p[0].toFixed(2)} ${p[1].toFixed(2)} ${mid(p, pts[(i + 1) % pts.length])}`
  }
  return o + 'Z'
}
const REST = { lie: tailPath(true, 0, 0, true), sit: tailPath(false, 0, 0, true) }

function animate(svg, lie, wakeRef) {
  const q = (n) => svg.querySelector(`[data-p="${n}"]`)
  const [tail, body, head, ear1, ear2, open, shut] = ['tail', 'body', 'head', 'ear1', 'ear2', 'open', 'shut'].map(q)
  const base = lie ? 80 : 147
  let raf = 0
  let last = 0
  let nextEar = 0
  let earAt = -9
  let which = 0
  let eye = 0
  let stir = 0
  let tilt = 0
  const twitch = (t, on) => {
    const u = t - earAt
    return on && u > 0 && u < 0.9 ? 13 * Math.exp(-5.5 * u) * Math.sin(20 * u) : 0
  }
  const frame = (ms) => {
    const t = ms / 1000
    const dt = Math.min(0.05, last ? t - last : 0.016)
    last = t
    const since = t - wakeRef.current
    const woke = since >= 0 && since < 2.8
    eye += ((woke ? 1 : 0) - eye) * (1 - Math.exp(-dt * (woke ? 7 : 3)))
    stir += ((woke ? 1 : 0) - stir) * (1 - Math.exp(-dt * 1.8))
    if (!nextEar) nextEar = t + 2.4
    if (t > nextEar) {
      earAt = t
      which = Math.random() < 0.6 ? 0 : 1
      nextEar = t + 3.5 + Math.random() * 5
    }
    const b = Math.sin(t * 1.42)
    const b2 = Math.sin(t * 1.42 - 0.6)
    tail.setAttribute('d', tailPath(lie, t, stir))
    body.setAttribute('transform', `translate(0 ${base}) scale(${(1 + 0.004 * b).toFixed(4)} ${(1 + (lie ? 0.02 : 0.009) * b).toFixed(4)}) translate(0 ${-base})`)
    const aim = lie ? -3 * eye : 5 * Math.sin(t * 0.43) * (0.6 + 0.4 * Math.sin(t * 0.19)) - 7 * eye
    tilt += (aim - tilt) * (1 - Math.exp(-dt * 3))
    head.setAttribute('transform', `translate(0 ${(-0.7 * b2 - (lie ? 2.5 * eye : 0)).toFixed(2)}) rotate(${tilt.toFixed(2)} ${lie ? '60 76' : '64 54'})`)
    ear1.setAttribute('transform', `rotate(${twitch(t, which === 0).toFixed(2)} ${lie ? '28 40' : '48 24'})`)
    ear2.setAttribute('transform', `rotate(${(-twitch(t, which === 1)).toFixed(2)} ${lie ? '60 40' : '80 24'})`)
    if (open) {
      const lid = woke && since > 1.2 && since < 1.36 ? 0.1 : eye // 깨어 있는 동안 한 번 깜빡
      open.setAttribute('transform', `translate(0 57) scale(1 ${Math.max(0.02, lid).toFixed(3)}) translate(0 -57)`)
      open.setAttribute('opacity', eye > 0.12 ? 1 : 0)
      shut.setAttribute('opacity', eye > 0.12 ? 0 : 1)
    }
    raf = requestAnimationFrame(frame)
  }
  const start = () => {
    if (!raf) raf = requestAnimationFrame(frame)
  }
  const stop = () => {
    cancelAnimationFrame(raf)
    raf = 0
    last = 0
  }
  let io = null
  if (typeof IntersectionObserver !== 'undefined') {
    io = new IntersectionObserver((e) => (e[e.length - 1].isIntersecting ? start() : stop()))
    io.observe(svg)
  } else start()
  return () => {
    io?.disconnect()
    stop()
  }
}

// wakeKey가 바뀔 때마다 깨어난다 (책을 꺼내거나 콕 했을 때)
export function Cat({ pose = 'lie', className = '', wakeKey = 0 }) {
  const lie = pose === 'lie'
  const svg = useRef(null)
  const wakeAt = useRef(-99)
  const wake = () => (wakeAt.current = performance.now() / 1000)
  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    return animate(svg.current, lie, wakeAt)
  }, [lie])
  useEffect(() => {
    if (wakeKey) wake()
  }, [wakeKey])
  return (
    <button type="button" className={`cat cat--${pose} ${className}`} onClick={wake} aria-label="책냥이 깨우기">
      <svg ref={svg} viewBox={lie ? '4 0 236 80' : '8 0 158 147'} aria-hidden="true" focusable="false">
        <path data-p="tail" d={REST[pose]} fill={K} />
        {lie ? (
          <>
            <g data-p="body">
              <path d="M40 80 C40 62 56 46 84 39 C118 30.5 156 38 171 58 C178.5 68.5 177 80 167 80 Z" fill={K} />
              <path d="M124 78 C116 62 128 50 146 53" fill="none" stroke="#4a4a48" strokeWidth="1.6" strokeLinecap="round" />
            </g>
            <path d="M12 80 C8 80 7 73 13 71.5 L52 67 L74 80 Z" fill={K} />
            <g data-p="head">
              <g data-p="ear1">
                <path d="M17 50 C16 40 16.5 31 18.5 24 C19.3 21 22 20.3 24.5 22.3 C30 26.5 35 31 40 36 Z" fill={K} />
              </g>
              <g data-p="ear2">
                <path d="M48 36 C53 31 58 26.5 63.5 22.3 C66 20.3 68.7 21 69.5 24 C71.5 31 72 40 71 50 Z" fill={K} />
              </g>
              <path d="M13.5 58 C13.5 42 27 33 44 33 C61 33 74.5 42 74.5 58 C74.5 71.5 62 78.5 44 78.5 C26 78.5 13.5 71.5 13.5 58 Z" fill={K} />
              <g data-p="open" opacity="0">
                <ellipse cx="33.5" cy="57" rx="5" ry="5.6" fill="#e8c35a" />
                <ellipse cx="54.5" cy="57" rx="5" ry="5.6" fill="#e8c35a" />
                <ellipse cx="33.5" cy="57" rx="1.7" ry="4.6" fill={K} />
                <ellipse cx="54.5" cy="57" rx="1.7" ry="4.6" fill={K} />
              </g>
              <path data-p="shut" d="M28.5 57.5 q5 4.2 10 0 M49.5 57.5 q5 4.2 10 0" fill="none" stroke="#f3f3f0" strokeWidth="2" strokeLinecap="round" />
              <path d="M42.2 65 h3.6 l-1.8 2 z" fill="#d99a8b" />
            </g>
          </>
        ) : (
          <>
            <g data-p="body">
              <path d="M41 50 C33 66 18.5 88 17 118 C16 137 26 147 42 147 L87 147 C102 147 112 137 111 118 C109.5 88 94 66 86 50 Z" fill={K} />
              <path d="M30 138 C28 121 34 110 45 107 M98 138 C100 121 94 110 83 107" fill="none" stroke="#4a4a48" strokeWidth="1.6" strokeLinecap="round" />
            </g>
            <g data-p="head">
              <g data-p="ear1">
                <path d="M35 38 C33.5 28 34 19 36 12 C36.8 9 39.5 8.3 42 10.3 C47.5 14.5 53 19 58 24 Z" fill={K} />
              </g>
              <g data-p="ear2">
                <path d="M68 24 C73 19 78.5 14.5 84 10.3 C86.5 8.3 89.2 9 90 12 C92 19 92.5 28 91 38 Z" fill={K} />
              </g>
              <path d="M33 44 C33 29 46 20.5 63 20.5 C80 20.5 93 29 93 44 C93 58 81 66 63 66 C45 66 33 58 33 44 Z" fill={K} />
            </g>
          </>
        )}
      </svg>
    </button>
  )
}
