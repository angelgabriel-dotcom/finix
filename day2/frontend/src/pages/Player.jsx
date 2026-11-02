import { useLocation, useNavigate } from "react-router-dom"
import { useEffect, useRef, useState } from "react"
import { useMusic } from "../music_context"
import { useAuth } from "../auth_context"
import { API_BASE_URL } from "../api"
import "./Player.css"

async function warmHlsStart(manifestUrl) {
  const response = await fetch(manifestUrl, { cache: "force-cache" })
  if (!response.ok) throw new Error("Could not preload HLS manifest")
  const manifest = await response.text()
  const initMatch = manifest.match(/#EXT-X-MAP:[^\n]*URI="([^"]+)"/)
  const firstSegment = manifest.split(/\r?\n/).find(line => line.trim() && !line.startsWith("#"))
  const assets = [initMatch?.[1], firstSegment].filter(Boolean).map(path => new URL(path, manifestUrl).href)
  await Promise.all(assets.map(async url => {
    const asset = await fetch(url, { cache: "force-cache" })
    if (!asset.ok) throw new Error("Could not preload HLS segment")
    await asset.arrayBuffer()
  }))
}

function getPlaybackSource(track, artistName, cache, requests, token, warm = false) {
  const query = `${artistName} ${track.title}`
  const key = String(track.id || query)
  if (cache.has(key)) return Promise.resolve(cache.get(key))
  if (requests.has(key)) return requests.get(key)

  const params = new URLSearchParams({ query })
  if (track.id) params.set("track_id", String(track.id))
  if (Number(track.duration) > 0) params.set("duration", String(track.duration))
  const pending = fetch(`${API_BASE_URL}/resolve-track?${params}`, {
    headers: { Authorization: `Bearer ${token}` },
  })
    .then(response => {
      if (!response.ok) throw new Error("Track source lookup failed")
      return response.json()
    })
    .then(source => {
      if (!source.url || !source.type) throw new Error("No playable source was found")
      cache.set(key, source)
      while (cache.size > 3) cache.delete(cache.keys().next().value)
      if (warm && source.type === "hls") void warmHlsStart(source.url).catch(() => {})
      return source
    })
    .finally(() => requests.delete(key))
  requests.set(key, pending)
  return pending
}

function PlayIcon() {
  return <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3.6c0-.5.55-.8.98-.52l6.08 4.1a1 1 0 0 1 0 1.64l-6.08 4.1A.63.63 0 0 1 5 12.4V3.6Z" fill="currentColor" /></svg>
}

function TrackRow({ track, index, onPlay }) {
  return (
    <button className="profile-track-row" onClick={() => onPlay(track)}>
      <span className="profile-track-index">{String(index + 1).padStart(2, "0")}</span>
      <img src={track.image} alt="" loading="lazy" onError={event => { event.currentTarget.style.visibility = "hidden" }} />
      <span className="profile-track-copy"><strong>{track.title}</strong><small>{track.release_date ? `Released ${track.release_date}` : track.artist?.name}</small></span>
      <span className="profile-track-duration">{track.duration ? `${Math.floor(track.duration / 60)}:${String(track.duration % 60).padStart(2, "0")}` : ""}</span>
      <span className="profile-track-play"><PlayIcon /></span>
    </button>
  )
}

export default function Player() {
  const { state } = useLocation()
  const artist = state?.artist
  const requestedSong = state?.song
  const requestedSongId = requestedSong?.id
  const requestedSongTitle = requestedSong?.title
  const requestedSongDuration = requestedSong?.duration
  const navigate = useNavigate()
  const { token } = useAuth()
  const { setCurrentArtist, setAudioUrl, setCurrentSongTitle, setPlaybackError, setPlaybackNotice, setPlaybackQueue, setQueueIndex } = useMusic()
  const playRequest = useRef(0)
  const sourceCache = useRef(new Map())
  const sourceRequests = useRef(new Map())
  const [profileResult, setProfileResult] = useState(null)
  const [bioResult, setBioResult] = useState(null)
  const [showAllTrending, setShowAllTrending] = useState(false)
  const [showAllRecent, setShowAllRecent] = useState(false)
  const profileKey = artist ? `${artist.deezerId || artist.id || ""}:${artist.name}` : ""
  const suggestionStorageKey = `finix-profile-picks:${profileKey}`
  const profile = profileResult?.key === profileKey ? profileResult.data : null
  const loading = Boolean(artist?.name) && !profile
  const loadError = profileResult?.key === profileKey && profileResult.error
  const bioName = profile?.artist?.name || artist?.name || ""
  const bioInfo = bioResult?.key === profileKey ? bioResult.data : null
  const bioLoading = Boolean(bioName) && !bioInfo

  useEffect(() => {
    sourceCache.current.clear()
    sourceRequests.current.clear()
  }, [token])

  useEffect(() => {
    if (!artist?.name) {
      navigate("/home", { replace: true })
      return undefined
    }
    const controller = new AbortController()
    const params = new URLSearchParams({ name: artist.name })
    if (artist.image) params.set("artist_image", artist.image)
    let previousPicks = { trending: [], recent: [] }
    try {
      previousPicks = JSON.parse(localStorage.getItem(suggestionStorageKey) || "{}")
    } catch {
      // A missing or malformed preference should not block the artist profile.
    }
    if (!previousPicks || typeof previousPicks !== "object") {
      previousPicks = { trending: [], recent: [] }
    }
    const previouslySeen = [...new Set([
      ...(Array.isArray(previousPicks.trending) ? previousPicks.trending : []),
      ...(Array.isArray(previousPicks.recent) ? previousPicks.recent : []),
    ].map(String))].slice(-300)
    if (previouslySeen.length) {
      const exclusions = previouslySeen.join(",")
      params.set("trending_exclude", exclusions)
      params.set("recent_exclude", exclusions)
    }
    const deezerId = artist.deezerId || (String(artist.id || "").match(/^\d+$/) ? artist.id : "")
    if (deezerId) params.set("artist_id", deezerId)

    fetch(`${API_BASE_URL}/artist-profile?${params}`, { signal: controller.signal })
      .then(response => {
        if (!response.ok) throw new Error("Could not load artist profile")
        return response.json()
      })
      .then(data => {
        setProfileResult({ key: profileKey, data, error: false })
        try {
          localStorage.setItem(suggestionStorageKey, JSON.stringify({
            trending: [...new Set([
              ...(Array.isArray(previousPicks.trending) ? previousPicks.trending : []),
              ...(Array.isArray(data.trending) ? data.trending.map(track => String(track.id)) : []),
            ])].slice(-300),
            recent: [...new Set([
              ...(Array.isArray(previousPicks.recent) ? previousPicks.recent : []),
              ...(Array.isArray(data.recent) ? data.recent.map(track => String(track.id)) : []),
            ])].slice(-300),
          }))
        } catch {
          // Suggestions still load when browser storage is unavailable.
        }
      })
      .catch(error => {
        if (error.name !== "AbortError") {
          setProfileResult({
            key: profileKey,
            data: { artist, bio: artist.bio || "", trending: [], recent: [] },
            error: true,
          })
        }
      })

    return () => controller.abort()
  }, [artist, artist?.name, navigate, profileKey, suggestionStorageKey])

  useEffect(() => {
    if (!bioName) return undefined
    const controller = new AbortController()
    fetch(`${API_BASE_URL}/artist-bio?name=${encodeURIComponent(bioName)}`, { signal: controller.signal })
      .then(response => response.ok ? response.json() : { bio: "", bio_source: "" })
      .then(data => setBioResult({ key: profileKey, data }))
      .catch(error => {
        if (error.name !== "AbortError") setBioResult({ key: profileKey, data: { bio: "", bio_source: "" } })
      })
    return () => controller.abort()
  }, [bioName, profileKey])

  useEffect(() => {
    if (!artist?.name || !requestedSongTitle) return undefined
    if (!token) {
      navigate("/login")
      return undefined
    }
    let active = true
    const requestId = ++playRequest.current
    setPlaybackError("")
    setPlaybackNotice("Finding full track…")
    setPlaybackQueue([])
    setQueueIndex(-1)
    setAudioUrl("")
    setCurrentArtist(artist)
    setCurrentSongTitle(requestedSongTitle)
    getPlaybackSource(
      { id: requestedSongId, title: requestedSongTitle, duration: requestedSongDuration },
      artist.name,
      sourceCache.current,
      sourceRequests.current,
      token,
    )
      .then(track => {
        if (!active || requestId !== playRequest.current || !track.url || !track.type) return
        setCurrentArtist(artist)
        setCurrentSongTitle(requestedSongTitle)
        setAudioUrl(track.url, track.type)
        setPlaybackNotice("")
      })
    .catch(() => {
      if (active && requestId === playRequest.current) {
        setPlaybackNotice("")
        setPlaybackError("Could not find a full-length match for this track.")
      }
    })
    return () => { active = false }
  }, [artist, navigate, requestedSongId, requestedSongTitle, requestedSongDuration, setAudioUrl, setCurrentArtist, setCurrentSongTitle, setPlaybackError, setPlaybackNotice, setPlaybackQueue, setQueueIndex, token])

  useEffect(() => {
    if (!requestedSongTitle || !profile) return
    const lists = [profile.trending || [], profile.recent || []]
    const list = lists.find(items => items.some(track => requestedSongId
      ? String(track.id) === String(requestedSongId)
      : track.title === requestedSongTitle))
    if (!list) return
    const index = list.findIndex(track => requestedSongId
      ? String(track.id) === String(requestedSongId)
      : track.title === requestedSongTitle)
    setPlaybackQueue(list)
    setQueueIndex(index)
  }, [profile, requestedSongId, requestedSongTitle, setPlaybackQueue, setQueueIndex])

  const handlePlay = async track => {
    if (!token) {
      navigate("/login")
      return
    }
    const key = String(track.id || track.title)
    const requestId = ++playRequest.current
    setPlaybackError("")
    setPlaybackNotice("Finding full track…")
    setCurrentArtist(profile?.artist || artist)
    setCurrentSongTitle(track.title)
    setAudioUrl("")
    try {
      const artistName = profile?.artist?.name || artist.name
      const result = await getPlaybackSource(track, artistName, sourceCache.current, sourceRequests.current, token)
      if (requestId !== playRequest.current) return
      setAudioUrl(result.url, result.type)
      setPlaybackNotice("")

      const list = trending.some(item => String(item.id) === key) ? trending
        : recent.some(item => String(item.id) === key) ? recent : []
      const index = list.findIndex(item => String(item.id) === key)
      setPlaybackQueue(list)
      setQueueIndex(index)
      const nextTrack = index >= 0 ? list[index + 1] : null
      if (nextTrack) {
        void getPlaybackSource(nextTrack, artistName, sourceCache.current, sourceRequests.current, token, true).catch(() => {})
      }
    } catch {
      if (requestId === playRequest.current) {
        setPlaybackNotice("")
        setPlaybackError("Could not find or start a full-length track. Please try again.")
      }
    }
  }

  const displayedArtist = { ...(artist || {}), ...(profile?.artist || {}) }
  if (!displayedArtist.image) displayedArtist.image = artist?.image || ""
  const trending = profile?.trending || []
  const recent = profile?.recent || []

  return (
    <main className="artist-profile-page">
      <header className="artist-profile-topbar">
        <button className="profile-back" onClick={() => navigate(-1)} aria-label="Go back">← <span>Back</span></button>
        <button className="profile-brand" onClick={() => navigate("/home")}><span className="profile-brand-mark"><i /><i /><i /><i /></span>Finix</button>
        <span className="profile-topbar-note">ARTIST PROFILE</span>
      </header>

      <section className="artist-profile-hero" style={displayedArtist.image ? { "--profile-image": `url("${displayedArtist.image}")` } : undefined}>
        <div className="profile-hero-art"><img src={displayedArtist.image} alt="" onError={event => { event.currentTarget.style.visibility = "hidden" }} /></div>
        <div className="profile-hero-copy">
          <span className="profile-verified"><i /> ARTIST PROFILE</span>
          <h1>{displayedArtist.name || artist?.name || "Artist"}</h1>
          <p>{displayedArtist.fans ? `${Number(displayedArtist.fans).toLocaleString()} fans on Deezer` : "Explore the music and story"}</p>
          <button className="profile-play-button" onClick={() => trending[0] && handlePlay(trending[0])} disabled={!trending.length}><PlayIcon /> Play top track</button>
        </div>
        <div className="profile-hero-shade" />
      </section>

      <div className="artist-profile-content">
        <section className="artist-bio-section">
          <div className="profile-section-heading"><div><span>THE STORY</span><h2>About {displayedArtist.name || artist?.name}</h2></div></div>
          {bioInfo?.bio || profile?.bio ? <p className="artist-bio-copy">{bioInfo?.bio || profile?.bio}</p> : <p className="artist-bio-copy artist-bio-empty">{bioLoading ? "Finding the story behind the music…" : "A bio isn’t available for this artist yet. Explore their music below."}</p>}
          <div className="artist-profile-links">
            {(bioInfo?.bio_source || profile?.bio_source) && <a className="artist-source-link" href={bioInfo?.bio_source || profile?.bio_source} target="_blank" rel="noreferrer">Biography source: Wikipedia ↗</a>}
            {profile?.artist?.link && <a className="artist-source-link" href={profile.artist.link} target="_blank" rel="noreferrer">View artist on Deezer ↗</a>}
          </div>
        </section>

        <section className="artist-music-section">
          <div className="profile-section-heading"><div><span>WHAT’S MOVING</span><h2>Trending music</h2></div><span className="profile-section-note">{profile?.trending_source === "local-chart" ? "CHART PICKS" : "TOP TRACKS"}</span></div>
          {loading && <p className="profile-loading">Loading the artist’s top tracks…</p>}
          {!loading && trending.length > 0 && <>
            <div className="profile-track-list">{trending.slice(0, showAllTrending ? trending.length : 5).map((track, index) => <TrackRow key={`trend-${track.id}`} track={track} index={index} onPlay={handlePlay} />)}</div>
            {trending.length > 5 && <button className="profile-show-more" onClick={() => setShowAllTrending(value => !value)}>{showAllTrending ? "Show less" : `Show all ${trending.length} top tracks`}</button>}
          </>}
          {!loading && !trending.length && <p className="profile-loading">{loadError ? "Top tracks are unavailable right now." : "No trending tracks found."}</p>}
        </section>

        <section className="artist-music-section recent-music-section">
          <div className="profile-section-heading"><div><span>{profile?.recent_source === "top-tracks" ? "MORE TO EXPLORE" : "FRESH FROM THE CATALOG"}</span><h2>{profile?.recent_source === "top-tracks" ? "More top tracks" : "Recent music"}</h2></div><span className="profile-section-note">{profile?.recent_source === "top-tracks" ? "POPULAR TRACKS" : "NEWEST RELEASES"}</span></div>
          {loading && <p className="profile-loading">Finding recent releases…</p>}
          {!loading && recent.length > 0 && <>
            <div className="profile-track-list">{recent.slice(0, showAllRecent ? recent.length : 5).map((track, index) => <TrackRow key={`recent-${track.id}`} track={track} index={index} onPlay={handlePlay} />)}</div>
            {recent.length > 5 && <button className="profile-show-more" onClick={() => setShowAllRecent(value => !value)}>{showAllRecent ? "Show less" : "Show all recent releases"}</button>}
          </>}
          {!loading && !recent.length && <p className="profile-loading">{loadError ? "Recent music is unavailable right now." : "No recent music found."}</p>}
        </section>
        <footer className="profile-footer"><span>FINIX · MADE FOR LISTENING</span><button onClick={() => navigate("/home")}>Back to your music</button></footer>
      </div>
    </main>
  )
}
