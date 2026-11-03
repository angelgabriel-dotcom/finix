import { useRef, useState, useEffect } from "react"
import { useMusic } from "../music_context"
import { useAuth } from "../auth_context"
import { extractArtistAndTitle, parseSyncedLyrics } from "../utils"
import { API_BASE_URL } from "../api"
import FullScreenLyrics from "./fullscreenlyrics"
import YouTubeEmbedPlayer from "./youtube_embed_player"
import { useLyricsAutoScroll } from "./use_lyrics_auto_scroll"
import "./bottom_player.css"

const YOUTUBE_DOCK_SIZE_KEY = "finix-youtube-dock-size"

function youtubeVideoId(url) {
  return String(url || "").match(/\/embed\/([A-Za-z0-9_-]{11})(?:[?/#]|$)/)?.[1] || ""
}

function ResizePlayerIcon({ minimized }) {
  return <svg viewBox="0 0 20 20" aria-hidden="true">
    {minimized ? <>
      <path d="M7.5 3.5h-4v4M12.5 3.5h4v4M7.5 16.5h-4v-4M12.5 16.5h4v-4" />
    </> : <>
      <path d="M3.5 7.5h4v-4M16.5 7.5h-4v-4M3.5 12.5h4v4M16.5 12.5h-4v4" />
    </>}
  </svg>
}

function ExternalLinkIcon() {
  return <svg viewBox="0 0 20 20" aria-hidden="true">
    <path d="M11.5 3.5h5v5M9 11l7.2-7.2M15.5 11.5v4a1 1 0 0 1-1 1h-10a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1h4" />
  </svg>
}

export default function BottomPlayer() {
  const { token } = useAuth()
  const { currentArtist, audioUrl, audioSourceType, currentSongTitle, playbackError, setPlaybackError, playbackNotice, setPlaybackNotice, playbackRef, playbackQueue, setQueueIndex, queueIndex, setAudioUrl, setCurrentArtist, setCurrentSongTitle } = useMusic()
  const fullAudioRef = useRef(null)
  const lastTrackKeyRef = useRef("")
  const youtubeFallbackRef = useRef("")
  const [readyUrl, setReadyUrl] = useState("")
  const [syncedLyrics, setSyncedLyrics] = useState([])
  const [lyrics, setLyrics] = useState("")
  const [showLyrics, setShowLyrics] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [endedUrl, setEndedUrl] = useState("")
  const [fullScreenOpen, setFullScreenOpen] = useState(false)
  const [youtubeMinimized, setYoutubeMinimized] = useState(() => {
    try {
      const savedSize = localStorage.getItem(YOUTUBE_DOCK_SIZE_KEY)
      if (savedSize === "small") return true
      if (savedSize === "large") return false
    } catch {
      // A browser can block storage while still allowing playback.
    }
    return window.matchMedia("(max-width: 760px), (max-height: 600px) and (pointer: coarse)").matches
  })
  const trackKey = `${currentArtist?.name || ""}:${currentSongTitle || ""}`
  const isLoading = !playbackError && (!audioUrl || readyUrl !== audioUrl)
  const hasEnded = Boolean(audioUrl) && endedUrl === audioUrl
  const isPreview = audioSourceType === "preview"
  const isYouTube = audioSourceType === "youtube"
  const youtubeId = isYouTube ? youtubeVideoId(audioUrl) : ""

  const toggleYoutubeSize = () => {
    setYoutubeMinimized(value => {
      const nextValue = !value
      try {
        localStorage.setItem(YOUTUBE_DOCK_SIZE_KEY, nextValue ? "small" : "large")
      } catch {
        // The size preference is optional.
      }
      return nextValue
    })
  }

  const handleTrackEnded = async () => {
    playbackRef.current.time = 0
    playbackRef.current.playing = false
    setPlaybackNotice("")
    setEndedUrl(audioUrl)

    const nextIndex = playbackQueue.length ? (queueIndex + 1 + playbackQueue.length) % playbackQueue.length : -1
    const nextTrack = playbackQueue[nextIndex]
    if (!nextTrack || !currentArtist?.name) {
      if (isPreview) {
        setPlaybackNotice("Preview finished")
        return
      }
      if (isYouTube) {
        setPlaybackNotice("Full song finished")
        return
      }
      const audio = fullAudioRef.current
      if (audio && audioUrl) {
        audio.currentTime = 0
        audio.play().catch(() => setPlaybackError("Audio couldn’t restart. Please try again."))
      }
      return
    }

    if (!token) {
      setPlaybackError("Your session ended. Sign in again to continue playing.")
      return
    }

    setQueueIndex(nextIndex)
    setPlaybackError("")
    setPlaybackNotice("Finding next track…")
    setCurrentArtist(currentArtist)
    setCurrentSongTitle(nextTrack.title)
    setAudioUrl("")
    try {
      const params = new URLSearchParams({ query: `${currentArtist.name} ${nextTrack.title}` })
      if (nextTrack.id) params.set("track_id", String(nextTrack.id))
      if (Number(nextTrack.duration) > 0) params.set("duration", String(nextTrack.duration))
      const response = await fetch(`${API_BASE_URL}/resolve-track?${params}`, {
        headers: { Authorization: `Bearer ${token}` },
      })
      if (!response.ok) throw new Error("Track source lookup failed")
      const source = await response.json()
      if (!source.url || !source.type) throw new Error("No playable source was found")
      setAudioUrl(source.url, source.type)
      setPlaybackNotice("")
    } catch {
      setPlaybackNotice("")
      setPlaybackError("Could not find the next track. Please choose another song.")
    }
  }

  const fallBackFromYouTube = async () => {
    if (!audioUrl || youtubeFallbackRef.current === audioUrl) return
    youtubeFallbackRef.current = audioUrl
    if (!token) {
      setPlaybackError("Your session ended. Sign in again to continue playing.")
      return
    }

    const queuedTrack = playbackQueue[queueIndex]
    setPlaybackError("")
    setPlaybackNotice("YouTube can’t play this video here. Loading its preview…")
    setAudioUrl("")
    try {
      const params = new URLSearchParams({
        query: `${currentArtist?.name || ""} ${currentSongTitle || ""}`.trim(),
        preview_only: "true",
      })
      if (queuedTrack?.id) params.set("track_id", String(queuedTrack.id))
      if (Number(queuedTrack?.duration) > 0) params.set("duration", String(queuedTrack.duration))
      const response = await fetch(`${API_BASE_URL}/resolve-track?${params}`, {
        headers: { Authorization: `Bearer ${token}` },
      })
      if (!response.ok) throw new Error("Preview lookup failed")
      const source = await response.json()
      if (!source.url || !source.type || source.type === "youtube") throw new Error("No fallback source")
      setAudioUrl(source.url, source.type)
      setPlaybackNotice("")
    } catch {
      setPlaybackNotice("")
      setPlaybackError("This YouTube video can’t play here, and no preview is available.")
    } finally {
      youtubeFallbackRef.current = ""
    }
  }

  useEffect(() => {
    const media = fullAudioRef.current
    if (!media || !audioUrl) return undefined
    let hls
    let cancelled = false

    if (audioSourceType === "hls") {
      if (media.canPlayType("application/vnd.apple.mpegurl")) {
        media.src = audioUrl
      } else {
        import("hls.js").then(({ default: Hls }) => {
          if (cancelled) return
          if (!Hls.isSupported()) {
            setPlaybackError("This browser can’t play HLS audio.")
            return
          }
          hls = new Hls({ enableWorker: true, lowLatencyMode: false, maxBufferLength: 18 })
          hls.loadSource(audioUrl)
          hls.attachMedia(media)
        }).catch(() => setPlaybackError("The HLS player couldn’t be loaded."))
      }
    } else {
      media.src = audioUrl
    }

    return () => {
      cancelled = true
      if (hls) hls.destroy()
      if (audioSourceType === "hls" && media) {
        media.pause()
        media.removeAttribute("src")
        media.load()
      }
    }
  }, [audioUrl, audioSourceType, setPlaybackError])

  useEffect(() => {
    if (lastTrackKeyRef.current === trackKey) return
    lastTrackKeyRef.current = trackKey
    const audio = fullAudioRef.current
    if (audio) {
      audio.pause()
      audio.currentTime = 0
      audio.volume = 1
    }
    setCurrentTime(0)
    setEndedUrl("")
    setReadyUrl("")
    youtubeFallbackRef.current = ""
    playbackRef.current.time = 0
    playbackRef.current.playing = false
  }, [trackKey, playbackRef])

  useEffect(() => {
    if (!currentArtist || !currentSongTitle || !token) return undefined
    let cancelled = false
    const { artist, title } = extractArtistAndTitle(currentSongTitle, currentArtist.name)
    fetch(`${API_BASE_URL}/lyrics?artist=${encodeURIComponent(artist)}&title=${encodeURIComponent(title)}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then(response => response.json())
      .then(data => {
        if (cancelled) return
        setLyrics(data.lyrics || "")
        setSyncedLyrics(parseSyncedLyrics(data.synced))
      })
      .catch(() => {
        if (!cancelled) {
          setLyrics("Lyrics not available")
          setSyncedLyrics([])
        }
      })
    return () => { cancelled = true }
  }, [currentArtist, currentSongTitle, token])

  let activeLine = -1
  for (let index = 0; index < syncedLyrics.length; index += 1) {
    if (syncedLyrics[index].time > currentTime) break
    activeLine = index
  }
  const {
    activeLineRef: drawerActiveLineRef,
    containerRef: drawerContainerRef,
    paused: drawerAutoScrollPaused,
    pause: pauseDrawerAutoScroll,
    resume: resumeDrawerAutoScroll,
    handleKeyDown: handleDrawerLyricsKeyDown,
    handlePointerDown: handleDrawerPointerDown,
  } = useLyricsAutoScroll({
    activeLine,
    enabled: showLyrics && syncedLyrics.length > 0,
    resetKey: trackKey,
  })
  if (!audioUrl && !currentSongTitle) return null

  return (
    <>
      {showLyrics && <section className={`lyrics-drawer ${isYouTube ? "youtube-active" : ""} ${isYouTube && youtubeMinimized ? "youtube-minimized" : ""}`} aria-label="Lyrics">
        <header className="lyrics-drawer-header">
          <div><span>{syncedLyrics.length > 0 ? "TIME-SYNCED" : "NOW PLAYING"}</span><h2>Lyrics</h2></div>
          <button className="lyrics-close" onClick={() => setShowLyrics(false)} aria-label="Close lyrics">×</button>
        </header>
        {currentSongTitle && <p className="lyrics-track-name">{currentSongTitle} · {currentArtist?.name}</p>}
        {drawerAutoScrollPaused && <button className="lyrics-auto-resume" type="button" onClick={resumeDrawerAutoScroll}>Auto-scroll paused · Resume</button>}
        {syncedLyrics.length > 0 ? <div
          className="lyrics-lines"
          ref={drawerContainerRef}
          onWheel={pauseDrawerAutoScroll}
          onTouchMove={pauseDrawerAutoScroll}
          onPointerDown={handleDrawerPointerDown}
          onKeyDown={handleDrawerLyricsKeyDown}
          role="list"
          aria-label="Time-synchronized lyrics"
          tabIndex={0}
        >{syncedLyrics.map((line, index) => <p
          className={index === activeLine ? "lyric-line active" : "lyric-line"}
          key={`${line.time}-${index}`}
          ref={index === activeLine ? drawerActiveLineRef : null}
          role="listitem"
          aria-current={index === activeLine ? "true" : undefined}
        >{line.text}</p>)}</div> : <>
          {lyrics && <p className="lyrics-note">Time-synced lyrics aren’t available for this track, so auto-scroll is disabled.</p>}
          <pre className="lyrics-plain" tabIndex={0}>{lyrics || "Finding lyrics…"}</pre>
        </>}
      </section>}

      <div className={`playback-dock ${isYouTube ? "youtube-mode" : ""}`}>
        {audioUrl && isYouTube && youtubeId && <section className={`youtube-player-panel ${youtubeMinimized ? "minimized" : ""}`} aria-label="YouTube full-song player">
          <header>
            <span className="youtube-provider"><i />YouTube</span>
            <div className="youtube-panel-actions">
              <button
                className="youtube-panel-icon"
                type="button"
                onClick={toggleYoutubeSize}
                aria-expanded={!youtubeMinimized}
                aria-controls="finix-youtube-player"
                aria-label={youtubeMinimized ? "Enlarge YouTube player" : "Shrink YouTube player"}
                title={youtubeMinimized ? "Enlarge player" : "Shrink player"}
              ><ResizePlayerIcon minimized={youtubeMinimized} /></button>
              <a className="youtube-panel-icon" href={`https://www.youtube.com/watch?v=${youtubeId}`} target="_blank" rel="noreferrer" aria-label="Open this song on YouTube" title="Open on YouTube"><ExternalLinkIcon /></a>
            </div>
          </header>
          <div className="youtube-player-frame" id="finix-youtube-player">
            <YouTubeEmbedPlayer
              key={audioUrl}
              videoId={youtubeId}
              onReady={() => {
                setReadyUrl(audioUrl)
                setPlaybackError("")
                setPlaybackNotice("Full song ready — tap YouTube play if it doesn’t start")
              }}
              onPlaying={() => {
                playbackRef.current.playing = true
                setEndedUrl("")
                setPlaybackNotice("")
              }}
              onPause={buffering => {
                playbackRef.current.playing = false
                if (buffering) setPlaybackNotice("Buffering full song…")
                else setPlaybackNotice("")
              }}
              onTimeUpdate={time => {
                setCurrentTime(time)
                playbackRef.current.time = time
              }}
              onEnded={handleTrackEnded}
              onError={fallBackFromYouTube}
            />
          </div>
        </section>}

        <div className="bottom-player" role="region" aria-label="Music player">
          <div className="player-track">
            {currentArtist?.image && <img src={currentArtist.image} alt="" />}
            <div className="player-track-copy">
              <strong title={currentSongTitle}>{currentSongTitle || "Unknown track"}</strong>
              <span role={playbackError || playbackNotice ? "status" : undefined}>{playbackError || playbackNotice || (isLoading ? "Finding audio…" : hasEnded ? (isPreview ? "Preview finished" : "Finished") : isPreview ? `30-second preview · ${currentArtist?.name || ""}` : isYouTube ? `Full song via YouTube · ${currentArtist?.name || ""}` : currentArtist?.name)}</span>
            </div>
          </div>
          {audioUrl && !isYouTube && <audio ref={fullAudioRef} className="player-audio" controls autoPlay preload="auto" src={audioSourceType === "hls" ? undefined : audioUrl}
            onLoadedMetadata={event => { event.currentTarget.currentTime = 0 }}
            onCanPlay={() => {
              setReadyUrl(audioUrl)
              setPlaybackError("")
              if (fullAudioRef.current?.paused) fullAudioRef.current.play().catch(error => {
                if (error?.name === "NotAllowedError") {
                  setPlaybackNotice(isPreview ? "Preview ready — tap play" : "Ready — tap play")
                } else {
                  setPlaybackError("Audio couldn’t start. Please try again.")
                }
              })
            }}
            onTimeUpdate={event => {
              setCurrentTime(event.currentTarget.currentTime)
              playbackRef.current.time = event.currentTarget.currentTime
            }}
            onEnded={handleTrackEnded}
            onPlay={() => { playbackRef.current.playing = true; setEndedUrl(""); setPlaybackNotice("") }}
            onPause={() => { playbackRef.current.playing = false }}
            onError={() => setPlaybackError("Audio couldn’t load. Please try another track.")} />}
          {audioUrl && isYouTube && youtubeId && <div className="youtube-source-status"><i /><span><strong>Full song</strong><small>Playing through YouTube</small></span></div>}
          <div className="player-actions">
            <button className={`lyrics-toggle ${showLyrics ? "active" : ""}`} onClick={() => setShowLyrics(value => !value)} aria-expanded={showLyrics} aria-label={showLyrics ? "Hide lyrics" : "Show lyrics"}>♫ <span>Lyrics</span></button>
            <button className="lyrics-fullscreen" onClick={() => setFullScreenOpen(true)} aria-label="Open fullscreen lyrics">⛶</button>
          </div>
        </div>
      </div>
      <FullScreenLyrics isOpen={fullScreenOpen} onClose={() => setFullScreenOpen(false)} currentArtist={currentArtist}
        currentSongTitle={currentSongTitle} lyrics={lyrics} syncedLyrics={syncedLyrics} activeLine={activeLine} />
    </>
  )
}
