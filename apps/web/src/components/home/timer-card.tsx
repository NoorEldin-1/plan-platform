'use client';

import { useEffect, useState } from 'react';

const pad = (n: number) => String(n).padStart(2, '0');
export const hms = (secs: number): string =>
  `${pad(Math.floor(secs / 3600))}:${pad(Math.floor((secs % 3600) / 60))}:${pad(secs % 60)}`;

/** The running timer's elapsed time, ticking once a second (reference `#hm-tval`). */
export function TimerValue({ startedAt }: { startedAt: string | null }) {
  const start = startedAt ? new Date(startedAt).getTime() : null;
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    if (start === null) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [start]);
  const secs = start === null || now === null ? 0 : Math.max(0, Math.floor((now - start) / 1000));
  return (
    <div className="hm-tval mono" role="timer" aria-live="off" data-testid="home-timer-value">
      {hms(secs)}
    </div>
  );
}
