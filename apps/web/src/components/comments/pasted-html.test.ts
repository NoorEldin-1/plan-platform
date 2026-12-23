import { describe, expect, it } from 'vitest';
import { cleanPastedHtml } from './pasted-html';

describe('cleanPastedHtml', () => {
  it('keeps the cells of a table apart and ignores the wrapper of Google Docs', () => {
    expect(cleanPastedHtml('<tr><td>a</td><td>b</td>\n<td>c</td></tr>')).toBe(
      '<tr><td>a | </td><td>b | </td>\n<td>c</td></tr>',
    );
    expect(cleanPastedHtml('<b style="font-weight:normal;" id="x">a <b>b</b></b>')).toBe(
      '<span>a <b>b</b></b>',
    );
  });
});
