/* eslint-disable react-refresh/only-export-components */
import { createContext, useContext, useState } from "react"

const AuthContext = createContext(null)
const STORAGE_KEY = "soundwave_auth"

function readStored() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY))
    if (!saved?.token) return null
    // drop expired tokens (JWT payload is the middle part)
    const payload = JSON.parse(atob(saved.token.split(".")[1]))
    if (payload.exp && payload.exp * 1000 < Date.now()) return null
    return saved
  } catch {
    return null
  }
}

export function AuthProvider({ children }) {
  const [auth, setAuth] = useState(readStored)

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
