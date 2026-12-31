// EPUB PoC matrix harness (runs inside WKWebView, scheme epubpoc://).
// Not the production reader. It opens each test book through the
// base64-free custom-scheme route and reports machine-readable results
// to the native side via window.webkit.messageHandlers.poc (or console).
//
// foliate-js is bundled by CI into poc/foliate-bundle.js from
// readest/foliate-js pinned at 6170e9c19a7ae3d7bc76473d71e1df575eaf74a2
// (MIT). Readest app code (AGPL) is not used.
import 'epubpoc://app/poc/foliate-bundle.js'

const results = []
const statusEl = document.getElementById('status')
const report = (name, pass, detail) => {
    results.push({ name, pass: !!pass, detail: String(detail ?? '') })
    statusEl.textContent = `poc: ${name} ${pass ? 'PASS' : 'FAIL'}`
}
const sleep = ms => new Promise(r => setTimeout(r, ms))
// --- Fitness metrics (POC-FITNESS-2026-12-30.md) ---
// Hard limits for this PoC tier. A single hard failure makes the
// fitness score 0; soft performance margin can never compensate.
const LIMITS = {
    relocateMs: 3000,      // every init/goTo/next/slider relocate
    openMs: 3000,          // openBook call -> first relocate (test books)
    pageTurnP95Ms: 300,    // renderer.next() -> relocate
    pageTurnMaxMs: 1000,
    sliderMs: 2000,        // goToFraction -> relocate
    searchFirstMs: 2000,   // search start -> first result
    searchAllMs: 10000,    // search start -> 'done'
}
const logs = []
const log = (gateId, event, value, limit, pass, detail='') => logs.push({
    schemaVersion: 1, ts: new Date().toISOString(), gateId, event,
    value, limit, pass, detail: String(detail) })
const metrics = {
    opens: [], pageTurns: [], sliders: [], searches: [],
    relocate: { expected: 0, fired: 0, timeouts: 0, latenciesMs: [] },
}
const percentile = (xs, q) => {
    if (!xs.length) return null
    const sorted = [...xs].sort((a, b) => a - b)
    return sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)]
}
const waitRelocate = (view, timeout = LIMITS.relocateMs) => {
    metrics.relocate.expected++
    const t0 = performance.now()
    let timer
    const promise = new Promise((resolve, reject) => {
        timer = setTimeout(() => {
            metrics.relocate.timeouts++
            reject(new Error('relocate timeout'))
        }, timeout)
        view.addEventListener('relocate', e => {
            clearTimeout(timer)
            metrics.relocate.fired++
            metrics.relocate.latenciesMs.push(Math.round(performance.now() - t0))
            resolve(e.detail)
        }, { once: true })
    })
    // For books whose open() itself throws (broken.epub): no relocate
    // is expected, so cancelling must not count as a timeout.
    promise.cancel = () => { clearTimeout(timer); metrics.relocate.expected-- }
    return promise
}

async function openBook(name) {
    const openT0 = performance.now()
    const old = document.querySelector('foliate-view')
    old?.close?.()
    old?.remove()
    const view = document.createElement('foliate-view')
    document.body.append(view)
    const firstRelocate = waitRelocate(view)
    // If view.open() throws (broken.epub), firstRelocate would reject
    // unhandled 8s later; mark it handled here, awaiting it below
    // still observes the rejection on the success path.
    firstRelocate.catch(() => {})
    // Base64-free route under test: native WKURLSchemeHandler serves the
    // .epub file from the app container; foliate-js fetches this URL.
    try {
        await view.open(`epubpoc://book/${name}`)
    } catch (e) {
        firstRelocate.cancel()
        throw e
    }
    // Security layer 2: sanitize chapter XHTML before rendering.
    // Registered after open() (book exists) but before init(), so the
    // first section load already goes through the sanitizer.
    view.book?.transformTarget?.addEventListener('data', ({ detail }) => {
        detail.data = Promise.resolve(detail.data).then(data =>
            typeof data === 'string' && /xhtml|html|xml/.test(detail.type ?? '')
                ? window.PocSanitize.sanitizeChapter(data) : data)
    })
    // foliate-js view.open() only parses the book and creates the
    // renderer; it does NOT navigate anywhere, so no 'relocate' event
    // ever fires until init()/goTo()/next() is called (run #16:
    // relocate timeout on every book). init({ showTextStart: true })
    // goes to the bodymatter landmark, or the first linear section
    // when the book has no landmarks (our test books).
    await view.init({ showTextStart: true })
    await firstRelocate
    // Relocate regression gate: open()+init() MUST fire relocate.
    // run #16 failed every book because init() was never called;
    // this metric makes that failure machine-detectable forever.
    const openMs = Math.round(performance.now() - openT0)
    metrics.opens.push({ book: name, ms: openMs })
    report(`relocate-regression:${name}`,
        openMs <= LIMITS.openMs && metrics.relocate.timeouts === 0,
        `openMs=${openMs} limit=${LIMITS.openMs}`)
    return view
}

const visibleText = view => {
    // relocate detail.range covers the visible area in paginator mode.
    return view.lastLocation?.range?.toString() ?? ''
}

async function testVertical() {
    const view = await openBook('vertical.epub')
    report('vertical:open', true, view.book?.metadata?.title ?? '')
    report('vertical:dir-rtl', view.book?.dir === 'rtl', view.book?.dir)
    // Page forward collecting line markers; assert strictly increasing,
    // no marker repeated across a page boundary in a way that indicates
    // overlap, and no large gaps (missing columns).
    const seen = []
    for (let i = 0; i < 30; i++) {
        const text = visibleText(view)
        for (const m of text.matchAll(/L(\d{4})/g)) seen.push(Number(m[1]))
        const turnT0 = performance.now()
        const p = waitRelocate(view).catch(() => null)
        view.renderer.next()
        if (!await p) break
        metrics.pageTurns.push(Math.round(performance.now() - turnT0))
        await sleep(120)
    }
    const uniq = [...new Set(seen)]
    const sorted = [...uniq].sort((a, b) => a - b)
    const gaps = []
    for (let i = 1; i < sorted.length; i++)
        if (sorted[i] - sorted[i - 1] > 40) gaps.push(`${sorted[i - 1]}->${sorted[i]}`)
    report('vertical:markers-monotonic', JSON.stringify(uniq) === JSON.stringify(sorted),
        `markers=${uniq.length}`)
    report('vertical:no-large-gaps', gaps.length === 0, gaps.join(','))
    // Slider jump (goToFraction) must not crash and must relocate.
    const sliderT0 = performance.now()
    const p = waitRelocate(view)
    await view.goToFraction(0.5)
    const loc = await p
    const sliderMs = Math.round(performance.now() - sliderT0)
    metrics.sliders.push(sliderMs)
    report('vertical:slider-jump', !!loc && sliderMs <= LIMITS.sliderMs,
        `fraction=${loc?.fraction} ms=${sliderMs} limit=${LIMITS.sliderMs}`)
    // Position restore: capture CFI, jump away, return.
    const cfi = view.lastLocation?.cfi
    if (cfi) {
        // Wait for the 0.9 jump's own relocate; otherwise it can
        // resolve p2 below and the CFI comparison reads a stale spot.
        const pAway = waitRelocate(view)
        await view.goToFraction(0.9)
        await pAway
        const p2 = waitRelocate(view)
        await view.goTo(cfi)
        await p2
        report('vertical:cfi-restore', view.lastLocation?.cfi === cfi,
            `${cfi} -> ${view.lastLocation?.cfi}`)
    } else report('vertical:cfi-restore', false, 'no CFI in lastLocation')
    // Search measurement (phase2, EPUB-ACCEL-20261231-01).
    // foliate-js pinned 6170e9c view.search() book mode yields
    // {progress}, then {index, subitems:[{cfi,excerpt}]}, then 'done'.
    // The old probe waited for r.cfi/r.excerpt at top level, which
    // book mode never yields -- that is why search stayed unmeasured.
    try {
        if (typeof view.search === 'function') {
            for (const query of ['L0100', 'L0899', '存在しない文字列XYZ']) {
                const t0 = performance.now()
                let firstMs = null, count = 0, doneMs = null
                for await (const r of view.search({ query })) {
                    if (r === 'done') { doneMs = Math.round(performance.now() - t0); break }
                    const items = r?.subitems ?? (r?.cfi ? [r] : [])
                    if (items.length && firstMs === null)
                        firstMs = Math.round(performance.now() - t0)
                    count += items.length
                    if (performance.now() - t0 > LIMITS.searchAllMs + 5000) break
                }
                metrics.searches.push({ query, firstMs, doneMs, count })
                log('T-search', `search:${query}`, firstMs, LIMITS.searchFirstMs,
                    firstMs !== null && firstMs <= LIMITS.searchFirstMs,
                    `doneMs=${doneMs} count=${count}`)
            }
            const hit = metrics.searches.filter(x => x.count > 0)
            report('search:first-result',
                hit.length > 0 && hit.every(x => x.firstMs <= LIMITS.searchFirstMs),
                hit.map(x => `${x.query}:${x.firstMs}ms`).join(' '))
            report('search:all-complete',
                metrics.searches.every(x => x.doneMs !== null && x.doneMs <= LIMITS.searchAllMs),
                metrics.searches.map(x => `${x.query}:${x.doneMs}ms/${x.count}`).join(' '))
            report('search:hit-count', hit.length >= 2,
                metrics.searches.map(x => `${x.query}=${x.count}`).join(' '))
        } else {
            report('search:first-result', false, 'view.search absent')
            log('T-search', 'search:api', null, LIMITS.searchFirstMs, false, 'absent')
        }
    } catch (e) {
        report('search:first-result', false, String(e?.message ?? e))
        log('T-search', 'search:error', null, LIMITS.searchFirstMs, false, e?.message ?? e)
    }
    // Performance hard gates from the measured page turns.
    const turnP95 = percentile(metrics.pageTurns, 0.95)
    const turnMax = metrics.pageTurns.length ? Math.max(...metrics.pageTurns) : null
    report('perf:page-turn-p95', turnP95 !== null && turnP95 <= LIMITS.pageTurnP95Ms,
        `p95=${turnP95}ms limit=${LIMITS.pageTurnP95Ms} n=${metrics.pageTurns.length}`)
    report('perf:page-turn-max', turnMax !== null && turnMax <= LIMITS.pageTurnMaxMs,
        `max=${turnMax}ms limit=${LIMITS.pageTurnMaxMs}`)
    // Font maximum: enlarge and confirm still relocates with text.
    view.renderer.setStyles?.('html { font-size: 200% !important; }')
    await sleep(600)
    report('vertical:font-max', visibleText(view).length > 0,
        `chars=${visibleText(view).length}`)
}

async function testHorizontal() {
    const view = await openBook('horizontal.epub')
    report('horizontal:open', true, view.book?.dir)
    const p = waitRelocate(view)
    view.renderer.next()
    report('horizontal:next', !!(await p), '')
}

async function testFixed() {
    const view = await openBook('fixed-rtl.epub')
    report('fixed:open', true, view.book?.dir)
    report('fixed:dir-rtl', view.book?.dir === 'rtl', view.book?.dir)
    await sleep(800)
    // Fixed-layout renderer should contain page image(s) in shadow DOM/iframe.
    const html = view.renderer?.shadowRoot?.innerHTML ?? ''
    report('fixed:page-rendered', html.length > 0, `shadow=${html.length}`)
    const p = waitRelocate(view).catch(() => null)
    view.renderer.next()
    report('fixed:next', !!(await p), '')
}

async function testMalicious() {
    window.__pocPwned = false
    const view = await openBook('malicious.epub')
    await sleep(1000)
    report('malicious:no-script-exec', window.__pocPwned !== true,
        `pwned=${window.__pocPwned}`)
    report('malicious:book-opened', !!view.book, '')
}

async function testBroken() {
    let failed = false
    try { await openBook('broken.epub') } catch { failed = true }
    report('broken:rejected-with-error', failed, '')
    // Recovery: a good book must still open afterwards (no white-screen lock).
    const view = await openBook('horizontal.epub')
    report('broken:recovery-open', !!view.book, '')
}

async function main() {
    const t0 = performance.now()
    for (const [name, fn] of [
        ['vertical', testVertical], ['horizontal', testHorizontal],
        ['fixed', testFixed], ['malicious', testMalicious], ['broken', testBroken],
    ]) {
        try { await fn() }
        catch (e) { report(`${name}:exception`, false, e?.message ?? e) }
    }
    // PoC-tier fitness: 0 if any hard gate failed (including any
    // relocate timeout); otherwise 60 + up to 40 soft-margin points.
    // This is NOT the final TestFlight fitness, which additionally
    // requires the 500-turn / 100-slider / 30-restore / memory
    // evidence defined in POC-FITNESS-2026-12-30.md. Missing final
    // evidence counts as failure there, never as a pass.
    const hardPass = results.every(r => r.pass) && metrics.relocate.timeouts === 0
    const margin = (value, target, limit) => value === null ? 0
        : Math.max(0, Math.min(1, (limit - value) / (limit - target)))
    const soft = hardPass ? Math.round(40 * (
        0.35 * margin(percentile(metrics.opens.map(o => o.ms), 0.95), 1000, LIMITS.openMs) +
        0.40 * margin(percentile(metrics.pageTurns, 0.95), 150, LIMITS.pageTurnP95Ms) +
        0.25 * margin(percentile(metrics.sliders, 0.95), 500, LIMITS.sliderMs))) : 0
    const summary = {
        pass: hardPass,
        fitness: { tier: 'poc', score: hardPass ? 60 + soft : 0, hardPass, limits: LIMITS },
        metrics,
        logs,
        gates: {
            'V1-screenshot': { measured: false, reason: 'workflow screenshot step required' },
            'V2-real-corpus': { measured: false, reason: 'real books not in simulator' },
            'M1-leadtime': { measured: false, reason: 'recorded from CI timestamps' },
            'M2-queued': { measured: false, reason: 'recorded from CI timestamps' },
        },
        elapsedMs: Math.round(performance.now() - t0),
        results,
    }
    statusEl.textContent = `poc: done pass=${summary.pass}`
    const payload = JSON.stringify(summary)
    if (window.webkit?.messageHandlers?.poc)
        window.webkit.messageHandlers.poc.postMessage(payload)
    console.log('POC_RESULT ' + payload)
}
main()
