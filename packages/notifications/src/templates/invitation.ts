export type EmailLocale = 'en' | 'ar';

export const EMAIL_LOCALES: readonly EmailLocale[] = ['en', 'ar'];

export function isEmailLocale(value: unknown): value is EmailLocale {
  return value === 'en' || value === 'ar';
}

export interface InvitationEmailInput {
  locale: EmailLocale;
  organizationName: string;
  /** Display name of the inviter; null when the inviter is no longer known. */
  inviterName: string | null;
  roleName: string;
  /** Absolute link `<APP_URL>/invites/<token>`. */
  acceptUrl: string;
  expiresAt: Date;
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
  /** Text direction of the body. */
  dir: 'ltr' | 'rtl';
}

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]!);

/**
 * Single-line plain text: control characters (including CR/LF) and bidi overrides are removed, so a hostile
 * organization or person name can neither split a header nor visually reorder the surrounding text.
 */
export function singleLine(value: string): string {
  return (
    value
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f-\u009f\u00a0\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

function formatExpiry(expiresAt: Date, locale: EmailLocale): string {
  return new Intl.DateTimeFormat(locale === 'ar' ? 'ar-EG' : 'en-GB', {
    dateStyle: 'long',
    timeStyle: 'short',
    timeZone: 'UTC',
  }).format(expiresAt);
}

interface Copy {
  subject(org: string, inviter: string | null): string;
  heading(org: string): string;
  intro(org: string, inviter: string | null, role: string): string;
  cta: string;
  expiry(when: string): string;
  fallback: string;
  ignore: string;
  singleUse: string;
  footer: string;
  utc: string;
}

const COPY: Record<EmailLocale, Copy> = {
  en: {
    subject: (org, inviter) =>
      inviter
        ? `${inviter} invited you to join ${org} on Plane`
        : `You are invited to join ${org} on Plane`,
    heading: (org) => `Join ${org} on Plane`,
    intro: (org, inviter, role) =>
      `${inviter ?? 'An administrator'} invited you to join ${org} as ${role}. Accept the invitation to get access to the projects, tasks and approvals assigned to you.`,
    cta: 'Accept invitation',
    expiry: (when) => `This invitation expires on ${when}.`,
    fallback: 'If the button does not work, copy this link into your browser:',
    ignore: 'If you were not expecting this invitation you can safely ignore this e-mail.',
    singleUse:
      'The link works once and only for the e-mail address it was sent to. Sign in with that address to accept.',
    footer: 'Plane - work management',
    utc: 'UTC',
  },
  ar: {
    subject: (org, inviter) =>
      inviter
        ? `دعاك ${inviter} للانضمام إلى ${org} على Plane`
        : `تمت دعوتك للانضمام إلى ${org} على Plane`,
    heading: (org) => `انضم إلى ${org} على Plane`,
    intro: (org, inviter, role) =>
      `${inviter ?? 'أحد المسؤولين'} دعاك للانضمام إلى ${org} بدور ${role}. اقبل الدعوة للوصول إلى المشاريع والمهام والموافقات المسندة إليك.`,
    cta: 'قبول الدعوة',
    expiry: (when) => `تنتهي صلاحية هذه الدعوة في ${when}.`,
    fallback: 'إذا لم يعمل الزر، انسخ هذا الرابط إلى متصفحك:',
    ignore: 'إذا لم تكن تتوقع هذه الدعوة فيمكنك تجاهل هذه الرسالة بأمان.',
    singleUse:
      'الرابط يعمل مرة واحدة وللبريد الإلكتروني الذي أُرسل إليه فقط. سجّل الدخول بهذا البريد لقبول الدعوة.',
    footer: 'Plane - إدارة العمل',
    utc: 'بتوقيت UTC',
  },
};

/** Renders the invitation e-mail (HTML + plain text) in English or Arabic (RTL). */
export function renderInvitationEmail(input: InvitationEmailInput): RenderedEmail {
  const locale: EmailLocale = isEmailLocale(input.locale) ? input.locale : 'en';
  const c = COPY[locale];
  const org = singleLine(input.organizationName) || 'Plane';
  const inviter = input.inviterName ? singleLine(input.inviterName) || null : null;
  const role = singleLine(input.roleName);
  const when = `${formatExpiry(input.expiresAt, locale)} ${c.utc}`;
  const dir = locale === 'ar' ? 'rtl' : 'ltr';
  const url = input.acceptUrl;

  const subject = c.subject(org, inviter);
  const intro = c.intro(org, inviter, role);
  const expiry = c.expiry(when);

  const text = [
    c.heading(org),
    '',
    intro,
    '',
    `${c.cta}: ${url}`,
    '',
    expiry,
    c.singleUse,
    '',
    c.ignore,
    '',
    `-- ${c.footer}`,
  ].join('\n');

  const e = escapeHtml;
  const html = `<!doctype html>
<html lang="${locale}" dir="${dir}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(subject)}</title></head>
<body style="margin:0;padding:24px;background:#f5f3ef;font-family:-apple-system,'Segoe UI',Roboto,Tahoma,Arial,sans-serif;color:#1a1a1a;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:16px;border:1px solid #e7e3dc;">
<tr><td style="padding:32px;text-align:start;" dir="${dir}">
<p style="margin:0 0 20px;font-weight:700;letter-spacing:.04em;font-size:15px;">Plane</p>
<h1 style="margin:0 0 12px;font-size:22px;line-height:1.3;">${e(c.heading(org))}</h1>
<p style="margin:0 0 24px;font-size:15px;line-height:1.6;">${e(intro)}</p>
<p style="margin:0 0 24px;"><a href="${e(url)}" style="display:inline-block;background:#111111;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:999px;font-weight:600;font-size:15px;">${e(c.cta)}</a></p>
<p style="margin:0 0 8px;font-size:13px;color:#555555;">${e(expiry)}</p>
<p style="margin:0 0 20px;font-size:13px;color:#555555;">${e(c.singleUse)}</p>
<p style="margin:0 0 6px;font-size:12px;color:#777777;">${e(c.fallback)}</p>
<p style="margin:0 0 24px;font-size:12px;word-break:break-all;direction:ltr;text-align:start;"><a href="${e(url)}" style="color:#2563eb;">${e(url)}</a></p>
<p style="margin:0;font-size:12px;color:#777777;">${e(c.ignore)}</p>
</td></tr>
</table>
</body>
</html>`;

  return { subject, html, text, dir };
}
