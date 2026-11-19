/* eslint-disable react-refresh/only-export-components */
import { createContext, useContext, useEffect, useState } from "react"

const AuthContext = createContext(null)
const STORAGE_KEY = "soundwave_auth"

function tokenPayload(token) {
  const encoded = token.split(".")[1]
  if (!encoded) throw new Error("Invalid token")
  const base64 = encoded.replace(/-/g, "+").replace(/_/g, "/")
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")
  return JSON.parse(atob(padded))
}

function readStored() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY))
    if (!saved?.token) return null
    // drop expired tokens (JWT payload is the middle part)
    const payload = tokenPayload(saved.token)
    if (payload.exp && payload.exp * 1000 < Date.now()) return null
    return { token: saved.token, email: typeof saved.email === "string" ? saved.email : (typeof payload.sub === "string" ? payload.sub : "") }
  } catch {
    return null
  }
}

function tokenExpiry(token) {
  try {
    const payload = tokenPayload(token)
    return Number(payload.exp || 0) * 1000
  } catch {
    return 0
  }
}

export function AuthProvider({ children }) {
  const [auth, setAuth] = useState(readStored)

  useEffect(() => {
    if (!auth?.token) return undefined
    const expiresAt = tokenExpiry(auth.token)
    const remaining = expiresAt - Date.now()
    const timer = window.setTimeout(() => {
      setAuth(null)
      try { localStorage.removeItem(STORAGE_KEY) } catch { /* Authentication still clears in memory. */ }
    }, Math.max(0, remaining))
    return () => window.clearTimeout(timer)
  }, [auth?.token])

  const login = (email, token) => {
    const value = { email, token }
    setAuth(value)
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(value))
    } catch { /* Storage can be unavailable in private browsing. */ }
  }

  const logout = () => {
    setAuth(null)
    try {
      localStorage.removeItem(STORAGE_KEY)
    } catch { /* Authentication state still clears in memory. */ }
  }

  return (
    <AuthContext.Provider
      value={{
        email: auth?.email ?? "",
        token: auth?.token ?? "",
        isAuthenticated: !!auth?.token,
        login,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  return useContext(AuthContext)
}
