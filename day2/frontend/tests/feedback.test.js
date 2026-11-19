import test from "node:test"
import assert from "node:assert/strict"
import { FeedbackClient } from "../src/feedback_client.js"
const track = { id: "one", title: "One", artist: { name: "Artist" } }
const response = (data, status = 200) => ({ ok: status === 200, json: async () => data })
const preference = { scope: "track", target: "one", track_id: "one", value: -1, revision: "revision-1234567890", previous_value: 1 }
function client(fetcher) { const value = new FeedbackClient({ fetcher, baseUrl: "" }); value.setAuth("token", "a"); return value }
test("feedback Undo restores the previous value with a revision guard", async () => {
  const bodies = []
  const value = client((_url, options) => { bodies.push(JSON.parse(options.body)); return Promise.resolve(response({ preference: bodies.length === 1 ? preference : { ...preference, value: 1 } })) })
  assert.equal(await value.save({ track, scope: "track", value: -1 }), true)
  assert.equal(await value.undo(), true)
  assert.equal(bodies[1].value, 1)
  assert.equal(bodies[1].expected_revision, preference.revision)
  assert.equal(value.state.preferences[0].value, 1)
})
test("old-account feedback responses cannot update the new account", async () => {
  let finish
  const value = client(() => new Promise(resolve => { finish = resolve }))
  const pending = value.save({ track, scope: "track", value: -1 })
  value.setAuth("other-token", "b")
  finish(response({ preference }))
  assert.equal(await pending, false)
  assert.deepEqual(value.state.preferences, [])
  assert.equal(value.state.toast, null)
})
test("a stale options response cannot erase a newly saved preference", async () => {
  let finish
  const value = client((_url, options) => options.method === "GET" ? new Promise(resolve => { finish = resolve }) : Promise.resolve(response({ preference })))
  const pending = value.options("one")
  await value.save({ track, scope: "track", value: -1 })
  finish(response({ preferences: [], available_scopes: ["track", "artist"] }))
  await pending
  assert.equal(value.state.preferences[0].value, -1)
})
test("feedback errors leave controls available for a retry", async () => {
  const value = client(() => Promise.resolve(response({ detail: "Latest choice was kept" }, 409)))
  assert.equal(await value.save({ track, scope: "track", value: -1 }), false)
  assert.equal(value.state.pending, false)
  assert.equal(value.state.toast.error, true)
  assert.deepEqual(value.state.preferences, [])
})
test("invalid preference payloads are rejected", async () => {
  const value = client(() => Promise.resolve(response({ preference: { value: -1 } })))
  assert.equal(await value.save({ track, scope: "track", value: -1 }), false)
  assert.deepEqual(value.state.preferences, [])
})
