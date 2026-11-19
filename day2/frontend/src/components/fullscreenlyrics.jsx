import { useEffect, useRef, useState } from "react"
import { motion, AnimatePresence, useReducedMotion } from "framer-motion"
import { getColorSync } from "colorthief"
import { useLyricsAutoScroll } from "./use_lyrics_auto_scroll"

export default function FullScreenLyrics({
  isOpen,
  onClose,
  currentArtist,
  currentSongTitle,
  lyrics,
  syncedLyrics,
  activeLine
}) {
  const [canvasColor, setCanvasColor] = useState("197, 243, 106")
  const dialogRef = useRef(null)
  const reduceMotion = useReducedMotion()
  const {
    activeLineRef,
    containerRef,
    paused: autoScrollPaused,
    pause: pauseAutoScroll,
    resume: resumeAutoScroll,
    handleKeyDown: handleLyricsKeyDown,
    handlePointerDown: handleLyricsPointerDown,
  } = useLyricsAutoScroll({
    activeLine,
    enabled: isOpen && syncedLyrics.length > 0,
    resetKey: `${currentArtist?.name || ""}:${currentSongTitle || ""}`,
  })

  useEffect(() => {
    if (!currentArtist?.image) return

    const img = new Image()
    let disposed = false
    img.crossOrigin = "Anonymous"
    img.src = currentArtist.image

    img.onload = () => {
      if (disposed) return
      try {
        const color = getColorSync(img)
        if (!color) return
        const [r, g, b] = color.array()
        setCanvasColor(`${r}, ${g}, ${b}`)
      } catch {
        setCanvasColor("197, 243, 106")
      }
    }
    img.onerror = () => { if (!disposed) setCanvasColor("197, 243, 106") }
    return () => {
      disposed = true
      img.onload = null
      img.onerror = null
    }
  }, [currentArtist?.image])

  useEffect(() => {
    if (!isOpen) return undefined
    const previousOverflow = document.body.style.overflow
    const previousFocus = document.activeElement
    const focusFrame = window.requestAnimationFrame(() => dialogRef.current?.querySelector("button")?.focus())
    const closeOnEscape = event => {
      if (event.key === "Escape") { event.preventDefault(); onClose() }
      if (event.key !== "Tab") return
      const targets = [...(dialogRef.current?.querySelectorAll("button, a[href], [tabindex='0']") || [])].filter(element => element.getClientRects().length)
      const first = targets[0]
      const last = targets[targets.length - 1]
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
    }
    document.body.style.overflow = "hidden"
    window.addEventListener("keydown", closeOnEscape)
    return () => {
      document.body.style.overflow = previousOverflow
      window.cancelAnimationFrame(focusFrame)
      window.removeEventListener("keydown", closeOnEscape)
      previousFocus?.focus?.()
    }
  }, [isOpen, onClose])

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          id="fullscreen-lyrics"
          ref={dialogRef}
          className="fullscreen-lyrics"
          role="dialog"
          aria-modal="true"
          aria-labelledby="fullscreen-lyrics-title"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: reduceMotion ? 0 : 0.3 }}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 500,
            overflow: "hidden",
            background: "var(--finix-bg, #0d0f0e)"
          }}
        >
          <div
            style={{
              position: "absolute",
              inset: 0,
              backgroundImage: `url(${currentArtist?.image})`,
              backgroundSize: "cover",
              backgroundPosition: "center",
              filter: "blur(60px) brightness(0.35)",
              transform: "scale(1.2)"
            }}
          />
          <div
            style={{
              position: "absolute",
              inset: 0,
              background: `radial-gradient(circle at 50% 30%, rgba(${canvasColor}, 0.2), rgba(13,15,14,0.94) 70%)`
            }}
          />

          <button
            className="fullscreen-lyrics-close"
            type="button"
            onClick={onClose}
            aria-label="Close fullscreen lyrics"
            style={{
              position: "absolute",
              top: "24px",
              right: "24px",
              background: "rgba(255,255,255,0.1)",
              border: "none",
              color: "#fff",
              width: "40px",
              height: "40px",
              borderRadius: "50%",
              fontSize: "18px",
              cursor: "pointer",
              zIndex: 10,
              backdropFilter: "blur(10px)"
            }}
          >
            ✕
          </button>

          <div
            className="fullscreen-lyrics-content"
            style={{
              position: "relative",
              zIndex: 5,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              height: "100%",
              padding: "64px 24px 40px"
            }}
          >
            <motion.img
              className="fullscreen-lyrics-art"
              src={currentArtist?.image}
              alt={currentArtist?.name}
              initial={{ scale: reduceMotion ? 1 : 0.8, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={{ duration: reduceMotion ? 0 : 0.4 }}
              style={{
                width: "112px",
                height: "112px",
                borderRadius: "16px",
                objectFit: "cover",
                boxShadow: `0 10px 40px rgba(${canvasColor}, 0.4)`,
                marginBottom: "16px"
              }}
            />
            <h2 id="fullscreen-lyrics-title" className="fullscreen-lyrics-title" style={{ color: "#fff", fontSize: "18px", fontWeight: "600", marginBottom: "2px" }}>
              {currentSongTitle}
            </h2>
            <p className="fullscreen-lyrics-artist" style={{ color: "#b3b3b3", fontSize: "14px", marginBottom: "32px" }}>
              {currentArtist?.name}
            </p>

            {autoScrollPaused && <button className="lyrics-auto-resume fullscreen" type="button" onClick={resumeAutoScroll}>
              Auto-scroll paused · Resume
            </button>}

            <div
              className="fullscreen-lyrics-scroll"
              ref={containerRef}
              onWheel={pauseAutoScroll}
              onTouchMove={pauseAutoScroll}
              onPointerDown={handleLyricsPointerDown}
              onKeyDown={handleLyricsKeyDown}
              role={syncedLyrics.length > 0 ? "list" : undefined}
              aria-label={syncedLyrics.length > 0 ? "Time-synchronized lyrics" : "Lyrics"}
              tabIndex={0}
              style={{
                flex: 1,
                width: "100%",
                maxWidth: "600px",
                overflowY: "auto",
                textAlign: "center",
                scrollbarWidth: "none",
                maskImage: "linear-gradient(to bottom, transparent, black 15%, black 85%, transparent)"
              }}
            >
              {syncedLyrics.length > 0 ? (
                syncedLyrics.map((line, i) => {
                  const isActive = i === activeLine
                  const distance = Math.abs(i - activeLine)
                  return (
                    <motion.p
                      className={`fullscreen-lyric-line ${isActive ? "active" : ""}`}
                      key={i}
                      ref={isActive ? activeLineRef : null}
                      role="listitem"
                      aria-current={isActive ? "true" : undefined}
                      animate={{
                        opacity: isActive ? 1 : Math.max(0.25, 1 - distance * 0.2),
                        scale: isActive ? 1.08 : 1,
                        color: isActive ? "#c5f36a" : "#a4ab9f"
                      }}
                      transition={{ duration: 0 }}
                      style={{
                        fontSize: isActive ? "26px" : "19px",
                        fontWeight: isActive ? "700" : "500",
                        lineHeight: "1.6",
                        marginBottom: "18px",
                        textShadow: isActive && !reduceMotion ? "0 0 24px rgba(197,243,106,.4)" : "none",
                      }}
                    >
                      {line.text}
                    </motion.p>
                  )
                })
              ) : (
                <pre className="fullscreen-lyrics-plain" style={{
                  color: "#d0d0d0",
                  fontSize: "18px",
                  lineHeight: "2",
                  whiteSpace: "pre-wrap",
                  fontFamily: "inherit"
                }}>
                  {lyrics || "Lyrics not available"}
                </pre>
              )}
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
