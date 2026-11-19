import { useCallback, useEffect, useRef, useState } from "react"
import { useMusic } from "../music_context"
import { useAuth } from "../auth_context"
import { extractArtistAndTitle, parseSyncedLyrics } from "../utils"
import { text } from "../track_data"
import { API_BASE_URL } from "../api"
import FullScreenLyrics from "./fullscreenlyrics"
import YouTubeEmbedPlayer from "./youtube_embed_player"
import { useAudioPlayback } from "./use_audio_playback"
import { useMediaSession } from "./use_media_session"
import "./bottom_player.css"
import TrackFeedback from "./track_feedback"

function timeLabel(time) {
  const seconds = Math.max(0, Math.floor(Number(time) || 0))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
}
function ControlIcon({ name }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true">{name === "pause" ? <path d="M7 5h3v14H7zm7 0h3v14h-3z" /> : name === "play" ? <path d="m8 5 11 7-11 7z" /> : name === "next" ? <path d="m5 5 10 7-10 7zm11 0h3v14h-3z" /> : <path d="m19 5-10 7 10 7zM5 5h3v14H5z" />}</svg>
}
export default function BottomPlayer() {
  const { token } = useAuth()
  const music = useMusic()
  const { controller, currentTrack, currentArtist, currentSongTitle, audioUrl, audioSourceType, sourceRevision, playbackError, playbackNotice, playing, buffering, resolving, position, duration, autoplay, radioLoading } = music
  const audioRef = useRef(null)
  const youtubeRef = useRef(null)
  const [lyricsResult, setLyricsResult] = useState(null)
  const [fullScreenOpen, setFullScreenOpen] = useState(false)
  const [youtubeMinimized, setYoutubeMinimized] = useState(() => {
    try { const saved = localStorage.getItem("finix-youtube-dock-size"); if (saved) return saved === "small" } catch { /* Optional preference. */ }
    return window.matchMedia("(max-width: 760px)").matches
  })
  const isYouTube = audioSourceType === "youtube"
  const isPreview = audioSourceType === "preview"
  const playbackActive = playing || buffering && controller.shouldPlay
  const youtubeId = isYouTube ? String(audioUrl).match(/\/embed\/([A-Za-z0-9_-]{11})/)?.[1] : ""
  const lyricsKey = `${currentArtist?.name || ""}:${currentSongTitle}`
  const lyrics = lyricsResult?.key === lyricsKey ? lyricsResult.lyrics : "Finding lyrics…"
  const syncedLyrics = lyricsResult?.key === lyricsKey ? lyricsResult.synced : []
  const closeLyrics = useCallback(() => setFullScreenOpen(false), [])
  useAudioPlayback({ controller, audioRef, youtubeRef, audioUrl, audioSourceType, sourceRevision })
  useMediaSession({ controller, currentTrack, playing, audioUrl, position, duration })
  useEffect(() => {
    if (!currentArtist?.name || !currentSongTitle || !token) return undefined
    const abort = new AbortController()
    const { artist, title } = extractArtistAndTitle(currentSongTitle, currentArtist.name)
    fetch(`${API_BASE_URL}/lyrics?${new URLSearchParams({ artist, title })}`, { headers: { Authorization: `Bearer ${token}` }, signal: abort.signal })
      .then(response => response.ok ? response.json() : { lyrics: "Lyrics not available" })
      .then(data => { if (!abort.signal.aborted) setLyricsResult({ key: lyricsKey, lyrics: text(data?.lyrics, 200000) || "Lyrics not available", synced: parseSyncedLyrics(data?.synced) }) })
      .catch(error => { if (error.name !== "AbortError") setLyricsResult({ key: lyricsKey, lyrics: "Lyrics not available", synced: [] }) })
    return () => abort.abort()
  }, [currentArtist?.name, currentSongTitle, token, lyricsKey])
  useEffect(() => {
    const save = () => controller.persist()
    window.addEventListener("pagehide", save)
    return () => window.removeEventListener("pagehide", save)
  }, [controller])
  let activeLine = -1
  for (let index = 0; index < syncedLyrics.length; index += 1) { if (syncedLyrics[index].time > position) break; activeLine = index }
  const toggleSize = () => setYoutubeMinimized(value => {
    try { localStorage.setItem("finix-youtube-dock-size", value ? "large" : "small") } catch { /* Optional preference. */ }
    return !value
  })
  const revisionMatches = () => controller.state.sourceRevision === sourceRevision
  return <>
    <audio ref={audioRef} id="finix-audio" preload="auto" playsInline hidden />
    {currentTrack && <div className={`playback-dock ${isYouTube ? "youtube-mode" : ""}`}>
      {audioUrl && isYouTube && youtubeId && <section className={`youtube-player-panel ${youtubeMinimized ? "minimized" : ""}`} aria-label="YouTube full-song player">
        <header><span className="youtube-provider"><i />YouTube</span><div className="youtube-panel-actions">
          <button className="youtube-panel-icon" type="button" onClick={toggleSize} aria-label={youtubeMinimized ? "Enlarge YouTube player" : "Shrink YouTube player"} aria-expanded={!youtubeMinimized}>↗</button>
          <a className="youtube-panel-icon" href={`https://www.youtube.com/watch?v=${youtubeId}`} target="_blank" rel="noreferrer" aria-label="Open song on YouTube">↗</a>
        </div></header>
        <div className="youtube-player-frame"><YouTubeEmbedPlayer ref={youtubeRef} key={`${youtubeId}:${sourceRevision}`} videoId={youtubeId}
          onReady={() => { if (revisionMatches()) { controller.reportReady(); controller.update({ playbackNotice: "YouTube may pause in the background" }) } }}
          onPlaying={() => { if (revisionMatches()) controller.reportPlaying() }}
          onPause={waiting => { if (revisionMatches()) { if (waiting) controller.reportBuffering(); else controller.reportPause() } }}
          onTimeUpdate={(time, fullDuration) => { if (revisionMatches()) controller.reportProgress(time, fullDuration) }}
          onEnded={() => { if (revisionMatches()) void controller.ended() }}
          onAutoplayBlocked={() => { if (revisionMatches()) controller.reportAutoplayBlocked() }}
          onError={() => { if (revisionMatches()) void controller.fallback() }} />
        </div>
      </section>}
      <div className="bottom-player" role="region" aria-label="Music player">
        <div className="player-track">{(currentTrack.image || currentArtist?.image) && <img src={currentTrack.image || currentArtist.image} alt="" />}
          <div className="player-track-copy"><strong title={currentSongTitle}>{currentSongTitle}</strong>
            <span role="status">{playbackError || playbackNotice || (resolving ? "Finding your song…" : buffering ? "Buffering…" : isPreview ? `Song preview · ${currentArtist?.name}` : isYouTube ? `Via YouTube · ${currentArtist?.name}` : currentArtist?.name)}</span>
          </div>
          <TrackFeedback track={currentTrack} className="player-feedback" />
        </div>
        <div className="player-transport">
          <div className="transport-buttons">
            <button type="button" onClick={controller.previousTrack} aria-label="Previous track"><ControlIcon name="previous" /></button>
            <button type="button" className="transport-play" onClick={controller.toggle} aria-label={playbackActive ? "Pause" : "Play"}><ControlIcon name={playbackActive ? "pause" : "play"} /></button>
            <button type="button" onClick={() => { void controller.nextTrack() }} aria-label="Next track" disabled={resolving}><ControlIcon name="next" /></button>
          </div>
          <div className="player-timeline"><span>{timeLabel(position)}</span><input type="range" min="0" max={duration || 1} step="0.1" value={Math.min(position, duration || 1)} disabled={!audioUrl || !duration} onChange={event => controller.seek(Number(event.target.value))} aria-label="Playback position" aria-valuetext={`${timeLabel(position)} of ${timeLabel(duration)}`} /><span>{timeLabel(duration)}</span></div>
        </div>
        <div className="player-actions">
          <div className="player-tools">
            {playbackError && <button className="lyrics-toggle player-retry" type="button" onClick={controller.retry}>Retry</button>}
            <button className="favorite-toggle" type="button" onClick={controller.like} disabled={music.favorited || !audioUrl} aria-pressed={music.favorited} aria-label="Save song to favorites">{music.favorited ? "♥" : "♡"}</button>
            <button className="lyrics-toggle" type="button" onClick={() => setFullScreenOpen(true)} aria-expanded={fullScreenOpen} aria-controls="fullscreen-lyrics" aria-haspopup="dialog" aria-label="Open fullscreen lyrics"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h12M6 10h12M6 15h8M6 20h5" /></svg><span>Lyrics</span></button>
          </div>
          <button className={`autoplay-toggle ${autoplay ? "active" : ""}`} type="button" onClick={() => controller.setAutoplay(!autoplay)} aria-pressed={autoplay} aria-busy={radioLoading} aria-label={`Autoplay: ${autoplay ? "on" : "off"}. ${radioLoading ? "Finding similar songs." : "Play similar songs when the queue ends."}`} title="Play similar songs when the queue ends"><span className="autoplay-label">Autoplay</span><span className="autoplay-state" aria-hidden="true">{autoplay ? "On" : "Off"}</span></button>
        </div>
      </div>
    </div>}
    <FullScreenLyrics isOpen={fullScreenOpen && Boolean(currentTrack)} onClose={closeLyrics} currentArtist={currentArtist} currentSongTitle={currentSongTitle} lyrics={lyrics} syncedLyrics={syncedLyrics} activeLine={activeLine} />
  </>
}
