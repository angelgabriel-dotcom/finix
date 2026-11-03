export function MobileSidebarToggle({ controls, expanded, onClick, buttonRef }) {
  return <button
    className="mobile-menu-toggle"
    type="button"
    ref={buttonRef}
    onClick={onClick}
    aria-controls={controls}
    aria-expanded={expanded}
    aria-label="Open navigation menu"
  >
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M3 5.5h14M3 10h14M3 14.5h14" />
    </svg>
  </button>
}

export function MobileSidebarClose({ onClick }) {
  return <button
    className="mobile-sidebar-close"
    type="button"
    data-mobile-sidebar-close
    onClick={onClick}
    aria-label="Close navigation menu"
  >
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="m5 5 10 10M15 5 5 15" />
    </svg>
  </button>
}

export function MobileSidebarBackdrop({ onClick }) {
  return <button
    className="mobile-sidebar-backdrop"
    type="button"
    tabIndex={-1}
    onClick={onClick}
    aria-label="Close navigation menu"
  />
}
