/* eslint-disable react-refresh/only-export-components */
import { createContext, useCallback, useContext, useRef, useState } from "react"

const MusicContext = createContext()

export function MusicProvider({ children }) {
  const [currentArtist, setCurrentArtist] = useState(null)
  const [audioUrl, setAudioUrlState] = useState("")
  const [audioSourceType, setAudioSourceType] = useState("progressive")
  const [currentSongTitle, setCurrentSongTitle] = useState("")
  const [playbackError, setPlaybackError] = useState("")
  const [playbackNotice, setPlaybackNotice] = useState("")
  const [playbackQueue, setPlaybackQueue] = useState([])
  const [queueIndex, setQueueIndex] = useState(-1)
  const playbackRef = useRef({ time: 0, playing: false })
  const setAudioUrl = useCallback((url, type = "progressive") => {
    if (!url) playbackRef.current = { time: 0, playing: false }
    setAudioUrlState(url)
    setAudioSourceType(url ? type : "progressive")
  }, [])

  return (
    <MusicContext.Provider value={{
      currentArtist, setCurrentArtist,
      audioUrl, setAudioUrl, audioSourceType,
      currentSongTitle, setCurrentSongTitle,
      playbackError, setPlaybackError, playbackNotice, setPlaybackNotice, playbackRef,
      playbackQueue, setPlaybackQueue, queueIndex, setQueueIndex
    }}>
      {children}
    </MusicContext.Provider>
  )
}

export function useMusic() {
  return useContext(MusicContext)
}
