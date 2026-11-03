import { useCallback, useEffect, useRef, useState } from "react"

const FOCUSABLE = "a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex='-1'])"

export function useMobileSidebar() {
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const sidebarRef = useRef(null)
  const triggerRef = useRef(null)

  const openSidebar = useCallback(() => setSidebarOpen(true), [])
  const closeSidebar = useCallback(() => setSidebarOpen(false), [])

  useEffect(() => {
    if (!sidebarOpen) return undefined
    const previousOverflow = document.body.style.overflow
    const desktopQuery = window.matchMedia("(min-width: 761px)")
    const trigger = triggerRef.current
    const focusCloseButton = window.requestAnimationFrame(() => {
      sidebarRef.current?.querySelector("[data-mobile-sidebar-close]")?.focus()
    })

    const handleKeyDown = event => {
      if (event.key === "Escape") {
        event.preventDefault()
        closeSidebar()
        return
      }
      if (event.key !== "Tab") return

      const focusable = [...(sidebarRef.current?.querySelectorAll(FOCUSABLE) || [])]
        .filter(element => element.getClientRects().length > 0)
      if (!focusable.length) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    const closeOnDesktop = event => {
      if (event.matches) closeSidebar()
    }

    document.body.style.overflow = "hidden"
    document.addEventListener("keydown", handleKeyDown)
    desktopQuery.addEventListener("change", closeOnDesktop)
    return () => {
      window.cancelAnimationFrame(focusCloseButton)
      document.body.style.overflow = previousOverflow
      document.removeEventListener("keydown", handleKeyDown)
      desktopQuery.removeEventListener("change", closeOnDesktop)
      trigger?.focus()
    }
  }, [closeSidebar, sidebarOpen])

  return {
    sidebarOpen,
    sidebarRef,
    triggerRef,
    openSidebar,
    closeSidebar,
  }
}
