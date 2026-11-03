export function extractArtistAndTitle(rawTitle, fallbackArtist) {
  let title = rawTitle
  let artist = fallbackArtist

  const dashIndex = title.indexOf(" - ")
  if (dashIndex !== -1) {
    const artistPart = title.slice(0, dashIndex)
    const firstArtist = artistPart.split(",")[0].trim()
    if (firstArtist) {
      artist = firstArtist
    }
    title = title.slice(dashIndex + 3)
  }

  title = title.replace(/\([^)]*\)/g, "")
  title = title.replace(/\[[^\]]*\]/g, "")
  title = title.replace(/\b(feat\.?|ft\.?|featuring)\s+.*/gi, "")
  title = title.replace(/\bwith\s+.*/gi, "")

  const artistRegex = new RegExp(artist.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi")
  title = title.replace(artistRegex, "")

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
