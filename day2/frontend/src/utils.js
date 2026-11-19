export function extractArtistAndTitle(rawTitle, fallbackArtist) {
  let title = String(rawTitle || "").trim()
  let artist = String(fallbackArtist || "").trim()

  const dashIndex = title.indexOf(" - ")
  if (!artist && dashIndex !== -1) {
    const artistPart = title.slice(0, dashIndex)
    const firstArtist = artistPart.split(",")[0].trim()
    if (firstArtist) {
      artist = firstArtist
    }
    title = title.slice(dashIndex + 3)
  }

  if (artist) {
    const escapedArtist = artist.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    title = title.replace(new RegExp(`^${escapedArtist}\\s+-\\s+`, "i"), "")
  }
  // Remove provider decorations and credits, preserving words in the song title.
  title = title.replace(/\s*[([](?:official\s+)?(?:audio|video|music video|lyrics?|visualizer|feat\.?\s+[^)\]]+|ft\.?\s+[^)\]]+)[)\]]\s*/gi, " ")
  title = title.replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.+$/i, "")

  title = title
    .replace(/\s{2,}/g, " ")
    .trim()
    .replace(/^[-,\s]+|[-,\s]+$/g, "")

  return { artist, title }
}

export function parseSyncedLyrics(value) {
  const source = String(value || "")
  const offsetMatch = source.match(/^\s*\[offset:([+-]?\d+)\]\s*$/im)
  const offsetSeconds = Number(offsetMatch?.[1] || 0) / 1000
  const timestampPattern = /\[(\d{1,3}):(\d{1,2}(?:\.\d{1,3})?)\]/g
  const lines = []

  for (const rawLine of source.split(/\r?\n/)) {
    const timestamps = [...rawLine.matchAll(timestampPattern)]
    if (!timestamps.length) continue
    const text = rawLine
      .replace(timestampPattern, "")
      .replace(/<\d{1,3}:\d{1,2}(?:\.\d{1,3})?>/g, "")
      .trim()
    if (!text) continue

    for (const [, minutes, seconds] of timestamps) {
      const time = Math.max(0, Number(minutes) * 60 + Number(seconds) + offsetSeconds)
      if (Number.isFinite(time)) lines.push({ time, text })
    }
  }

  lines.sort((left, right) => left.time - right.time)
  return lines.filter((line, index) => {
    const previous = lines[index - 1]
    return !previous || previous.time !== line.time || previous.text !== line.text
  })
}

export function apiErrorMessage(data, fallback = "Something went wrong. Please try again.") {
  const detail = data?.detail
  if (typeof detail === "string" && detail) return detail.slice(0, 500)
  if (Array.isArray(detail)) {
    const messages = detail.slice(0, 3).map(item => typeof item?.msg === "string" ? item.msg : "").filter(Boolean)
    if (messages.length) return messages.join(" ").slice(0, 500)
  }
  return typeof data?.message === "string" && data.message ? data.message.slice(0, 500) : fallback
}
