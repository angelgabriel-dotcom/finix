import { COUNTRIES, TIMEZONE_COUNTRIES } from "./country_data.js"
const codes = new Set(["GLOBAL", ...COUNTRIES.map(country => country.code)])
export function validCountry(value) { return typeof value === "string" && codes.has(value.toUpperCase()) }
export function suggestedCountry({ timezone, locale } = {}) {
  try { timezone ||= Intl.DateTimeFormat().resolvedOptions().timeZone } catch { timezone = "UTC" }
  locale ||= globalThis.navigator?.language || "en"
  let region
  try { region = new Intl.Locale(locale.replace(/_/g, "-")).region } catch { /* Use the timezone when the locale is unavailable. */ }
  const regions = Array.isArray(TIMEZONE_COUNTRIES[timezone]) ? TIMEZONE_COUNTRIES[timezone] : []
  if (region && regions.includes(region)) return region
  return regions[0] || (validCountry(region) ? region : "GLOBAL")
}
export function countryChoices(locale = globalThis.navigator?.language || "en") {
  let names
  try { names = new Intl.DisplayNames([locale], { type: "region" }) } catch { names = new Intl.DisplayNames(["en"], { type: "region" }) }
  return [{ code: "GLOBAL", name: "Worldwide" }, ...COUNTRIES.map(country => ({ ...country, name: names.of(country.code) || country.name })).sort((a, b) => a.name.localeCompare(b.name))]
}
export function readCountry(account = "guest") {
  try { const value = localStorage.getItem(`finix-country:${account}`); if (validCountry(value)) return value.toUpperCase() } catch { /* The country still works when storage is unavailable. */ }
  return suggestedCountry()
}
