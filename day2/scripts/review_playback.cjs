// Browser regression checks against a local build; API calls use deterministic fixtures.
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const assert = require('node:assert/strict')
const origin = process.env.FINIX_REVIEW_URL || 'http://127.0.0.1:4188'
const port = process.env.FINIX_REVIEW_PORT || process.argv.find(arg=>arg.startsWith('--port='))?.split('=')[1] || '9252'
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const checks = []
const searchAuditMode = process.argv.includes('--search-audit')
const autoplayAuditMode = process.argv.includes('--autoplay-audit')
const nativeStallMode = process.argv.includes('--native-stall')
const feedbackMode = process.argv.includes('--feedback')
const discoveryMode = process.argv.includes('--discovery')
const youtubeMode = process.argv.includes('--youtube') || searchAuditMode || autoplayAuditMode || feedbackMode || discoveryMode
const recoveryMode = process.argv.includes('--recover')
const metadataMode = process.argv.includes('--metadata')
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
    if (pathname === '/never-audio.wav') return // Deliberately leave the media request pending.
    const spaPath = /^\/(charts|browse|albums)(\/|$)/.test(pathname)
    const file = path.resolve(root, `.${pathname === '/' || spaPath ? '/index.html' : pathname}`)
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
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)) }, 30000)
    pending.set(id, { resolve, reject, timer })
    socket.send(JSON.stringify({ id, method, params }))
  })
  const fixtureTrack = (id, artist = 'Test Artist') => ({ id: String(id), title: `Test Song ${id}`, duration: 60, image: `${origin}/favicon.svg`, artist: { id: '99', name: artist, image: `${origin}/favicon.svg` } })
  const chart = [fixtureTrack(101), fixtureTrack(102), fixtureTrack(103, 'Second Artist')]
  const radio = [fixtureTrack(201, 'Related Artist'), fixtureTrack(202, 'Fresh Artist')]
  const searched = { ...fixtureTrack(501, 'Faouzia'), title: 'UNETHICAL' }
  const chartDetails = (kind, country, genre) => ({ entries: Array.from({length:8}, (_, index) => kind === 'songs' ? {...fixtureTrack(101+index),rank:index+1} : {...fixtureTrack('apple_album_'+(101+index)),title:'Test Album '+(101+index),rank:index+1}), source: 'Fixture '+country+' '+genre+' '+kind, updated_at:'2026-11-19T10:00:00Z', stale:false })
  const collections = [
    {kind:'genre',slug:'afrosounds',title:'Afrosounds',subtitle:'Rhythm without borders',color:'#899c19'},
    {kind:'genre',slug:'pop',title:'Pop',subtitle:'Catch the hooks',color:'#247548'},
    {kind:'mood',slug:'focus',title:'Focus',subtitle:'Find your flow',color:'#596951'},
    {kind:'event',slug:'party',title:'Party',subtitle:'Bring everyone together',color:'#763ca6'}
  ]
  let failDiscovery = false
  const secondSearch = { ...fixtureTrack(502, 'Faouzia'), title: 'Second search' }
  const failedSearchIds = new Set(searchAuditMode ? ['501', '502'] : [])
  let failArtistProfile = false
  let stallNative = nativeStallMode
  const preferences = new Map()
  let preferenceRevision = 0
  const apiRequests = []
  const errors = []
  const injectedScripts = []
  const inject = async params => {
    const result = await call('Page.addScriptToEvaluateOnNewDocument', params)
    injectedScripts.push(result.identifier)
  }
  socket.addEventListener('message', async event => {
    const message = JSON.parse(event.data)
    if (message.id) {
      const job = pending.get(message.id)
      if (!job) return
      pending.delete(message.id); clearTimeout(job.timer)
      if (message.error) job.reject(new Error(message.error.message)); else job.resolve(message.result)
      return
    }
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text)
    if (message.method === 'Runtime.executionContextsCleared') errors.length = 0
    if (message.method !== 'Fetch.requestPaused') return
    const { requestId, request } = message.params
    const url = new URL(request.url)
    apiRequests.push(url.pathname + url.search)
    let body
    let responseCode = 200
    if (url.pathname === '/discovery/charts') {
      const country=url.searchParams.get('country'), genre=url.searchParams.get('genre')
      if (failDiscovery && !url.searchParams.has('refresh')) {responseCode=503;body={detail:'Temporary charts failure'}}
      else body={country,country_name:country==='NG'?'Nigeria':'United Kingdom',genre,songs:chartDetails('songs',country,genre),albums:chartDetails('albums',country,genre)}
    }
    else if (url.pathname === '/discovery/browse') body={country:url.searchParams.get('country'),collections,artists:[{kind:'artist',slug:'Test Artist',title:'Test Artist',artist:chart[0].artist}],images:[]}
    else if (url.pathname.startsWith('/discovery/albums/')) body={collection:{id:'apple_album_101',title:'Test Album 101',artist:{name:'Various Artists'},image:`${origin}/favicon.svg`},tracks:chart,source:'Fixture album'}
    else if (url.pathname.startsWith('/discovery/collections/')) body={collection:collections.find(item=>url.pathname.endsWith('/'+item.slug)),tracks:chart,source:'Fixture collection'}
    else if (url.pathname === '/discover-tracks') body = url.searchParams.get('category') === 'Pop' ? [fixtureTrack(401, 'Pop Artist')] : chart
    else if (url.pathname === '/artists') body = chart.map(track => track.artist)
    else if (url.pathname === '/artist-profile') {
      if (failArtistProfile) { responseCode = 503; body = { detail: 'Temporary profile failure' } }
      else body = searchAuditMode && url.searchParams.get('name') === 'Faouzia' ? { artist: searched.artist, trending: [searched, secondSearch], recent: [], trending_source: 'deezer' } : { artist: chart[0].artist, trending: chart.slice(0, 2), recent: [], trending_source: 'deezer' }
    }
    else if (url.pathname === '/artist-bio') body = { bio: 'A deterministic test artist biography.', bio_source: '' }
    else if (url.pathname === '/resolve-track') {
      const id = url.searchParams.get('track_id')
      if (failedSearchIds.has(id) || autoplayAuditMode && ['241', '242', '243'].includes(id)) { responseCode = 404; body = { detail: 'Unavailable fixture track' } }
      else if (stallNative && id === '101') body = { type: 'progressive', url: `${origin}/never-audio.wav`, duration: 60 }
      else if (url.searchParams.get('preview_only') === 'true') body = { type: 'preview', url: `${origin}/test-tone.wav?track=${id}`, duration: 60 }
      else if (youtubeMode) body = { type: 'youtube', url: `https://www.youtube.com/embed/testVid0${id}`, video_id: `testVid0${id}`, duration: 60 }
      else body = ['101', '201'].includes(id) ? { type: 'hls', url: `${origin}/test-hls/index.m3u8?track=${id}`, duration: 60 } : { type: 'progressive', url: `${origin}/test-tone.wav?track=${id}`, duration: 60 }
    }
    else if (url.pathname === '/lyrics') body = { lyrics: 'First lyric\nSecond lyric', synced: '[00:00.00]First lyric\n[00:10.00]Second lyric', found: true }
    else if (url.pathname === '/radio') {
      const excluded = JSON.parse(request.postData || '{}').exclude || []
      body = { tracks: autoplayAuditMode ? (excluded.includes('244') ? [] : [241, 242, 243, 244].map(id => fixtureTrack(id))) : radio, matching: { tempo: false, genre: true } }
    }
    else if (url.pathname === '/recommendations') body = { tracks: [fixtureTrack(301, 'Familiar Artist'), fixtureTrack(302, 'New Artist')].map((track, index) => ({ ...track, recommendation_kind: index ? 'fresh' : 'familiar' })) }
    else if (url.pathname === '/music-search') {
      if (discoveryMode && url.searchParams.get('query')==='offline') {responseCode=503;body={detail:'Offline fixture'}}
      else body = searchAuditMode ? { tracks: [url.searchParams.get('query')?.toLowerCase().includes('second') ? secondSearch : searched], artists: [searched.artist] } : { tracks: chart, artists: [chart[0].artist] }
    }
    else if (url.pathname === '/artist-search-live') body = [searchAuditMode ? searched.artist : chart[0].artist]
    else if (url.pathname === '/__audit/recover') {
      failedSearchIds.delete(url.searchParams.get('id'))
      failArtistProfile = url.searchParams.get('profile') === 'fail'
      stallNative = false
      failDiscovery = url.searchParams.get('discovery') === 'fail'
      body = { ready: true }
    }
    else if (url.pathname === '/listening-events') body = { accepted: true }
    else if (url.pathname === '/recommendation-feedback') {
      if (request.method === 'POST') {
        const input = JSON.parse(request.postData)
        const target = input.scope === 'artist' ? 'test artist' : input.track_id
        const key = input.scope + ':' + target
        const previous = preferences.get(key)
        if (input.expected_revision && previous?.revision !== input.expected_revision) { responseCode = 409; body = { detail: 'The latest choice was kept' } }
        else {
          const preference = { ...input, target, features: { genres: ['pop'], bpm: 120 }, previous_value: previous?.value || 0, revision: 'feedback-revision-' + ++preferenceRevision }
          preferences.set(key, preference); body = { preference }
        }
      } else body = { preferences: [...preferences.values()], available_scopes: ['track', 'artist', 'style'], targets: { track: url.searchParams.get('track_id'), artist: 'test artist', style: url.searchParams.get('track_id') } }
    }
    else { await call('Fetch.continueRequest', { requestId }).catch(() => {}); return }
    await call('Fetch.fulfillRequest', { requestId, responseCode, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }], body: Buffer.from(JSON.stringify(body)).toString('base64') }).catch(error => {
      if (!error.message.includes('Invalid InterceptionId')) errors.push(`Fixture request failed: ${error.message}`)
    })
  })
  const evaluate = async expression => {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text + ': ' + (result.exceptionDetails.exception?.description || ''))
    return result.result.value
  }
  const waitFor = async (expression, label, timeoutSeconds = 10) => {
    for (let attempt = 0; attempt < timeoutSeconds * 10; attempt += 1) { if (await evaluate(expression)) { checks.push(label); console.log(`PASS: ${label}`); return }; await sleep(100) }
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
    await call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
    const patterns = ['/discovery/', '/discover-tracks', '/artists', '/artist-profile', '/artist-bio', '/resolve-track', '/lyrics', '/radio', '/recommendations', '/music-search', '/artist-search-live', '/listening-events', '/recommendation-feedback', '/__audit/recover'].map(path => ({ urlPattern: `${origin}${path}*`, requestStage: 'Request' }))
    await call('Fetch.enable', { patterns })
    await inject({ source: `(() => {
      if(window.top!==window)return;
      const payload=btoa(JSON.stringify({sub:'browser@example.test',exp:Math.floor(Date.now()/1000)+86400}));
      localStorage.setItem('soundwave_auth',JSON.stringify({email:'browser@example.test',token:'test.'+payload+'.signature'}));
      localStorage.removeItem('finix-playback:browser@example.test');
      ${discoveryMode ? "localStorage.removeItem('finix-country:browser@example.test');" : ''}
      window.__mediaHandlers={};
      if(navigator.mediaSession){const original=navigator.mediaSession.setActionHandler.bind(navigator.mediaSession);navigator.mediaSession.setActionHandler=(action,handler)=>{window.__mediaHandlers[action]=handler;return original(action,handler)}}
    })()` })
    if (youtubeMode) await inject({ source: `(() => {
      window.__ytPlayers=[];
      const states={ENDED:0,PLAYING:1,PAUSED:2,BUFFERING:3};
      class Player {
        constructor(host,options){
          this.options=options; this.videoId=options.videoId; this.time=0; this.state=states.PAUSED;
          this.frame=document.createElement('iframe'); this.frame.title='YouTube fixture'; this.frame.src='about:blank';
          host.replaceWith(this.frame); window.__ytPlayers.push(this);
          if(window.__neverReadyNext)window.__neverReadyNext=false;
          else setTimeout(()=>options.events.onReady({target:this}),0);
        }
        getCurrentTime(){return this.time} getDuration(){return 60}
        playVideo(){
          if(window.__blockNextPlay){window.__blockNextPlay=false;this.options.events.onAutoplayBlocked?.({target:this});return}
          if(window.__silentNextPlay){window.__silentNextPlay=false;return}
          this.state=states.PLAYING; this.options.events.onStateChange({data:this.state})
        }
        pauseVideo(){this.state=states.PAUSED; this.options.events.onStateChange({data:this.state})}
        seekTo(time){this.time=time}
        finish(){this.time=60;this.state=states.ENDED;this.options.events.onStateChange({data:this.state})}
        fail(){this.options.events.onError({data:150})}
        stall(){this.state=states.BUFFERING;this.options.events.onStateChange({data:this.state})}
        destroy(){this.frame.remove();this.destroyed=true}
      }
      window.YT={Player,PlayerState:states};
    })()` })
    if (recoveryMode) await inject({ source: `(() => {
      const match=window.matchMedia.bind(window); window.__forceRenderFailure=true;
      window.matchMedia=query=>{if(window.__forceRenderFailure && query==='(max-width: 760px)')throw new Error('Injected player render interruption');return match(query)};
    })()` })
    if (metadataMode) await inject({ source: `window.MediaMetadata=class{constructor(){throw new TypeError('Unsupported metadata fixture')}};` })
    if (discoveryMode) {
      await call('Emulation.setTimezoneOverride', {timezoneId:'Africa/Lagos'})
      await call('Emulation.setLocaleOverride', {locale:'en-US'})
    }
    await call('Page.navigate', { url: discoveryMode ? origin+'/charts' : origin })
    if (discoveryMode) {
      const setInput=async (selector,value)=>evaluate(`(() => {const input=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)});input.dispatchEvent(new Event('input',{bubbles:true}));})()`)
      const screenshot=async name=>{const shot=await call('Page.captureScreenshot',{format:'png'});fs.writeFileSync('/tmp/finix-'+name+'.png',Buffer.from(shot.data,'base64'))}
      await waitFor('document.querySelector(".chart-hero h1")?.textContent==="Nigeria" && document.querySelectorAll(".music-card.songs").length===8 && document.querySelectorAll(".music-card.albums").length===8','Charts defaults to the local country and renders ranked songs and albums')
      await screenshot('charts-1280')
      await click('.country-picker')
      await waitFor('document.querySelectorAll(".country-list [role=option]").length===251 && document.activeElement.classList.contains("country-search")','Country chooser offers all countries and focuses search')
      await setInput('.country-search','United Kingdom')
      await waitFor('document.querySelectorAll(".country-list [role=option]").length===1','Country search filters the full list')
      await click('.country-list button')
      await waitFor('document.querySelector(".chart-hero h1")?.textContent==="United Kingdom" && location.search.includes("country=GB") && localStorage.getItem("finix-country:browser@example.test")==="GB"','Manual country selection loads and persists its chart')
      await click('.chart-genres button:nth-child(4)')
      await waitFor('location.search.includes("genre=Pop") && document.querySelector(".chart-source")?.textContent.includes("GB Pop")','Country and genre select matching charts')
      await click('.chart-section .discovery-text-button')
      await waitFor('location.search.includes("view=songs") && document.querySelectorAll(".music-card-grid .music-card").length===8 && !document.querySelector("#chart-albums-title")','Top Songs View All opens the ranked grid')
      await click('.discovery-text-button')
      await waitFor('Boolean(document.querySelector("#chart-albums-title")) && !location.search.includes("view=")','Returning from View All restores both chart sections')
      await click('.chart-section:last-of-type .discovery-text-button')
      await waitFor('location.search.includes("view=albums") && document.querySelectorAll(".music-card-grid .albums").length===8','Top Albums View All opens the ranked grid')
      await click('.music-card-cover')
      await waitFor('location.pathname==="/albums/apple_album_101" && document.querySelectorAll(".collection-track").length===3','An album opens its playable track list')
      await click('.collection-play')
      await waitFor('navigator.mediaSession.metadata?.title==="Test Song 101" && window.__ytPlayers.at(-1)?.state===1','Play album starts the first song')
      await evaluate('window.__ytPlayers.at(-1).finish()')
      await waitFor('navigator.mediaSession.metadata?.title==="Test Song 102" && document.querySelectorAll(".collection-track").length===3','Album completion advances without blanking the page')
      await evaluate('window.__ytPlayers.at(-1).finish()')
      await waitFor('navigator.mediaSession.metadata?.title==="Test Song 103" && navigator.mediaSession.metadata?.artist==="Second Artist"','Compilation playback resolves the next song with its own artist')
      const samePlayer=await evaluate('window.__ytPlayers.length')
      await click('.side-link[href="/browse"]')
      await waitFor('location.pathname==="/browse" && document.querySelectorAll(".browse-tile").length===5','Browse opens with genre, mood, event and artist tiles')
      assert.equal(await evaluate('window.__ytPlayers.length'),samePlayer)
      checks.push('Discovery navigation preserves the current player')
      await screenshot('browse-1280')
      await click('.browse-toolbar nav button:nth-child(3)')
      await waitFor('document.querySelectorAll(".browse-tile").length===1 && document.querySelector(".browse-tile strong")?.textContent==="Focus"','Browse mood filter displays matching collections')
      await click('.browse-tile')
      await waitFor('location.pathname==="/browse/mood/focus" && document.querySelector(".collection-hero h1")?.textContent==="Focus"','A mood opens its playable collection')
      await click('.collection-play')
      await waitFor('navigator.mediaSession.metadata?.title==="Test Song 101" && window.__ytPlayers.at(-1)?.state===1','Play collection starts its queue')
      for (const width of [390,320]) {
        await call('Emulation.setDeviceMetricsOverride',{width,height:844,deviceScaleFactor:1,mobile:true})
        await sleep(200)
        assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth'),true)
        assert.equal(await evaluate('document.querySelector(".discovery-search-wrap").getBoundingClientRect().top>=document.querySelector(".discovery-header-actions").getBoundingClientRect().bottom'),true)
        assert.equal(await evaluate('document.querySelector(".bottom-player").getBoundingClientRect().height<=116'),true)
        assert.equal(await evaluate('document.querySelector(".collection-play").getBoundingClientRect().height>=44'),true)
        await screenshot('collection-'+width)
        await click('.collection-back')
        await waitFor('Boolean(document.querySelector(".browse-grid"))','Browse returns from collection at '+width+'px')
        assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth'),true)
        await screenshot('browse-'+width)
        await click('.browse-tile.mood')
        await waitFor('Boolean(document.querySelector(".collection-play"))','Collection remains accessible at '+width+'px')
      }
      await call('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false})
      await click('.side-link[href="/browse"]')
      await waitFor('Boolean(document.querySelector(".browse-grid"))','Browse navigation remains usable after mobile resizing')
      await click('.browse-toolbar nav button:last-child')
      await click('.browse-tile.artist')
      await waitFor('location.pathname==="/player" && Boolean(document.querySelector(".artist-profile-page"))','Browse artist opens the artist profile')
      // Remove the initial-country setup so reload verifies persistence.
      for (const identifier of injectedScripts) await call('Page.removeScriptToEvaluateOnNewDocument',{identifier})
      injectedScripts.length=0
      for (const route of ['/charts','/browse','/albums/apple_album_101','/browse/mood/focus']) {
        await call('Page.navigate',{url:origin+route})
        await waitFor('Boolean(document.querySelector(".discovery-layout")) && !document.querySelector(".chart-skeletons,.browse-skeletons,.collection-loading")','Direct reload works for '+route)
      }
      await call('Page.navigate',{url:origin+'/charts'})
      await waitFor('document.querySelector(".chart-hero h1")?.textContent==="United Kingdom"','Country choice survives direct reload')
      for (const width of [390,320]) {
        await call('Emulation.setDeviceMetricsOverride',{width,height:844,deviceScaleFactor:1,mobile:true})
        await sleep(100)
        assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth'),true)
        assert.equal(await evaluate('document.querySelector(".discovery-search-wrap").getBoundingClientRect().top>=document.querySelector(".discovery-header-actions").getBoundingClientRect().bottom'),true)
        await screenshot('charts-'+width)
        checks.push('Charts has a clear header and no overflow at '+width+'px')
      }
      await call('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false})
      await evaluate(`fetch('${origin}/__audit/recover?discovery=fail')`)
      await click('.chart-genres button:last-child')
      await waitFor('Boolean(document.querySelector(".discovery-empty[role=alert]"))','A chart failure has an error state')
      await click('.discovery-empty[role=alert] button')
      await waitFor('document.querySelectorAll(".music-card.songs").length===8 && !document.querySelector(".discovery-empty[role=alert]")','Retry refreshes the failed chart')
      await click('.discovery-search input')
      await setInput('.discovery-search input','offline')
      await waitFor('document.querySelector(".discovery-suggestions")?.textContent.includes("temporarily unavailable")','Search failures leave a usable search field')
      await setInput('.discovery-search input','Test')
      await waitFor('document.querySelectorAll(".discovery-suggestions [role=option]").length===4 && !document.querySelector(".discovery-suggestions")?.textContent.includes("temporarily unavailable")','New search clears the previous failure')
      await call('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13})
      await waitFor('location.pathname==="/player"','Enter opens the first search result')
      assert.deepEqual(errors,[])
      console.log(JSON.stringify({passed:checks.length,checks,mode:'discovery'},null,2))
      return
    }
    if (recoveryMode) {
      await waitFor('Boolean(document.querySelector("[data-player-recovery]"))', 'Unexpected render errors show recovery instead of a blank page')
      await evaluate('window.__forceRenderFailure=false')
      await click('[data-player-recovery] button')
      await waitFor('location.pathname==="/home" && Boolean(document.querySelector(".home-dashboard"))', 'Recovery returns to music without refreshing')
      console.log(JSON.stringify({passed:checks.length,checks,mode:'ui-recovery'},null,2))
      return
    }
    await waitFor('document.querySelectorAll(".track-art").length===3', 'Discover renders fixture tracks')
    await click('.discover-categories button:last-child')
    await waitFor('document.querySelectorAll(".track-art").length===1 && document.body.innerText.includes("Test Song 401")', 'Genre selection displays the genre chart')
    await click('.discover-categories button:last-child')
    await waitFor('document.querySelectorAll(".track-art").length===1 && !document.body.innerText.includes("Finding something good")', 'Selecting the active genre again keeps its chart')
    await click('.discover-categories button:first-child')
    await waitFor('document.querySelectorAll(".track-art").length===3', 'All category restores the full chart')
    if (searchAuditMode) {
      await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
      await click('.discover-search input')
      await call('Input.insertText', { text: 'Faouzia UNETHICAL' })
      await waitFor('document.querySelector(".discover-search-result")?.textContent.includes("UNETHICAL")', 'Song search returns the requested result')
      await click('.discover-search-result')
      await waitFor('document.querySelector(".profile-playback-status")?.textContent.includes("UNETHICAL") && document.querySelector(".profile-playback-status button") && !document.querySelector(".bottom-player")', 'First searched-song failure shows its title and Retry without requiring an older player')
      await evaluate('fetch("/__audit/recover?id=501")')
      await click('.profile-playback-status button')
      await waitFor('document.querySelector(".player-track-copy strong")?.textContent==="UNETHICAL" && window.__ytPlayers.at(-1).state===1', 'Retry starts the initially searched song')
      await click('.profile-brand')
      await waitFor('Boolean(document.querySelector(".home-search input"))', 'Home search is available while playback continues')
      await click('.home-search input')
      await call('Input.insertText', { text: 'Faouzia Second' })
      await waitFor('document.querySelector(".search-result")?.textContent.includes("Second search")', 'Home search returns a different requested song')
      await click('.search-result')
      await waitFor('document.querySelector(".profile-playback-status")?.textContent.includes("Second search") && document.querySelector(".profile-playback-status button") && document.querySelector(".player-track-copy strong")?.textContent==="UNETHICAL"', 'Failed second search keeps old playback and exposes the correct retry target')
      await evaluate('fetch("/__audit/recover?id=502")')
      await click('.transport-play')
      await click('.transport-play')
      await waitFor('document.querySelector(".player-track-copy strong")?.textContent==="Second search" && window.__ytPlayers.at(-1).state===1', 'Play resumes the failed second search instead of replaying the paused old song')
      await click('.profile-brand')
      await waitFor('Boolean(document.querySelector(".home-search input"))', 'Return to Home preserves the retried song')
      await evaluate('fetch("/__audit/recover?profile=fail")')
      await click('.home-search input')
      await call('Input.insertText', { text: 'Faouzia' })
      await waitFor('Boolean(document.querySelector(".result-artist-image"))', 'Artist search exposes the requested artist')
      await click('.search-result:has(.result-artist-image)')
      await waitFor('Boolean(document.querySelector(".profile-retry-button")) && document.querySelector(".artist-profile-hero h1")?.textContent==="Faouzia"', 'Artist lookup failure offers Retry artist instead of a disabled permanent loader')
      await evaluate('fetch("/__audit/recover?profile=ready")')
      await click('.profile-retry-button')
      await waitFor('document.querySelectorAll(".profile-track-row").length===2', 'Retry artist restores its playable track list')
      await click('.profile-play-button')
      await waitFor('document.querySelector(".player-track-copy strong")?.textContent==="UNETHICAL" && window.__ytPlayers.at(-1).state===1', 'Play top track works after searching and retrying an artist')
      await evaluate('window.__ytPlayers.at(-1).finish()')
      await waitFor('document.querySelector(".player-track-copy strong")?.textContent==="Second search" && window.__ytPlayers.at(-1).state===1', 'Autoplay continues the searched artist queue')
      assert.equal(await evaluate('document.documentElement.scrollWidth<=window.innerWidth'), true)
      assert.deepEqual(errors, [])
      console.log(JSON.stringify({passed:checks.length,checks,mode:'search-audit'},null,2))
      return
    }
    await click('.track-art')
    if (nativeStallMode) {
      await waitFor('Boolean(document.querySelector(".player-track-copy strong"))', 'Pending media is attached to a visible player')
      await waitFor('Boolean(document.querySelector(".player-retry")) && !document.querySelector(".player-track-copy [role=status]")?.textContent.includes("Reconnecting")', 'A media request that never responds ends with Retry instead of permanent buffering', 65)
      await evaluate('fetch("/__audit/recover")')
      await click('.player-retry')
      await waitFor('document.getElementById("finix-audio")?.currentTime>0 && !document.getElementById("finix-audio").paused', 'Retry recovers a stalled native source')
      assert.deepEqual(errors, [])
      console.log(JSON.stringify({passed:checks.length,checks,mode:'native-stall'},null,2))
      return
    }
    if (metadataMode) {
      await waitFor('Boolean(document.querySelector(".artist-profile-page")) && document.getElementById("finix-audio")?.currentTime>0', 'Metadata API errors do not stop audio or blank the page')
      await waitFor('document.querySelectorAll(".profile-track-row").length===2', 'Queue is available despite missing device metadata')
      await evaluate('document.getElementById("finix-audio").dispatchEvent(new Event("ended"))')
      await waitFor('document.querySelector(".player-track-copy strong")?.textContent==="Test Song 102" && !document.getElementById("finix-audio").paused', 'Song completion works when device metadata is unsupported')
      assert.deepEqual(errors, [])
      console.log(JSON.stringify({passed:checks.length,checks,mode:'metadata-errors'},null,2))
      return
    }
    if (youtubeMode) {
      await waitFor('location.pathname==="/player" && window.__ytPlayers?.at(-1)?.state===1', 'YouTube source starts')
      await waitFor('document.querySelectorAll(".profile-track-row").length===2', 'Artist queue loads before completion')
      if (feedbackMode) {
        const originalPlayer = await evaluate('window.__ytPlayers.length')
        await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
        await click('.player-feedback')
        await waitFor('Boolean(document.querySelector(".feedback-panel"))', 'Recommendation options open from the compact phone player')
        await click('.feedback-choice')
        await waitFor('document.querySelectorAll(".feedback-choice").length===3', 'Song, artist and known-style feedback choices are available')
        await click('.feedback-choice')
        await waitFor('!document.querySelector(".feedback-panel") && document.querySelector(".feedback-toast")?.textContent.includes("More like")', 'More like this saves and provides Undo')
        assert.equal(preferences.get('track:101')?.value, 1)
        assert.equal(await evaluate('window.__ytPlayers.length'), originalPlayer)
        assert.equal(await evaluate('window.__ytPlayers.at(-1).state'), 1)
        checks.push('Feedback keeps the same YouTube player running')
        await click('.feedback-toast button')
        await waitFor('document.querySelector(".feedback-toast")?.textContent.includes("Preference restored")', 'Undo restores the earlier song preference')
        assert.equal(preferences.get('track:101')?.value, 0)
        await click('.feedback-toast button:last-child')
        await click('.player-feedback')
        await waitFor('Boolean(document.querySelector(".feedback-panel"))', 'Feedback can be opened again')
        await click('.feedback-choice:nth-of-type(2)')
        await waitFor('document.querySelector(".feedback-prompt")?.textContent.includes("less")', 'Less like this offers an explicit scope choice')
        await click('[data-feedback-scope="artist"]')
        await waitFor('document.querySelector(".feedback-toast")?.textContent.includes("Less like")', 'Less from this artist saves successfully')
        assert.equal(preferences.get('artist:test artist')?.value, -1)
        assert.equal(await evaluate('document.querySelector(".bottom-player").getBoundingClientRect().height<=116'), true)
        assert.equal(await evaluate('document.documentElement.scrollWidth<=window.innerWidth'), true)
        checks.push('Feedback preserves the compact player height and phone width')
        assert.deepEqual(errors, [])
        console.log(JSON.stringify({passed:checks.length,checks,mode:'feedback'},null,2))
        return
      }
      if (autoplayAuditMode) {
        await evaluate('window.__ytPlayers.at(-1).finish()')
        await waitFor('document.querySelector(".player-track-copy strong")?.textContent==="Test Song 102" && window.__ytPlayers.at(-1).state===1', 'Original queue continues before radio')
        await evaluate('window.__ytPlayers.at(-1).finish()')
        await waitFor('document.querySelector(".player-track-copy strong")?.textContent==="Test Song 244" && window.__ytPlayers.at(-1).state===1', 'Autoplay skips three unavailable radio tracks and reaches the playable fourth')
        await evaluate('window.__blockNextPlay=true')
        await click('.profile-play-button')
        await waitFor('document.querySelector(".player-track-copy [role=status]")?.textContent.includes("Tap Play") && document.querySelector(".transport-play")?.getAttribute("aria-label")==="Play"', 'YouTube autoplay denial shows a usable Play control')
        await click('.transport-play')
        await waitFor('window.__ytPlayers.at(-1).state===1', 'A user tap resumes blocked YouTube autoplay')
        await evaluate('window.__neverReadyNext=true')
        await click('.transport-buttons button[aria-label="Next track"]')
        await waitFor('!document.querySelector(".youtube-player-panel") && document.getElementById("finix-audio")?.currentTime>0', 'A YouTube iframe that never gets ready falls back to playable audio', 30)
        await click('.profile-play-button')
        await waitFor('window.__ytPlayers.at(-1).state===1 && Boolean(document.querySelector(".youtube-player-panel"))', 'YouTube playback remains available after readiness fallback')
        await evaluate('window.__ytPlayers.at(-1).stall(); window.__ytPlayers.at(-1).pauseVideo(); window.__ytPlayers.at(-1).playVideo(); window.__ytPlayers.at(-1).stall()')
        await waitFor('!document.querySelector(".youtube-player-panel") && document.getElementById("finix-audio")?.currentTime>0', 'A repeated YouTube buffering stall recovers through audio fallback', 35)
        await evaluate('window.__silentNextPlay=true')
        await click('.profile-play-button')
        await waitFor('!document.querySelector(".youtube-player-panel") && document.getElementById("finix-audio")?.currentTime>0', 'A silent YouTube play command cannot leave a permanent spinner', 35)
        assert.deepEqual(errors, [])
        console.log(JSON.stringify({passed:checks.length,checks,mode:'autoplay-audit'},null,2))
        return
      }
      await click('.profile-brand')
      await waitFor('location.pathname==="/home" && Boolean(document.querySelector(".home-dashboard"))', 'Navigation preserves the YouTube player')
      await evaluate('window.__ytPlayers.at(-1).finish()')
      await waitFor('document.querySelector(".home-dashboard") && navigator.mediaSession.metadata?.title==="Test Song 102" && window.__ytPlayers.at(-1).videoId==="testVid0102" && window.__ytPlayers.at(-1).state===1', 'YouTube song completion advances without blanking the app')
      await evaluate('window.__ytPlayers.at(-1).finish()')
      await waitFor('document.querySelector(".home-dashboard") && navigator.mediaSession.metadata?.title==="Test Song 201" && window.__ytPlayers.at(-1).state===1', 'YouTube queue completion enters radio without a refresh')
      await evaluate('window.__ytPlayers.at(-1).fail()')
      await waitFor('document.querySelector(".home-dashboard") && !document.querySelector(".youtube-player-panel") && document.getElementById("finix-audio")?.currentTime>0', 'YouTube fallback changes to audio without a DOM crash')
      await click('.quick-pick')
      await waitFor('Boolean(document.querySelector(".artist-profile-page")) && navigator.mediaSession.metadata?.title==="Test Song 101" && window.__ytPlayers.at(-1).state===1', 'YouTube playback can resume after audio fallback')
      for (let cycle=0; cycle<6; cycle+=1) {
        await evaluate('window.__ytPlayers.at(-1).finish()')
        await waitFor('Boolean(document.querySelector(".artist-profile-page")) && navigator.mediaSession.metadata?.title==="Test Song 102" && window.__ytPlayers.at(-1).state===1', `Repeated song ending ${cycle+1} preserves the page`)
        await click('.profile-play-button')
        await waitFor('navigator.mediaSession.metadata?.title==="Test Song 101" && window.__ytPlayers.at(-1).state===1', `Player replacement ${cycle+1} stays usable`)
      }
      await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
      await evaluate('window.__ytPlayers.at(-1).finish()')
      await waitFor('Boolean(document.querySelector(".artist-profile-page")) && navigator.mediaSession.metadata?.title==="Test Song 102" && window.__ytPlayers.at(-1).state===1', 'YouTube completion also preserves the mobile page')
      assert.equal(await evaluate('document.documentElement.scrollWidth<=window.innerWidth'), true)
      assert.deepEqual(errors, [])
      console.log(JSON.stringify({passed:checks.length,checks,mode:'youtube-transitions'},null,2))
      return
    }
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
    for (const identifier of injectedScripts) await call('Page.removeScriptToEvaluateOnNewDocument', { identifier }).catch(() => {})
    socket.close()
  }
}
async function main() {
  const server = await serveFixtures()
  try { await run() } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
