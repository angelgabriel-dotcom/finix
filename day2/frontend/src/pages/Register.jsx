import { useState } from "react"
import { useNavigate } from "react-router-dom"
import VerifyAnimation from "../components/verifyanimation"
import { API_BASE_URL } from "../api"
import { apiErrorMessage } from "../utils"
import "./Register.css"

export default function Register() {
  const [step, setStep] = useState("register")
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [code, setCode] = useState("")
  const [message, setMessage] = useState("")
  const [busy, setBusy] = useState(false)
  const navigate = useNavigate()

  const post = async (path, body) => {
    setBusy(true)
    setMessage("")
    try {
      const response = await fetch(`${API_BASE_URL}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
      return await response.json()
    } catch {
      return { detail: "Cannot reach the server. Please try again." }
    } finally {
      setBusy(false)
    }
  }

  const finish = () => {
    setStep("done")
    window.setTimeout(() => navigate("/login"), 2000)
  }

  const handleRegister = async event => {
    event.preventDefault()
    const data = await post("/register", { email, password })
    if (data?.status === "verification_sent") setStep("verify")
    else if (data?.status === "registered") finish()
    else setMessage(apiErrorMessage(data, "Registration failed"))
  }

  const handleVerify = async event => {
    event.preventDefault()
    const data = await post("/verify", { email, code })
    if (data?.status === "registered") finish()
    else setMessage(apiErrorMessage(data, "Verification failed"))
  }

  return (
    <main className="register-page">
      <header className="register-header">
        <a className="register-brand" href="/" aria-label="Finix home"><span className="register-mark"><i /><i /><i /><i /></span>Finix</a>
        <button className="register-back" type="button" onClick={() => navigate("/")}>Back to discover <span>→</span></button>
      </header>

      <div className="register-layout">
        <section className="register-story">
          <span className="register-kicker"><i /> A LITTLE MORE YOU</span>
          <h1>Make room<br />for <span>more music.</span></h1>
          <p>Create your free account to explore new sounds, play your favorites, and pick up right where you left off.</p>
          <div className="register-decoration" aria-hidden="true"><span>♫</span><i /><i /><i /><i /><i /><i /><i /></div>
        </section>

        <section className="register-panel" aria-labelledby="register-title">
          {step === "done" ? <div className="register-success"><VerifyAnimation text="Account created! Taking you to sign in…" /></div> : <>
            <div className="register-panel-top"><span>{step === "verify" ? "ONE LAST STEP" : "JOIN FINIX"}</span><span aria-hidden="true">✳</span></div>
            <h2 id="register-title">{step === "verify" ? "Check your inbox" : "Create your account"}</h2>
            <p className="register-subtitle">{step === "verify" ? <>We sent a verification code to <strong>{email}</strong>.</> : "A better soundtrack starts here."}</p>

            {step === "verify" ? <form className="register-form" onSubmit={handleVerify}>
              <label htmlFor="verification-code">Verification code</label>
              <input id="verification-code" value={code} onChange={event => setCode(event.target.value)} placeholder="Enter the code from your email" autoComplete="one-time-code" inputMode="numeric" required />
              {message && <p className="register-message" role="alert">{message}</p>}
              <button className="register-submit" disabled={busy}>{busy ? "Verifying…" : "Verify email"}<span>→</span></button>
              <button className="register-secondary" type="button" onClick={() => { setStep("register"); setMessage("") }}>Use a different email</button>
            </form> : <form className="register-form" onSubmit={handleRegister}>
              <label htmlFor="register-email">Email address</label>
              <input id="register-email" type="email" value={email} onChange={event => setEmail(event.target.value)} placeholder="you@example.com" autoComplete="email" required />
              <label htmlFor="register-password">Password</label>
              <input id="register-password" type="password" value={password} onChange={event => setPassword(event.target.value)} placeholder="At least 6 characters" autoComplete="new-password" minLength={6} required />
              {message && <p className="register-message" role="alert">{message}</p>}
              <button className="register-submit" disabled={busy}>{busy ? "Creating account…" : "Create account"}<span>→</span></button>
            </form>}

            <div className="register-divider"><span /> <span>ALREADY WITH US?</span> <span /></div>
            <button className="register-login" type="button" onClick={() => navigate("/login")}>Sign in to Finix</button>
            <p className="register-terms">Your details stay yours. Your music stays yours too.</p>
          </>}
        </section>
      </div>
      <footer className="register-footer"><span>© 2026 Finix</span><span>MADE FOR LISTENING</span></footer>
    </main>
  )
}
