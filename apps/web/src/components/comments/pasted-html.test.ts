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
        '<thead><tr><th>a</th></tr></thead><tbody>\n<tr><td class="x">b</td></tr><tr><td>c</td></tr></tbody>',
      ),
    ).toBe(
      '<thead><tr><th>a</th></tr></thead><tbody>\n<tr><td class="x"><br>b</td></tr><tr><td><br>c</td></tr></tbody>',
    );
  });

  it('takes the words out of cells that hold one paragraph, and leaves longer cells alone', () => {
    expect(
      cleanPastedHtml(
        '<tr><td><p class="m">a</p></td><td><p>b</p></td></tr><tr><td><p>c</p></td></tr>',
      ),
    ).toBe('<tr><td>a | </td><td>b</td></tr><tr><td><br>c</td></tr>');
    expect(cleanPastedHtml('<tr><td>a</td></tr><tr><td><p>b</p><p>c</p></td></tr>')).toBe(
      '<tr><td>a</td></tr><tr><td><p>b</p><p>c</p></td></tr>',
    );
  });
});
