import { useNavigate, useParams, useSearchParams } from "react-router-dom"
import DiscoveryShell from "../components/discovery_shell"
import TrackFeedback from "../components/track_feedback"
import { PlayIcon } from "../components/catalog_cards"
import { useCountry } from "../country_context"
import { validCountry } from "../country"
import { useDiscoveryData } from "../discovery_data"
import { useMusic } from "../music_context"
import { useAuth } from "../auth_context"
import { normalizeTracks, text, artworkUrl } from "../track_data"
function duration(value) { return value ? `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, "0")}` : "" }
export default function CatalogCollection({ album = false }) {
  const { albumId, kind, slug } = useParams(), [params, setParams] = useSearchParams(), navigate = useNavigate()
  const { country: defaultCountry } = useCountry()
  const country = validCountry(params.get("country")) ? params.get("country").toUpperCase() : defaultCountry
  const path = album ? `/discovery/albums/${encodeURIComponent(albumId)}` : `/discovery/collections/${encodeURIComponent(kind)}/${encodeURIComponent(slug)}`
  const { data, loading, error, retry } = useDiscoveryData(path + "?" + new URLSearchParams({ country }))
  const tracks = normalizeTracks(data?.tracks)
  const collection = data?.collection || {}
  const { isAuthenticated } = useAuth()
  const { controller, currentTrack, pendingTrack, failedTrack, playbackError, resolving } = useMusic()
  const play = track => {
    if (!isAuthenticated) { navigate("/login"); return }
    void controller.playTrack(track, { queue: tracks, index: tracks.findIndex(item => item.id === track.id) })
  }
  const relevant = (pendingTrack || failedTrack) && tracks.some(track => track.id === (pendingTrack || failedTrack).id)
  return <DiscoveryShell country={country} onCountryChange={country => { const next = new URLSearchParams(params); next.set("country", country); setParams(next) }}>
    <button className="collection-back" type="button" onClick={() => navigate(album ? `/charts?country=${country}` : `/browse?country=${country}`)}>← {album ? "Back to Charts" : "Back to Browse"}</button>
    {loading && <div className="collection-loading" role="status">Getting your music ready…</div>}
    {error && <div className="discovery-empty" role="alert"><strong>This collection needs a moment</strong><p>{error}</p><button type="button" onClick={retry}>Try again</button></div>}
    {!loading && !error && <><section className="collection-hero" style={{ "--collection-color": /^#[0-9a-f]{6}$/i.test(collection.color) ? collection.color : "#395330" }}><div className="collection-cover">{artworkUrl(collection.image) ? <img src={artworkUrl(collection.image)} alt="" /> : <span aria-hidden="true">♫</span>}</div><div><span className="discovery-eyebrow">{album ? "ALBUM" : "FIND YOUR MOMENT"}</span><h1>{text(collection.title) || "Your collection"}</h1><p>{text(collection.artist?.name) || text(collection.subtitle)}</p><small>{tracks.length} songs{collection.release_date && ` · ${text(collection.release_date).slice(0, 4)}`}</small><button type="button" className="collection-play" disabled={!tracks.length} onClick={() => play(tracks[0])}><PlayIcon />{album ? "Play album" : "Play collection"}</button></div></section>
      {collection.description && <p className="collection-description">{text(collection.description)}</p>}
      {relevant && <div className="profile-playback-status" role={failedTrack ? "alert" : "status"}><div><strong>{text((pendingTrack || failedTrack).title)}</strong><span>{resolving ? "Getting your song ready…" : playbackError}</span></div>{failedTrack && <button type="button" onClick={controller.retry}>Retry song</button>}</div>}
      <div className="collection-track-heading"><span>TITLE</span><span>DURATION</span></div><div className="collection-track-list">{tracks.map((track, index) => <div className={`collection-track ${currentTrack?.id === track.id ? "active" : ""}`} key={`${track.id}:${index}`}><button type="button" className="collection-track-main" onClick={() => play(track)} aria-label={`Play ${track.title}`}><span className="collection-track-index">{String(index + 1).padStart(2, "0")}</span>{track.image && <img src={track.image} alt="" loading="lazy" />}<span className="collection-track-copy"><strong>{track.title}</strong><small>{track.artist.name}</small></span><span className="collection-track-duration">{duration(track.duration)}</span></button><TrackFeedback track={track} /></div>)}</div>
      {!tracks.length && <div className="discovery-empty"><strong>No playable tracks found here yet</strong><p>Try another album or collection.</p><button type="button" onClick={retry}>Retry</button></div>}
      <p className="chart-source">{text(data?.source)}{collection.playlist_title && ` · ${text(collection.playlist_title)}`}{collection.creator && ` · ${text(collection.creator)}`}</p>
    </>}
  </DiscoveryShell>
}
