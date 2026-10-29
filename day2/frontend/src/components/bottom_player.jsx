import { useRef, useState, useEffect } from "react"
import { useMusic } from "../music_context"
import { extractArtistAndTitle } from "../utils"
import FullScreenLyrics from "./fullscreenlyrics"
import "./bottom_player.css"

export default function BottomPlayer() {
  const { currentArtist, audioUrl, audioSourceType, currentSongTitle, playbackError, setPlaybackError, playbackNotice, setPlaybackNotice, playbackRef, playbackQueue, setQueueIndex, queueIndex, setAudioUrl, setCurrentArtist, setCurrentSongTitle } = useMusic()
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

  const handleTrackEnded = async () => {
    playbackRef.current.time = 0
    playbackRef.current.playing = false
    setPlaybackNotice("")
    setEndedUrl(audioUrl)

    const nextIndex = playbackQueue.length ? (queueIndex + 1 + playbackQueue.length) % playbackQueue.length : -1
    const nextTrack = playbackQueue[nextIndex]
    if (!nextTrack || !currentArtist?.name) {
      const audio = fullAudioRef.current
      if (audio && audioUrl) {
        audio.currentTime = 0
        audio.play().catch(() => setPlaybackError("Audio couldn’t restart. Please try again."))
      }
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
      const response = await fetch(`http://localhost:8000/resolve-track?${params}`)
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
          const lines = data.synced.split("\n").flatMap(line => {
            const timestamps = [...line.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)]
            if (!timestamps.length) return []
            const text = line.replace(/\[\d+:\d+(?:\.\d+)?\]/g, "").trim()
            return timestamps.map(([, minutes, seconds]) => ({
              time: Number(minutes) * 60 + Number(seconds),
              text
            }))
          }).sort((a, b) => a.time - b.time)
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

  useEffect(() => {
    const audio = fullAudioRef.current
    if (!audio) return undefined
    let frame = null
    let lastUpdate = -1
    const syncLyricsToAudio = () => {
      frame = null
      const time = audio.currentTime
      if (lastUpdate < 0 || Math.abs(time - lastUpdate) >= 0.07) {
        lastUpdate = time
        setCurrentTime(time)
        playbackRef.current.time = time
      }
      if (!audio.paused && !audio.ended) frame = requestAnimationFrame(syncLyricsToAudio)
    }
    const start = () => {
      if (frame === null) frame = requestAnimationFrame(syncLyricsToAudio)
    }
    const stop = () => {
      if (frame !== null) cancelAnimationFrame(frame)
      frame = null
    }
    const syncAfterSeek = () => {
      lastUpdate = audio.currentTime
      setCurrentTime(audio.currentTime)
    }
    audio.addEventListener("play", start)
    audio.addEventListener("pause", stop)
    audio.addEventListener("seeked", syncAfterSeek)
    if (!audio.paused) start()
    return () => {
      stop()
      audio.removeEventListener("play", start)
      audio.removeEventListener("pause", stop)
      audio.removeEventListener("seeked", syncAfterSeek)
    }
  }, [audioUrl, playbackRef])

  let activeLine = -1
  for (let index = 0; index < syncedLyrics.length; index += 1) {
    if (syncedLyrics[index].time > currentTime) break
    activeLine = index
  }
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
          onEnded={handleTrackEnded}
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
