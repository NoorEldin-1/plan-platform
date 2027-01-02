import { escapeHtml, singleLine, type EmailLocale, type RenderedEmail } from './invitation.js';

export interface NotificationEmailInput {
  locale: EmailLocale;
  organizationName: string;
  title: string;
  body?: string;
  /** Absolute URL (`<APP_URL><link>`), when the notification has a link. */
  url?: string;
  /** Absolute URL of the page that stops this kind of e-mail; absent for categories that cannot be turned off. */
  unsubscribeUrl?: string;
}

const COPY: Record<
  EmailLocale,
  {
    open: string;
    why: (org: string) => string;
    footer: string;
    prefs: string;
    unsubscribe: string;
  }
> = {
  en: {
    open: 'Open in Plane',
    why: (org) => `You received this because you are a member of ${org} on Plane.`,
    prefs: 'You can change what you receive in Notifications > Preferences.',
    unsubscribe: 'Stop e-mails of this kind',
    footer: 'Plane - work management',
  },
  ar: {
    open: 'فتح في Plane',
    why: (org) => `وصلتك هذه الرسالة لأنك عضو في ${org} على Plane.`,
    prefs: 'يمكنك تغيير ما يصلك من الإشعارات > التفضيلات.',
    unsubscribe: 'إيقاف هذا النوع من الرسائل',
    footer: 'Plane - إدارة العمل',
  },
};

/** Renders a notification e-mail (HTML + text) in English or Arabic (RTL). All dynamic text is escaped. */
export function renderNotificationEmail(input: NotificationEmailInput): RenderedEmail {
  const locale: EmailLocale = input.locale === 'ar' ? 'ar' : 'en';
  const c = COPY[locale];
  const org = singleLine(input.organizationName) || 'Plane';
  const title = singleLine(input.title);
  const body = input.body?.trim();
  const dir = locale === 'ar' ? 'rtl' : 'ltr';
  const subject = `${title} - ${org}`.slice(0, 200);
  const e = escapeHtml;

  const text = [
    title,
    '',
    ...(body ? [body, ''] : []),
    ...(input.url ? [`${c.open}: ${input.url}`, ''] : []),
    c.why(org),
    c.prefs,
    ...(input.unsubscribeUrl ? [`${c.unsubscribe}: ${input.unsubscribeUrl}`] : []),
    '',
    `-- ${c.footer}`,
  ].join('\n');

  const html = `<!doctype html>
<html lang="${locale}" dir="${dir}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(subject)}</title></head>
<body style="margin:0;padding:24px;background:#f5f3ef;font-family:-apple-system,'Segoe UI',Roboto,Tahoma,Arial,sans-serif;color:#1a1a1a;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:16px;border:1px solid #e7e3dc;">
<tr><td style="padding:32px;text-align:start;" dir="${dir}">
<p style="margin:0 0 20px;font-weight:700;letter-spacing:.04em;font-size:15px;">Plane</p>
<h1 style="margin:0 0 12px;font-size:20px;line-height:1.3;">${e(title)}</h1>
${body ? `<p style="margin:0 0 24px;font-size:15px;line-height:1.6;white-space:pre-line;">${e(body)}</p>` : ''}
${input.url ? `<p style="margin:0 0 24px;"><a href="${e(input.url)}" style="display:inline-block;background:#111111;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:999px;font-weight:600;font-size:15px;">${e(c.open)}</a></p>` : ''}
<p style="margin:0 0 6px;font-size:12px;color:#777777;">${e(c.why(org))}</p>
<p style="margin:0;font-size:12px;color:#777777;">${e(c.prefs)}${input.unsubscribeUrl ? ` <a href="${e(input.unsubscribeUrl)}" style="color:#777777;">${e(c.unsubscribe)}</a>` : ''}</p>
</td></tr>
</table>
</body>
</html>`;
  return { subject, html, text, dir };
}
