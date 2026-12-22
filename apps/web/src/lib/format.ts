import { intlLocaleOf, type Locale } from '../i18n/config';

/**
 * Localized number/date helpers. Mirrors the reference `Plane.fmt`:
 * English -> en-US, Arabic -> ar-EG (Arabic-Indic digits). Pure, so it is shared by server and client code.
 */
export function createFormat(locale: Locale) {
  const loc = intlLocaleOf(locale);
  const t = (en: string, ar: string) => (locale === 'ar' ? ar : en);

  const num = (n: number, o?: Intl.NumberFormatOptions) => new Intl.NumberFormat(loc, o).format(n);
  const money = (n: number, currency = 'USD') =>
    new Intl.NumberFormat(loc, { style: 'currency', currency, maximumFractionDigits: 2 }).format(n);
  const pct = (n: number) =>
    new Intl.NumberFormat(loc, { style: 'percent', maximumFractionDigits: 0 }).format(n);
  const date = (
    d: Date | string | number,
    o: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' },
  ) => new Intl.DateTimeFormat(loc, { timeZone: 'UTC', ...o }).format(new Date(d));
  const dateLong = (d: Date | string | number) =>
    new Intl.DateTimeFormat(loc, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(d));
  const time = (d: Date | string | number, timeZone = 'UTC') =>
    new Intl.DateTimeFormat(loc, { hour: '2-digit', minute: '2-digit', timeZone }).format(
      new Date(d),
    );
  const rel = (d: Date | string | number, now: Date | number = new Date()) => {
    const diff = (new Date(d).getTime() - new Date(now).getTime()) / 86_400_000;
    const r = new Intl.RelativeTimeFormat(loc, { numeric: 'auto' });
    if (Math.abs(diff) < 1) {
      const h = Math.round(diff * 24);
      return Math.abs(h) < 1 ? r.format(Math.round(diff * 1440), 'minute') : r.format(h, 'hour');
    }
    return r.format(Math.round(diff), 'day');
  };
  /** Minutes -> "2h 30m" / "٢س ٣٠د". */
  const mins = (m: number) => {
    const h = Math.floor(m / 60);
    const mm = m % 60;
    return t(`${h}h ${mm}m`, `${num(h)}س ${num(mm)}د`);
  };

  return { locale, intlLocale: loc, num, money, pct, date, dateLong, time, rel, mins };
}

export type Formatter = ReturnType<typeof createFormat>;
