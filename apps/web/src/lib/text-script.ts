/**
 * Script-aware `lang` tagging for API strings the backend does not annotate.
 * The Gazetteer is a Japanese geo database (catalog/src adapters read the
 * upstream anitabi point names): every Han or kana city name it hands the
 * directory is a Japanese name — 宇治 is Uji's own orthography, rendered
 * with the Japanese glyph forms regardless of which UI locale the page runs
 * in, the way a work title already renders `lang="ja"`. Latin-script names
 * ("Hida") stay untagged: a romanized Japanese name is not English, and the
 * reader's own romanization rules serve it better than a wrong guess.
 */

const KANA = /[ぁ-んァ-ヶー]/u;
const HAN = /[一-鿿㐀-䶿]/u;

/** The `lang` value a Gazetteer place/city name carries on any locale. */
export function placeLang(text: string): "ja" | undefined {
  return KANA.test(text) || HAN.test(text) ? "ja" : undefined;
}
