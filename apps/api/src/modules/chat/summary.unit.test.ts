import { describe, expect, it } from 'vitest';
import { readPoints, toModel, type SummaryLine } from './summary.service.js';

const line = (seq: number, name: string, text: string): SummaryLine => ({
  seq,
  userId: `u-${name}`,
  name,
  text,
});

describe('chat summary', () => {
  it('sends no names of the people who wrote, also not inside a text', () => {
    const { messages, names } = toModel([
      line(1, 'Sara', 'I ask @Sara Ali today'),
      line(2, 'Sara Ali', 'Sara, done'),
    ]);
    expect(messages).toEqual([
      { seq: 1, from: 'P1', text: 'I ask @P2 today' },
      { seq: 2, from: 'P2', text: 'P1, done' },
    ]);
    expect(names.get('P2')).toBe('Sara Ali');
  });

  it('keeps the newest messages when there is too much text', () => {
    const { messages } = toModel(
      Array.from({ length: 200 }, (_, i) => line(i + 1, 'Sara', 'x'.repeat(900))),
    );
    expect(messages.length).toBeLessThan(60);
    expect(messages.at(-1)!.seq).toBe(200);
    expect(messages[0]!.seq).toBeLessThan(messages[1]!.seq);
    expect(messages[0]!.text).toHaveLength(500);
  });

  it('puts the names back and drops points about messages it was not given', () => {
    const names = new Map([
      ['P1', 'Sara'],
      ['P10', 'Omar'],
    ]);
    const text = JSON.stringify({
      points: [
        { text: 'P10 asks P1 for the logo', seq: '4' },
        { text: 'Made up', seq: 99 },
        { text: '', seq: 4 },
      ],
    });
    expect(readPoints(`\`\`\`json\n${text}\n\`\`\``, new Set([4]), names)).toEqual([
      { text: 'Omar asks Sara for the logo', seq: 4 },
    ]);
    expect(readPoints('Sorry, no.', new Set([4]), names)).toBeNull();
    expect(readPoints('{"points":[]}', new Set([4]), names)).toBeNull();
  });
});
