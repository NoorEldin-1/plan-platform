import type { ReactNode } from 'react';
import { StudioNav } from '../../../components/studio/studio-nav';

export default function StudioLayout({ children }: { children: ReactNode }) {
  return (
    <div className="hm-pg">
      <StudioNav />
      {children}
    </div>
  );
}
