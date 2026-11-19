import { useEffect, useState } from "react"
import { API_BASE_URL } from "./api"
import { apiErrorMessage } from "./utils"
export function useDiscoveryData(path) {
  const [result, setResult] = useState(null), [version, setVersion] = useState(0)
  const key = `${path}:${version}`
  useEffect(() => {
    const controller = new AbortController()
    let cancelled = false, timedOut = false
    const timeout = setTimeout(() => { timedOut = true; controller.abort() }, 22000)
    fetch(API_BASE_URL + path + (version ? `${path.includes("?") ? "&" : "?"}refresh=1` : ""), { signal: controller.signal })
      .then(async response => { const data = await response.json(); if (!response.ok) throw new Error(apiErrorMessage(data, "Music is temporarily unavailable. Try again.")); return data })
      .then(data => { if (!cancelled) setResult({ key, data, error: "" }) })
      .catch(error => { if (!cancelled && (error.name !== "AbortError" || timedOut)) setResult({ key, data: null, error: timedOut ? "This took too long. Try again." : error.message || "Music is temporarily unavailable." }) })
      .finally(() => clearTimeout(timeout))
    return () => { cancelled = true; clearTimeout(timeout); controller.abort() }
  }, [path, key, version])
  return { data: result?.key === key ? result.data : null, loading: result?.key !== key, error: result?.key === key ? result.error : "", retry: () => setVersion(value => value + 1) }
}
