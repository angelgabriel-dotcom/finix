import { useEffect, useState } from "react"
import { useNavigate } from "react-router-dom"
import { useAuth } from "../auth_context"
import { API_BASE_URL } from "../api"
import { apiErrorMessage } from "../utils"
import { normalizeArtists } from "../track_data"
import "./Login.css"

const bars = [18, 30, 22, 42, 26, 48, 34, 56, 28, 44, 20, 38, 52, 30, 46, 24, 40, 18]

export default function Login() {
  const [artists, setArtists] = useState([])
  const [activeArtist, setActiveArtist] = useState(0)
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [message, setMessage] = useState("")
  const navigate = useNavigate()
  const { login } = useAuth()

  useEffect(() => {
    fetch(`${API_BASE_URL}/artists`)
      .then(response => response.ok ? response.json() : [])
      .then(data => setArtists(normalizeArtists(data).filter(artist => artist.image).slice(0, 8)))
      .catch(() => setArtists([]))
  }, [])

  useEffect(() => {
    if (artists.length < 2) return undefined
    const timer = window.setInterval(() => setActiveArtist(index => (index + 1) % artists.length), 5200)
    return () => window.clearInterval(timer)
  }, [artists])

  const handleLogin = async (event) => {
    event.preventDefault()
    setMessage("")
    try {
      const res = await fetch(`${API_BASE_URL}/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password })
      })
      const data = await res.json()
      if (data?.status === "ok" && typeof data.token === "string") {
        login(email.trim().toLowerCase(), data.token)
        navigate("/home")
      } else {
        setMessage(apiErrorMessage(data, "Login failed"))
      }
    } catch {
      setMessage("Cannot reach the server")
    }
  }

  return (
    <main className="login-page">
      <header className="login-header">
        <a className="login-brand" href="/" aria-label="Finix home">
          <span className="brand-mark" aria-hidden="true"><span /><span /><span /><span /></span>
          <span>Finix</span>
        </a>
        <span className="header-note">Your music, your moment.</span>
      </header>

      <div className="login-content">
        <section className="login-intro" aria-label="Finix introduction">
          <div className="artist-canvas" aria-label="Featured artists">
            <div className="art-glow" />
            {artists.length > 0 ? (
              <>
                {[1, 2].map(offset => {
                  const artist = artists[(activeArtist + offset) % artists.length]
                  return <img key={`${artist.id || artist.name}-${offset}`} className={`artist-float artist-float-${offset}`} src={artist.image} alt="" />
                })}
                <img key={artists[activeArtist].id || artists[activeArtist].name} className="artist-feature" src={artists[activeArtist].image} alt={artists[activeArtist].name} />
                <div className="artist-canvas-caption"><span className="playing-dot" /><span>NOW IN YOUR ROTATION</span><strong>{artists[activeArtist].name}</strong></div>
              </>
            ) : (
              <div className="canvas-placeholder" aria-hidden="true"><div className="placeholder-disc">♫</div><div className="equalizer">{bars.map((height, index) => <i key={index} style={{ "--bar-height": `${height}px`, "--bar-delay": `${index * -0.11}s` }} />)}</div></div>
            )}
            <div className="canvas-shade" />
            <div className="intro-copy">
              <div className="intro-kicker"><span /> YOUR SOUNDTRACK STARTS HERE</div>
              <h1>Find your <span>flow.</span></h1>
              <p>Every mood has a melody. Pick up where you left off and let the music take you somewhere.</p>
            </div>
          </div>
        </section>

        <section className="login-panel" aria-labelledby="login-title">
          <div className="panel-topline"><span>WELCOME BACK</span><span className="panel-sparkle" aria-hidden="true">✳</span></div>
          <h2 id="login-title">Sign in</h2>
          <p className="login-subtitle">Your next favorite song is waiting.</p>

          <form className="login-form" onSubmit={handleLogin}>
            <label htmlFor="login-email">Email address</label>
            <input id="login-email" type="email" placeholder="you@example.com" autoComplete="email"
              value={email} onChange={event => setEmail(event.target.value)} required />

            <div className="password-label-row">
              <label htmlFor="login-password">Password</label>
            </div>
            <input id="login-password" type="password" placeholder="Enter your password" autoComplete="current-password"
              value={password} onChange={event => setPassword(event.target.value)} required />

            {message && <p className="login-message" role="alert">{message}</p>}
            <button className="login-submit" type="submit">Continue <span aria-hidden="true">→</span></button>
          </form>

          <div className="panel-divider"><span /> <span>NEW TO FINIX?</span> <span /></div>
          <button className="create-account" type="button" onClick={() => navigate("/register")}>Create an account</button>
          <p className="login-terms">By continuing, you agree to let the music play.</p>
        </section>
      </div>

      <footer className="login-footer"><span>© 2026 Finix</span><span>MADE FOR LISTENING</span></footer>
    </main>
  )
}
