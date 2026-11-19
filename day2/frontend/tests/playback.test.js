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
  const current = player.playTrack(track("new"))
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
  assert.equal(player.state.queueIndex, 2)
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
