import type { ReactNode } from 'react';

export default function StudioLayout({ children }: { children: ReactNode }) {
  return <div className="hm-pg">{children}</div>;
}
