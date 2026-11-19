import test from "node:test"
import assert from "node:assert/strict"
import { PlaybackController, trackKey } from "../src/playback_controller.js"
import { extractArtistAndTitle, parseSyncedLyrics } from "../src/utils.js"

const track = (id, artist = "Artist") => ({ id, title: `Song ${id}`, duration: 200, artist: { name: artist } })
const response = (data, status = 200) => ({ ok: status === 200, status, json: async () => data })
const source = id => ({ url: `https://audio.example/${id}`, type: "preview", duration: 30 })
const tick = () => new Promise(resolve => setTimeout(resolve, 0))
function controller(fetcher, options = {}) {
  const player = new PlaybackController({ fetcher, baseUrl: "", ...options })
  player.setToken("token", "listener@example.test")
  player.setAutoplay(false)
  return player
}

test("lyrics preserve artist words, with, and meaningful parentheses", () => {
  for (const [title, artist] of [["Killer Queen", "Queen"], ["Black Sabbath", "Black Sabbath"], ["With or Without You", "U2"], ["(Don't Fear) The Reaper", "Blue Öyster Cult"]]) assert.equal(extractArtistAndTitle(title, artist).title, title)
  assert.equal(extractArtistAndTitle("Queen - Killer Queen (Official Audio)", "Queen").title, "Killer Queen")
  assert.deepEqual(parseSyncedLyrics("[offset:100]\n[00:01.00][00:02.00]Hello"), [{ time: 1.1, text: "Hello" }, { time: 2.1, text: "Hello" }])
})

test("a slower old selection cannot replace a newer track", async () => {
  const pending = []
  const player = controller(() => new Promise(resolve => pending.push(resolve)))
  const old = player.playTrack(track("old"))
  await tick()
  const current = player.playTrack(track("new"))
  await tick()
  pending[1](response(source("new")))
  assert.equal(await current, true)
  pending[0](response(source("old")))
  assert.equal(await old, false)
  assert.equal(player.state.currentTrack.id, "new")
  assert.equal(player.state.audioUrl, source("new").url)
})

test("logout/stop invalidates a pending source", async () => {
  let resolve
  const player = controller(() => new Promise(done => { resolve = done }))
  const pending = player.playTrack(track("one"))
  await tick()
  player.stop()
  resolve(response(source("one")))
  assert.equal(await pending, false)
  assert.equal(player.state.currentTrack, null)
  assert.equal(player.state.audioUrl, "")
})

test("a failed new lookup leaves the current audio attached", async () => {
  const player = controller(url => Promise.resolve(url.includes("track_id=two") ? response({}, 404) : response(source("one"))))
  await player.playTrack(track("one"))
  assert.equal(await player.playTrack(track("two")), false)
  assert.equal(player.state.currentTrack.id, "one")
  assert.equal(player.state.audioUrl, source("one").url)
  assert.match(player.state.playbackError, /unavailable/)
})

test("end of queue stops without looping when autoplay is off", async () => {
  const player = controller(() => Promise.resolve(response(source("one"))))
  await player.playTrack(track("one"), { queue: [track("one")], index: 0 })
  assert.equal(await player.ended(), false)
  assert.equal(player.state.queueIndex, 0)
  assert.equal(player.state.playbackNotice, "Queue finished")
  assert.equal(await player.ended(), false)
})

test("mixed-artist queue resolves the next track with its own artist", async () => {
  const requests = []
  const player = controller(url => { requests.push(url); return Promise.resolve(response(source("song"))) })
  const queue = [track("one", "First Artist"), track("two", "Second Artist")]
  await player.playTrack(queue[0], { queue, index: 0 })
  await tick()
  await player.nextTrack()
  assert.equal(player.state.currentTrack.artist.name, "Second Artist")
  const nextRequest = requests.find(url => url.includes("track_id=two"))
  assert.equal(new URL(nextRequest, "https://finix.example").searchParams.get("query"), "Second Artist Song two")
})

test("radio continues the queue and uses the prepared source", async () => {
  let radioCalls = 0
  const player = controller(url => {
    if (url === "/radio") { radioCalls += 1; return Promise.resolve(response({ tracks: [track("radio", "Related Artist")] })) }
    if (url === "/listening-events") return Promise.resolve(response({ accepted: true }))
    return Promise.resolve(response(source(url.includes("track_id=radio") ? "radio" : "seed")))
  })
  await player.playTrack(track("seed"), { queue: [track("seed")], index: 0 })
  player.setAutoplay(true)
  await player.ensureRadio()
  assert.equal(player.state.playbackQueue.length, 2)
  assert.equal(radioCalls, 1)
  await player.nextTrack()
  assert.equal(player.state.currentTrack.id, "radio")
  assert.equal(player.state.audioUrl, source("radio").url)
})

test("a late radio response cannot replace an explicit queue", async () => {
  let finishRadio
  const player = controller(url => url === "/radio" ? new Promise(resolve => { finishRadio = resolve }) : Promise.resolve(response(source("seed"))))
  await player.playTrack(track("seed"))
  player.setAutoplay(true)
  await tick()
  const pending = player.radioRequest
  player.setQueue([track("seed"), track("chosen")], 0, track("seed"))
  finishRadio(response({ tracks: [track("stale-radio")] }))
  await pending
  assert.deepEqual(player.state.playbackQueue.map(trackKey), ["seed", "chosen"])
})

test("seeking is not counted as listening and milestones are idempotent", async () => {
  let now = 100000
  const events = []
  const player = controller((url, options) => {
    if (url === "/listening-events") { events.push(JSON.parse(options.body)); return Promise.resolve(response({ accepted: true })) }
    return Promise.resolve(response({ ...source("one"), type: "hls", duration: 200 }))
  }, { clock: () => now })
  await player.playTrack(track("one"))
  player.reportPlaying()
  now += 1000
  player.reportProgress(150, 200)
  assert.equal(player.session.heard, 1)
  for (let time = 151; time < 183; time += 1) { now += 1000; player.reportProgress(time, 200) }
  await tick()
  assert.equal(events.filter(event => event.event === "listen").length, 1)
  assert.equal(events.filter(event => event.event === "start").length, 1)
  assert.ok(events.find(event => event.event === "listen").listened_seconds <= 31)
})

test("short skips are recorded once and manual pause never restarts on readiness", async () => {
  const events = []
  let playCalls = 0
  const player = controller((url, options) => {
    if (url === "/listening-events") { events.push(JSON.parse(options.body)); return Promise.resolve(response({})) }
    return Promise.resolve(response(source("one")))
  })
  player.setDriver({ play: () => { playCalls += 1 }, pause: () => {}, seek: () => {} })
  await player.playTrack(track("one"))
  player.reportPlaying()
  await player.playTrack(track("two"))
  assert.equal(events.filter(event => event.event === "skip").length, 1)
  player.pause()
  player.reportReady()
  assert.equal(playCalls, 0)
})

test("expired progressive stream tickets are resolved again", async () => {
  let now = 10000
  let count = 0
  const player = controller(() => { count += 1; return Promise.resolve(response({ url: `https://audio.example/ticket-${count}`, type: "progressive" })) }, { clock: () => now })
  await player.playTrack(track("one"))
  now += 9 * 60000
  await player.playTrack(track("one"))
  assert.equal(count, 2)
})

test("saved playback restores position and queue without unexpected autoplay", () => {
  const storage = { getItem: () => JSON.stringify({ track: track("one"), queue: [track("one")], index: 0, position: 72, autoplay: false }), setItem: () => {} }
  const player = controller(() => { throw new Error("Must not fetch until play is requested") }, { storage })
  assert.equal(player.state.position, 72)
  assert.equal(player.state.currentTrack.id, "one")
  assert.equal(player.state.audioUrl, "")
  assert.equal(player.shouldPlay, false)
})

test("returning to an old route does not restart its originally selected song", async () => {
  const player = controller(() => Promise.resolve(response(source("one"))))
  await player.playNavigationTrack(track("one"), "route-one", {})
  await player.playTrack(track("two"))
  assert.equal(await player.playNavigationTrack(track("one"), "route-one", {}), false)
  assert.equal(player.state.currentTrack.id, "two")
})

test("autoplay skips an unavailable next song without wrapping", async () => {
  const player = controller(url => Promise.resolve(url.includes("track_id=missing") ? response({}, 404) : response(source("available"))))
  const queue = [track("one"), track("missing"), track("available")]
  await player.playTrack(queue[0], { queue, index: 0 })
  await tick()
  assert.equal(await player.nextTrack({ automatic: true }), true)
  assert.equal(player.state.currentTrack.id, "available")
  assert.equal(player.state.playbackQueue[player.state.queueIndex].id, "available")
})

test("a readiness event while audio is already playing does not replay it", async () => {
  let plays = 0
  const player = controller(() => Promise.resolve(response(source("one"))))
  player.setDriver({ play: () => { plays += 1 }, pause: () => {}, seek: () => {} })
  await player.playTrack(track("one"))
  player.reportPlaying()
  player.reportReady({ start: false })
  assert.equal(plays, 0)
})

test("turning autoplay off stops at the original queue even if radio is already prepared", async () => {
  const player = controller(url => Promise.resolve(response(url === "/radio" ? { tracks: [track("radio")] } : source("seed"))))
  await player.playTrack(track("seed"), { queue: [track("seed")], index: 0 })
  player.setAutoplay(true)
  await player.ensureRadio()
  assert.equal(player.state.playbackQueue.length, 2)
  player.setAutoplay(false)
  assert.equal(await player.ended(), false)
  assert.equal(player.state.currentTrack.id, "seed")
  assert.equal(player.state.playbackNotice, "Queue finished")
})

test("standalone selection discards an unrelated old queue when radio is attached", async () => {
  const player = controller(url => Promise.resolve(response(url === "/radio" ? { tracks: [track("radio")] } : source("seed"))))
  await player.playTrack(track("old"), { queue: [track("old"), track("old-next")], index: 0 })
  await player.playTrack(track("standalone"))
  player.setAutoplay(true)
  await player.ensureRadio()
  assert.deepEqual(player.state.playbackQueue.map(trackKey), ["standalone", "radio"])
  assert.equal(player.state.queueIndex, 0)
})

test("long radio sessions prune old queue entries while keeping the current cursor", async () => {
  const player = controller(url => Promise.resolve(response(url === "/radio" ? { tracks: [track("radio")] } : source("current"))))
  const queue = Array.from({ length: 205 }, (_, index) => track(String(index)))
  await player.playTrack(queue[204], { queue, index: 204 })
  player.setAutoplay(true)
  await player.ensureRadio()
  assert.ok(player.state.playbackQueue.length < 200)
  assert.equal(player.state.playbackQueue[player.state.queueIndex].id, "204")
  assert.equal(player.state.playbackQueue.at(-1).id, "radio")
})

test("malformed radio entries never enter the playback queue", async () => {
  const invalid = [null, 42, { id: "bad", title: { text: "bad" }, artist: { name: "Artist" } }, { id: "bad2", title: "Title", artist: { name: {} } }]
  const player = controller(url => Promise.resolve(response(url === "/radio" ? { tracks: [...invalid, track("good")] } : source("seed"))))
  await player.playTrack(track("seed"))
  player.setAutoplay(true)
  await player.ensureRadio()
  assert.deepEqual(player.state.playbackQueue.map(trackKey), ["seed", "good"])
})

test("malformed saved tracks and non-finite positions are discarded", () => {
  const storage = { getItem: () => JSON.stringify({ track: { title: {}, artist: { name: "Artist" } }, queue: [null, track("valid")], position: "Infinity" }), setItem: () => {} }
  const player = controller(() => Promise.resolve(response({})), { storage })
  assert.equal(player.state.currentTrack, null)
  assert.equal(player.state.position, 0)
  assert.equal(player.state.playbackQueue.length, 1)
})

test("failed optional listening telemetry cannot break song completion", async () => {
  const player = controller(url => { if (url === "/listening-events") throw new Error("telemetry unavailable"); return Promise.resolve(response(source("one"))) })
  const queue = [track("one"), track("two")]
  await player.playTrack(queue[0], { queue, index: 0 })
  player.reportPlaying()
  await player.ended()
  await tick()
  assert.equal(player.state.currentTrack.id, "two")
})

test("listening events retain the original track and session after a transition", async () => {
  const events = []
  const player = controller((url, options) => { if (url === "/listening-events") events.push(JSON.parse(options.body)); return Promise.resolve(response(source("one"))) })
  await player.playTrack(track("one"))
  const originalSession = player.session.id
  player.reportPlaying()
  await player.playTrack(track("two"))
  await tick()
  const skip = events.find(event => event.event === "skip")
  assert.equal(skip.track_id, "one")
  assert.equal(skip.session_id, originalSession)
})

test("pausing while a source resolves remains paused when it becomes ready", async () => {
  let complete
  let plays = 0
  const player = controller(() => new Promise(resolve => { complete = resolve }))
  player.setDriver({ play: () => { plays += 1 }, pause: () => {}, seek: () => {} })
  const pending = player.playTrack(track("one"))
  await tick()
  player.pause()
  complete(response(source("one")))
  await pending
  player.reportReady()
  await tick()
  assert.equal(player.shouldPlay, false)
  assert.equal(plays, 0)
})

test("player command errors leave a usable state", async () => {
  const player = controller(() => Promise.resolve(response(source("one"))))
  await player.playTrack(track("one"))
  player.setDriver({ play: () => { throw new Error("removed player") }, pause: () => { throw new Error("removed player") }, seek: () => { throw new Error("removed player") } })
  await player.play()
  assert.match(player.state.playbackError, /start audio/)
  assert.doesNotThrow(() => player.pause())
  assert.doesNotThrow(() => player.seek(10))
  assert.doesNotThrow(() => player.stop())
})

test("source and radio requests time out instead of leaving permanent loading", async () => {
  const never = (_url, options) => new Promise((_resolve, reject) => options.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true }))
  const player = controller(never, { requestTimeout: 10, radioTimeout: 10 })
  assert.equal(await player.playTrack(track("one")), false)
  assert.equal(player.state.resolving, false)
  assert.match(player.state.playbackError, /too long/)
  player.update({ currentTrack: track("one") })
  player.setAutoplay(true)
  await player.ensureRadio()
  assert.equal(player.state.radioLoading, false)
  assert.match(player.state.radioError, /too long/)
})

test("an interrupted navigation can retry without replaying completed selections", async () => {
  const pending = []
  const player = controller(() => new Promise(resolve => pending.push(resolve)))
  const first = player.playNavigationTrack(track("one"), "route-one", {})
  await tick()
  player.cancelRequests()
  const second = player.playNavigationTrack(track("one"), "route-one", {})
  await tick()
  pending[1](response(source("one")))
  assert.equal(await second, true)
  pending[0](response(source("one")))
  assert.equal(await first, false)
  assert.equal(await player.playNavigationTrack(track("one"), "route-one", {}), false)
})

test("API validation errors are converted to renderable messages", async () => {
  const { apiErrorMessage } = await import("../src/utils.js")
  assert.equal(apiErrorMessage({ detail: [{ msg: "Password is too long", input: "secret" }] }), "Password is too long")
  assert.equal(apiErrorMessage({ detail: {} }, "Try again"), "Try again")
  assert.equal(apiErrorMessage(null, "Try again"), "Try again")
})

test("invalid source payloads cannot replace a playing track", async () => {
  const player = controller(url => Promise.resolve(response(url.includes("track_id=bad") ? { type: "youtube", url: {} } : source("good"))))
  await player.playTrack(track("good"))
  assert.equal(await player.playTrack(track("bad")), false)
  assert.equal(player.state.currentTrack.id, "good")
})

test("losing authentication clears a pending radio loading indicator", async () => {
  let finish
  const player = controller(url => url === "/radio" ? new Promise(resolve => { finish = resolve }) : Promise.resolve(response(source("one"))))
  await player.playTrack(track("one"))
  player.setAutoplay(true)
  await tick()
  const pending = player.radioRequest
  player.setToken("", "")
  assert.equal(player.state.radioLoading, false)
  finish(response({ tracks: [track("old")] }))
  await pending
  assert.equal(player.state.playbackQueue.some(track => track.id === "old"), false)
})

test("autoplay audit: a playable song after three missing tracks is reached", async () => {
  const player = controller(url => Promise.resolve(response(url.includes("track_id=missing") ? {} : source("available"), url.includes("track_id=missing") ? 404 : 200)))
  const queue = [track("seed"), track("missing1"), track("missing2"), track("missing3"), track("available")]
  await player.playTrack(queue[0], { queue, index: 0 })
  await tick()
  assert.equal(await player.ended(), true)
  assert.equal(player.state.currentTrack.id, "available")
  assert.equal(player.state.playbackError, "")
})

test("autoplay audit: retry does not get trapped on the same missing songs", async () => {
  const player = controller(url => Promise.resolve(response(url.includes("track_id=missing") ? {} : source("available"), url.includes("track_id=missing") ? 404 : 200)))
  const queue = [track("seed"), ...Array.from({ length: 13 }, (_, index) => track(`missing${index}`)), track("available")]
  await player.playTrack(queue[0], { queue, index: 0 })
  await tick()
  if (!await player.ended()) assert.equal(await player.retry(), true)
  assert.equal(player.state.currentTrack.id, "available")
})

test("autoplay audit: pausing during radio loading stays paused", async () => {
  let finishRadio
  let plays = 0
  let radioCalls = 0
  const player = controller(url => url === "/radio" && ++radioCalls === 1 ? new Promise(resolve => { finishRadio = resolve }) : Promise.resolve(response(url === "/radio" ? { tracks: [] } : source("seed"))))
  player.setDriver({ play: () => { plays += 1 }, pause: () => {}, seek: () => {} })
  await player.playTrack(track("seed"), { queue: [track("seed")], index: 0 })
  player.reportPlaying()
  player.setAutoplay(true)
  await tick()
  const pending = player.ended()
  player.pause()
  finishRadio(response({ tracks: [track("related")] }))
  await pending
  player.reportReady()
  await tick()
  assert.equal(player.shouldPlay, false)
  assert.equal(plays, 0)
})

test("autoplay audit: empty radio has a visible retry action instead of replaying the ended song", async () => {
  const player = controller(url => Promise.resolve(response(url === "/radio" ? { tracks: [] } : source("seed"))))
  await player.playTrack(track("seed"), { queue: [track("seed")], index: 0 })
  player.setAutoplay(true)
  await player.ensureRadio()
  assert.equal(await player.ended(), false)
  assert.equal(player.state.buffering, false)
  assert.equal(player.shouldPlay, false)
  assert.match(player.state.playbackError, /matching|radio/i)
})

test("autoplay audit: transient source errors keep the next song available for retry", async () => {
  const requests = []
  let unavailable = true
  const player = controller(url => {
    requests.push(url)
    return Promise.resolve(response(source("next"), url.includes("track_id=next") && unavailable ? 503 : 200))
  })
  const queue = [track("seed"), track("next"), track("later")]
  await player.playTrack(queue[0], { queue, index: 0 })
  await tick()
  requests.length = 0
  assert.equal(await player.ended(), false)
  assert.equal(requests.some(url => url.includes("track_id=later")), false)
  assert.equal(player.state.playbackQueue[1].id, "next")
  unavailable = false
  assert.equal(await player.retry(), true)
  assert.equal(player.state.currentTrack.id, "next")
})

test("autoplay audit: a stale play rejection cannot overwrite a newer playing song", async () => {
  let rejectPlay
  const player = controller(() => Promise.resolve(response(source("song"))))
  player.setDriver({ play: () => new Promise((_resolve, reject) => { rejectPlay = reject }), pause: () => {}, seek: () => {} })
  await player.playTrack(track("one"))
  const pending = player.play()
  await tick()
  await player.playTrack(track("two"))
  player.reportPlaying()
  rejectPlay(new Error("Old media element was removed"))
  await pending
  assert.equal(player.state.playbackError, "")
  assert.equal(player.state.playing, true)
})

test("autoplay audit: malformed YouTube URLs are rejected before a permanent spinner", async () => {
  const player = controller(() => Promise.resolve(response({ type: "youtube", url: "https://www.youtube.com/embed/short", duration: 200 })))
  assert.equal(await player.playTrack(track("broken")), false)
  assert.equal(player.state.resolving, false)
  assert.equal(player.state.buffering, false)
})

test("autoplay audit: browser autoplay denial leaves a working Play button", async () => {
  let blocked = true
  let plays = 0
  const player = controller(() => Promise.resolve(response(source("one"))))
  player.setDriver({ play: () => { plays += 1; return blocked ? Promise.reject(new DOMException("Gesture required", "NotAllowedError")) : Promise.resolve() }, pause: () => {}, seek: () => {} })
  await player.playTrack(track("one"))
  await player.play()
  assert.equal(player.state.buffering, false)
  assert.equal(player.shouldPlay, false)
  assert.match(player.state.playbackNotice, /Tap Play/)
  blocked = false
  await player.toggle()
  assert.equal(plays, 2)
  assert.equal(player.shouldPlay, true)
})

test("search audit: the first failed search can retry the requested song", async () => {
  let available = false
  const player = controller(() => Promise.resolve(response(source("searched"), available ? 200 : 404)))
  assert.equal(await player.playTrack(track("searched")), false)
  assert.equal(player.state.currentTrack, null)
  available = true
  assert.equal(await player.retry(), true)
  assert.equal(player.state.currentTrack.id, "searched")
})

test("search audit: retry targets the failed search instead of the old playing song", async () => {
  let available = false
  const player = controller(url => Promise.resolve(response(source(url.includes("track_id=searched") ? "searched" : "old"), url.includes("track_id=searched") && !available ? 404 : 200)))
  await player.playTrack(track("old"))
  assert.equal(await player.playTrack(track("searched")), false)
  assert.equal(player.state.currentTrack.id, "old")
  available = true
  assert.equal(await player.retry(), true)
  assert.equal(player.state.currentTrack.id, "searched")
})

test("search audit: a retried search route stays completed when revisited", async () => {
  let available = false
  const player = controller(() => Promise.resolve(response(source("searched"), available ? 200 : 404)))
  assert.equal(await player.playNavigationTrack(track("searched"), "search-route", {}), false)
  available = true
  assert.equal(await player.retry(), true)
  await player.playTrack(track("other"))
  assert.equal(await player.playNavigationTrack(track("searched"), "search-route", {}), false)
  assert.equal(player.state.currentTrack.id, "other")
})

test("search audit: Play resumes a failed search after the old song is paused", async () => {
  let available = false
  const player = controller(url => Promise.resolve(response(source("song"), url.includes("track_id=searched") && !available ? 404 : 200)))
  await player.playTrack(track("old"))
  player.reportPlaying()
  assert.equal(await player.playTrack(track("searched")), false)
  player.pause()
  available = true
  assert.equal(await player.play(), true)
  assert.equal(player.state.currentTrack.id, "searched")
})

test("search audit: late readiness from the old song cannot erase a failed search", async () => {
  let plays = 0
  const player = controller(url => Promise.resolve(response(source("old"), url.includes("track_id=searched") ? 404 : 200)))
  player.setDriver({ play: () => { plays += 1 }, pause: () => {}, seek: () => {} })
  await player.playTrack(track("old"))
  player.reportPlaying()
  await player.playTrack(track("searched"))
  const error = player.state.playbackError
  player.reportReady()
  player.reportPlaying()
  await tick()
  assert.equal(player.state.playbackError, error)
  assert.equal(player.state.failedTrack.id, "searched")
  assert.equal(plays, 0)
})

test("autoplay audit: a radio retry excludes tracks confirmed unavailable", async () => {
  const missing = Array.from({ length: 12 }, (_, index) => track(`missing${index}`))
  const exclusions = []
  const player = controller((url, options) => {
    if (url === "/radio") {
      const excluded = JSON.parse(options.body).exclude
      exclusions.push(excluded)
      const fresh = missing.filter(track => !excluded.includes(track.id))
      return Promise.resolve(response({ tracks: fresh.length ? fresh : [track("available")] }))
    }
    return Promise.resolve(response(source("song"), url.includes("track_id=missing") ? 404 : 200))
  })
  await player.playTrack(track("seed"), { queue: [track("seed")], index: 0 })
  player.setAutoplay(true)
  await player.ensureRadio()
  assert.equal(await player.ended(), false)
  assert.equal(await player.retry(), true)
  assert.equal(player.state.currentTrack.id, "available")
  assert.ok(exclusions.some(ids => missing.every(track => ids.includes(track.id))))
})

test("feedback refresh keeps the current audio and original queue intact", async () => {
  const player = controller(url => Promise.resolve(response(url === "/radio" ? { tracks: [track("radio")] } : source("seed"))))
  let pauses = 0
  player.setDriver({ play: () => {}, pause: () => { pauses += 1 }, seek: () => {} })
  const queue = [track("seed"), track("chosen")]
  await player.playTrack(queue[0], { queue, index: 0 })
  player.reportPlaying()
  player.setAutoplay(true)
  await player.ensureRadio()
  const revision = player.state.sourceRevision
  const audio = player.state.audioUrl
  player.refreshRadio()
  assert.deepEqual(player.state.playbackQueue.map(trackKey), ["seed", "chosen"])
  assert.equal(player.state.sourceRevision, revision)
  assert.equal(player.state.audioUrl, audio)
  assert.equal(player.state.playing, true)
  assert.equal(pauses, 0)
})
