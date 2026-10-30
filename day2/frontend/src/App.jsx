import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom"
import Login from "./pages/Login"
import Discover from "./pages/Discover"
import Register from "./pages/Register"
import Home from "./pages/Home"
import Player from "./pages/Player"
import HlsTest from "./pages/HlsTest"
import BottomPlayer from "./components/bottom_player"
import { useAuth } from "./auth_context"

function RequireAuth({ children }) {
  const { isAuthenticated } = useAuth()
  return isAuthenticated ? children : <Navigate to="/login" replace />
}

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Discover />} />
        <Route path="/login" element={<Login />} />
        <Route path="/register" element={<Register />} />
        <Route path="/home" element={<RequireAuth><Home /></RequireAuth>} />
        <Route path="/player" element={<Player />} />
        <Route path="/hls-test" element={<HlsTest />} />
      </Routes>
      <BottomPlayer />
    </BrowserRouter>
  )
}
