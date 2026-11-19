import test from "node:test"
import assert from "node:assert/strict"
import { suggestedCountry, validCountry, countryChoices, readCountry } from "../src/country.js"

test("timezone chooses the local country when language region differs", () => {
  assert.equal(suggestedCountry({ timezone: "Africa/Lagos", locale: "en-US" }), "NG")
  assert.equal(suggestedCountry({ timezone: "Europe/London", locale: "en-US" }), "GB")
  assert.equal(suggestedCountry({ timezone: "UTC", locale: "pt-BR" }), "BR")
})
test("IANA aliases and missing location have useful defaults", () => {
  assert.equal(suggestedCountry({ timezone: "US/Eastern", locale: "en-US" }), "US")
  assert.equal(suggestedCountry({ timezone: "Asia/Calcutta", locale: "en" }), "IN")
  assert.equal(suggestedCountry({ timezone: "UTC", locale: "bad_locale!" }), "GLOBAL")
})
test("all 250 countries and worldwide are available without duplicates", () => {
  const choices = countryChoices("en")
  assert.equal(choices.length, 251)
  assert.equal(new Set(choices.map(country => country.code)).size, 251)
  assert.ok(choices.some(country => country.code === "NG" && country.name === "Nigeria"))
  assert.equal(validCountry("zz"), false)
  assert.equal(validCountry(null), false)
  assert.equal(validCountry("gb"), true)
})
test("saved choices are account-specific and invalid values are ignored", () => {
  const previous = globalThis.localStorage
  globalThis.localStorage = { getItem: key => ({ "finix-country:a": "gb", "finix-country:b": "ZZ" })[key] }
  try {
    assert.equal(readCountry("a"), "GB")
    assert.equal(readCountry("b"), suggestedCountry())
  } finally { globalThis.localStorage = previous }
})
