import { useRef } from "react"
import { useSearchParams } from "react-router-dom"
import DiscoveryShell from "../components/discovery_shell"
import { CountryFlag } from "../components/country_picker"
import { MusicCard, SkeletonCards } from "../components/catalog_cards"
import { useCountry } from "../country_context"
import { validCountry } from "../country"
import { useDiscoveryData } from "../discovery_data"
import { normalizeTracks, text } from "../track_data"
const genres = ["All", "Afrosounds", "Hip-Hop/Rap", "Pop", "R&B", "Gospel", "Latin", "Jazz", "Reggae", "Electronic", "Rock"]
function ChartSection({ title, kind, details, country, loading, full, onViewAll, onRetry }) {
  const rail = useRef(null)
  const items = normalizeTracks(details?.entries)
  const date = details?.updated_at && new Date(details.updated_at)
  return <section className="chart-section" aria-labelledby={`chart-${kind}-title`}>
    <header className="discovery-section-heading"><div><small>{kind === "songs" ? "THE TRACKS SETTING THE PACE" : "THE RELEASES IN ROTATION"}</small><h2 id={`chart-${kind}-title`}>{title}</h2></div><div className="chart-section-actions">{!full && <><button className="rail-arrow" type="button" aria-label={`Previous ${title.toLowerCase()}`} onClick={() => rail.current?.scrollBy({ left: -rail.current.clientWidth, behavior: "smooth" })}>←</button><button className="rail-arrow" type="button" aria-label={`Next ${title.toLowerCase()}`} onClick={() => rail.current?.scrollBy({ left: rail.current.clientWidth, behavior: "smooth" })}>→</button></>}<button className="discovery-text-button" type="button" onClick={onViewAll}>{full ? "BACK TO CHARTS" : "VIEW ALL"} <span aria-hidden="true">↗</span></button></div></header>
    {loading ? <SkeletonCards /> : <>
      {items.length > 0 && <div ref={rail} className={full ? "music-card-grid" : "music-card-rail"}>{items.map(item => <MusicCard key={item.id} item={item} queue={items} kind={kind} country={country} />)}</div>}
      {!items.length && <div className="discovery-empty"><strong>{details?.error ? "This chart needs a moment" : "No rankings here yet"}</strong><p>{text(details?.error) || "Try another genre or country to explore more music."}</p>{details?.error && <button type="button" onClick={onRetry}>Retry chart</button>}</div>}
      <p className="chart-source">{text(details?.source)}{date && Number.isFinite(date.getTime()) && ` · Updated ${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`}{details?.stale && " · Showing cached rankings"}</p>
    </>}
  </section>
}
export default function Charts() {
  const [params, setParams] = useSearchParams()
  const { country: defaultCountry, nameFor } = useCountry()
  const country = validCountry(params.get("country")) ? params.get("country").toUpperCase() : defaultCountry
  const genre = genres.includes(params.get("genre")) ? params.get("genre") : "All"
  const view = params.get("view")
  const { data, loading, error, retry } = useDiscoveryData("/discovery/charts?" + new URLSearchParams({ country, genre }))
  const update = patch => { const next = new URLSearchParams(params); for (const [key, value] of Object.entries(patch)) { if (value) next.set(key, value); else next.delete(key) }; setParams(next) }
  return <DiscoveryShell country={country} onCountryChange={country => update({ country, view: "" })}>
    <section className="chart-hero"><div><span className="discovery-eyebrow"><span />THE PULSE OF YOUR REGION</span><h1>{nameFor(country)}</h1><p>Top songs. Top albums. Find what’s moving.</p><span className="chart-hero-label">CHARTS <span aria-hidden="true">↗</span></span></div><div className="chart-flag-frame"><CountryFlag code={country} className="large" /><span>YOUR WORLD, IN MUSIC</span></div><span className="chart-hero-orbit" aria-hidden="true" /></section>
    <nav className="discovery-chips chart-genres" aria-label="Chart genres">{genres.map(item => <button type="button" key={item} className={genre === item ? "active" : ""} aria-pressed={genre === item} onClick={() => update({ genre: item, view: "" })}>{item}</button>)}</nav>
    {error && <div className="discovery-empty" role="alert"><strong>Charts are temporarily unavailable</strong><p>{error}</p><button type="button" onClick={retry}>Try again</button></div>}
    {view !== "albums" && <ChartSection title="Top Songs" kind="songs" details={data?.songs} country={country} loading={loading} full={view === "songs"} onViewAll={() => update({ view: view === "songs" ? "" : "songs" })} onRetry={retry} />}
    {view !== "songs" && <ChartSection title="Top Albums" kind="albums" details={data?.albums} country={country} loading={loading} full={view === "albums"} onViewAll={() => update({ view: view === "albums" ? "" : "albums" })} onRetry={retry} />}
  </DiscoveryShell>
}
