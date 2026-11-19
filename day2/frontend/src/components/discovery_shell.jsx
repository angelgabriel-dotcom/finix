import { NavLink, useNavigate } from "react-router-dom"
import { useAuth } from "../auth_context"
import { MobileSidebarBackdrop, MobileSidebarClose, MobileSidebarToggle } from "./mobile_sidebar"
import { useMobileSidebar } from "./use_mobile_sidebar"
import CountryPicker from "./country_picker"
import DiscoverySearch from "./discovery_search"
import "../pages/Discover.css"
import "../pages/Discovery.css"
function Icon({ name }) { return <svg viewBox="0 0 24 24" aria-hidden="true"><path d={name === "charts" ? "M4 18V12M10 18V7M16 18V3M3 21h18" : name === "browse" ? "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" : name === "home" ? "m3 11 9-8 9 8M5 10v11h5v-7h4v7h5V10" : "M4 5h16M4 12h16M4 19h10"} /></svg> }
export default function DiscoveryShell({ children, country, onCountryChange }) {
  const { isAuthenticated, email } = useAuth(), navigate = useNavigate()
  const { sidebarOpen, sidebarRef, triggerRef, openSidebar, closeSidebar } = useMobileSidebar()
  return <main className="discover-page discovery-layout">
    {sidebarOpen && <MobileSidebarBackdrop onClick={closeSidebar} />}
    <aside className={`discover-sidebar discovery-sidebar ${sidebarOpen ? "mobile-open" : ""}`} id="discovery-navigation" ref={sidebarRef} aria-label="Finix navigation" onClick={event => { if (event.target.closest("a, button")) closeSidebar() }}>
      <MobileSidebarClose onClick={closeSidebar} />
      <button className="discover-logo" type="button" onClick={() => navigate(isAuthenticated ? "/home" : "/")}><span className="discover-mark"><i /><i /><i /><i /></span>Finix</button>
      <div className="side-group"><span className="side-heading">EXPLORE</span><NavLink className="side-link" to="/" end><Icon name="home" />Discover</NavLink><NavLink className={({ isActive }) => `side-link ${isActive ? "selected" : ""}`} to="/charts"><Icon name="charts" />Charts</NavLink><NavLink className={({ isActive }) => `side-link ${isActive ? "selected" : ""}`} to="/browse"><Icon name="browse" />Browse</NavLink><NavLink className="side-link" to="/home"><Icon />For you</NavLink><NavLink className="side-link" to="/home#home-recent"><Icon />My Library</NavLink></div>
      <div className="sidebar-rule" /><div className="side-group"><span className="side-heading">YOUR SOUND</span><NavLink className="side-text-link" to="/home#home-recommendations">Your recommendations</NavLink><NavLink className="side-text-link" to="/home#home-recent">Recently played</NavLink></div>
      <div className="discovery-sidebar-note"><span className="sidebar-note-wave" aria-hidden="true">▂▅▃▇▅</span><strong>A world of music.<br />A sound that feels like you.</strong><p>Explore the charts. Find a new favorite.</p><button type="button" onClick={() => navigate(isAuthenticated ? "/home" : "/login")}>{isAuthenticated ? "Your picks" : "Sign in to listen"} <span aria-hidden="true">↗</span></button></div>
    </aside>
    <section className="discover-main discovery-main"><header className="discover-topbar discovery-topbar"><div className="mobile-nav-start"><MobileSidebarToggle controls="discovery-navigation" expanded={sidebarOpen} onClick={openSidebar} buttonRef={triggerRef} /><NavLink className="mobile-brand" to="/">Finix</NavLink></div><DiscoverySearch /><div className="discovery-header-actions"><CountryPicker value={country} onChange={onCountryChange} />{isAuthenticated ? <button className="discovery-account" type="button" aria-label="Open your library" title={email} onClick={() => navigate("/home")}>{email.slice(0, 1).toUpperCase()}</button> : <button className="discovery-signin" type="button" onClick={() => navigate("/login")}>Sign in</button>}</div></header>
      <div className="discovery-content">{children}<footer className="discovery-footer"><strong>Finix</strong><span>Find your sound. Keep it flowing.</span></footer></div>
    </section>
  </main>
}
