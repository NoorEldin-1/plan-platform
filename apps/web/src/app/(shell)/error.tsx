'use client';

import { ErrorView } from '../../components/error-view';

export default function ShellError(props: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <ErrorView {...props} />;
}
