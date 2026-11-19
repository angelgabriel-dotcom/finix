import { useEffect, useId, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { useNavigate } from "react-router-dom"
import { useAuth } from "../auth_context"
import { useFeedback } from "../feedback_context"
import "./track_feedback.css"

export default function TrackFeedback({ track, className = "" }) {
  const { token } = useAuth()
  const { client, pending, preferences } = useFeedback()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [direction, setDirection] = useState(null)
  const [options, setOptions] = useState(null)
  const [error, setError] = useState("")
  const [selection, setSelection] = useState(null)
  const [reload, setReload] = useState(0)
  const selected = selection || track
  const buttonRef = useRef(null), panelRef = useRef(null)
  const id = useId()
  useEffect(() => {
    if (!open) return undefined
    let cancelled = false
    if (token && selected.id) client.options(selected.id).then(data => { if (!cancelled) setOptions(data) }).catch(error => { if (!cancelled) setError(error.message) })
    const previousOverflow = document.body.style.overflow
    const trigger = buttonRef.current
    document.body.style.overflow = "hidden"
    const focus = requestAnimationFrame(() => panelRef.current?.querySelector("button")?.focus())
    const keydown = event => {
      if (event.key === "Escape") { event.preventDefault(); setOpen(false) }
      if (event.key !== "Tab") return
      const controls = [...(panelRef.current?.querySelectorAll("button:not(:disabled), a[href]") || [])]
      const first = controls[0], last = controls.at(-1)
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
    }
    document.addEventListener("keydown", keydown)
    return () => { cancelled = true; cancelAnimationFrame(focus); document.removeEventListener("keydown", keydown); document.body.style.overflow = previousOverflow; trigger?.focus() }
  }, [open, token, selected.id, client, reload])
  useEffect(() => {
    if (!open) return undefined
    const focus = requestAnimationFrame(() => panelRef.current?.querySelector(direction === null ? ".feedback-choice" : ".feedback-back")?.focus())
    return () => cancelAnimationFrame(focus)
  }, [direction, open])
  const currentChoice = scope => preferences.find(preference => preference.scope === scope && preference.target === options?.targets?.[scope])?.value
  const choose = async scope => { if (await client.save({ track: selected, scope, value: currentChoice(scope) === direction ? 0 : direction })) setOpen(false) }
  return <>
    <button ref={buttonRef} className={`track-feedback-trigger ${className}`} type="button" aria-label={`Recommendation options for ${track.title}`} aria-haspopup="dialog" aria-expanded={open} aria-controls={id}
      onClick={event => { event.stopPropagation(); setSelection(track); setDirection(null); setOptions(null); setError(""); setOpen(true) }}><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg></button>
    {open && createPortal(<div className="feedback-backdrop" onClick={event => { if (event.target === event.currentTarget) setOpen(false) }}>
      <section ref={panelRef} className="feedback-panel" id={id} role="dialog" aria-modal="true" aria-labelledby={`${id}-title`}>
        <header><div><small>SHAPE YOUR SOUND</small><h2 id={`${id}-title`}>{selected.title}</h2><p>{selected.artist?.name}</p></div><button type="button" aria-label="Close recommendation options" onClick={() => setOpen(false)}>×</button></header>
        {!token ? <><p className="feedback-message">Sign in to make your recommendations more personal.</p><button className="feedback-choice" type="button" onClick={() => { setOpen(false); navigate("/login") }}>Sign in</button></> : direction === null ? <>
          <button className="feedback-choice" type="button" onClick={() => setDirection(1)}><span className="feedback-choice-icon">+</span><span><strong>More like this</strong><small>Bring more of what you enjoy</small></span></button>
          <button className="feedback-choice" type="button" onClick={() => setDirection(-1)}><span className="feedback-choice-icon">−</span><span><strong>Less like this</strong><small>Help us find a better fit</small></span></button>
          <button className="feedback-choice" type="button" onClick={() => { setOpen(false); navigate("/player", { state: { artist: selected.artist } }) }}><span><strong>View artist</strong><small>Explore {selected.artist?.name}</small></span></button>
        </> : <><button className="feedback-back" type="button" onClick={() => setDirection(null)}>← Back</button><p className="feedback-prompt">{direction > 0 ? "What would you like more of?" : "What would you like less of?"}</p>
          {options ? options.available_scopes.map(scope => <button className="feedback-choice" type="button" key={scope} data-feedback-scope={scope} disabled={pending} aria-pressed={currentChoice(scope) === direction} onClick={() => { void choose(scope) }}><span><strong>{scope === "track" ? "This song" : scope === "artist" ? "This artist" : "Similar style"}</strong><small>{currentChoice(scope) === direction ? "Selected · tap to clear" : scope === "track" ? direction > 0 ? "Use this song as a guide" : "Leave this song out of recommendations" : scope === "artist" ? selected.artist?.name : "Songs with a similar genre, mood or tempo"}</small></span></button>) : <><p className="feedback-message" role="status">{error || "Getting your options…"}</p>{error && <button className="feedback-back" type="button" onClick={() => { setError(""); setOptions(null); setReload(value => value + 1) }}>Try again</button>}</>}
        </>}
        {pending && <p className="feedback-message" role="status">Saving your preference…</p>}
        <footer>Applies to future recommendations.</footer>
      </section>
    </div>, document.body)}
  </>
}

export function FeedbackToast() {
  const { toast, pending, client } = useFeedback()
  return toast && <div className={`feedback-toast ${toast.error ? "error" : ""}`}><span role="status">{toast.message}</span>{toast.undo && <button type="button" disabled={pending} onClick={() => { void client.undo() }}>Undo</button>}<button type="button" aria-label="Dismiss recommendation message" onClick={() => client.dismiss()}>×</button></div>
}
