/* eslint-disable react-refresh/only-export-components */
import { createContext, useContext, useEffect, useState, useSyncExternalStore } from "react"
import { useAuth } from "./auth_context"
import { PlaybackController } from "./playback_controller"

const MusicContext = createContext(null)
export function MusicProvider({ children }) {
  const { token, email } = useAuth()
  const [controller] = useState(() => {
    let storage
    try { storage = window.localStorage } catch { /* Storage is optional. */ }
    return new PlaybackController({ storage })
  })
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot)
  useEffect(() => { controller.setToken(token, email) }, [controller, token, email])
  return <MusicContext.Provider value={{ ...state, controller,
    currentArtist: state.currentTrack?.artist, currentSongTitle: state.currentTrack?.title || "",
    playTrack: controller.playTrack, nextTrack: controller.nextTrack, previousTrack: controller.previousTrack,
    stopPlayback: controller.stop, setQueue: controller.setQueue,
  }}>{children}</MusicContext.Provider>
}
export function useMusic() { return useContext(MusicContext) }
