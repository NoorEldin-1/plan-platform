'use client';

import { useRef, useState, type KeyboardEvent } from 'react';
import { useTranslations } from 'next-intl';

const GROUPS = {
  hands: '👍 👎 👏 🙌 🙏 🤝 👌 ✌️ 🤞 💪 👋 ☝️ 👀 🫡 🫶 ✍️',
  faces: '😀 😄 😂 🙂 😉 😊 😍 😎 🤔 😮 😢 😭 😅 😬 😴 🤯 🥳 😇 🤗 😡 🙄 😞 🤩 🤷',
  work: '✅ ❌ ❗ ❓ ⚠️ 🚀 🎯 🔥 ⭐ 💡 📌 📎 📅 ⏰ ⏳ 📈 📉 💰 📦 🔒 🔧 🐛 📝 ✉️',
  more: '❤️ 💙 💚 🎉 🎊 🏆 🎁 ☕ 🍕 🌹 🌙 ☀️ 🌈 💯 ➕ 🔁',
} as const;
const COLUMNS = 8;
const KEY = 'plan.chat.emoji';

function recent(): string[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(list)
      ? list.filter((x): x is string => typeof x === 'string').slice(0, COLUMNS)
      : [];
  } catch {
    return [];
  }
}

function remember(emoji: string): void {
  try {
    const next = [emoji, ...recent().filter((e) => e !== emoji)].slice(0, COLUMNS);
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Private mode: nothing is remembered.
  }
}

/** A small set that covers work talk. Arrows move over the grid, Enter picks. */
export function EmojiPicker({ onPick }: { onPick(emoji: string): void }) {
  const t = useTranslations('chat.emoji');
  const [last] = useState(recent);
  const box = useRef<HTMLDivElement>(null);
  const onKeyDown = (e: KeyboardEvent) => {
    const all = [...(box.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
    const i = all.indexOf(e.target as HTMLButtonElement);
    if (i < 0) return;
    const ahead = getComputedStyle(e.currentTarget).direction === 'rtl' ? -1 : 1;
    const from = all[i]!.getBoundingClientRect();
    let next: HTMLButtonElement | undefined;
    if (e.key === 'ArrowRight') next = all[i + ahead];
    else if (e.key === 'ArrowLeft') next = all[i - ahead];
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const down = e.key === 'ArrowDown';
      const same = all.filter((b) => {
        const r = b.getBoundingClientRect();
        return Math.abs(r.left - from.left) < 4 && (down ? r.top > from.top : r.top < from.top);
      });
      next = down ? same[0] : same.at(-1);
    } else return;
    e.preventDefault();
    next?.focus();
  };
  const grid = (name: string, list: readonly string[]) => (
    <section key={name} aria-label={name}>
      <h4>{name}</h4>
      <div className="ch-emoji-grid">
        {list.map((e) => (
          <button
            key={e}
            type="button"
            onClick={() => {
              remember(e);
              onPick(e);
            }}
          >
            {e}
          </button>
        ))}
      </div>
    </section>
  );
  return (
    <div ref={box} className="ch-emoji" onKeyDown={onKeyDown} data-testid="chat-emoji">
      {last.length ? grid(t('recent'), last) : null}
      {(Object.keys(GROUPS) as (keyof typeof GROUPS)[]).map((g) =>
        grid(t(g), GROUPS[g].split(' ')),
      )}
    </div>
  );
}
