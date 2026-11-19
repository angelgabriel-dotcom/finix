import { useEffect, useRef } from "react"

export function useAudioPlayback({ controller, audioRef, youtubeRef, audioUrl, audioSourceType, sourceRevision }) {
  const switchingRef = useRef(false)
  const recoverRef = useRef(() => {})
  useEffect(() => {
    controller.setDriver({
      play: () => audioSourceType === "youtube" ? youtubeRef.current?.play() : audioRef.current?.play(),
      pause: () => audioSourceType === "youtube" ? youtubeRef.current?.pause() : audioRef.current?.pause(),
      seek: time => {
        if (audioSourceType === "youtube") youtubeRef.current?.seek(time)
        else if (audioRef.current && Number.isFinite(audioRef.current.duration)) audioRef.current.currentTime = time
      },
    })
    return () => controller.setDriver(null)
  }, [controller, audioSourceType, audioRef, youtubeRef])

  useEffect(() => {
    const media = audioRef.current
    if (!media) return undefined
    let hls
    let cancelled = false
    let retryTimer
    let stallTimer
    let retries = 0
    let lastTime = 0
    const current = () => !cancelled && controller.state.sourceRevision === sourceRevision
    const clearStall = () => { window.clearTimeout(stallTimer); stallTimer = undefined }
    const armStall = () => {
      if (current() && controller.shouldPlay && !stallTimer) stallTimer = window.setTimeout(() => { stallTimer = undefined; recover() }, 12000)
    }
    switchingRef.current = true
    media.pause()
    media.removeAttribute("src")
    media.load()
    if (!audioUrl || audioSourceType === "youtube") {
      switchingRef.current = false
      return undefined
    }
    const fail = message => { if (current()) controller.reportError(message) }
    const recover = () => {
      if (!current() || !controller.shouldPlay || retryTimer) return
      if (!navigator.onLine) {
        controller.update({ buffering: true, playbackNotice: "Waiting for your connection…" })
        return
      }
      if (retries >= 3) { fail("Connection interrupted. Tap retry to continue from here."); return }
      retries += 1
      controller.update({ buffering: true, playbackNotice: "Reconnecting your song…" })
      retryTimer = window.setTimeout(() => {
        retryTimer = undefined
        if (!current() || !controller.shouldPlay) return
        if (hls) hls.startLoad(media.currentTime || controller.state.position)
        else {
          switchingRef.current = true
          controller.update({ resumePosition: media.currentTime || controller.state.position })
          media.load()
        }
        armStall()
      }, 500 * 2 ** (retries - 1))
    }
    recoverRef.current = recover
    const stalled = () => {
      if (!current() || !controller.shouldPlay) return
      controller.reportBuffering()
      armStall()
    }
    const metadata = () => {
      if (!current()) return
      const position = controller.state.resumePosition
      if (position > 0 && Number.isFinite(media.duration)) media.currentTime = Math.min(position, Math.max(0, media.duration - 0.1))
      controller.update({ resumePosition: 0 })
      switchingRef.current = false
    }
    const ready = () => {
      if (!current() || media.ended) return
      switchingRef.current = false
      controller.reportReady({ start: media.paused })
    }
    const playing = () => { if (current()) { retries = 0; clearStall(); switchingRef.current = false; controller.reportPlaying() } }
    const pause = () => {
      if (!current() || switchingRef.current || media.ended) return
      clearStall()
      if (media.error) controller.reportBuffering()
      else controller.reportPause()
    }
    const progress = () => {
      if (!current()) return
      if (media.currentTime > lastTime + 0.01) clearStall()
      lastTime = media.currentTime
      controller.reportProgress(media.currentTime, media.duration)
    }
    const ended = () => { if (current()) { progress(); void controller.ended() } }
    const error = () => { if (current()) recover() }
    const events = { loadedmetadata: metadata, canplay: ready, play: armStall, playing, pause, timeupdate: progress, ended, error, waiting: stalled, stalled }
    for (const [name, callback] of Object.entries(events)) media.addEventListener(name, callback)
    armStall()
    if (audioSourceType === "hls" && !media.canPlayType("application/vnd.apple.mpegurl")) {
      import("hls.js").then(({ default: Hls }) => {
        if (!current()) return
        if (!Hls.isSupported()) { fail("This browser can’t play this hosted song."); return }
        hls = new Hls({ enableWorker: true, lowLatencyMode: false, maxBufferLength: 45, backBufferLength: 30, manifestLoadingMaxRetry: 2, fragLoadingMaxRetry: 2 })
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (!current() || !data.fatal) return
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) recover()
          else if (data.type === Hls.ErrorTypes.MEDIA_ERROR && retries < 3) { retries += 1; hls.recoverMediaError() }
          else fail("Audio couldn’t recover. Tap retry to continue.")
        })
        hls.attachMedia(media)
        hls.loadSource(audioUrl)
      }).catch(() => fail("The audio player couldn’t load. Tap retry."))
    } else media.src = audioUrl
    const online = () => { retries = 0; recover() }
    const pageShow = () => { if (current() && controller.shouldPlay && media.paused && !media.ended) void controller.play() }
    window.addEventListener("online", online)
    window.addEventListener("pageshow", pageShow)
    return () => {
      cancelled = true
      window.clearTimeout(retryTimer)
      clearStall()
      for (const [name, callback] of Object.entries(events)) media.removeEventListener(name, callback)
      window.removeEventListener("online", online)
      window.removeEventListener("pageshow", pageShow)
      if (hls) {
        try { hls.destroy() } catch { /* Cleanup must leave React's page intact. */ }
      }
      switchingRef.current = true
      media.pause()
      media.removeAttribute("src")
      media.load()
    }
  }, [audioRef, controller, audioUrl, audioSourceType, sourceRevision])
  return { recoverRef }
}
