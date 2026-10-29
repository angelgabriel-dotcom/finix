import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { useAuth } from "../auth_context"

export default function Login() {
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [message, setMessage] = useState("")
  const navigate = useNavigate()
  const { login } = useAuth()

  const handleLogin = async () => {
    try {
      const res = await fetch("http://localhost:8000/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password })
      })
      const data = await res.json()
      if (data.status === "ok") {
        login(email.trim().toLowerCase(), data.token)
        navigate("/home")
      } else {
        setMessage(data.message)
      }
    } catch {
      setMessage("Cannot reach the server")
    }
  }

  return (
    <div className="container">
      <h1>🎵 Music Player</h1>
      <input placeholder="Email" autoComplete="off" onChange={e => setEmail(e.target.value)} />
      <input placeholder="Password" type="password" autoComplete="new-password"
        onChange={e => setPassword(e.target.value)}
        onKeyDown={e => e.key === "Enter" && handleLogin()} />
      <button onClick={handleLogin}>Login</button>
      <p>{message}</p>
      <p style={{ marginTop: "16px" }}>
        Don't have an account?{" "}
        <span onClick={() => navigate("/register")} style={{ color: "#1db954", cursor: "pointer" }}>Register</span>
      </p>
    </div>
  )
}