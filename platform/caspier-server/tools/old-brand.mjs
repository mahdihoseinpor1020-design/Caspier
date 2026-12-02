// The ONE definition of "an old product name must never ship". Used by build-site.mjs and build-worker.mjs, and tested in tests/unit.test.mjs.
//
// The old names are assembled from fragments on purpose: a guard that spells the forbidden names out would itself be a place where they live.
// Persian is matched with boundaries so ordinary words that merely CONTAIN the letters are never flagged
// (the word for "prayer", first names that start with the same letters...). A zero-width non-joiner is not a letter, so an old name with a
// Persian suffix (the plural, "our ...") is still caught.
const j = (...parts) => parts.join('');
const LATIN_BOUNDARY = '(?<![A-Za-z])';                 // an ordinary English word can contain an old name's letters in the middle; only a match at the START of a word counts
const PERSIAN_LETTER = '\\u0600-\\u06FF';
export const OLD_BRAND = new RegExp([
  LATIN_BOUNDARY + j('ma', 'ze'),                         // old name + its internal identifiers (…Inline, …Mark)
  j('ko', 'och'),                                         // the name before that, + …Mark
  j('mz', '-host'),                                       // old frame-host class prefix
  LATIN_BOUNDARY + j('ma', 'az'),                         // alternative Latin spelling
  '\\b' + j('ma', 'z') + '(?![A-Za-z0-9])',               // the table/function prefix (…_waitlist) and the bare word
  LATIN_BOUNDARY + j('ca', 'sper'),                       // wrong Latin spellings of the CURRENT name
  LATIN_BOUNDARY + j('ka', 'spir'),
  '(?<![' + PERSIAN_LETTER + '])' + j('ما', 'ز') + '(?![' + PERSIAN_LETTER + '])',
].join('|'), 'i');

/** First old-name trace in `text` (a string), or null. Very long base64 runs (embedded fonts) are skipped: they can contain any letters. */
export function findOldBrand(text) {
  const m = OLD_BRAND.exec(String(text).replace(/[A-Za-z0-9+\/=]{120,}/g, ''));
  return m ? m[0] : null;
}
