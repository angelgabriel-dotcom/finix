import { API_BASE_URL } from "./api.js"
import { apiErrorMessage } from "./utils.js"

const emptyState = () => ({ preferences: [], pending: false, toast: null, version: 0 })
function validPreference(value) {
  return value && ["track", "artist", "style"].includes(value.scope) && typeof value.target === "string" && [-1, 0, 1].includes(value.value) && typeof value.revision === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(value.revision)
}
export class FeedbackClient {
  constructor({ fetcher = (...args) => fetch(...args), baseUrl = API_BASE_URL, timeout = 12000 } = {}) {
    this.fetcher = fetcher; this.baseUrl = baseUrl; this.timeout = timeout
    this.state = emptyState(); this.listeners = new Set(); this.controllers = new Set(); this.generation = 0
    this.token = ""; this.email = ""
    this.subscribe = listener => { this.listeners.add(listener); return () => this.listeners.delete(listener) }
    this.getSnapshot = () => this.state
  }
  update(patch) { this.state = { ...this.state, ...patch }; for (const listener of this.listeners) listener() }
  setAuth(token, email) {
    if (this.token === token && this.email === email) return
    this.generation += 1; for (const controller of this.controllers) controller.abort(); this.controllers.clear()
    this.token = token; this.email = email; this.update(emptyState())
  }
  async request(path, body) {
    if (!this.token) throw new Error("Sign in to personalize your music.")
    const controller = new AbortController(); this.controllers.add(controller)
    const timeout = setTimeout(() => controller.abort(), this.timeout)
    try {
      const response = await this.fetcher(this.baseUrl + path, { method: body ? "POST" : "GET", signal: controller.signal,
        headers: { Authorization: `Bearer ${this.token}`, ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })
      const data = await response.json()
      if (!response.ok) throw new Error(apiErrorMessage(data, "Your preference could not be saved. Try again."))
      return data
    } catch (error) {
      if (error?.name === "AbortError") throw new Error("This took too long. Try again.", { cause: error })
      throw error
    } finally { clearTimeout(timeout); this.controllers.delete(controller) }
  }
  async options(trackId) {
    const generation = this.generation
    const version = this.state.version
    const data = await this.request("/recommendation-feedback?" + new URLSearchParams({ track_id: trackId }))
    if (generation !== this.generation) return null
    if (version === this.state.version) this.update({ preferences: Array.isArray(data?.preferences) ? data.preferences.filter(validPreference) : [] })
    return { available_scopes: Array.isArray(data?.available_scopes) ? data.available_scopes.filter(scope => ["track", "artist", "style"].includes(scope)) : ["track", "artist"], targets: data?.targets && typeof data.targets === "object" ? data.targets : {} }
  }
  async save({ track, scope, value, expectedRevision, undo = false }) {
    if (this.state.pending) return false
    const generation = this.generation
    this.update({ pending: true })
    try {
      const data = await this.request("/recommendation-feedback", { track_id: track.id, scope, value,
        ...(expectedRevision ? { expected_revision: expectedRevision } : {}) })
      if (generation !== this.generation) return false
      const preference = data?.preference
      if (!validPreference(preference)) throw new Error("Your preference could not be confirmed. Try again.")
      const preferences = this.state.preferences.filter(item => !(item.scope === preference.scope && item.target === preference.target))
      const name = scope === "artist" ? track.artist.name : scope === "style" ? "this style" : track.title
      this.update({ preferences: [...preferences, preference], pending: false, version: this.state.version + 1,
        toast: { message: undo ? "Preference restored" : value > 0 ? `More like ${name}` : value < 0 ? `Less like ${name}` : "Preference cleared",
          undo: undo ? null : { track, scope, value: preference.previous_value ?? 0, expectedRevision: preference.revision } } })
      return true
    } catch (error) {
      if (generation === this.generation) this.update({ pending: false, toast: { message: error.message || "Could not save your preference.", undo: null, error: true } })
      return false
    }
  }
  undo() { const operation = this.state.toast?.undo; return operation ? this.save({ ...operation, undo: true }) : Promise.resolve(false) }
  dismiss() { this.update({ toast: null }) }
  dispose() { this.generation += 1; for (const controller of this.controllers) controller.abort(); this.controllers.clear() }
}
