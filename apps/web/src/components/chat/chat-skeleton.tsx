import { getTranslations } from 'next-intl/server';
import './chat.css';

const WIDTHS = [70, 45, 85, 60, 40, 75, 52];

/** The frame of the real screen with grey lines: nothing moves when the messages arrive. */
export async function ChatSkeleton() {
  const t = await getTranslations('states');
  return (
    <div className="ch-app" data-pane="list" role="status" aria-busy="true">
      <span className="sr-only">{t('loading')}</span>
      <div className="ch-list" aria-hidden="true">
        <div className="ch-list-head" />
        {WIDTHS.map((w) => (
          <div key={w} className="ch-sk-line skeleton" style={{ width: `${w}%` }} />
        ))}
      </div>
      <div className="ch-conv" aria-hidden="true">
        <div className="ch-head" />
        <div className="ch-scroll">
          <SkeletonRows />
        </div>
        <div className="ch-composer">
          <div className="ch-sk-box" />
        </div>
      </div>
    </div>
  );
}

function SkeletonRows() {
  return (
    <div className="ch-msgs">
      {WIDTHS.map((w) => (
        <div key={w} className="ch-sk">
          <i className="skeleton" />
          <div>
            <i className="skeleton" style={{ width: 120 }} />
            <i className="skeleton" style={{ width: `${w}%` }} />
          </div>
        </div>
      ))}
    </div>
  );
}
