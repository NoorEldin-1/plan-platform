'use client';

import { Button } from '@plan/ui';

/** Opens the browser's print dialog, where the report is saved as a PDF. */
export function PrintButton({ label }: { label: string }) {
  return (
    <Button variant="dark" data-testid="report-print" onClick={() => window.print()}>
      {label}
    </Button>
  );
}
