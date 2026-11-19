export function record(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {}
}

export function text(value, limit = 300) {
  return typeof value === "string" ? value.trim().slice(0, limit) : ""
}

export function finiteTime(value, fallback = 0) {
  const number = typeof value === "number" || typeof value === "string" && value.trim() ? Number(value) : NaN
  return Number.isFinite(number) && number >= 0 && number <= 86400 ? number : fallback
}

export function artworkUrl(value) {
  if (typeof value !== "string" || !value.trim()) return ""
  try {
    const url = new URL(value, globalThis.location?.origin || "http://localhost")
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url.href : ""
  } catch { return "" }
}

function identifier(value) {
  const id = typeof value === "string" || typeof value === "number" && Number.isFinite(value) ? String(value) : ""
  return /^[A-Za-z0-9_-]{1,80}$/.test(id) ? id : ""
}

export function normalizeArtist(value, fallback) {
  const artist = record(value)
  const base = record(fallback)
  const id = identifier(artist.id) || identifier(base.id)
  const deezerId = identifier(artist.deezerId || base.deezerId || id)
  const fans = Number(artist.fans ?? base.fans)
  return { ...base, ...artist, id, name: text(artist.name) || text(base.name),
    image: artworkUrl(artist.image) || artworkUrl(base.image),
    deezerId: /^\d+$/.test(deezerId) ? deezerId : "", bio: text(artist.bio || base.bio, 2000),
    fans: Number.isFinite(fans) && fans > 0 ? fans : 0, link: artworkUrl(artist.link || base.link),
  }
}

export function normalizeTrack(value, fallbackArtist) {
  const track = record(value)
  const artist = normalizeArtist(track.artist, fallbackArtist)
  const title = text(track.title)
  if (!title || !artist.name) return null
  return { ...track, id: identifier(track.id), artist, title, duration: finiteTime(track.duration),
    image: artworkUrl(track.image), album_title: text(track.album_title), release_date: text(track.release_date),
    recommendation_kind: text(track.recommendation_kind), recommendation_reason: text(track.recommendation_reason),
  }
}

export function normalizeTracks(value, artist) {
  return Array.isArray(value) ? value.slice(0, 500).map(track => normalizeTrack(track, artist)).filter(Boolean) : []
}

export function normalizeArtists(value) {
  return Array.isArray(value) ? value.slice(0, 100).map(artist => normalizeArtist(artist)).filter(artist => artist.name) : []
}

export function normalizeHistory(value) {
  if (!Array.isArray(value)) return []
  return value.slice(0, 10).flatMap(item => {
    if (item?.kind === "track") {
      const track = normalizeTrack({ ...item, title: item.title || item.name })
      return track ? [{ ...track, kind: "track", name: track.title }] : []
    }
    if (item?.kind === "artist") {
      const artist = normalizeArtist(item.artist || item)
      return artist.name ? [{ kind: "artist", id: artist.id, name: artist.name, image: artist.image, artist }] : []
    }
    return []
  })
}
