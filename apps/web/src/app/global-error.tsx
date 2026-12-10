'use client';

import './globals.css';

/** Last-resort boundary: replaces the root layout, so it cannot rely on providers or the message catalog. */
export default function GlobalError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en" data-theme="light">
      <body>
        <main className="hm-solo-main" style={{ minHeight: '100vh' }}>
          <div className="state" role="alert">
            <h1 style={{ fontSize: 18 }}>Something went wrong / حدث خطأ ما</h1>
            <button type="button" className="btn btn-sm" onClick={reset}>
              Retry / إعادة المحاولة
            </button>
          </div>
        </main>
      </body>
    </html>
  );
}
