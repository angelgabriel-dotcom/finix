import { useEffect, useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import { useAuth } from "../auth_context"
import { API_BASE_URL } from "../api"
import "./Discover.css"

const categories = ["All", "Artists", "Songs", "Trending", "New voices", "Afrosounds", "Hip-Hop/Rap", "R&B", "Gospel", "Pop"]
const TRACKS_PER_PAGE = 8

function formatDuration(seconds) {
  const duration = Number(seconds)
  if (!Number.isFinite(duration) || duration <= 0) return ""
  return `${Math.floor(duration / 60)}:${String(Math.floor(duration % 60)).padStart(2, "0")}`
}

function PlayIcon() {
  return <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3.6c0-.5.55-.8.98-.52l6.08 4.1a1 1 0 0 1 0 1.64l-6.08 4.1A.63.63 0 0 1 5 12.4V3.6Z" fill="currentColor" /></svg>
}

export default function Discover() {
  const [artists, setArtists] = useState([])
  const [tracks, setTracks] = useState([])
  const [activeArtist, setActiveArtist] = useState(0)
  const [activeCategory, setActiveCategory] = useState("All")
  const [search, setSearch] = useState("")
  const [page, setPage] = useState(1)
  const [loadingArtists, setLoadingArtists] = useState(true)
  const [loadingTracks, setLoadingTracks] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [trackError, setTrackError] = useState(false)
  const navigate = useNavigate()
  const { isAuthenticated } = useAuth()

  useEffect(() => {
    let alive = true
    fetch(`${API_BASE_URL}/discover-tracks`)
      .then(response => {
        if (!response.ok) throw new Error("Could not load chart tracks")
        return response.json()
      })
      .then(data => {
        if (!alive) return
        const list = Array.isArray(data) ? data.filter(track => track.title && track.artist?.name) : []
        const artistMap = new Map()
        list.forEach(track => {
          const name = track.artist.name
          if (!artistMap.has(name)) artistMap.set(name, { id: track.artist.id || name, deezerId: track.artist.id || "", name, image: track.artist.image || track.image })
        })
        setTracks(list)
        setArtists([...artistMap.values()])
        setLoadingArtists(false)
        setLoadingTracks(false)
        setLoadError(list.length === 0)
        setTrackError(list.length === 0)
      })
      .catch(() => {
        if (!alive) return
        setLoadingArtists(false)
        setLoadingTracks(false)
        setLoadError(true)
        setTrackError(true)
      })
    return () => { alive = false }
  }, [])

  useEffect(() => {
    if (artists.length < 2) return undefined
    const timer = window.setInterval(() => setActiveArtist(index => (index + 1) % Math.min(artists.length, 8)), 5000)
    return () => window.clearInterval(timer)
  }, [artists])

  const visibleArtists = useMemo(() => {
    const query = search.trim().toLowerCase()
    if (!query) return artists
    return artists.filter(artist => artist.name.toLowerCase().includes(query))
  }, [artists, search])

  const visibleTracks = useMemo(() => {
    const query = search.trim().toLowerCase()
    if (!query) return tracks
    return tracks.filter(track => `${track.title} ${track.artist.name}`.toLowerCase().includes(query))
  }, [tracks, search])
  const pageCount = Math.max(1, Math.ceil(visibleTracks.length / TRACKS_PER_PAGE))
  const pageTracks = visibleTracks.slice((page - 1) * TRACKS_PER_PAGE, page * TRACKS_PER_PAGE)
  const paginationItems = pageCount <= 5
    ? Array.from({ length: pageCount }, (_, index) => index + 1)
    : page <= 3
      ? [1, 2, 3, 4, "…", pageCount]
      : page >= pageCount - 2
        ? [1, "…", pageCount - 3, pageCount - 2, pageCount - 1, pageCount]
        : [1, "…", page - 1, page, page + 1, "…", pageCount]

  const goToMusic = () => navigate(isAuthenticated ? "/home" : "/login")
  const openArtist = artist => {
    navigate("/player", { state: { artist: { ...artist, creationDate: "", members: [], bio: "" } } })
  }
  const currentArtist = artists[activeArtist % Math.max(artists.length, 1)]

  return (
    <main className="discover-page">
      <aside className="discover-sidebar">
        <button className="discover-logo" onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}>
          <span className="discover-mark"><i /><i /><i /><i /></span> Finix
        </button>

        <div className="side-group">
          <span className="side-heading">BROWSE</span>
          <button className="side-link selected" onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}><span>◈</span> Discover</button>
          <button className="side-link" onClick={() => document.getElementById("trending")?.scrollIntoView({ behavior: "smooth" })}><span>↗</span> Charts</button>
          <button className="side-link" onClick={() => document.getElementById("artists")?.scrollIntoView({ behavior: "smooth" })}><span>☷</span> Browse artists</button>
          <button className="side-link" onClick={() => setActiveCategory("Trending")}><span>♧</span> Feed</button>
          <button className="side-link" onClick={goToMusic}><span>◉</span> My Library</button>
        </div>

        <div className="sidebar-rule" />
        <div className="side-group side-originals">
          <span className="side-heading">FINIX PLAYER</span>
          <button className="side-text-link" onClick={() => document.getElementById("trending")?.scrollIntoView({ behavior: "smooth" })}>Trending music</button>
          <button className="side-text-link" onClick={() => document.getElementById("artists")?.scrollIntoView({ behavior: "smooth" })}>Popular artists</button>
          <button className="side-text-link" onClick={goToMusic}>Your listening history</button>
        </div>

        <div className="sidebar-promo">
          <div className="promo-orb">♫</div>
          <strong>Your next favorite<br />is one click away.</strong>
          <p>Sign in to play music and build your library.</p>
          <button onClick={() => navigate(isAuthenticated ? "/home" : "/login")}>{isAuthenticated ? "Open player" : "Sign in to listen"}</button>
        </div>
      </aside>

      <div className="discover-main">
        <header className="discover-topbar">
          <a className="mobile-brand" href="/">Finix</a>
          <label className="discover-search">
            <span aria-hidden="true">⌕</span>
            <input value={search} onChange={event => { setSearch(event.target.value); setPage(1) }} placeholder="Search artists and songs" aria-label="Search artists and songs" />
            {search && <button aria-label="Clear search" onClick={() => { setSearch(""); setPage(1) }}>×</button>}
          </label>
          <div className="topbar-actions">
            {!isAuthenticated && <button className="top-signup" onClick={() => navigate("/register")}>Create account</button>}
            <button className="top-login" onClick={() => navigate(isAuthenticated ? "/home" : "/login")}>{isAuthenticated ? "Open player" : "Sign in"}</button>
          </div>
        </header>

        <div className="discover-content">
          <section className="discover-hero" style={currentArtist ? { "--hero-image": `url("${currentArtist.image}")` } : undefined}>
            <div className="hero-copy">
              <span className="hero-eyebrow"><i /> YOUR MUSIC, YOUR MOMENT</span>
              <h1>Good music.<br /><span>Good energy.</span></h1>
              <p>Discover artists and sounds worth keeping on repeat.</p>
              <button className="hero-cta" onClick={() => document.getElementById("trending")?.scrollIntoView({ behavior: "smooth" })}>Explore what’s trending <span>→</span></button>
            </div>
            {currentArtist && <div className="hero-artist-note"><span>IN THE SPOTLIGHT</span><strong>{currentArtist.name}</strong></div>}
            <div className="hero-decoration" aria-hidden="true"><span /><span /><span /><span /><span /></div>
          </section>

          <nav className="discover-categories" aria-label="Browse music categories">
            {categories.map(category => <button key={category} className={activeCategory === category ? "active" : ""} onClick={() => {
              setActiveCategory(category)
              if (category === "Artists") document.getElementById("artists")?.scrollIntoView({ behavior: "smooth" })
              if (["Songs", "Trending"].includes(category)) document.getElementById("trending")?.scrollIntoView({ behavior: "smooth" })
            }}>{category}</button>)}
          </nav>

          <section id="trending" className="discover-section">
            <div className="section-heading"><div><span className="section-eyebrow">WHAT’S MOVING</span><h2>Trending songs</h2></div><button onClick={() => setActiveCategory("Songs")}>VIEW ALL <span>→</span></button></div>
            {loadingTracks && <div className="music-message">Finding something good…</div>}
            {!loadingTracks && pageTracks.length > 0 && <>
              <div className="track-grid">
                {pageTracks.map((track, index) => <article className="track-card" key={`${track.id}-${track.artist.name}`}>
                  <button className="track-art" onClick={goToMusic} aria-label={`Sign in to play ${track.title}`}>
                    <img src={track.image || track.artist.image} alt="" loading="lazy" onError={event => { event.currentTarget.style.display = "none" }} />
                    <span className="track-play"><PlayIcon /><span>PLAY</span></span>
                    <span className="track-rank">{String((page - 1) * TRACKS_PER_PAGE + index + 1).padStart(2, "0")}</span>
                    {formatDuration(track.duration) && <span className="track-duration">{formatDuration(track.duration)}</span>}
                  </button>
                  <button className="track-name" onClick={goToMusic} title={track.title}>{track.title}</button>
                  <span className="track-artist">{track.artist.name}</span>
                  <button className="track-card-more" onClick={goToMusic} aria-label={`Sign in to listen to ${track.title}`}>•••</button>
                </article>)}
              </div>
              {pageCount > 1 && <nav className="pagination" aria-label="Song pages">
                <button className="page-arrow" onClick={() => { setPage(current => Math.max(1, current - 1)); document.getElementById("trending")?.scrollIntoView({ behavior: "smooth" }) }} disabled={page === 1} aria-label="Previous page">← <span>Previous</span></button>
                <div className="page-numbers">{paginationItems.map((item, index) => item === "…"
                  ? <span className="page-ellipsis" key={`ellipsis-${index}`}>…</span>
                  : <button key={item} className={page === item ? "current" : ""} onClick={() => { setPage(item); document.getElementById("trending")?.scrollIntoView({ behavior: "smooth" }) }} aria-current={page === item ? "page" : undefined}>{item}</button>)}</div>
                <button className="page-arrow" onClick={() => { setPage(current => Math.min(pageCount, current + 1)); document.getElementById("trending")?.scrollIntoView({ behavior: "smooth" }) }} disabled={page === pageCount} aria-label="Next page"><span>Next</span> →</button>
              </nav>}
            </>}
            {!loadingTracks && visibleTracks.length === 0 && <div className="music-message">{trackError ? "Music previews are unavailable right now. Browse the artists below." : "No tracks match that search yet."}</div>}
          </section>

          <section id="artists" className="discover-section artist-section">
            <div className="section-heading"><div><span className="section-eyebrow">MEET YOUR NEXT FAVORITE</span><h2>Popular artists</h2></div><button onClick={() => setActiveCategory("Artists")}>BROWSE ALL <span>→</span></button></div>
            {loadingArtists && <div className="music-message">Loading artists…</div>}
            {!loadingArtists && visibleArtists.length > 0 && <div className="artist-grid">
              {visibleArtists.slice(0, 12).map((artist, index) => <button className="discover-artist" key={artist.id || artist.name} onClick={() => openArtist(artist)}>
                <span className="artist-image-wrap"><img src={artist.image} alt={artist.name} loading="lazy" /><span className="artist-play"><PlayIcon /></span></span>
                <strong>{artist.name}</strong><span>{index < 3 ? "Popular artist" : "Artist"}</span>
              </button>)}
            </div>}
            {!loadingArtists && visibleArtists.length === 0 && <div className="music-message">{loadError ? "Artist discovery is unavailable. Try again in a moment." : "No artists match that search."}</div>}
          </section>

          <footer className="discover-footer"><span>© 2026 Finix</span><span>DISCOVER MORE. LISTEN YOUR WAY.</span></footer>
        </div>
      </div>
    </main>
  )
}
