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

  it('puts every row of a table on its own line', () => {
    expect(
      cleanPastedHtml(
        '<thead><tr><th>a</th></tr></thead><tbody>\n<tr><td>b</td></tr><tr><td>c</td></tr></tbody>',
      ),
    ).toBe(
      '<thead><tr><th>a<br></th></tr></thead><tbody>\n<tr><td>b<br></td></tr><tr><td>c</td></tr></tbody>',
    );
    expect(cleanPastedHtml('<tr><td><p>a</p></td></tr><tr><td><p>b</p></td></tr>')).toBe(
      '<tr><td><p>a</p></td></tr><tr><td><p>b</p></td></tr>',
    );
  });
});
