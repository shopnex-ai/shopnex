// ISO 3166-1 alpha-2 codes; names come from Intl (no translation tables to maintain)
const CODES =
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'.split(
    ' ',
  )

const names = new Intl.DisplayNames(['en'], { type: 'region' })

export const countryName = (code: string) => names.of(code) ?? code

/** For country pickers, sorted by name */
export const countryOptions = CODES.map((code) => ({ value: code, label: countryName(code) })).sort((a, b) =>
  a.label.localeCompare(b.label),
)

const cache = new Map<string, { value: string; label: string }[]>()

/** The same list with names in a language (English where Intl has none), sorted by those names */
export function countryOptionsIn(language: string) {
  if (language === 'en') return countryOptions
  let list = cache.get(language)
  if (!list) {
    let display: Intl.DisplayNames
    try {
      display = new Intl.DisplayNames([language, 'en'], { type: 'region' })
    } catch {
      return countryOptions
    }
    list = CODES.map((code) => ({ value: code, label: display.of(code) ?? code })).sort((a, b) =>
      a.label.localeCompare(b.label, language),
    )
    cache.set(language, list)
  }
  return list
}
