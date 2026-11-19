import { useEffect, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import { API_BASE_URL } from "../api"
import { useAuth } from "../auth_context"
import { normalizeTracks, normalizeArtists } from "../track_data"
export default function DiscoverySearch() {
  const [query, setQuery] = useState(""), [results, setResults] = useState([]), [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [active, setActive] = useState(-1), [error, setError] = useState("")
  const box = useRef(null)
  const navigate = useNavigate(), { isAuthenticated } = useAuth()
  useEffect(() => {
    if (query.trim().length < 2) return undefined
    const controller = new AbortController()
    let cancelled = false
    const timeout = setTimeout(() => controller.abort(), 12000)
    const delay = setTimeout(() => {
      fetch(`${API_BASE_URL}/music-search?${new URLSearchParams({ query: query.trim() })}`, { signal: controller.signal })
        .then(response => { if (!response.ok) throw new Error("Search unavailable"); return response.json() })
        .then(data => { if (!cancelled && !controller.signal.aborted) { setResults([...normalizeTracks(data?.tracks).slice(0, 5).map(item => ({ kind: "track", item })), ...normalizeArtists(data?.artists).slice(0, 4).map(item => ({ kind: "artist", item }))]); setBusy(false); setError("") } })
        .catch(() => { if (!cancelled) { setBusy(false); setError("Search is temporarily unavailable. Try again.") } })
        .finally(() => clearTimeout(timeout))
    }, 180)
    return () => { cancelled = true; clearTimeout(timeout); clearTimeout(delay); controller.abort() }
  }, [query])
  useEffect(() => { const close = event => { if (!box.current?.contains(event.target)) setOpen(false) }; document.addEventListener("pointerdown", close); return () => document.removeEventListener("pointerdown", close) }, [])
  const choose = result => {
    setOpen(false)
    if (result.kind === "track" && !isAuthenticated) { navigate("/login"); return }
    navigate("/player", { state: result.kind === "track" ? { artist: result.item.artist, song: result.item } : { artist: result.item } })
  }
  return <div className="discovery-search-wrap" ref={box}><label className="discovery-search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="6" /><path d="m15 15 5 5" /></svg><input aria-label="Search songs and artists" role="combobox" aria-expanded={open && query.length >= 2} aria-controls="discovery-suggestions" aria-autocomplete="list" placeholder="Search songs and artists" value={query} onFocus={() => setOpen(true)} onChange={event => { setQuery(event.target.value); setError(""); setOpen(true); setBusy(event.target.value.trim().length >= 2); setActive(-1); setResults([]) }} onKeyDown={event => { if (event.key === "Escape") setOpen(false); if (event.key === "ArrowDown" && results.length) { event.preventDefault(); setActive(value => (value + 1) % results.length) }; if (event.key === "ArrowUp" && results.length) { event.preventDefault(); setActive(value => value < 0 ? results.length - 1 : (value - 1 + results.length) % results.length) }; if (event.key === "Enter" && results[active < 0 ? 0 : active]) choose(results[active < 0 ? 0 : active]) }} />{query && <button aria-label="Clear search" type="button" onClick={() => { setQuery(""); setError(""); setResults([]); setBusy(false) }}>×</button>}</label>
    {open && query.length >= 2 && <div className="discovery-suggestions" id="discovery-suggestions" role="listbox">{results.map((result, index) => <button type="button" role="option" aria-selected={index === active} className={index === active ? "active" : ""} key={`${result.kind}:${result.item.id || result.item.name}`} onClick={() => choose(result)}>{(result.item.image || result.item.artist?.image) && <img src={result.item.image || result.item.artist.image} alt="" />}<span><strong>{result.item.title || result.item.name}</strong><small>{result.kind === "track" ? result.item.artist.name : "Artist"}</small></span></button>)}{!results.length && <p role="status">{busy ? "Searching your next soundtrack…" : error || "No matches yet. Try another name."}</p>}</div>}
  </div>
}
