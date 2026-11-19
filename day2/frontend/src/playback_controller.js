import { API_BASE_URL } from "./api.js"
import { normalizeTrack, normalizeTracks, finiteTime } from "./track_data.js"
export { normalizeTrack } from "./track_data.js"

export function trackKey(track) {
  return String(track?.id || `${track?.artist?.name || ""}:${track?.title || ""}`)
}
const initialState = {
  currentTrack: null, pendingTrack: null, failedTrack: null, audioUrl: "", audioSourceType: "progressive", sourceRevision: 0,
  playbackQueue: [], queueIndex: -1, radioStartIndex: null, playbackError: "", playbackNotice: "",
  playing: false, buffering: false, resolving: false, position: 0, duration: 0,
  favorited: false, autoplay: true, radioLoading: false, radioError: "", resumePosition: 0,
}
function lookupError(message, code = "unavailable") {
  return Object.assign(new Error(message), { code })
}

export class PlaybackController {
  constructor({ fetcher = (...args) => fetch(...args), storage, clock = () => Date.now(), baseUrl = API_BASE_URL, requestTimeout = 35000, radioTimeout = 15000 } = {}) {
    this.fetcher = fetcher
    this.storage = storage
    this.clock = clock
    this.baseUrl = baseUrl
    this.requestTimeout = requestTimeout
    this.radioTimeout = radioTimeout
    this.intentVersion = 0
    this.state = { ...initialState }
    this.listeners = new Set()
    this.generation = 0
    this.sourceCache = new Map()
    this.unavailableTracks = new Map()
    this.sourceRequests = new Map()
    this.controllers = new Set()
    this.token = ""
    this.email = ""
    this.driver = null
    this.shouldPlay = false
    this.session = null
    this.failedSelection = null
    this.radioRequest = null
    this.radioGeneration = 0
    this.navigationRequests = new Map()
    this.completedNavigation = new Set()
    this.playbackRef = { current: { time: 0, playing: false } }
    this.subscribe = listener => { this.listeners.add(listener); return () => this.listeners.delete(listener) }
    this.getSnapshot = () => this.state
    for (const name of ["playTrack", "nextTrack", "previousTrack", "play", "pause", "toggle", "seek", "stop", "retry", "fallback", "setAutoplay", "like", "setQueue", "reportProgress", "reportPlaying", "reportPause", "reportBuffering", "reportReady", "reportAutoplayBlocked", "reportError", "ended"]) this[name] = this[name].bind(this)
  }
  update(patch) {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
    if (this.clock() - (this.lastSaved || 0) > 10000 || patch.currentTrack || patch.playbackQueue || "autoplay" in patch || "playing" in patch) this.persist()
  }
  persist() {
    if (!this.email || !this.storage) return
    this.lastSaved = this.clock()
    try {
      this.storage.setItem(`finix-playback:${this.email}`, JSON.stringify({
        track: this.state.currentTrack, queue: this.state.playbackQueue.slice(0, 200),
        index: this.state.queueIndex, radioStartIndex: this.state.radioStartIndex, position: this.state.position, autoplay: this.state.autoplay,
      }))
    } catch { /* Playback also works when storage is unavailable. */ }
  }
  setToken(token, email = "") {
    if (this.token === token && (!email || this.email === email)) return
    this.cancelRequests()
    this.sourceCache.clear()
    this.unavailableTracks.clear()
    this.radioGeneration += 1
    this.radioRequest = null
    this.token = token
    if (email && email !== this.email) {
      try { this.driver?.pause() } catch { /* The old account's player may already be detached. */ }
      this.shouldPlay = false
      this.session = null
      this.failedSelection = null
      this.email = email
      this.navigationRequests.clear()
      this.completedNavigation.clear()
      let saved
      try { saved = JSON.parse(this.storage?.getItem(`finix-playback:${email}`) || "null") } catch { /* Ignore malformed saved state. */ }
      const queue = normalizeTracks(saved?.queue).slice(0, 200)
      this.update({ ...initialState, sourceRevision: this.state.sourceRevision + 1,
        currentTrack: normalizeTrack(saved?.track),
        playbackQueue: queue, queueIndex: Number.isInteger(saved?.index) && saved.index >= 0 && saved.index < queue.length ? saved.index : -1,
        radioStartIndex: Number.isInteger(saved?.radioStartIndex) && saved.radioStartIndex >= 0 && saved.radioStartIndex <= queue.length ? saved.radioStartIndex : null,
        position: finiteTime(saved?.position), resumePosition: finiteTime(saved?.position),
        autoplay: saved?.autoplay !== false, playbackNotice: normalizeTrack(saved?.track) ? "Resume your last song" : "",
      })
    } else {
      this.update({ radioLoading: false, ...(this.state.resolving ? { resolving: false, playbackNotice: "Sign in again to choose another song." } : {}) })
    }
    if (token && this.state.currentTrack && this.state.audioUrl) void this.primeNext()
  }
  cancelRequests() {
    this.generation += 1
    for (const controller of this.controllers) controller.abort()
    this.controllers.clear()
    this.sourceRequests.clear()
  }
  setDriver(driver) { this.driver = driver }
  playNavigationTrack(track, navigationKey, options) {
    if (this.completedNavigation.has(navigationKey)) return Promise.resolve(false)
    const previous = this.navigationRequests.get(navigationKey)
    if (previous?.generation === this.generation) return previous.promise
    const promise = this.playTrack(track, options)
    this.navigationRequests.set(navigationKey, { generation: this.generation, promise })
    void promise.then(success => {
      if (!success && this.failedSelection?.generation === this.generation && trackKey(this.failedSelection.track) === trackKey(track)) this.failedSelection.navigationKey = navigationKey
      if (success) {
        this.completedNavigation.add(navigationKey)
        while (this.completedNavigation.size > 30) this.completedNavigation.delete(this.completedNavigation.values().next().value)
      }
      if (this.navigationRequests.get(navigationKey)?.promise === promise) this.navigationRequests.delete(navigationKey)
    })
    return promise
  }
  dispose() {
    this.persist()
    this.cancelRequests()
    this.radioGeneration += 1
    this.radioRequest = null
    this.shouldPlay = false
    try { this.driver?.pause() } catch { /* A removed player can no longer receive commands. */ }
    this.driver = null
  }
  async resolve(track, previewOnly = false, force = false) {
    if (!this.token) throw new Error("Sign in again to continue playing.")
    const key = `${trackKey(track)}:${previewOnly}`
    const cached = this.sourceCache.get(key)
    if (!force && cached?.expires > this.clock()) {
      if (cached.error) throw lookupError(cached.error)
      this.unavailableTracks.delete(trackKey(track))
      return cached.source
    }
    if (!force && this.sourceRequests.has(key)) return this.sourceRequests.get(key)
    const controller = new AbortController()
    this.controllers.add(controller)
    let timedOut = false
    const timeout = setTimeout(() => { timedOut = true; controller.abort() }, this.requestTimeout)
    const params = new URLSearchParams({ query: `${track.artist?.name || ""} ${track.title}`.trim().slice(0, 200) })
    if (track.id) params.set("track_id", track.id)
    if (Number(track.duration) > 0) params.set("duration", String(track.duration))
    if (previewOnly) params.set("preview_only", "true")
    const promise = Promise.resolve().then(() => this.fetcher(`${this.baseUrl}/resolve-track?${params}`, {
      headers: { Authorization: `Bearer ${this.token}` }, signal: controller.signal,
    })).then(async response => {
      if (!response.ok) {
        const unavailable = response.status === 404 || response.status === 410
        const message = response.status === 401 ? "Sign in again to choose another song." : unavailable ? "This song is unavailable. Try another track." : response.status === 429 ? "Song lookup is busy. Wait a moment, then tap Retry." : "Song lookup was interrupted. Tap Retry to continue."
        if (response.status === 404 && !controller.signal.aborted) {
          this.sourceCache.set(key, { error: message, expires: this.clock() + 60000 })
          while (this.sourceCache.size > 8) this.sourceCache.delete(this.sourceCache.keys().next().value)
        }
        throw lookupError(message, unavailable ? "unavailable" : "temporary")
      }
      let source = await response.json()
      if (typeof source?.url !== "string" || !source.url || !["hls", "preview", "youtube", "progressive"].includes(source.type)) throw lookupError("No playable source was found.")
      let url
      try { url = new URL(source.url, this.baseUrl || globalThis.location?.origin || "http://localhost") } catch { throw lookupError("No playable source was found.") }
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw lookupError("No playable source was found.")
      if (source.type === "youtube" && (!/^(www\.)?youtube(?:-nocookie)?\.com$/.test(url.hostname) || !/^\/embed\/[A-Za-z0-9_-]{11}$/.test(url.pathname))) throw lookupError("No playable YouTube source was found.")
      source = { ...source, url: url.href }
      if (controller.signal.aborted) throw new DOMException("Cancelled", "AbortError")
      this.unavailableTracks.delete(trackKey(track))
      const ttl = source.type === "progressive" ? 8 * 60000 : source.type === "hls" ? 3600000 : 30 * 60000
      this.sourceCache.set(key, { source, expires: this.clock() + ttl })
      while (this.sourceCache.size > 8) this.sourceCache.delete(this.sourceCache.keys().next().value)
      return source
    }).catch(error => {
      if (timedOut) throw new Error("Song lookup took too long. Try again.")
      throw error
    }).finally(() => {
      clearTimeout(timeout)
      this.controllers.delete(controller)
      if (this.sourceRequests.get(key) === promise) this.sourceRequests.delete(key)
    })
    this.sourceRequests.set(key, promise)
    return promise
  }
  async playTrack(rawTrack, { artist, queue, index, position = 0, previewOnly = false, force = false, preserveSession = false, startPlaying = true } = {}) {
    const track = normalizeTrack(rawTrack, artist)
    if (!track) { this.reportError("This song has incomplete details. Choose another track."); return false }
    position = finiteTime(position)
    const intent = ++this.intentVersion
    this.lastSourceFailure = null
    this.failedSelection = null
    this.cancelRequests()
    this.radioGeneration += 1
    this.radioRequest = null
    const generation = this.generation
    const previousTrack = this.state.currentTrack
    this.update({ resolving: true, pendingTrack: track, failedTrack: null, playbackError: "", playbackNotice: "Finding your song…", radioLoading: false, radioError: "" })
    try {
      const source = await this.resolve(track, previewOnly, force)
      if (generation !== this.generation) return false
      if (!preserveSession && previousTrack && trackKey(previousTrack) !== trackKey(track)) this.finishSession("skip")
      if (this.intentVersion === intent) this.shouldPlay = startPlaying
      if (!preserveSession) this.session = { id: globalThis.crypto?.randomUUID?.() || `${this.clock()}-${Math.random().toString(36).slice(2)}`, heard: 0, sent: new Set(), lastPosition: position, lastClock: this.clock() }
      const normalizedQueue = queue === undefined ? this.state.playbackQueue : normalizeTracks(queue, artist || track.artist)
      let queueIndex = Number.isInteger(index) ? index : normalizedQueue.findIndex(item => trackKey(item) === trackKey(track))
      if (queueIndex < 0 || trackKey(normalizedQueue[queueIndex]) !== trackKey(track)) queueIndex = -1
      this.update({ currentTrack: track, audioUrl: source.url, audioSourceType: source.type,
        sourceRevision: this.state.sourceRevision + 1, playbackQueue: normalizedQueue, queueIndex,
        radioStartIndex: queue === this.state.playbackQueue || !queue && queueIndex >= 0 ? this.state.radioStartIndex : null,
        duration: finiteTime(source.duration) || track.duration, position, resumePosition: position,
        resolving: false, pendingTrack: null, failedTrack: null, playing: false, buffering: this.shouldPlay, favorited: false, playbackNotice: "", playbackError: "",
      })
      if (this.radioRefreshPending) { this.radioRefreshPending = false; this.refreshRadio() }
      else void this.primeNext()
      return true
    } catch (error) {
      if (generation !== this.generation || error?.name === "AbortError") return false
      this.lastSourceFailure = { generation, unavailable: error?.code === "unavailable" }
      if (this.lastSourceFailure.unavailable) {
        this.unavailableTracks.set(trackKey(track), this.clock() + 60000)
        while (this.unavailableTracks.size > 200) this.unavailableTracks.delete(this.unavailableTracks.keys().next().value)
      }
      this.failedSelection = { track, generation, options: { artist: track.artist, queue, index, position, previewOnly, preserveSession } }
      this.update({ resolving: false, pendingTrack: null, failedTrack: track, playbackNotice: "", playbackError: typeof error?.message === "string" ? error.message : "Couldn’t load this song." })
      return false
    }
  }
  setQueue(queue, index, forTrack) {
    if (forTrack && trackKey(forTrack) !== trackKey(this.state.currentTrack)) return
    const normalized = normalizeTracks(queue, this.state.currentTrack?.artist)
    if (index < 0 || trackKey(normalized[index]) !== trackKey(this.state.currentTrack)) return
    this.radioGeneration += 1
    this.radioRequest = null
    this.update({ playbackQueue: normalized, queueIndex: index, radioStartIndex: null, radioLoading: false })
    void this.primeNext()
  }
  refreshRadio() {
    if (this.state.resolving) { this.radioRefreshPending = true; return }
    this.radioGeneration += 1
    this.radioRequest = null
    const start = this.state.radioStartIndex
    const keep = start === null ? this.state.playbackQueue.length : Math.max(start, this.state.queueIndex + 1)
    this.update({ playbackQueue: this.state.playbackQueue.slice(0, keep), radioLoading: false, radioError: "" })
    if (this.token && this.state.currentTrack) void this.primeNext()
  }
  async primeNext() {
    const next = this.state.playbackQueue[this.state.queueIndex + 1]
    if (!this.state.autoplay && this.state.radioStartIndex !== null && this.state.queueIndex + 1 >= this.state.radioStartIndex) return
    if (this.state.queueIndex >= 0 && next) {
      try {
        const source = await this.resolve(next)
        if (source.type === "hls") void this.warmHls(source.url)
      } catch { /* A failed prefetch does not interrupt the current song. */ }
    } else if (this.state.autoplay) await this.ensureRadio()
  }
  async warmHls(url) {
    try {
      const response = await this.fetcher(url, { cache: "force-cache" })
      if (!response.ok) return
      const manifest = await response.text()
      const init = manifest.match(/#EXT-X-MAP:[^\n]*URI="([^"]+)"/)?.[1]
      const segment = manifest.split(/\r?\n/).find(line => line.trim() && !line.startsWith("#"))
      await Promise.all([init, segment].filter(Boolean).map(async path => {
        const asset = await this.fetcher(new URL(path, url).href, { cache: "force-cache" })
        if (asset.ok) await asset.arrayBuffer()
      }))
    } catch { /* Cache warming is optional. */ }
  }
  async ensureRadio() {
    if (!this.token || !this.state.currentTrack?.id || !this.state.autoplay) return []
    if (this.radioRequest) return this.radioRequest
    const generation = this.generation
    const radioGeneration = this.radioGeneration
    const controller = new AbortController()
    this.controllers.add(controller)
    let timedOut = false
    const timeout = setTimeout(() => { timedOut = true; controller.abort() }, this.radioTimeout)
    for (const [key, expires] of this.unavailableTracks) if (expires <= this.clock()) this.unavailableTracks.delete(key)
    const known = new Set([...this.state.playbackQueue.map(trackKey), ...this.unavailableTracks.keys(), trackKey(this.state.currentTrack)])
    const excluded = [...known].filter(id => /^[A-Za-z0-9_-]{1,80}$/.test(id)).slice(-200)
    this.update({ radioLoading: true, radioError: "" })
    const promise = Promise.resolve().then(() => this.fetcher(`${this.baseUrl}/radio`, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.token}` },
      body: JSON.stringify({ seed_id: this.state.currentTrack.id, exclude: excluded, limit: 12 }), signal: controller.signal,
    })).then(async response => {
      if (!response.ok) throw new Error("Radio is temporarily unavailable.")
      const data = await response.json()
      if (generation !== this.generation || radioGeneration !== this.radioGeneration || controller.signal.aborted || !this.state.autoplay) return []
      const seen = new Set(known)
      const tracks = normalizeTracks(data?.tracks).filter(track => {
        const key = trackKey(track)
        if (!track?.title || !track?.artist?.name || seen.has(key)) return false
        seen.add(key)
        return true
      })
      const currentIsQueued = this.state.queueIndex >= 0 && trackKey(this.state.playbackQueue[this.state.queueIndex]) === trackKey(this.state.currentTrack)
      const fullBase = currentIsQueued ? this.state.playbackQueue : [this.state.currentTrack]
      const fullIndex = currentIsQueued ? this.state.queueIndex : 0
      const trimStart = fullBase.length > 180 ? Math.max(0, fullIndex - 50) : 0
      const base = fullBase.slice(trimStart)
      const index = fullIndex - trimStart
      const radioStartIndex = currentIsQueued && this.state.radioStartIndex !== null ? Math.max(0, this.state.radioStartIndex - trimStart) : base.length
      this.update({ playbackQueue: [...base, ...tracks], queueIndex: index, radioStartIndex, radioLoading: false,
        radioError: tracks.length ? "" : "No more matching songs right now.",
      })
      if (tracks[0]) void this.resolve(tracks[0]).then(source => source.type === "hls" && this.warmHls(source.url)).catch(() => {})
      return tracks
    }).catch(error => {
      if (generation === this.generation && radioGeneration === this.radioGeneration && (error?.name !== "AbortError" || timedOut)) this.update({ radioLoading: false, radioError: timedOut ? "Radio took too long. Try another song or retry." : (typeof error?.message === "string" ? error.message : "Radio is temporarily unavailable.") })
      return []
    }).finally(() => {
      clearTimeout(timeout)
      this.controllers.delete(controller)
      if (this.radioRequest === promise) this.radioRequest = null
    })
    this.radioRequest = promise
    return promise
  }
  async nextTrack({ automatic = false } = {}) {
    if (automatic && this.state.resolving) return false
    let continuePlaying = automatic ? this.shouldPlay : true
    let refilled = false
    const fail = message => {
      if (automatic) { this.shouldPlay = false; this.playbackRef.current.playing = false }
      this.update({ ...(automatic ? { playing: false } : {}), buffering: false, playbackNotice: "", playbackError: message })
      return false
    }
    const refill = async () => {
      const generation = this.generation
      const intent = this.intentVersion
      refilled = true
      await this.ensureRadio()
      if (this.intentVersion !== intent) continuePlaying = this.shouldPlay
      return generation === this.generation
    }
    let nextIndex = this.state.queueIndex + 1
    let next = this.state.queueIndex >= 0 ? this.state.playbackQueue[nextIndex] : null
    if (automatic && !this.state.autoplay && this.state.radioStartIndex !== null && nextIndex >= this.state.radioStartIndex) next = null
    if (!next && this.state.autoplay) {
      if (!await refill()) return false
      nextIndex = this.state.queueIndex + 1
      next = this.state.playbackQueue[nextIndex]
    }
    if (!next) {
      if (automatic && this.state.autoplay) return fail(this.state.radioError || "Radio has no more matching songs. Tap Retry to check again.")
      if (automatic) { this.shouldPlay = false; this.update({ playing: false, buffering: false, playbackNotice: "Queue finished", playbackError: "" }) }
      return false
    }
    for (let attempt = 0; next && attempt < 12; attempt += 1) {
      const pending = this.playTrack(next, { queue: this.state.playbackQueue, index: nextIndex, startPlaying: continuePlaying })
      const generation = this.generation
      const intent = this.intentVersion
      if (await pending) return true
      if (generation !== this.generation || !this.token) return false
      if (this.intentVersion !== intent) continuePlaying = this.shouldPlay
      if (!this.lastSourceFailure?.unavailable) return fail(this.state.playbackError || "Song lookup was interrupted. Tap Retry to continue.")
      // Removing a confirmed unavailable entry lets Retry make progress without
      // moving the cursor away from the song that is still attached to the player.
      const radioStartIndex = this.state.radioStartIndex
      this.failedSelection = null
      this.update({ playbackQueue: this.state.playbackQueue.filter((_track, index) => index !== nextIndex),
        failedTrack: null, radioStartIndex: radioStartIndex !== null && nextIndex < radioStartIndex ? radioStartIndex - 1 : radioStartIndex })
      next = this.state.playbackQueue[nextIndex]
      if (!next && this.state.autoplay && !refilled && attempt < 11) {
        if (!await refill()) return false
        nextIndex = this.state.queueIndex + 1
        next = this.state.playbackQueue[nextIndex]
      }
      if (automatic && !this.state.autoplay && this.state.radioStartIndex !== null && nextIndex >= this.state.radioStartIndex) next = null
    }
    return fail("The next songs are unavailable. Tap Retry to find more music or choose another track.")
  }
  previousTrack() {
    if (this.state.position > 3) { this.seek(0); return this.play() }
    const index = this.state.queueIndex - 1
    const track = this.state.playbackQueue[index]
    if (track) return this.playTrack(track, { queue: this.state.playbackQueue, index })
    this.seek(0)
    return this.play()
  }
  play() {
    if (this.failedSelection && !this.state.playing) return this.retry()
    if (this.session?.ended && this.state.autoplay) {
      this.intentVersion += 1
      this.shouldPlay = true
      this.update({ buffering: true, playbackError: "", playbackNotice: "Finding the next song…" })
      return this.retry()
    }
    if (!this.state.audioUrl && this.state.currentTrack) return this.playTrack(this.state.currentTrack, { position: this.state.resumePosition, queue: this.state.playbackQueue, index: this.state.queueIndex })
    const intent = ++this.intentVersion
    const generation = this.generation
    const driver = this.driver
    this.shouldPlay = true
    if (!this.state.playing) this.update({ buffering: true })
    return Promise.resolve().then(() => { if (generation === this.generation && intent === this.intentVersion && this.shouldPlay) return driver?.play() }).catch(error => {
      if (generation !== this.generation || intent !== this.intentVersion || error?.name === "AbortError") return
      if (error?.name === "NotAllowedError") this.reportAutoplayBlocked()
      else this.reportError("Couldn’t start audio. Tap retry.")
    })
  }
  pause() {
    this.intentVersion += 1
    this.shouldPlay = false
    try { this.driver?.pause() } catch { this.reportError("The player was interrupted. Tap retry.") }
    this.update({ playing: false, buffering: false })
  }
  toggle() { return this.state.playing || this.shouldPlay && this.state.buffering ? this.pause() : this.play() }
  seek(time) {
    try { this.driver?.seek(Math.min(finiteTime(time), this.state.duration || 86400)) }
    catch { this.update({ playbackNotice: "Seeking is unavailable for this song right now." }) }
  }
  stop() {
    this.cancelRequests()
    this.radioGeneration += 1
    this.radioRequest = null
    this.intentVersion += 1
    try { this.driver?.pause() } catch { /* The stopped player may already be detached. */ }
    this.shouldPlay = false
    this.session = null
    this.failedSelection = null
    this.update({ ...initialState, autoplay: this.state.autoplay, sourceRevision: this.state.sourceRevision + 1 })
  }
  retry() {
    if (this.failedSelection) {
      const { track, options, navigationKey } = this.failedSelection
      const retryOptions = { ...options, force: true, startPlaying: true }
      return navigationKey ? this.playNavigationTrack(track, navigationKey, retryOptions) : this.playTrack(track, retryOptions)
    }
    if (!this.state.currentTrack) return Promise.resolve(false)
    if (this.session?.ended) {
      for (const [key, value] of this.sourceCache) if (value.error) this.sourceCache.delete(key)
      return this.nextTrack({ automatic: true })
    }
    return this.playTrack(this.state.currentTrack, { queue: this.state.playbackQueue, index: this.state.queueIndex, position: this.state.position, force: true, preserveSession: true })
  }
  fallback() {
    if (this.state.audioSourceType !== "youtube" || this.state.resolving) return Promise.resolve(false)
    return this.playTrack(this.state.currentTrack, { queue: this.state.playbackQueue, index: this.state.queueIndex, previewOnly: true, preserveSession: true, startPlaying: this.shouldPlay })
  }
  setAutoplay(enabled) {
    this.radioGeneration += 1
    this.radioRequest = null
    this.update({ autoplay: Boolean(enabled), radioLoading: false, radioError: "" })
    if (enabled) void this.primeNext()
  }
  reportReady({ start = true } = {}) {
    this.update({ buffering: false, ...(this.failedSelection ? {} : { playbackError: "" }) })
    if (this.shouldPlay && start && !this.failedSelection) void this.play()
  }
  reportAutoplayBlocked() {
    this.intentVersion += 1
    this.shouldPlay = false
    this.playbackRef.current.playing = false
    this.update({ playing: false, buffering: false, playbackError: "", playbackNotice: "Tap Play to continue — your browser paused autoplay." })
  }
  reportPlaying() {
    this.shouldPlay = true
    this.playbackRef.current.playing = true
    if (this.session) { this.session.lastClock = this.clock(); this.session.lastPosition = this.state.position }
    this.update({ playing: true, buffering: false, ...(this.failedSelection ? {} : { playbackNotice: "", playbackError: "" }) })
    this.sendEvent("start")
  }
  reportPause() {
    this.intentVersion += 1
    this.playbackRef.current.playing = false
    this.shouldPlay = false
    this.update({ playing: false, buffering: false })
  }
  reportBuffering() { if (this.shouldPlay) this.update({ buffering: true }) }
  reportError(message) { this.update({ playbackError: message, buffering: false }) }
  reportProgress(position, duration) {
    if (!Number.isFinite(position)) return
    const now = this.clock()
    if (this.session && this.state.playing && !this.state.buffering) {
      const elapsed = Math.max(0, (now - this.session.lastClock) / 1000)
      const advanced = Math.max(0, position - this.session.lastPosition)
      this.session.heard += Math.min(elapsed, advanced, 240)
    }
    if (this.session) { this.session.lastClock = now; this.session.lastPosition = position }
    this.playbackRef.current.time = position
    const finiteDuration = finiteTime(duration) || this.state.duration
    this.update({ position, duration: finiteDuration })
    if (this.session?.heard >= Math.min(30, (finiteDuration || 200) * 0.7)) this.sendEvent("listen")
  }
  finishSession(action) {
    if (!this.session || !this.state.currentTrack) return
    if (action === "skip" && this.session.ended) return
    if (action === "skip" && this.session.heard >= Math.min(30, (this.state.duration || 200) * 0.7)) return
    this.sendEvent(action)
  }
  sendEvent(event) {
    if (!this.token || !this.session || !this.state.currentTrack?.id || this.session.sent.has(event)) return
    this.session.sent.add(event)
    const token = this.token
    const payload = { track_id: this.state.currentTrack.id, session_id: this.session.id, event,
      listened_seconds: finiteTime(this.session.heard), duration: finiteTime(this.state.duration), source_type: this.state.audioSourceType }
    void Promise.resolve().then(() => this.fetcher(`${this.baseUrl}/listening-events`, {
      method: "POST", keepalive: true,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    })).catch(() => {})
  }
  like() { this.sendEvent("like"); this.update({ favorited: true, playbackNotice: "Added to your favorites" }) }
  ended() {
    if (this.session?.ended) return Promise.resolve(false)
    if (this.session) this.session.ended = true
    this.finishSession("complete")
    this.playbackRef.current.playing = false
    this.update({ playing: false, buffering: this.shouldPlay, playbackNotice: "Finding the next song…" })
    return this.nextTrack({ automatic: true })
  }
}
