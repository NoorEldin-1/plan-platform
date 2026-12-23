/**
 * Copied from a spreadsheet the cells would run into each other, and Google Docs wraps everything in a `b` that is not
 * bold.
 */
export const cleanPastedHtml = (html: string): string =>
  html
    .replace(/<\/(t[dh])>(?=\s*<t[dh][\s>])/gi, ' | </$1>')
    .replace(/<b\s[^>]*font-weight:\s*normal[^>]*>/gi, '<span>');
