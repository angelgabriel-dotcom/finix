const configuredBase = import.meta.env?.VITE_API_BASE_URL

export const API_BASE_URL = (configuredBase ?? (import.meta.env?.DEV ? "http://localhost:8000" : "")).replace(/\/$/, "")
