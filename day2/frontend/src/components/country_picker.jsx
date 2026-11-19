import { useEffect, useId, useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { useCountry } from "../country_context"

export function CountryFlag({ code, className = "" }) {
  return <span className={`country-flag ${className}`} aria-hidden="true">{code === "GLOBAL" ? <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><ellipse cx="12" cy="12" rx="4" ry="9" /><path d="M3 12h18" /></svg> : [...code].map(char => String.fromCodePoint(127397 + char.charCodeAt())).join("")}</span>
}
export default function CountryPicker({ value, onChange }) {
  const { country, countries, setCountry, nameFor } = useCountry()
  const selected = value || country
  const [open, setOpen] = useState(false), [search, setSearch] = useState("")
  const triggerRef = useRef(null), panelRef = useRef(null)
  const id = useId()
  const matches = useMemo(() => {
    const normalize = value => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    const query = normalize(search)
    return countries.filter(country => normalize(`${country.name} ${country.code} ${country.code === "NG" ? "Naija" : country.code === "GB" ? "UK Britain England" : country.code === "US" ? "USA America" : ""}`).includes(query))
  }, [countries, search])
  useEffect(() => {
    if (!open) return undefined
    const trigger = triggerRef.current, overflow = document.body.style.overflow
    document.body.style.overflow = "hidden"
    const focus = requestAnimationFrame(() => panelRef.current?.querySelector("input")?.focus())
    const keydown = event => {
      if (event.key === "Escape") { event.preventDefault(); setOpen(false) }
      const buttons = [...(panelRef.current?.querySelectorAll("[role=option]") || [])]
      if (["ArrowDown", "ArrowUp"].includes(event.key)) {
        event.preventDefault()
        const index = buttons.indexOf(document.activeElement)
        const next = buttons[index < 0 ? (event.key === "ArrowDown" ? 0 : buttons.length - 1) : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]
        next?.focus(); next?.scrollIntoView({ block: "nearest" })
      }
      if (event.key !== "Tab") return
      const controls = [...(panelRef.current?.querySelectorAll("button, input") || [])]
      if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); controls.at(-1)?.focus() }
      else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0]?.focus() }
    }
    document.addEventListener("keydown", keydown)
    return () => { cancelAnimationFrame(focus); document.removeEventListener("keydown", keydown); document.body.style.overflow = overflow; trigger?.focus() }
  }, [open])
  const choose = code => { setCountry(code); onChange?.(code); setOpen(false) }
  return <><button ref={triggerRef} className="country-picker" type="button" onClick={() => { setSearch(""); setOpen(true) }} aria-haspopup="dialog" aria-expanded={open} aria-controls={id} aria-label={`Choose country, currently ${nameFor(selected)}`}><CountryFlag code={selected} /><span>{nameFor(selected)}</span><span className="country-chevron" aria-hidden="true">⌄</span></button>
    {open && createPortal(<div className="feedback-backdrop country-backdrop" onClick={event => { if (event.target === event.currentTarget) setOpen(false) }}><section className="country-panel feedback-panel" ref={panelRef} id={id} role="dialog" aria-modal="true" aria-labelledby={`${id}-title`}>
      <header><div><small>MUSIC WITHOUT BORDERS</small><h2 id={`${id}-title`}>Choose your country</h2><p>Explore your region or somewhere new.</p></div><button type="button" onClick={() => setOpen(false)} aria-label="Close country chooser">×</button></header>
      <input className="country-search" type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Find a country" aria-label="Find a country" />
      <div className="country-list" role="listbox" aria-label="Countries">{matches.map(country => <button key={country.code} type="button" role="option" aria-selected={selected === country.code} onClick={() => choose(country.code)}><CountryFlag code={country.code} /><span>{country.name}</span>{selected === country.code && <span className="country-selected" aria-hidden="true">✓</span>}</button>)}</div>
      {!matches.length && <p className="feedback-message">No country matched that search.</p>}
    </section></div>, document.body)}
  </>
}
