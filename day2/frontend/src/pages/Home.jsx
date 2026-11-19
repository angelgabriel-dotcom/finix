import { useEffect, useMemo, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import { useAuth } from "../auth_context"
import { useMusic } from "../music_context"
import { useFeedback } from "../feedback_context"
import TrackFeedback from "../components/track_feedback"
import { API_BASE_URL } from "../api"
import { normalizeTracks, normalizeArtists, normalizeHistory } from "../track_data"
import { MobileSidebarBackdrop, MobileSidebarClose, MobileSidebarToggle } from "../components/mobile_sidebar"
import { useMobileSidebar } from "../components/use_mobile_sidebar"
import "./Home.css"

const HISTORY_KEY = "finix_recently_played"
const TRACKS_PER_PAGE = 8

function PlayIcon() {
  return <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3.6c0-.5.55-.8.98-.52l6.08 4.1a1 1 0 0 1 0 1.64l-6.08 4.1A.63.63 0 0 1 5 12.4V3.6Z" fill="currentColor" /></svg>
}

function durationLabel(seconds) {
  const value = Number(seconds)
  return Number.isFinite(value) && value > 0
    ? `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, "0")}`
    : ""
}

function mergeArtists(primary = [], fallback = []) {
  const merged = []
  const seen = new Set()
  for (const artist of [...normalizeArtists(primary), ...normalizeArtists(fallback)]) {
    const key = artist.name?.trim().toLocaleLowerCase()
    if (!key || seen.has(key)) continue
    seen.add(key)
    merged.push(artist)
  }
  return merged
}

function localSearchResults(query, tracks = [], artists = []) {
  const term = query.trim().toLocaleLowerCase()
  if (term.length < 2) return { tracks: [], artists: [] }

  const matchingTracks = tracks
    .filter(track => `${track.title || ""} ${track.artist?.name || ""}`.toLocaleLowerCase().includes(term))
    .sort((left, right) => {
      const leftTitle = (left.title || "").toLocaleLowerCase()
      const rightTitle = (right.title || "").toLocaleLowerCase()
      return Number(rightTitle.startsWith(term)) - Number(leftTitle.startsWith(term))
    })
    .slice(0, 14)

  const trackArtists = matchingTracks.map(track => ({
    id: track.artist?.id || track.artist?.name,
    deezerId: track.artist?.id || "",
    name: track.artist?.name,
    image: track.artist?.image || track.image,
  }))
  const matchingArtists = artists.filter(artist => artist.name?.toLocaleLowerCase().includes(term))

  return {
    tracks: matchingTracks,
    artists: mergeArtists(matchingArtists, trackArtists).slice(0, 6),
  }
}

function readHistory(account) {
  try {
    const saved = JSON.parse(localStorage.getItem(`${HISTORY_KEY}:${account}`) || "[]")
    return normalizeHistory(saved)
  } catch {
    return []
  }
}

function TrackCard({ track, index, onPlay }) {
  return (
    <article className="home-track-card">
      <button className="home-track-cover" onClick={() => onPlay(track)} aria-label={`Play ${track.title}`}>
        <img src={track.image || track.artist?.image} alt="" loading="lazy" onError={event => { event.currentTarget.style.display = "none" }} />
        <span className="home-track-rank">{String(index + 1).padStart(2, "0")}</span>
        {durationLabel(track.duration) && <span className="home-track-duration">{durationLabel(track.duration)}</span>}
        <span className="home-track-play"><PlayIcon /></span>
      </button>
      <button className="home-track-title" onClick={() => onPlay(track)} title={track.title}>{track.title}</button>
      <TrackFeedback track={track} className="card-feedback" />
      <span className="home-track-artist">{track.artist?.name || "Unknown artist"}</span>
      {track.recommendation_kind && <span className="recommendation-tag" title={track.recommendation_reason}>{track.recommendation_kind === "familiar" ? "Familiar sounds" : "A fresh pick"}</span>}
    </article>
  )
}

function ArtistCard({ artist, onOpen }) {
  return (
    <button className="home-artist-card" onClick={() => onOpen(artist)}>
      <span className="home-artist-art">
        <img src={artist.image} alt={artist.name} loading="lazy" onError={event => { event.currentTarget.style.display = "none" }} />
        <span className="home-artist-play"><PlayIcon /></span>
      </span>
      <strong title={artist.name}>{artist.name}</strong>
      <span>Artist</span>
    </button>
  )
}

export default function Home() {
  const { email, logout, token } = useAuth()
  const { version: feedbackVersion } = useFeedback()
  const [tracks, setTracks] = useState([])
  const [artists, setArtists] = useState([])
  const [history, setHistory] = useState(() => readHistory(email))
  const [recommendationResult, setRecommendationResult] = useState(null)
  const [recommendationRefresh, setRecommendationRefresh] = useState(0)
  const [search, setSearch] = useState("")
  const [searchResults, setSearchResults] = useState({ tracks: [], artists: [] })
  const [searchBusy, setSearchBusy] = useState(false)
  const [searchUnavailable, setSearchUnavailable] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchSubmitted, setSearchSubmitted] = useState(false)
  const [activeSuggestion, setActiveSuggestion] = useState(-1)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [page, setPage] = useState(1)
  const searchBoxRef = useRef(null)
  const { sidebarOpen, sidebarRef, triggerRef, openSidebar, closeSidebar } = useMobileSidebar()
  const navigate = useNavigate()
  const { stopPlayback } = useMusic()
  const recommendationKey = `${token}:${recommendationRefresh}:${feedbackVersion}`
  const recommendations = recommendationResult?.key === recommendationKey ? recommendationResult.tracks : []
  const recommendationsLoading = loading || recommendationResult?.key !== recommendationKey

  useEffect(() => {
    let active = true
    fetch(`${API_BASE_URL}/discover-tracks`)
      .then(response => {
        if (!response.ok) throw new Error("Could not load music")
        return response.json()
      })
      .then(data => {
        if (!active) return
        const chart = normalizeTracks(data)
        const byName = new Map()
        chart.forEach(track => {
          if (!byName.has(track.artist.name)) {
            byName.set(track.artist.name, {
              id: track.artist.id || track.artist.name,
              deezerId: track.artist.id || "",
              name: track.artist.name,
              image: track.artist.image || track.image,
            })
          }
        })
        setTracks(chart)
        setArtists([...byName.values()])
        setLoadError(chart.length === 0)
        setLoading(false)
      })
      .catch(() => {
        if (!active) return
        setLoadError(true)
        setLoading(false)
      })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!token || loading) return undefined
    const controller = new AbortController()
    fetch(`${API_BASE_URL}/recommendations?limit=12`, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal })
      .then(response => { if (!response.ok) throw new Error("Recommendations unavailable"); return response.json() })
      .then(data => { if (!controller.signal.aborted) setRecommendationResult({ key: recommendationKey, tracks: normalizeTracks(data?.tracks), error: false }) })
      .catch(error => { if (error.name !== "AbortError") setRecommendationResult({ key: recommendationKey, tracks: [], error: true }) })
    return () => controller.abort()
  }, [token, loading, recommendationKey])

  useEffect(() => {
    const query = search.trim()
    if (query.length < 2) {
      return undefined
    }

    const fallbackResults = localSearchResults(query, tracks, artists)
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      setSearchBusy(true)
      setSearchResults(current => ({
        tracks: current.tracks.length ? current.tracks : fallbackResults.tracks,
        artists: mergeArtists(current.artists, fallbackResults.artists),
      }))
      const localResults = fetch(`${API_BASE_URL}/music-search?query=${encodeURIComponent(query)}`, { signal: controller.signal })
        .then(response => {
          if (!response.ok) throw new Error("Search failed")
          return response.json()
        })
        .then(data => {
          if (controller.signal.aborted) return
          setSearchResults(current => ({
            ...current,
            tracks: normalizeTracks(data?.tracks).length ? normalizeTracks(data.tracks) : current.tracks,
            artists: mergeArtists(current.artists, normalizeArtists(data?.artists)),
          }))
        })
      const artistResults = fetch(`${API_BASE_URL}/artist-search-live?name=${encodeURIComponent(query)}`, { signal: controller.signal })
        .then(response => {
          if (!response.ok) throw new Error("Artist search failed")
          return response.json()
        })
        .then(data => {
          if (controller.signal.aborted) return
          const artists = normalizeArtists(data)
          setSearchResults(current => ({ ...current, artists: mergeArtists(artists, current.artists) }))
        })
      Promise.allSettled([localResults, artistResults]).then(outcomes => {
        if (controller.signal.aborted) return
        setSearchUnavailable(outcomes.every(outcome => outcome.status === "rejected"))
        setSearchBusy(false)
      })
    }, 100)

    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [artists, search, tracks])

  useEffect(() => {
    const handleOutsideClick = event => {
      if (!searchBoxRef.current?.contains(event.target)) setSearchOpen(false)
    }
    document.addEventListener("mousedown", handleOutsideClick)
    return () => document.removeEventListener("mousedown", handleOutsideClick)
  }, [])

  const suggestionItems = useMemo(() => [
    ...searchResults.tracks.slice(0, 5).map(track => ({ kind: "track", item: track })),
    ...searchResults.artists.slice(0, 5).map(artist => ({ kind: "artist", item: artist })),
  ], [searchResults])

  const remember = item => {
    const key = `${item.kind}:${item.id || item.title || item.name}`
    const next = [item, ...history.filter(saved => `${saved.kind}:${saved.id || saved.title || saved.name}` !== key)].slice(0, 10)
    setHistory(next)
    try { localStorage.setItem(`${HISTORY_KEY}:${email}`, JSON.stringify(next)) } catch { /* Recent history is optional. */ }
  }

  const openArtist = artist => {
    const value = { ...artist, deezerId: artist.deezerId || artist.id || "", creationDate: artist.creationDate || "", members: artist.members || [], bio: artist.bio || "" }
    remember({ kind: "artist", id: value.id || value.name, name: value.name, image: value.image, artist: value })
    setSearchOpen(false)
    navigate("/player", { state: { artist: value } })
  }

  const playTrack = track => {
    const artist = {
      ...track.artist,
      creationDate: "",
      members: [],
      bio: "",
      image: track.artist?.image || track.image,
    }
    remember({ kind: "track", duration: track.duration, id: track.id || `${artist.name}:${track.title}`, title: track.title, name: track.title, image: track.image, artist })
    setSearchOpen(false)
    navigate("/player", { state: { artist, song: { ...track, id: track.id, title: track.title, duration: track.duration }, queue: track.recommendation_kind ? recommendations : tracks } })
  }

  const handleSuggestion = result => result.kind === "track" ? playTrack(result.item) : openArtist(result.item)

  const handleSearchKeyDown = event => {
    if (event.key === "Escape") {
      setSearchOpen(false)
      return
    }
    if (event.key === "ArrowDown" && suggestionItems.length) {
      event.preventDefault()
      setSearchOpen(true)
      setActiveSuggestion(index => (index + 1) % suggestionItems.length)
    }
    if (event.key === "ArrowUp" && suggestionItems.length) {
      event.preventDefault()
      setSearchOpen(true)
      setActiveSuggestion(index => index <= 0 ? suggestionItems.length - 1 : index - 1)
    }
    if (event.key === "Enter" && search.trim()) {
      event.preventDefault()
      if (searchOpen && activeSuggestion >= 0 && suggestionItems[activeSuggestion]) {
        handleSuggestion(suggestionItems[activeSuggestion])
      } else {
        setSearchSubmitted(true)
        setSearchOpen(false)
      }
    }
  }

  const handleLogout = () => {
    stopPlayback()
    logout()
    navigate("/")
  }

  const pageCount = Math.max(1, Math.ceil(tracks.length / TRACKS_PER_PAGE))
  const pageTracks = tracks.slice((page - 1) * TRACKS_PER_PAGE, page * TRACKS_PER_PAGE)
  const featuredArtist = artists[0]
  const featuredTrack = tracks[0]

  return (
    <main className="home-dashboard">
      {sidebarOpen && <MobileSidebarBackdrop onClick={closeSidebar} />}
      <aside
        className={`home-sidebar ${sidebarOpen ? "mobile-open" : ""}`}
        id="home-navigation"
        ref={sidebarRef}
        aria-label="Finix navigation"
        onClick={event => { if (event.target.closest("a, button")) closeSidebar() }}
      >
        <MobileSidebarClose onClick={closeSidebar} />
        <button className="home-brand" onClick={() => { setSearchSubmitted(false); window.scrollTo({ top: 0, behavior: "smooth" }) }}>
          <span className="home-brand-wave"><i /><i /><i /><i /></span> Finix
        </button>

        <nav className="home-nav" aria-label="Main navigation">
          <span className="home-nav-label">YOUR SPACE</span>
          <button className="home-nav-link active" onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}><span>⌂</span> Home</button>
          <button className="home-nav-link" onClick={() => navigate("/")}><span>⌕</span> Discover</button>
          <button className="home-nav-link" onClick={() => navigate("/charts")}><span>↗</span> Charts</button>
          <button className="home-nav-link" onClick={() => navigate("/browse")}><span>☷</span> Browse</button>
          <button className="home-nav-link" onClick={() => document.getElementById("home-artists")?.scrollIntoView({ behavior: "smooth" })}><span>♬</span> Artists</button>
          <button className="home-nav-link" onClick={() => document.getElementById("home-recent")?.scrollIntoView({ behavior: "smooth" })}><span>◷</span> Recently played</button>
        </nav>

        <section className="home-sidebar-library">
          <div className="library-heading"><span>YOUR LIBRARY</span><button onClick={() => document.getElementById("home-recent")?.scrollIntoView({ behavior: "smooth" })} aria-label="View your library">＋</button></div>
          {history.length ? history.slice(0, 4).map(item => <button key={`${item.kind}-${item.id}`} className="library-item" onClick={() => item.kind === "track" ? playTrack(item) : openArtist(item.artist || item)}>
            <img src={item.image} alt="" onError={event => { event.currentTarget.style.display = "none" }} />
            <span><strong>{item.name}</strong><small>{item.kind === "track" ? "Song" : "Artist"}</small></span>
          </button>) : <p className="library-empty">Your recent music will show up here.</p>}
        </section>

        <div className="home-account">
          <span className="account-avatar">{email.slice(0, 1).toUpperCase()}</span>
          <span className="account-email" title={email}>{email}</span>
          <button className="logout-button" onClick={handleLogout}>Log out</button>
        </div>
      </aside>

      <section className="home-main">
        <header className="home-topbar">
          <div className="mobile-nav-start">
            <MobileSidebarToggle controls="home-navigation" expanded={sidebarOpen} onClick={openSidebar} buttonRef={triggerRef} />
            <a className="home-mobile-brand" href="/">Finix</a>
          </div>
          <div className="home-search-wrap" ref={searchBoxRef}>
            <label className={`home-search ${searchOpen ? "focused" : ""}`}>
              <span className="search-glass" aria-hidden="true">⌕</span>
              <input
                value={search}
                onChange={event => {
                  const value = event.target.value
                  setSearch(value)
                  setSearchResults(localSearchResults(value, tracks, artists))
                  setSearchBusy(value.trim().length >= 2)
                  setSearchUnavailable(false)
                  setSearchSubmitted(false)
                  setSearchOpen(true)
                  setActiveSuggestion(-1)
                }}
                onFocus={() => setSearchOpen(true)}
                onKeyDown={handleSearchKeyDown}
                placeholder="What do you want to listen to?"
                aria-label="Search songs and artists"
                aria-expanded={searchOpen && search.trim().length >= 2}
                aria-controls="home-search-results"
                role="combobox"
                aria-autocomplete="list"
              />
              {search && <button className="search-clear" onClick={() => { setSearch(""); setSearchResults({ tracks: [], artists: [] }); setSearchBusy(false); setSearchUnavailable(false); setSearchOpen(false); setSearchSubmitted(false); setPage(1) }} aria-label="Clear search">×</button>}
            </label>

            {searchOpen && search.trim().length >= 2 && <div className="search-dropdown" id="home-search-results" role="listbox">
              {searchBusy && suggestionItems.length === 0 && <div className="search-dropdown-status">Searching songs and artists…</div>}
              {searchUnavailable && suggestionItems.length > 0 && <div className="search-dropdown-status">Showing loaded music. Live search is temporarily unavailable.</div>}
              {suggestionItems.length > 0 && <>
                {searchResults.tracks.length > 0 && <div className="search-group-label">SONGS</div>}
                {searchResults.tracks.slice(0, 5).map((track, index) => <button key={`track-${track.id}`} className={`search-result ${activeSuggestion === index ? "active" : ""}`} role="option" aria-selected={activeSuggestion === index} onMouseEnter={() => setActiveSuggestion(index)} onClick={() => playTrack(track)}>
                  <img src={track.image || track.artist?.image} alt="" onError={event => { event.currentTarget.style.display = "none" }} />
                  <span className="result-copy"><strong>{track.title}</strong><small>Song · {track.artist?.name}</small></span><PlayIcon />
                </button>)}
                {searchResults.artists.length > 0 && <div className="search-group-label">ARTISTS</div>}
                {searchResults.artists.slice(0, 5).map((artist, index) => {
                  const resultIndex = Math.min(searchResults.tracks.length, 5) + index
                  return <button key={`artist-${artist.id}`} className={`search-result ${activeSuggestion === resultIndex ? "active" : ""}`} role="option" aria-selected={activeSuggestion === resultIndex} onMouseEnter={() => setActiveSuggestion(resultIndex)} onClick={() => openArtist(artist)}>
                    <img className="result-artist-image" src={artist.image} alt="" onError={event => { event.currentTarget.style.display = "none" }} />
                    <span className="result-copy"><strong>{artist.name}</strong><small>Artist</small></span>
                  </button>
                })}
                <button className="show-search-results" onClick={() => { setSearchSubmitted(true); setSearchOpen(false) }}>Show all results for “{search.trim()}” <span>→</span></button>
              </>}
              {!searchBusy && !suggestionItems.length && <div className="search-dropdown-status">{searchUnavailable ? "Search service is unavailable. Check that the API is running." : "No matches found. Press Enter to search again."}</div>}
            </div>}
          </div>
          <div className="topbar-user"><span>{email}</span><button onClick={handleLogout} aria-label="Log out">↗</button></div>
        </header>

        <div className="home-content">
          {searchSubmitted ? (
            <section className="submitted-search">
              <div className="home-section-heading search-page-heading"><div><span className="home-eyebrow">FINIX SEARCH</span><h1>Results for “{search.trim()}”</h1></div><button className="clear-search-page" onClick={() => { setSearch(""); setSearchSubmitted(false) }}>Clear search</button></div>
              {searchResults.tracks.length > 0 && <div className="search-results-section"><div className="home-section-heading"><h2>Songs</h2></div><div className="home-track-grid search-track-grid">{searchResults.tracks.map((track, index) => <TrackCard key={`search-${track.id}`} track={track} index={index} onPlay={playTrack} />)}</div></div>}
              {searchResults.artists.length > 0 && <div className="search-results-section"><div className="home-section-heading"><h2>Artists</h2></div><div className="home-artist-grid">{searchResults.artists.map(artist => <ArtistCard key={`search-artist-${artist.id}`} artist={artist} onOpen={openArtist} />)}</div></div>}
              {!searchBusy && !searchResults.tracks.length && !searchResults.artists.length && <p className="home-empty-state">{search.trim().length < 2 ? "Type at least two letters to search." : searchUnavailable ? "Search service is unavailable. Check that the API is running." : "No songs or artists matched your search."}</p>}
              {searchBusy && <p className="home-empty-state">Searching songs and artists…</p>}
            </section>
          ) : (
            <>
              <section className="home-welcome-row"><div><span className="home-eyebrow">YOUR SOUNDTRACK, RIGHT NOW</span><h1>Good {new Date().getHours() < 12 ? "morning" : new Date().getHours() < 18 ? "afternoon" : "evening"}{email ? `, ${email.split("@")[0]}` : ""}</h1><p>Here’s something good to listen to today.</p></div><span className="welcome-date">FINIX · YOUR MUSIC SPACE</span></section>

              <section className="home-featured" style={featuredArtist ? { "--featured-image": `url("${featuredArtist.image}")` } : undefined}>
                <div className="featured-copy"><span className="feature-label"><i /> FINIX SPOTLIGHT</span><h2>{featuredArtist?.name || (loading ? "Finding your next favorite" : "Music for your mood")}</h2><p>{featuredTrack ? `Start with ${featuredTrack.title} and keep the good energy going.` : "Fresh tracks and artists, picked for your next listening session."}</p>
                  <div className="feature-actions"><button className="feature-play" onClick={() => featuredTrack ? playTrack(featuredTrack) : document.getElementById("home-trending")?.scrollIntoView({ behavior: "smooth" })}><PlayIcon /> Play now</button><button className="feature-browse" onClick={() => document.getElementById("home-artists")?.scrollIntoView({ behavior: "smooth" })}>Explore artists</button></div>
                </div>
                {featuredArtist && <span className="featured-artist-tag">FEATURED ARTIST <strong>{featuredArtist.name}</strong></span>}
                <div className="feature-wave" aria-hidden="true"><i /><i /><i /><i /><i /><i /><i /></div>
              </section>

              <section className="home-section quick-picks-section" aria-labelledby="quick-picks-title">
                <div className="home-section-heading"><div><span className="home-eyebrow">A GOOD PLACE TO START</span><h2 id="quick-picks-title">Quick picks</h2></div></div>
                <div className="quick-pick-grid">
                  {tracks.slice(0, 6).map(track => <button className="quick-pick" key={`quick-${track.id}`} onClick={() => playTrack(track)}><img src={track.image || track.artist?.image} alt="" loading="lazy" onError={event => { event.currentTarget.style.display = "none" }} /><span><strong>{track.title}</strong><small>{track.artist?.name}</small></span><i><PlayIcon /></i></button>)}
                  {!loading && !tracks.length && <p className="home-empty-state">{loadError ? "Music is temporarily unavailable. Try again soon." : "No quick picks yet."}</p>}
                </div>
              </section>

              <section className="home-section" id="home-recommendations" aria-labelledby="recommendation-title">
                <div className="home-section-heading"><div><span className="home-eyebrow">FAMILIAR SOUNDS. FRESH FINDS.</span><h2 id="recommendation-title">Made for your listening</h2></div><button className="clear-history-button" disabled={recommendationsLoading} onClick={() => setRecommendationRefresh(value => value + 1)}>REFRESH PICKS</button></div>
                <p className="recommendation-intro">A mix of artists you enjoy and new tracks to explore. Listening, saving favorites, and skipping songs helps shape your next picks.</p>
                {recommendationsLoading ? <p className="home-empty-state">Finding your next favorites…</p> : recommendations.length ? <div className="home-track-grid">{recommendations.map((track, index) => <TrackCard key={`recommended-${track.id}`} track={track} index={index} onPlay={playTrack} />)}</div> : <p className="home-empty-state">{recommendationResult?.error ? "Your picks are temporarily unavailable. Try again soon." : "Keep listening to shape your picks. Fresh matches will appear as your catalog grows."}</p>}
              </section>

              {history.length > 0 && <section id="home-recent" className="home-section"><div className="home-section-heading"><div><span className="home-eyebrow">PICK UP WHERE YOU LEFT OFF</span><h2>Recently played</h2></div><button className="clear-history-button" onClick={() => { setHistory([]); try { localStorage.removeItem(`${HISTORY_KEY}:${email}`) } catch { /* Recent history is optional. */ } }}>CLEAR HISTORY</button></div><div className="home-track-grid recent-grid">
                {history.slice(0, 4).map((item, index) => item.kind === "track"
                  ? <TrackCard key={`recent-${item.id}`} track={{ ...item, artist: item.artist }} index={index} onPlay={playTrack} />
                  : <ArtistCard key={`recent-${item.id}`} artist={item.artist || item} onOpen={openArtist} />)}
              </div></section>}

              <section id="home-trending" className="home-section"><div className="home-section-heading"><div><span className="home-eyebrow">THE MOST PLAYED RIGHT NOW</span><h2>Trending songs</h2></div><span className="section-side-note">UPDATED FROM THE CHART</span></div>
                {loading && <p className="home-empty-state">Loading today’s music…</p>}
                {!loading && tracks.length > 0 && <><div className="home-track-grid">{pageTracks.map((track, index) => <TrackCard key={`chart-${track.id}`} track={track} index={(page - 1) * TRACKS_PER_PAGE + index} onPlay={playTrack} />)}</div>
                  {pageCount > 1 && <nav className="home-pagination" aria-label="Trending song pages"><button onClick={() => { setPage(value => Math.max(1, value - 1)); document.getElementById("home-trending")?.scrollIntoView({ behavior: "smooth" }) }} disabled={page === 1}>← Previous</button><span>Page <strong>{page}</strong> of {pageCount}</span><button onClick={() => { setPage(value => Math.min(pageCount, value + 1)); document.getElementById("home-trending")?.scrollIntoView({ behavior: "smooth" }) }} disabled={page === pageCount}>Next →</button></nav>}
                </>}
                {!loading && !tracks.length && <p className="home-empty-state">{loadError ? "Couldn’t load music right now. Please refresh to try again." : "No songs are available yet."}</p>}
              </section>

              <section id="home-artists" className="home-section"><div className="home-section-heading"><div><span className="home-eyebrow">FIND SOMEONE NEW</span><h2>Popular artists</h2></div><span className="section-side-note">{artists.length} ARTISTS</span></div>
                <div className="home-artist-grid">{artists.slice(0, 12).map(artist => <ArtistCard key={artist.id || artist.name} artist={artist} onOpen={openArtist} />)}</div>
              </section>

              <footer className="home-footer"><span>Finix · Made for listening</span><button onClick={() => navigate("/")}>Back to discover</button></footer>
            </>
          )}
        </div>
      </section>
    </main>
  )
}
