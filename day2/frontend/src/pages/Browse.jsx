import { useNavigate, useSearchParams } from "react-router-dom"
import DiscoveryShell from "../components/discovery_shell"
import { useCountry } from "../country_context"
import { validCountry } from "../country"
import { useDiscoveryData } from "../discovery_data"
import { text, artworkUrl, normalizeArtist } from "../track_data"
const filters = ["All", "Genres", "Moods", "Events", "Artists"]
function TileArt({ image, kind }) { return image ? <img className="browse-tile-art" src={image} alt="" loading="lazy" onError={event => { event.currentTarget.style.visibility = "hidden" }} /> : <svg className="browse-tile-drawing" viewBox="0 0 120 120" aria-hidden="true">{kind === "mood" ? <><circle cx="60" cy="60" r="33" /><path d="M37 66q23 22 46 0M42 48h2M76 48h2" /></> : kind === "event" ? <><path d="m62 10-35 57h30l-4 43 37-61H61z" /><circle cx="60" cy="60" r="49" /></> : <><circle cx="60" cy="60" r="43" /><circle cx="60" cy="60" r="12" /><path d="M60 17a43 43 0 0 1 43 43M60 103a43 43 0 0 1-43-43" /></>}</svg> }
export default function Browse() {
  const [params, setParams] = useSearchParams(), navigate = useNavigate()
  const { country: defaultCountry, nameFor } = useCountry()
  const country = validCountry(params.get("country")) ? params.get("country").toUpperCase() : defaultCountry
  const filter = filters.includes(params.get("filter")) ? params.get("filter") : "All"
  const { data, loading, error, retry } = useDiscoveryData("/discovery/browse?" + new URLSearchParams({ country }))
  const definitions = Array.isArray(data?.collections) ? data.collections.filter(item => item && ["genre", "mood", "event"].includes(item.kind) && text(item.title)) : []
  const artists = Array.isArray(data?.artists) ? data.artists.filter(item => item && text(item.title) && text(item.artist?.name)) : []
  const images = Array.isArray(data?.images) ? data.images : []
  const tiles = filter === "Artists" ? artists : filter === "All" ? [...definitions.slice(0, 4), ...artists.slice(0, 4), ...definitions.slice(4), ...artists.slice(4)] : definitions.filter(item => item.kind === { Genres: "genre", Moods: "mood", Events: "event" }[filter])
  const update = patch => { const next = new URLSearchParams(params); for (const [key, value] of Object.entries(patch)) next.set(key, value); setParams(next) }
  const open = tile => {
    if (tile.kind === "artist") navigate("/player", { state: { artist: normalizeArtist(tile.artist) } })
    else navigate(`/browse/${encodeURIComponent(tile.kind)}/${encodeURIComponent(tile.slug)}?country=${country}`)
  }
  return <DiscoveryShell country={country} onCountryChange={country => update({ country })}>
    <section className="browse-hero"><div><span className="discovery-eyebrow"><span />THERE’S A SOUND FOR EVERY MOMENT</span><h1>Find your next<br /><em>kind of good.</em></h1><p>Explore genres, moods and artists. Follow what feels right.</p></div><div className="browse-hero-art" aria-hidden="true">{images.slice(0, 3).map((image, index) => <img src={artworkUrl(image)} alt="" key={index} />)}<span className="browse-hero-wave"><i /><i /><i /><i /><i /></span></div></section>
    <div className="browse-toolbar"><div><small>EXPLORE {nameFor(country).toUpperCase()}</small><h2>Browse your sound</h2></div><nav className="discovery-chips" aria-label="Browse categories">{filters.map(item => <button type="button" key={item} className={filter === item ? "active" : ""} aria-pressed={filter === item} onClick={() => update({ filter: item })}>{item}</button>)}</nav></div>
    {loading && <div className="browse-skeletons" role="status" aria-label="Loading collections">{Array.from({ length: 12 }, (_, index) => <span key={index} />)}</div>}
    {error && <div className="discovery-empty" role="alert"><strong>Browse needs a moment</strong><p>{error}</p><button type="button" onClick={retry}>Try again</button></div>}
    {!loading && !error && <div className="browse-grid">{tiles.filter(tile => tile && text(tile.title)).map(tile => <button className={`browse-tile ${tile.kind}`} style={{ "--tile-color": /^#[0-9a-f]{6}$/i.test(tile.color) ? tile.color : "#394c39" }} type="button" key={`${tile.kind}:${tile.slug}`} onClick={() => open(tile)}><span className="browse-tile-copy"><strong>{text(tile.title)}</strong><small>{text(tile.subtitle)}</small></span><TileArt image={artworkUrl(tile.image)} kind={tile.kind} /><span className="browse-tile-arrow" aria-hidden="true">↗</span></button>)}</div>}
    {!loading && !error && !tiles.length && <div className="discovery-empty"><strong>No artists in this chart yet</strong><p>Try a different country or explore a genre.</p></div>}
  </DiscoveryShell>
}
