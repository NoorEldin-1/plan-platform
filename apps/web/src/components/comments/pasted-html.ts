/**
 * Copied from a spreadsheet the cells and rows would run into each other, and Google Docs wraps everything in a `b`
 * that is not bold.
 */
export const cleanPastedHtml = (html: string): string =>
  html
    .replace(/<\/(t[dh])>(?=\s*<t[dh][\s>])/gi, ' | </$1>')
    .replace(
      /(?<!<\/p>\s*)<\/(t[dh])>(?=\s*<\/tr>\s*(?:<\/?t(?:head|body|foot)[^>]*>\s*)*<tr[\s>])/gi,
      '<br></$1>',
    )
    .replace(/<b\s[^>]*font-weight:\s*normal[^>]*>/gi, '<span>');
