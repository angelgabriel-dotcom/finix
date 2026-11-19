/* eslint-disable react-refresh/only-export-components */
import { createContext, useContext, useMemo, useState } from "react"
import { useAuth } from "./auth_context"
import { countryChoices, readCountry, validCountry } from "./country"
const CountryContext = createContext(null)
export function CountryProvider({ children }) {
  const { email } = useAuth()
  const account = email || "guest"
  const [selection, setSelection] = useState(() => ({ account, country: readCountry(account) }))
  const countries = useMemo(() => countryChoices(), [])
  const country = selection.account === account ? selection.country : readCountry(account)
  const setCountry = value => {
    if (!validCountry(value)) return
    value = value.toUpperCase()
    setSelection({ account, country: value })
    try { localStorage.setItem(`finix-country:${account}`, value) } catch { /* Keep the selection for this session. */ }
  }
  return <CountryContext.Provider value={{ country, countries, setCountry, nameFor: code => countries.find(country => country.code === code)?.name || "Worldwide" }}>{children}</CountryContext.Provider>
}
export function useCountry() { return useContext(CountryContext) }
