import type { ReactNode } from 'react';
import { OrgTabs } from '../../../components/organization/org-tabs';
import '../../../components/organization/organization.css';

export default function OrganizationLayout({ children }: { children: ReactNode }) {
  return (
    <div className="hm-pg">
      <OrgTabs />
      {children}
    </div>
  );
}
