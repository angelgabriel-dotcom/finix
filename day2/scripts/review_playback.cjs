// Browser regression checks against a local build; API calls use deterministic fixtures.
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const assert = require('node:assert/strict')
const origin = process.env.FINIX_REVIEW_URL || 'http://127.0.0.1:4188'
const port = process.env.FINIX_REVIEW_PORT || '9252'
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const checks = []
function prepareFixtures(root) {
  if (!fs.existsSync(path.join(root, 'index.html'))) throw new Error('Build the frontend before running browser checks')
  const wav = path.join(root, 'test-tone.wav')
  if (!fs.existsSync(wav)) {
    const rate = 8000
    const length = rate * 60 * 2
    const bytes = Buffer.alloc(44 + length)
    bytes.write('RIFF', 0); bytes.writeUInt32LE(36 + length, 4); bytes.write('WAVEfmt ', 8)
    bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22)
    bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate * 2, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34)
    bytes.write('data', 36); bytes.writeUInt32LE(length, 40)
    for (let sample = 0; sample < rate * 60; sample += 1) bytes.writeInt16LE(Math.round(1200 * Math.sin(2 * Math.PI * 220 * sample / rate)), 44 + sample * 2)
    fs.writeFileSync(wav, bytes)
  }
  const hls = path.join(root, 'test-hls')
  if (!fs.existsSync(path.join(hls, 'index.m3u8'))) {
    fs.mkdirSync(hls, { recursive: true })
    execFileSync(process.env.FFMPEG_BINARY || 'ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-i', wav, '-map', '0:a:0', '-vn', '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'vod', '-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', 'init.mp4', '-hls_segment_filename', path.join(hls, 'segment_%05d.m4s'), path.join(hls, 'index.m3u8')], { timeout: 30000 })
  }
}
async function serveFixtures() {
  const root = path.resolve(process.env.FINIX_REVIEW_DIST || '/tmp/finix-playback-review-dist')
  prepareFixtures(root)
  const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.wav': 'audio/wav', '.m3u8': 'application/vnd.apple.mpegurl', '.mp4': 'video/mp4', '.m4s': 'video/iso.segment' }
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, origin).pathname
    const file = path.resolve(root, `.${pathname === '/' ? '/index.html' : pathname}`)
    if (!file.startsWith(root + path.sep) || !['GET', 'HEAD'].includes(request.method)) { response.writeHead(404); response.end(); return }
    fs.stat(file, (error, stats) => {
      if (error || !stats.isFile()) { response.writeHead(404); response.end(); return }
      let start = 0
      let end = stats.size - 1
      let status = 200
      const headers = { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'Accept-Ranges': 'bytes' }
      if (request.headers.range) {
        const range = request.headers.range.match(/^bytes=(\d*)-(\d*)$/)
        if (!range || !range[1] && !range[2]) { response.writeHead(416, { 'Content-Range': `bytes */${stats.size}` }); response.end(); return }
        start = range[1] ? Number(range[1]) : Math.max(0, stats.size - Number(range[2]))
        end = range[1] && range[2] ? Math.min(Number(range[2]), end) : end
        if (start > end || start >= stats.size) { response.writeHead(416, { 'Content-Range': `bytes */${stats.size}` }); response.end(); return }
        status = 206
        headers['Content-Range'] = `bytes ${start}-${end}/${stats.size}`
      }
      headers['Content-Length'] = end - start + 1
      response.writeHead(status, headers)
      if (request.method === 'HEAD') response.end()
      else fs.createReadStream(file, { start, end }).pipe(response)
    })
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(Number(new URL(origin).port || 80), '127.0.0.1', resolve) })
  return server
}
async function run() {
  let pages
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try { pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); break } catch { await sleep(100) }
  }
  if (!pages) throw new Error('Chrome debugging endpoint is unavailable')
  const page = pages.find(item => item.type === 'page')
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }) })
  const pending = new Map()
  let nextId = 0
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)) }, 10000)
    pending.set(id, { resolve, reject, timer })
    socket.send(JSON.stringify({ id, method, params }))
  })
  const fixtureTrack = (id, artist = 'Test Artist') => ({ id: String(id), title: `Test Song ${id}`, duration: 60, image: `${origin}/favicon.svg`, artist: { id: '99', name: artist, image: `${origin}/favicon.svg` } })
  const chart = [fixtureTrack(101), fixtureTrack(102), fixtureTrack(103, 'Second Artist')]
  const radio = [fixtureTrack(201, 'Related Artist'), fixtureTrack(202, 'Fresh Artist')]
  const apiRequests = []
  const errors = []
  socket.addEventListener('message', async event => {
    const message = JSON.parse(event.data)
    if (message.id) {
      const job = pending.get(message.id)
      if (!job) return
      pending.delete(message.id); clearTimeout(job.timer)
      if (message.error) job.reject(new Error(message.error.message)); else job.resolve(message.result)
      return
    }
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.text)
    if (message.method !== 'Fetch.requestPaused') return
    const { requestId, request } = message.params
    const url = new URL(request.url)
    apiRequests.push(url.pathname + url.search)
    let body
    if (url.pathname === '/discover-tracks') body = url.searchParams.get('category') === 'Pop' ? [fixtureTrack(401, 'Pop Artist')] : chart
    else if (url.pathname === '/artists') body = chart.map(track => track.artist)
    else if (url.pathname === '/artist-profile') body = { artist: chart[0].artist, trending: chart.slice(0, 2), recent: [], trending_source: 'deezer' }
    else if (url.pathname === '/artist-bio') body = { bio: 'A deterministic test artist biography.', bio_source: '' }
    else if (url.pathname === '/resolve-track') {
      const id = url.searchParams.get('track_id')
      body = ['101', '201'].includes(id) ? { type: 'hls', url: `${origin}/test-hls/index.m3u8?track=${id}`, duration: 60 } : { type: 'progressive', url: `${origin}/test-tone.wav?track=${id}`, duration: 60 }
    }
    else if (url.pathname === '/lyrics') body = { lyrics: 'First lyric\nSecond lyric', synced: '[00:00.00]First lyric\n[00:10.00]Second lyric', found: true }
    else if (url.pathname === '/radio') body = { tracks: radio, matching: { tempo: false, genre: true } }
    else if (url.pathname === '/recommendations') body = { tracks: [fixtureTrack(301, 'Familiar Artist'), fixtureTrack(302, 'New Artist')].map((track, index) => ({ ...track, recommendation_kind: index ? 'fresh' : 'familiar' })) }
    else if (url.pathname === '/music-search') body = { tracks: chart, artists: [chart[0].artist] }
    else if (url.pathname === '/artist-search-live') body = [chart[0].artist]
    else if (url.pathname === '/listening-events') body = { accepted: true }
    else { await call('Fetch.continueRequest', { requestId }); return }
    await call('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }], body: Buffer.from(JSON.stringify(body)).toString('base64') })
  })
  const evaluate = async expression => {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text + ': ' + (result.exceptionDetails.exception?.description || ''))
    return result.result.value
  }
  const waitFor = async (expression, label) => {
    for (let attempt = 0; attempt < 100; attempt += 1) { if (await evaluate(expression)) { checks.push(label); console.log(`PASS: ${label}`); return }; await sleep(100) }
    throw new Error(`Browser condition failed: ${label}\n${await evaluate('JSON.stringify({path:location.pathname, text:document.body.innerText, events:window.__audioEvents, audio:document.getElementById("finix-audio") && {paused:document.getElementById("finix-audio").paused,time:document.getElementById("finix-audio").currentTime,src:document.getElementById("finix-audio").src,error:document.getElementById("finix-audio").error && {code:document.getElementById("finix-audio").error.code,message:document.getElementById("finix-audio").error.message}}})')}\nRequests: ${JSON.stringify(apiRequests)}`)
  }
  const click = async selector => {
    const bounds = await evaluate(`(() => {const element=document.querySelector(${JSON.stringify(selector)}); if(!element) throw new Error('Missing element'); element.scrollIntoView({block:'center',behavior:'instant'}); const rect=element.getBoundingClientRect(); return {x:rect.x+rect.width/2,y:rect.y+rect.height/2}})()`)
    await call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...bounds })
    await call('Input.dispatchMouseEvent', { type: 'mousePressed', ...bounds, button: 'left', clickCount: 1 })
    await call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...bounds, button: 'left', clickCount: 1 })
  }
  try {
    await call('Page.enable')
    await call('Runtime.enable')
    const patterns = ['/discover-tracks', '/artists', '/artist-profile', '/artist-bio', '/resolve-track', '/lyrics', '/radio', '/recommendations', '/music-search', '/artist-search-live', '/listening-events'].map(path => ({ urlPattern: `${origin}${path}*`, requestStage: 'Request' }))
    await call('Fetch.enable', { patterns })
    await call('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
      const payload=btoa(JSON.stringify({sub:'browser@example.test',exp:Math.floor(Date.now()/1000)+86400}));
      localStorage.setItem('soundwave_auth',JSON.stringify({email:'browser@example.test',token:'test.'+payload+'.signature'}));
      window.__mediaHandlers={};
      if(navigator.mediaSession){const original=navigator.mediaSession.setActionHandler.bind(navigator.mediaSession);navigator.mediaSession.setActionHandler=(action,handler)=>{window.__mediaHandlers[action]=handler;return original(action,handler)}}
    })()` })
    await call('Page.navigate', { url: origin })
    await waitFor('document.querySelectorAll(".track-art").length===3', 'Discover renders fixture tracks')
    await click('.discover-categories button:last-child')
    await waitFor('document.querySelectorAll(".track-art").length===1 && document.body.innerText.includes("Test Song 401")', 'Genre selection displays the genre chart')
    await click('.discover-categories button:last-child')
    await waitFor('document.querySelectorAll(".track-art").length===1 && !document.body.innerText.includes("Finding something good")', 'Selecting the active genre again keeps its chart')
    await click('.discover-categories button:first-child')
    await waitFor('document.querySelectorAll(".track-art").length===3', 'All category restores the full chart')
    await click('.track-art')
    await waitFor('location.pathname==="/player" && document.getElementById("finix-audio").currentTime>0 && !document.getElementById("finix-audio").paused', 'Discover selection starts the selected audio')
    await evaluate('void (window.__originalAudio=document.getElementById("finix-audio"))')
    await click('.profile-brand')
    await waitFor('location.pathname==="/home" && document.querySelectorAll(".recommendation-tag").length===2', 'Home displays familiar and fresh recommendations')
    assert.equal(await evaluate('document.getElementById("finix-audio")===window.__originalAudio'), true)
    checks.push('Navigation keeps the same audio element')
    await evaluate('window.__mediaHandlers.pause()')
    await waitFor('document.getElementById("finix-audio").paused', 'Media Session pause works')
    await evaluate('window.__mediaHandlers.seekto({seekTime:20})')
    await waitFor('document.getElementById("finix-audio").currentTime>=19.9 && document.getElementById("finix-audio").paused', 'Seeking a paused song does not restart it')
    await evaluate('window.__mediaHandlers.play()')
    await waitFor('!document.getElementById("finix-audio").paused', 'Media Session play works')
    await evaluate('window.__mediaHandlers.nexttrack()')
    await waitFor('navigator.mediaSession.metadata.title==="Test Song 102" && !document.getElementById("finix-audio").paused', 'Media Session next updates metadata and audio')
    await waitFor('document.getElementById("finix-audio").duration===60', 'Playback has a valid duration')
    await evaluate(`(() => {window.__audioEvents=[]; for(const name of ['loadedmetadata','canplay','playing','pause','ended','seeking','seeked','waiting']) document.getElementById('finix-audio').addEventListener(name,()=>window.__audioEvents.push({event:name,time:document.getElementById('finix-audio').currentTime,src:document.getElementById('finix-audio').src}));})()`)
    await evaluate('window.__mediaHandlers.seekto({seekTime:59.8})')
    await waitFor('navigator.mediaSession.metadata.title==="Test Song 201" && !document.getElementById("finix-audio").paused', 'Queue completion continues into related radio')
    const before = await evaluate('document.getElementById("finix-audio").currentTime')
    const other = await call('Target.createTarget', { url: 'about:blank' })
    await call('Target.activateTarget', { targetId: other.targetId })
    await sleep(1200)
    const background = await evaluate('({paused:document.getElementById("finix-audio").paused,time:document.getElementById("finix-audio").currentTime,visibility:document.visibilityState})')
    assert.equal(background.paused, false)
    assert.ok(background.time > before + .3)
    checks.push('Audio continues advancing while another tab is active')
    await call('Target.closeTarget', { targetId: other.targetId })
    await call('Target.activateTarget', { targetId: page.id })
    await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
    await sleep(300)
    assert.equal(await evaluate('document.documentElement.scrollWidth<=window.innerWidth'), true)
    checks.push('390px mobile layout has no horizontal overflow')
    await click('.lyrics-toggle[aria-label="Open fullscreen lyrics"]')
    await waitFor('document.querySelector("#fullscreen-lyrics") && document.activeElement.classList.contains("fullscreen-lyrics-close")', 'Lyrics dialog moves keyboard focus inside')
    await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await waitFor('!document.querySelector("#fullscreen-lyrics") && document.activeElement.classList.contains("lyrics-toggle")', 'Closing lyrics restores focus')
    const screenshot = await call('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync('/tmp/finix-playback-mobile.png', Buffer.from(screenshot.data, 'base64'))
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ passed: checks.length, checks, background, apiRequests: apiRequests.length, screenshot: '/tmp/finix-playback-mobile.png' }, null, 2))
  } finally {
    await evaluate('document.getElementById("finix-audio")?.pause()').catch(() => {})
    await call('Fetch.disable').catch(() => {})
    socket.close()
  }
}
async function main() {
  const server = await serveFixtures()
  try { await run() } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
