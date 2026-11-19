/* eslint-disable react-refresh/only-export-components */
import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { useAuth } from "./auth_context"
import { useMusic } from "./music_context"
import { FeedbackClient } from "./feedback_client"

const FeedbackContext = createContext(null)
export function FeedbackProvider({ children }) {
  const { token, email } = useAuth()
  const { controller } = useMusic()
  const [client] = useState(() => { const value = new FeedbackClient(); value.setAuth(token, email); return value })
  const state = useSyncExternalStore(client.subscribe, client.getSnapshot)
  const lastVersion = useRef(0)
  useEffect(() => { client.setAuth(token, email); lastVersion.current = 0 }, [client, token, email])
  useEffect(() => {
    if (state.version > lastVersion.current && state.version === client.getSnapshot().version && client.token === token && controller.token === token && token) controller.refreshRadio()
    lastVersion.current = state.version
  }, [state.version, client, controller, token])
  useEffect(() => () => client.dispose(), [client])
  const value = useMemo(() => ({ ...state, client }), [state, client])
  return <FeedbackContext.Provider value={value}>{children}</FeedbackContext.Provider>
}
export function useFeedback() { return useContext(FeedbackContext) }
