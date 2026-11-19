import { useEffect, useImperativeHandle, useRef } from "react"

let youtubeApiPromise

function loadYouTubeApi() {
  if (window.YT?.Player) return Promise.resolve(window.YT)
  if (youtubeApiPromise) return youtubeApiPromise

  youtubeApiPromise = new Promise((resolve, reject) => {
    const previousReady = window.onYouTubeIframeAPIReady
    const timeout = window.setTimeout(() => reject(new Error("YouTube player timed out")), 15000)
    window.onYouTubeIframeAPIReady = () => {
      window.clearTimeout(timeout)
      if (typeof previousReady === "function") {
        try { previousReady() } catch { /* Another subscriber must not block this player. */ }
      }
      if (window.YT?.Player) resolve(window.YT)
      else reject(new Error("YouTube player is unavailable"))
    }

    let script = document.querySelector("script[data-finix-youtube-api]")
    if (!script) {
      script = document.createElement("script")
      script.src = "https://www.youtube.com/iframe_api"
      script.async = true
      script.dataset.finixYoutubeApi = "true"
      document.head.appendChild(script)
    }
    script.addEventListener("error", () => {
      window.clearTimeout(timeout)
      reject(new Error("YouTube player could not be loaded"))
    }, { once: true })
  }).catch(error => {
    youtubeApiPromise = undefined
    if (!window.YT?.Player) document.querySelector("script[data-finix-youtube-api]")?.remove()
    throw error
  })

  return youtubeApiPromise
}

export default function YouTubeEmbedPlayer({
  ref,
  videoId,
  onReady,
  onPlaying,
  onPause,
  onEnded,
  onTimeUpdate,
  onError,
  onAutoplayBlocked,
}) {
  const hostRef = useRef(null)
  const playerRef = useRef(null)
  const startWaitRef = useRef(() => {})
  useImperativeHandle(ref, () => ({
    play: () => { startWaitRef.current(); return playerRef.current?.playVideo() },
    pause: () => playerRef.current?.pauseVideo(),
    seek: time => playerRef.current?.seekTo(time, true),
  }), [])
  const callbacksRef = useRef({})

  useEffect(() => {
    callbacksRef.current = { onReady, onPlaying, onPause, onEnded, onTimeUpdate, onError, onAutoplayBlocked }
  }, [onReady, onPlaying, onPause, onEnded, onTimeUpdate, onError, onAutoplayBlocked])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return undefined
    let cancelled = false
    let player
    let progressTimer
    let readyTimer
    let bufferingTimer
    const clearWait = () => { window.clearTimeout(readyTimer); window.clearTimeout(bufferingTimer); readyTimer = undefined; bufferingTimer = undefined }
    const fail = error => {
      if (cancelled) return
      clearWait()
      stopProgress()
      callbacksRef.current.onError?.(error)
    }
    const startWait = () => {
      if (!cancelled && !bufferingTimer) bufferingTimer = window.setTimeout(() => fail(new Error("YouTube stopped responding")), 20000)
    }
    startWaitRef.current = startWait

    const stopProgress = () => {
      if (progressTimer) window.clearInterval(progressTimer)
      progressTimer = undefined
    }
    const reportProgress = () => {
      if (!player?.getCurrentTime) return
      try {
        const currentTime = Number(player.getCurrentTime())
        if (Number.isFinite(currentTime)) callbacksRef.current.onTimeUpdate?.(currentTime, Number(player.getDuration?.()))
      } catch { /* A player being removed can no longer report its position. */ }
    }

    loadYouTubeApi()
      .then(YT => {
        if (cancelled) return
        // YouTube replaces its mount element. React must keep ownership of the wrapper.
        const mount = document.createElement("div")
        host.replaceChildren(mount)
        readyTimer = window.setTimeout(() => fail(new Error("YouTube could not get ready")), 15000)
        player = new YT.Player(mount, {
          width: "100%",
          height: "100%",
          videoId,
          playerVars: {
            autoplay: 0,
            controls: 1,
            playsinline: 1,
            rel: 0,
            origin: window.location.origin,
          },
          events: {
            onReady: event => {
              if (cancelled) return
              window.clearTimeout(readyTimer)
              readyTimer = undefined
              callbacksRef.current.onReady?.(event.target)
            },
            onStateChange: event => {
              if (cancelled) return
              if (event.data === YT.PlayerState.PLAYING) {
                clearWait()
                stopProgress()
                reportProgress()
                progressTimer = window.setInterval(reportProgress, 500)
                callbacksRef.current.onPlaying?.()
              } else if (event.data === YT.PlayerState.PAUSED) {
                window.clearTimeout(bufferingTimer)
                bufferingTimer = undefined
                stopProgress()
                reportProgress()
                callbacksRef.current.onPause?.()
              } else if (event.data === YT.PlayerState.ENDED) {
                clearWait()
                stopProgress()
                reportProgress()
                callbacksRef.current.onEnded?.()
              } else if (event.data === YT.PlayerState.BUFFERING) {
                startWait()
                callbacksRef.current.onPause?.(true)
              }
            },
            onAutoplayBlocked: () => {
              if (cancelled) return
              clearWait()
              stopProgress()
              callbacksRef.current.onAutoplayBlocked?.()
            },
            onError: event => fail(event.data),
          },
        })
        playerRef.current = player
      })
      .catch(error => {
        fail(error)
      })

    return () => {
      cancelled = true
      playerRef.current = null
      startWaitRef.current = () => {}
      clearWait()
      stopProgress()
      if (player?.destroy) {
        try {
          player.destroy()
        } catch {
          // The iframe may already have been removed during navigation.
        }
      }
      host.replaceChildren()
    }
  }, [videoId])

  return <div className="youtube-player-host" ref={hostRef} />
}
