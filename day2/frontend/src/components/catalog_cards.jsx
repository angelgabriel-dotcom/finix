import { useNavigate } from "react-router-dom"
import { useAuth } from "../auth_context"
import TrackFeedback from "./track_feedback"
export function PlayIcon() { return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8 5 11 7-11 7z" /></svg> }
export function MusicCard({ item, kind = "songs", queue = [], country }) {
  const navigate = useNavigate(), { isAuthenticated } = useAuth()
  const open = () => {
    if (kind === "albums") { navigate(`/albums/${encodeURIComponent(item.id)}?country=${country}`); return }
    if (!isAuthenticated) { navigate("/login"); return }
    navigate("/player", { state: { artist: item.artist, song: item, queue } })
  }
  return <article className={`music-card ${kind}`}>
    <button className="music-card-cover" type="button" aria-label={`${kind === "songs" ? "Play" : "Open album"} ${item.title}`} onClick={open}>{item.image ? <img src={item.image} alt="" loading="lazy" onError={event => { event.currentTarget.style.visibility = "hidden" }} /> : <span className="cover-placeholder" aria-hidden="true">♫</span>}<span className="music-card-rank">{item.rank || queue.findIndex(track => track.id === item.id) + 1}</span><span className="music-card-play">{kind === "songs" ? <PlayIcon /> : <span aria-hidden="true">↗</span>}</span></button>
    {kind === "songs" && <TrackFeedback track={item} className="card-feedback" />}
    <button className="music-card-title" type="button" onClick={open} title={item.title}>{item.title}{item.explicit && <span className="explicit-badge" aria-label="Explicit">E</span>}</button>
    <button className="music-card-artist" type="button" onClick={() => navigate("/player", { state: { artist: item.artist } })}>{item.artist.name}</button>
    {Number.isInteger(item.movement) && item.movement !== 0 && <span className={`chart-movement ${item.movement > 0 ? "up" : "down"}`} aria-label={`${item.movement > 0 ? "Up" : "Down"} ${Math.abs(item.movement)} places`}>{item.movement > 0 ? "↑" : "↓"} {Math.abs(item.movement)}</span>}
  </article>
}
export function SkeletonCards() { return <div className="chart-skeletons" aria-label="Loading music" role="status">{Array.from({ length: 4 }, (_, index) => <div key={index}><span /><i /><i /></div>)}</div> }
