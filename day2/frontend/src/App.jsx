import { BrowserRouter, Routes, Route, Navigate, useLocation } from "react-router-dom"
import { useEffect } from "react"
import Login from "./pages/Login"
import Discover from "./pages/Discover"
import Register from "./pages/Register"
import Home from "./pages/Home"
import Player from "./pages/Player"
import HlsTest from "./pages/HlsTest"
import BottomPlayer from "./components/bottom_player"
import { useAuth } from "./auth_context"
import { FeedbackToast } from "./components/track_feedback"
import Charts from "./pages/Charts"
import Browse from "./pages/Browse"
import CatalogCollection from "./pages/CatalogCollection"

function PageTitle() {
  const { pathname } = useLocation()
  useEffect(() => { document.title = `${pathname.startsWith("/charts") ? "Charts" : pathname.startsWith("/browse") ? "Browse" : pathname.startsWith("/albums") ? "Album" : pathname === "/home" ? "Your music" : pathname === "/login" ? "Sign in" : pathname === "/register" ? "Join" : "Find your sound"} · Finix` }, [pathname])
  return null
}

function RequireAuth({ children }) {
  const { isAuthenticated } = useAuth()
  return isAuthenticated ? children : <Navigate to="/login" replace />
}

export default function App() {
  return (
    <BrowserRouter>
      <PageTitle />
      <Routes>
        <Route path="/" element={<Discover />} />
        <Route path="/login" element={<Login />} />
        <Route path="/register" element={<Register />} />
        <Route path="/home" element={<RequireAuth><Home /></RequireAuth>} />
        <Route path="/player" element={<Player />} />
        <Route path="/hls-test" element={<HlsTest />} />
        <Route path="/charts" element={<Charts />} />
        <Route path="/browse" element={<Browse />} />
        <Route path="/browse/:kind/:slug" element={<CatalogCollection />} />
        <Route path="/albums/:albumId" element={<CatalogCollection album />} />
      </Routes>
      <BottomPlayer />
      <FeedbackToast />
    </BrowserRouter>
  )
}
