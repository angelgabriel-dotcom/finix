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
  const scrollFrameRef = useRef(null)
  const stateKey = String(resetKey || "")
  const [pauseState, setPauseState] = useState({ key: "", paused: false })
  const paused = pauseState.key === stateKey && pauseState.paused

  const clearResumeTimer = useCallback(() => {
    if (resumeTimerRef.current) window.clearTimeout(resumeTimerRef.current)
    resumeTimerRef.current = null
  }, [])

  const cancelScrollAnimation = useCallback(() => {
    if (scrollFrameRef.current !== null) window.cancelAnimationFrame(scrollFrameRef.current)
    scrollFrameRef.current = null
  }, [])

  const resume = useCallback(() => {
    clearResumeTimer()
    setPauseState({ key: stateKey, paused: false })
  }, [clearResumeTimer, stateKey])

  const pause = useCallback(() => {
    if (!enabled) return
    clearResumeTimer()
    cancelScrollAnimation()
    setPauseState({ key: stateKey, paused: true })
    resumeTimerRef.current = window.setTimeout(() => {
      setPauseState(current => current.key === stateKey
        ? { key: stateKey, paused: false }
        : current)
      resumeTimerRef.current = null
    }, resumeDelay)
  }, [cancelScrollAnimation, clearResumeTimer, enabled, resumeDelay, stateKey])

  const handleKeyDown = useCallback(event => {
    if (NAVIGATION_KEYS.has(event.key)) pause()
  }, [pause])

  const handlePointerDown = useCallback(event => {
    if (event.pointerType !== "mouse") return
    const bounds = event.currentTarget.getBoundingClientRect()
    if (bounds.right - event.clientX <= 20) pause()
  }, [pause])

  useEffect(() => () => {
    clearResumeTimer()
    cancelScrollAnimation()
  }, [cancelScrollAnimation, clearResumeTimer])

  useEffect(() => {
    cancelScrollAnimation()
    if (!enabled || paused || activeLine < 0) return undefined

    scrollFrameRef.current = window.requestAnimationFrame(() => {
      const container = containerRef.current
      const line = container?.querySelector('[aria-current="true"]') || activeLineRef.current
      scrollFrameRef.current = null
      if (!container || !line) return

      const containerBounds = container.getBoundingClientRect()
      const lineBounds = line.getBoundingClientRect()
      const unclampedTarget = container.scrollTop
        + lineBounds.top
        - containerBounds.top
        - (container.clientHeight - lineBounds.height) / 2
      const target = Math.max(0, Math.min(
        unclampedTarget,
        container.scrollHeight - container.clientHeight,
      ))
      const start = container.scrollTop
      const distance = target - start
      const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches

      if (reduceMotion || Math.abs(distance) < 2) {
        container.scrollTop = target
        scrollFrameRef.current = null
        return
      }

      const startedAt = window.performance.now()
      const duration = Math.min(560, Math.max(320, Math.abs(distance) * .45))
      const animate = now => {
        const progress = Math.min(1, (now - startedAt) / duration)
        const eased = 1 - Math.pow(1 - progress, 3)
        container.scrollTop = start + distance * eased
        if (progress < 1) {
          scrollFrameRef.current = window.requestAnimationFrame(animate)
        } else {
          scrollFrameRef.current = null
        }
      }
      scrollFrameRef.current = window.requestAnimationFrame(animate)
    })
    return cancelScrollAnimation
  }, [activeLine, cancelScrollAnimation, enabled, paused])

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
