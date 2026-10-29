import { useRef, useState, useEffect } from "react"
import { useMusic } from "../music_context"
import { extractArtistAndTitle } from "../utils"
import FullScreenLyrics from "./fullscreenlyrics"
import "./bottom_player.css"

export default function BottomPlayer() {
  const { currentArtist, audioUrl, audioSourceType, currentSongTitle, playbackError, setPlaybackError, playbackNotice, setPlaybackNotice, playbackRef } = useMusic()
  const fullAudioRef = useRef(null)
  const lastTrackKeyRef = useRef("")
  const [readyUrl, setReadyUrl] = useState("")
  const [syncedLyrics, setSyncedLyrics] = useState([])
  const [lyrics, setLyrics] = useState("")
  const [showLyrics, setShowLyrics] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [endedUrl, setEndedUrl] = useState("")
  const [fullScreenOpen, setFullScreenOpen] = useState(false)
  const trackKey = `${currentArtist?.name || ""}:${currentSongTitle || ""}`
  const isLoading = !playbackError && (!audioUrl || readyUrl !== audioUrl)
  const hasEnded = Boolean(audioUrl) && endedUrl === audioUrl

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
    playbackRef.current.time = 0
    playbackRef.current.playing = false
  }, [trackKey, playbackRef])

  useEffect(() => {
    if (!currentArtist || !currentSongTitle) return undefined
    let cancelled = false
    const { artist, title } = extractArtistAndTitle(currentSongTitle, currentArtist.name)
    fetch(`http://localhost:8000/lyrics?artist=${encodeURIComponent(artist)}&title=${encodeURIComponent(title)}`)
      .then(response => response.json())
      .then(data => {
        if (cancelled) return
        setLyrics(data.lyrics || "")
        if (data.synced) {
          const lines = data.synced.split("\n").map(line => {
            const match = line.match(/\[(\d+):(\d+\.\d+)\](.*)/)
            if (!match) return null
            return { time: Number(match[1]) * 60 + Number(match[2]), text: match[3].trim() }
          }).filter(Boolean)
          setSyncedLyrics(lines)
        } else {
          setSyncedLyrics([])
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLyrics("Lyrics not available")
          setSyncedLyrics([])
        }
      })
    return () => { cancelled = true }
  }, [currentArtist, currentSongTitle])

  const activeLine = syncedLyrics.reduce((active, line, index) => line.time <= currentTime ? index : active, 0)
  if (!audioUrl && !currentSongTitle) return null

  return (
    <>
      {showLyrics && <section className="lyrics-drawer" aria-label="Lyrics">
        <header className="lyrics-drawer-header">
          <div><span>NOW PLAYING</span><h2>Lyrics</h2></div>
          <button className="lyrics-close" onClick={() => setShowLyrics(false)} aria-label="Close lyrics">×</button>
        </header>
        {currentSongTitle && <p className="lyrics-track-name">{currentSongTitle} · {currentArtist?.name}</p>}
        {syncedLyrics.length > 0 ? <div className="lyrics-lines">{syncedLyrics.map((line, index) => <p className={index === activeLine ? "lyric-line active" : "lyric-line"} key={`${line.time}-${index}`}>{line.text}</p>)}</div> : <>
          {lyrics && <p className="lyrics-note">Synced lyrics aren’t available for this track.</p>}
          <pre className="lyrics-plain">{lyrics || "Finding lyrics…"}</pre>
        </>}
      </section>}

      <div className="bottom-player" role="region" aria-label="Music player">
        <div className="player-track">
          {currentArtist?.image && <img src={currentArtist.image} alt="" />}
          <div className="player-track-copy">
            <strong title={currentSongTitle}>{currentSongTitle || "Unknown track"}</strong>
            <span role={playbackError || playbackNotice ? "status" : undefined}>{playbackError || playbackNotice || (isLoading ? "Finding audio…" : hasEnded ? "Finished" : currentArtist?.name)}</span>
          </div>
        </div>
        {audioUrl && <audio ref={fullAudioRef} className="player-audio" controls autoPlay preload="auto" src={audioSourceType === "hls" ? undefined : audioUrl}
          onLoadedMetadata={event => { event.currentTarget.currentTime = 0 }}
          onCanPlay={() => {
            setReadyUrl(audioUrl)
            setPlaybackError("")
            if (fullAudioRef.current?.paused) fullAudioRef.current.play().catch(() => setPlaybackError("Audio couldn’t start. Please try again."))
          }}
          onTimeUpdate={event => {
            setCurrentTime(event.currentTarget.currentTime)
            playbackRef.current.time = event.currentTarget.currentTime
          }}
          onEnded={() => {
            playbackRef.current.time = 0
            playbackRef.current.playing = false
            setPlaybackNotice("")
            setEndedUrl(audioUrl)
          }}
          onPlay={() => { playbackRef.current.playing = true; setEndedUrl("") }}
          onPause={() => { playbackRef.current.playing = false }}
          onError={() => setPlaybackError("Audio couldn’t load. Please try another track.")} />}
        <div className="player-actions">
          <button className={`lyrics-toggle ${showLyrics ? "active" : ""}`} onClick={() => setShowLyrics(value => !value)} aria-expanded={showLyrics} aria-label={showLyrics ? "Hide lyrics" : "Show lyrics"}>♫ <span>Lyrics</span></button>
          <button className="lyrics-fullscreen" onClick={() => setFullScreenOpen(true)} aria-label="Open fullscreen lyrics">⛶</button>
        </div>
      </div>
      <FullScreenLyrics isOpen={fullScreenOpen} onClose={() => setFullScreenOpen(false)} currentArtist={currentArtist}
        currentSongTitle={currentSongTitle} lyrics={lyrics} syncedLyrics={syncedLyrics} activeLine={activeLine} />
    </>
  )
}
