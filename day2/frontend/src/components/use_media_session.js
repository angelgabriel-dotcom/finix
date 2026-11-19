import { useEffect } from "react"

export function useMediaSession({ controller, currentTrack, playing, audioUrl, position, duration }) {
  useEffect(() => {
    if (!("mediaSession" in navigator)) return undefined
    const session = navigator.mediaSession
    const handlers = {
      play: controller.play,
      pause: controller.pause,
      stop: controller.stop,
      previoustrack: controller.previousTrack,
      nexttrack: () => { void controller.nextTrack() },
      seekbackward: details => controller.seek(controller.state.position - (details.seekOffset || 10)),
      seekforward: details => controller.seek(controller.state.position + (details.seekOffset || 10)),
      seekto: details => controller.seek(details.seekTime),
    }
    for (const [action, handler] of Object.entries(handlers)) {
      try { session.setActionHandler(action, handler) } catch { /* Support varies by device. */ }
    }
    return () => {
      for (const action of Object.keys(handlers)) {
        try { session.setActionHandler(action, null) } catch { /* Unsupported action. */ }
      }
      session.metadata = null
      session.playbackState = "none"
    }
  }, [controller])
  useEffect(() => {
    if (!("mediaSession" in navigator) || !("MediaMetadata" in window)) return
    navigator.mediaSession.metadata = currentTrack ? new window.MediaMetadata({
      title: currentTrack.title, artist: currentTrack.artist?.name || "", album: currentTrack.album_title || "Finix",
      artwork: (currentTrack.image || currentTrack.artist?.image) ? [{ src: currentTrack.image || currentTrack.artist.image }] : [],
    }) : null
  }, [currentTrack])
  useEffect(() => {
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = audioUrl ? (playing ? "playing" : "paused") : "none"
  }, [audioUrl, playing])
  useEffect(() => {
    if (!("mediaSession" in navigator) || !navigator.mediaSession.setPositionState) return
    try {
      if (Number.isFinite(duration) && duration > 0) navigator.mediaSession.setPositionState({ duration, position: Math.max(0, Math.min(position, duration)), playbackRate: 1 })
      else navigator.mediaSession.setPositionState()
    } catch { /* Some browsers don't expose a seekable session. */ }
  }, [position, duration])
}
