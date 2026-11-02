import { useEffect, useRef, useState } from "react"
import { API_BASE_URL } from "../api"
import { useAuth } from "../auth_context"

export default function HlsTest() {
  const { token } = useAuth()
  const [source, setSource] = useState("")
  const [message, setMessage] = useState("Preparing the HLS test tone…")
  const audioRef = useRef(null)

  useEffect(() => {
    if (!token) return undefined
    const params = new URLSearchParams({ query: "HLS playback test", track_id: "hls-demo-001" })
    let active = true
    fetch(`${API_BASE_URL}/resolve-track?${params}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then(response => {
        if (!response.ok) throw new Error("Could not resolve the test stream")
        return response.json()
      })
      .then(result => {
        if (!active || result.type !== "hls" || !result.url) throw new Error("HLS test stream is unavailable")
        setSource(result.url)
        setMessage("Ready. Press play to test the hosted HLS audio.")
      })
      .catch(() => {
        if (active) setMessage("Could not load the HLS test stream.")
      })
    return () => { active = false }
  }, [token])

  useEffect(() => {
    const audio = audioRef.current
    if (!source || !audio) return undefined

    if (audio.canPlayType("application/vnd.apple.mpegurl")) {
      audio.src = source
      return () => {
        audio.pause()
        audio.removeAttribute("src")
        audio.load()
      }
    }

    let hls
    let cancelled = false
    import("hls.js").then(({ default: Hls }) => {
      if (cancelled) return
      if (!Hls.isSupported()) {
        setMessage("This browser does not support HLS playback.")
        return
      }
      hls = new Hls({ enableWorker: true, lowLatencyMode: false, maxBufferLength: 18 })
      hls.loadSource(source)
      hls.attachMedia(audio)
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal) setMessage(`HLS playback error: ${data.details}`)
      })
    }).catch(() => setMessage("Could not load the HLS player code."))
    return () => {
      cancelled = true
      if (hls) hls.destroy()
      audio.pause()
      audio.removeAttribute("src")
      audio.load()
    }
  }, [source])

  return (
    <main style={{ maxWidth: 640, margin: "12vh auto", padding: 24, fontFamily: "system-ui, sans-serif" }}>
      <h1>HLS playback test</h1>
      <p>This is a generated test tone for checking stream continuity. It is not a music track.</p>
      <audio ref={audioRef} controls preload="none" style={{ width: "100%" }} />
      <p role="status">{token ? message : "Sign in before running the HLS playback test."}</p>
    </main>
  )
}
