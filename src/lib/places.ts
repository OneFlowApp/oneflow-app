// Where members are based: a country, then a city. South Africa has a city list; other countries
// type their city. Country names come from the browser in English, so only codes are kept here.

const COUNTRY_CODES =
  "AD AE AF AG AI AL AM AO AR AT AU AW AZ BA BB BD BE BF BG BH BI BJ BM BN BO BR BS BT BW BY BZ CA CD CF CG CH CI CL CM CN CO CR CU CV CY CZ DE DJ DK DM DO DZ EC EE EG ER ES ET FI FJ FM FR GA GB GD GE GH GI GM GN GQ GR GT GW GY HK HN HR HT HU ID IE IL IN IQ IR IS IT JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MG MH MK ML MM MN MO MR MT MU MV MW MX MY MZ NA NE NG NI NL NO NP NR NZ OM PA PE PG PH PK PL PR PS PT PW PY QA RO RS RU RW SA SB SC SD SE SG SI SK SL SM SN SO SR SS ST SV SY SZ TD TG TH TJ TL TM TN TO TR TT TV TW TZ UA UG US UY UZ VA VC VE VN VU WS YE ZA ZM ZW".split(
    " ",
  );

export const SOUTH_AFRICA = "South Africa";

/** South Africa first, then every other country A to Z. */
export function countryNames(): string[] {
  let names: string[];
  try {
    const dn = new Intl.DisplayNames(["en"], { type: "region" });
    names = COUNTRY_CODES.map((c) => dn.of(c) ?? c);
  } catch {
    names = COUNTRY_CODES;
  }
  const rest = names.filter((n) => n !== SOUTH_AFRICA).sort((a, b) => a.localeCompare(b));
  return [SOUTH_AFRICA, ...rest];
}

/** Cape Town first: it decides the free first class. Its suburbs count as Cape Town. */
export const SOUTH_AFRICAN_CITIES = [
  "Cape Town",
  "Johannesburg",
  "Pretoria",
  "Durban",
  "Gqeberha (Port Elizabeth)",
  "Bloemfontein",
  "East London",
  "Stellenbosch",
  "Paarl",
  "Franschhoek",
  "Somerset West",
  "Hermanus",
  "Langebaan",
  "George",
  "Knysna",
  "Plettenberg Bay",
  "Mossel Bay",
  "Pietermaritzburg",
  "Umhlanga",
  "Ballito",
  "Polokwane",
  "Mbombela (Nelspruit)",
  "Kimberley",
  "Rustenburg",
  "Potchefstroom",
  "Other",
];
