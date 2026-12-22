const CHARACTER_BASED_SCRIPTS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u
const CJK_PUNCTUATION = /[\u2014\u2018-\u201f\u2026\u3001\u3002\u3008-\u3011\u3014-\u301f\u3030\u303d\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]/u
const CONTAINS_WORD_CHARACTER = /[\p{L}\p{M}\p{N}]/u

/**
 * 中文、日文及韓文等不以空格分詞的文字逐字計算，中文全形標點也各算一字。
 * 其他語言以空白分詞，因此黏在單字上的半形標點不會增加字數。
 */
export function countWords(source: string): number {
  let characterCount = 0
  let phoneticSource = ''

  for (const character of source) {
    if (CHARACTER_BASED_SCRIPTS.test(character) || CJK_PUNCTUATION.test(character)) {
      characterCount += 1
      phoneticSource += ' '
    } else {
      phoneticSource += character
    }
  }

  const phoneticWordCount = phoneticSource
    .split(/\s+/u)
    .filter((token) => token.length > 0 && CONTAINS_WORD_CHARACTER.test(token))
    .length

  return characterCount + phoneticWordCount
}
