import { useLocation, useNavigate } from "react-router-dom"
import { useEffect, useMemo, useState } from "react"
import { useMusic } from "../music_context"
import { useAuth } from "../auth_context"
import { API_BASE_URL } from "../api"
import TrackFeedback from "../components/track_feedback"
import { normalizeArtist, normalizeTrack, normalizeTracks, text, artworkUrl, record } from "../track_data"
import "./Player.css"

function PlayIcon() {
  return <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3.6c0-.5.55-.8.98-.52l6.08 4.1a1 1 0 0 1 0 1.64l-6.08 4.1A.63.63 0 0 1 5 12.4V3.6Z" fill="currentColor" /></svg>
}

function TrackRow({ track, index, onPlay }) {
  return (
    <div className="profile-track-item"><button className="profile-track-row" onClick={() => onPlay(track)}>
      <span className="profile-track-index">{String(index + 1).padStart(2, "0")}</span>
      <img src={track.image} alt="" loading="lazy" onError={event => { event.currentTarget.style.visibility = "hidden" }} />
      <span className="profile-track-copy"><strong>{track.title}</strong><small>{track.release_date ? `Released ${track.release_date}` : track.artist?.name}</small></span>
      <span className="profile-track-duration">{track.duration ? `${Math.floor(track.duration / 60)}:${String(track.duration % 60).padStart(2, "0")}` : ""}</span>
      <span className="profile-track-play"><PlayIcon /></span>
    </button><TrackFeedback track={track} /></div>
  )
}

export default function Player() {
  const { state, key: navigationKey } = useLocation()
  const artist = useMemo(() => normalizeArtist(state?.artist), [state?.artist])
  const requestedQueue = useMemo(() => state?.queue === undefined ? undefined : normalizeTracks(state.queue, artist), [state, artist])
  const requestedSong = useMemo(() => normalizeTrack(state?.song, artist), [state?.song, artist])
  const requestedSongId = requestedSong?.id
  const requestedSongTitle = requestedSong?.title
  const requestedSongDuration = requestedSong?.duration
  const navigate = useNavigate()
  const { token } = useAuth()
  const { playTrack, setQueue, currentTrack, pendingTrack, failedTrack, resolving, buffering, playbackError, playbackNotice, controller } = useMusic()
  const [profileResult, setProfileResult] = useState(null)
  const [bioResult, setBioResult] = useState(null)
  const [showAllTrending, setShowAllTrending] = useState(false)
  const [showAllRecent, setShowAllRecent] = useState(false)
  const [profileRequestVersion, setProfileRequestVersion] = useState(0)
  const profileKey = artist ? `${artist.deezerId || artist.id || ""}:${artist.name}` : ""
  const suggestionStorageKey = `finix-profile-picks:${profileKey}`
  const profile = profileResult?.key === profileKey ? profileResult.data : null
  const loading = Boolean(artist?.name) && !profile
  const loadError = profileResult?.key === profileKey && profileResult.error
  const bioName = profile?.artist?.name || artist?.name || ""
  const bioInfo = bioResult?.key === profileKey ? bioResult.data : null
  const bioLoading = Boolean(bioName) && !bioInfo

  useEffect(() => {
    if (!artist?.name) {
      navigate("/home", { replace: true })
      return undefined
    }
    const controller = new AbortController()
    let timedOut = false
    let cancelled = false
    const timeout = window.setTimeout(() => { timedOut = true; controller.abort() }, 15000)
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
    if (/^\d+$/.test(String(deezerId))) params.set("artist_id", deezerId)

    fetch(`${API_BASE_URL}/artist-profile?${params}`, { signal: controller.signal })
      .then(response => {
        if (!response.ok) throw new Error("Could not load artist profile")
        return response.json()
      })
      .then(payload => {
        if (controller.signal.aborted) return
        const raw = record(payload)
        const data = { ...raw, artist: normalizeArtist(raw.artist, artist), trending: normalizeTracks(raw.trending, artist), recent: normalizeTracks(raw.recent, artist), bio: text(raw.bio, 2000), bio_source: artworkUrl(raw.bio_source) }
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
        if (!cancelled && (error.name !== "AbortError" || timedOut)) {
          setProfileResult({
            key: profileKey,
            data: { artist, bio: artist.bio || "", trending: [], recent: [] },
            error: true,
          })
        }
      }).finally(() => window.clearTimeout(timeout))

    return () => { cancelled = true; window.clearTimeout(timeout); controller.abort() }
  }, [artist, artist?.name, navigate, profileKey, suggestionStorageKey, profileRequestVersion])

  useEffect(() => {
    if (!bioName) return undefined
    const controller = new AbortController()
    fetch(`${API_BASE_URL}/artist-bio?name=${encodeURIComponent(bioName)}`, { signal: controller.signal })
      .then(response => response.ok ? response.json() : { bio: "", bio_source: "" })
      .then(data => { if (!controller.signal.aborted) setBioResult({ key: profileKey, data: { bio: text(data?.bio, 2000), bio_source: artworkUrl(data?.bio_source) } }) })
      .catch(error => {
        if (error.name !== "AbortError") setBioResult({ key: profileKey, data: { bio: "", bio_source: "" } })
      })
    return () => controller.abort()
  }, [bioName, profileKey])

  useEffect(() => {
    if (!artist?.name || !requestedSongTitle) return
    if (!token) { navigate("/login"); return }
    void controller.playNavigationTrack({ id: requestedSongId, title: requestedSongTitle, duration: requestedSongDuration, artist }, navigationKey, { queue: requestedQueue || [], index: requestedQueue?.findIndex(track => String(track.id) === String(requestedSongId)) ?? -1 })
  }, [artist, navigate, requestedSongId, requestedSongTitle, requestedSongDuration, requestedQueue, token, controller, navigationKey])

  useEffect(() => {
    if (!requestedSongTitle || !profile || requestedQueue?.length) return
    const list = [profile.trending || [], profile.recent || []].find(items => items.some(track => requestedSongId
      ? String(track.id) === String(requestedSongId) : track.title === requestedSongTitle))
    if (!list) return
    const index = list.findIndex(track => requestedSongId ? String(track.id) === String(requestedSongId) : track.title === requestedSongTitle)
    setQueue(list, index, { id: requestedSongId, title: requestedSongTitle, artist })
  }, [profile, requestedSongId, requestedSongTitle, requestedQueue, artist, setQueue, currentTrack])

  const handlePlay = track => {
    if (!token) { navigate("/login"); return }
    const list = (profile?.trending || []).some(item => String(item.id) === String(track.id)) ? profile.trending : profile?.recent || []
    const index = list.findIndex(item => String(item.id) === String(track.id))
    void playTrack(track, { artist: profile?.artist || artist, queue: list, index })
  }

  const displayedArtist = { ...(artist || {}), ...(profile?.artist || {}) }
  const loadingTrack = pendingTrack || failedTrack || (buffering ? currentTrack : null)
  const showPlaybackStatus = loadingTrack?.artist?.name.toLowerCase() === displayedArtist.name?.toLowerCase()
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
        {showPlaybackStatus && <div className="profile-playback-status" role={failedTrack ? "alert" : "status"}>
          <div><strong>{loadingTrack.title}</strong><span>{resolving ? "Getting your song ready…" : playbackError || playbackNotice || "Loading audio…"}</span></div>
          {failedTrack && <button type="button" onClick={controller.retry}>Retry song</button>}
        </div>}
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
          {loadError && <button className="profile-retry-button" type="button" onClick={() => { setProfileResult(null); setProfileRequestVersion(value => value + 1) }}>Retry artist</button>}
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
