import { useCallback, useEffect, useRef, useState } from "react"

const NAVIGATION_KEYS = new Set([
  "ArrowDown",
  "ArrowUp",
  "End",
  "Home",
  "PageDown",
  "PageUp",
  " ",
])

export function useLyricsAutoScroll({
  activeLine,
  enabled,
  resetKey,
  resumeDelay = 5000,
}) {
  const containerRef = useRef(null)
  const activeLineRef = useRef(null)
  const resumeTimerRef = useRef(null)
  const stateKey = String(resetKey || "")
  const [pauseState, setPauseState] = useState({ key: "", paused: false })
  const paused = pauseState.key === stateKey && pauseState.paused

  const clearResumeTimer = useCallback(() => {
    if (resumeTimerRef.current) window.clearTimeout(resumeTimerRef.current)
    resumeTimerRef.current = null
  }, [])

  const resume = useCallback(() => {
    clearResumeTimer()
    setPauseState({ key: stateKey, paused: false })
  }, [clearResumeTimer, stateKey])

  const pause = useCallback(() => {
    if (!enabled) return
    clearResumeTimer()
    setPauseState({ key: stateKey, paused: true })
    resumeTimerRef.current = window.setTimeout(() => {
      setPauseState(current => current.key === stateKey
        ? { key: stateKey, paused: false }
        : current)
      resumeTimerRef.current = null
    }, resumeDelay)
  }, [clearResumeTimer, enabled, resumeDelay, stateKey])

  const handleKeyDown = useCallback(event => {
    if (NAVIGATION_KEYS.has(event.key)) pause()
  }, [pause])

  const handlePointerDown = useCallback(event => {
    if (event.pointerType !== "mouse") return
    const bounds = event.currentTarget.getBoundingClientRect()
    if (bounds.right - event.clientX <= 20) pause()
  }, [pause])

  useEffect(() => () => clearResumeTimer(), [clearResumeTimer])

  useEffect(() => {
    if (!enabled || paused || activeLine < 0) return undefined
    const frame = window.requestAnimationFrame(() => {
      const container = containerRef.current
      const line = activeLineRef.current
      if (!container || !line) return
      const target = line.offsetTop - (container.clientHeight - line.offsetHeight) / 2
      const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches
      container.scrollTo({
        top: Math.max(0, target),
        behavior: reduceMotion ? "auto" : "smooth",
      })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [activeLine, enabled, paused])

  return {
    activeLineRef,
    containerRef,
    paused,
    pause,
    resume,
    handleKeyDown,
    handlePointerDown,
  }
}
