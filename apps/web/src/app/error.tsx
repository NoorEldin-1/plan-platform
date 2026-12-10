'use client';

import { BareFrame } from '../components/bare-frame';
import { ErrorView } from '../components/error-view';

export default function RootError(props: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <BareFrame>
      <ErrorView {...props} />
    </BareFrame>
  );
}
