/** What a cell of a table holds when it is one paragraph (Word): only its words. */
const ONE_PARAGRAPH =
  /(<t[dh](?:\s[^>]*)?>)\s*<p(?:\s[^>]*)?>((?:(?!<\/?p[\s>])[\s\S])*)<\/p>\s*(?=<\/t[dh]>)/gi;
/** The first cell of every row but the first. The break goes before its words: at the end of a cell it is dropped. */
const NEXT_ROW =
  /(<\/tr>\s*(?:<\/?t(?:head|body|foot)[^>]*>\s*)*<tr(?:\s[^>]*)?>\s*<t[dh](?:\s[^>]*)?>)(?!\s*<p[\s>])/gi;

/**
 * Copied from a spreadsheet the cells and rows would run into each other, and Google Docs wraps everything in a `b`
 * that is not bold.
 */
export const cleanPastedHtml = (html: string): string =>
  html
    .replace(ONE_PARAGRAPH, '$1$2')
    .replace(/<\/(t[dh])>(?=\s*<t[dh][\s>])/gi, ' | </$1>')
    .replace(NEXT_ROW, '$1<br>')
    .replace(/<b\s[^>]*font-weight:\s*normal[^>]*>/gi, '<span>');
