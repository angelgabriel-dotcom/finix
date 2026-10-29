import { useState } from "react"
import { useNavigate } from "react-router-dom"
import VerifyAnimation from "../components/verifyanimation"

export default function Register() {
  const [step, setStep] = useState("register") // register | verify | done
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [code, setCode] = useState("")
  const [message, setMessage] = useState("")
  const navigate = useNavigate()

  const post = async (path, body) => {
    try {
      const res = await fetch(`http://localhost:8000${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      })
      return await res.json()
    } catch {
      return { status: "error", message: "Cannot reach the server" }
    }
  }

  const finish = () => {
    setStep("done")
    setTimeout(() => navigate("/"), 2000)
  }

  const handleRegister = async () => {
    const data = await post("/register", { email, password })
    if (data.status === "verification_sent") { setMessage(""); setStep("verify") }
    else if (data.status === "registered") finish()
    else setMessage(data.message)
  }

  const handleVerify = async () => {
    const data = await post("/verify", { email, code })
    if (data.status === "registered") finish()
    else setMessage(data.message)
  }

  if (step === "done") {
    return <div className="container"><VerifyAnimation text="Account created! Redirecting..." /></div>
  }

  if (step === "verify") {
    return (
      <div className="container">
        <h1>🎵 Verify Email</h1>
        <p style={{ color: "#b3b3b3", marginBottom: "16px" }}>We sent a code to {email}</p>
        <input key="verify-code" placeholder="Enter verification code" type="text"
          autoComplete="off" onChange={e => setCode(e.target.value)} />
        <button onClick={handleVerify}>Verify</button>
        <p>{message}</p>
      </div>
    )
  }

  return (
    <div className="container">
      <h1>🎵 Create Account</h1>
      <input placeholder="Email" autoComplete="off" onChange={e => setEmail(e.target.value)} />
      <input placeholder="Password" type="password" autoComplete="new-password"
        onChange={e => setPassword(e.target.value)} />
      <button onClick={handleRegister}>Register</button>
      <p>{message}</p>
      <p style={{ marginTop: "16px" }}>
        Already have an account?{" "}
        <span onClick={() => navigate("/")} style={{ color: "#1db954", cursor: "pointer" }}>Login</span>
      </p>
    </div>
  )
}