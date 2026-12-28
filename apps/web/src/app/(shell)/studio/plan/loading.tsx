import { Skeleton } from '@plan/ui';

export default function Loading() {
  return (
    <div className="col" aria-busy="true">
      <Skeleton width={220} height={32} />
      <Skeleton height={38} />
      <Skeleton height={420} />
    </div>
  );
}
