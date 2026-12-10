// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider, ToastProvider } from '@plan/ui';
import messages from '../../messages/en.json';
import { DEV_ONLY_ITEMS, isDevToolsEnabled, type DevOnlyItemId } from './dev-tools';
import { NAV_ITEMS, visibleNav } from './nav';
import { SessionProvider } from './session-context';
import { MOCK_ORGS, MOCK_ROLES, type Session } from './session-model';
import { SAMPLE_PROJECTS } from './sample-data';

const sessionOverride = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('server-only', () => ({}));
vi.mock('./session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./session')>();
  return {
    ...actual,
    getSession: (...args: []) =>
      sessionOverride.current
        ? Promise.resolve(sessionOverride.current as Session)
        : actual.getSession(...args),
  };
});
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/dashboard',
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT:${to}`);
  },
}));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('next-intl/server', () => ({
  getLocale: async () => 'en',
  getTranslations: async () => (key: string) => key,
}));
vi.mock('./prefs-context', () => ({
  usePrefs: () => ({
    theme: 'light',
    locale: 'en',
    sidebar: 'expanded',
    toggleTheme: vi.fn(),
    toggleLocale: vi.fn(),
    toggleSidebar: vi.fn(),
  }),
}));
vi.mock('./view-transitions', () => ({
  useViewTransition: () => ({ push: vi.fn(), run: (_t: string, fn: () => void) => fn() }),
  TransitionLink: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('../app/(dev)/components/gallery', () => ({ Gallery: () => <div>gallery</div> }));
vi.mock('./server-format', async () => {
  const { createFormat: make } = await import('./format');
  return { getFormat: async () => make('en') };
});

const asProd = () => vi.stubEnv('NODE_ENV', 'production');

afterEach(() => {
  vi.unstubAllEnvs();
});

const owner = MOCK_ROLES.find((r) => r.id === 'owner')!;
const session: Session = {
  mock: true,
  user: {
    id: 'u1',
    name: 'Roger Mansour',
    email: 'r@example.com',
    title: 'Owner',
    initials: 'RM',
    color: '#2563EB',
  },
  organization: {
    id: 'org-a',
    name: 'Nile Digital',
    initials: 'ND',
    color: '#111',
    members: 12,
    status: 'active',
    roleLabel: 'Owner',
    lastUsed: '2026-12-01',
  },
  organizations: MOCK_ORGS.map((o) => ({
    id: o.id,
    name: o.name.en,
    initials: o.initials,
    color: o.color,
    members: o.members,
    status: o.status,
    roleLabel: o.roleLabel.en,
    lastUsed: o.lastUsed,
  })),
  role: 'owner',
  roleLabel: 'Owner',
  roles: MOCK_ROLES.map((r) => ({ id: r.id, label: r.label.en })),
  permissions: owner.permissions,
};

function renderApp(ui: ReactElement) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <SessionProvider session={session}>
        <ToastProvider>
          <ConfirmProvider>{ui}</ConfirmProvider>
        </ToastProvider>
      </SessionProvider>
    </NextIntlClientProvider>,
  );
}

describe('isDevToolsEnabled', () => {
  it('is on outside production', () => {
    expect(isDevToolsEnabled('development', undefined)).toBe(true);
    expect(isDevToolsEnabled('test', undefined)).toBe(true);
    expect(isDevToolsEnabled(undefined, undefined)).toBe(true);
  });
  it('is off in production unless explicitly opted in with "true"', () => {
    expect(isDevToolsEnabled('production', undefined)).toBe(false);
    expect(isDevToolsEnabled('production', '')).toBe(false);
    expect(isDevToolsEnabled('production', 'false')).toBe(false);
    expect(isDevToolsEnabled('production', '1')).toBe(false);
    expect(isDevToolsEnabled('production', 'true')).toBe(true);
  });
  it('reads the real environment by default', () => {
    expect(isDevToolsEnabled()).toBe(true);
    asProd();
    expect(isDevToolsEnabled()).toBe(false);
    vi.stubEnv('NEXT_PUBLIC_ENABLE_DEV_TOOLS', 'true');
    expect(isDevToolsEnabled()).toBe(true);
  });
});

/** One check per entry of DEV_ONLY_ITEMS: each must be present with dev tools on and hidden with them off. */
const checks: Record<DevOnlyItemId, () => Promise<void>> = {
  'design-system-route': async () => {
    const { default: ComponentsPage } = await import('../app/(dev)/components/page');
    expect(() => ComponentsPage()).toThrow('NEXT_NOT_FOUND');
  },
  'design-system-nav': async () => {
    expect(visibleNav(NAV_ITEMS, ['*'], true).map((i) => i.id)).toContain('components');
    expect(visibleNav(NAV_ITEMS, ['*']).map((i) => i.id)).not.toContain('components'); // default = current env (production)
    expect(visibleNav(NAV_ITEMS, ['*'], false).map((i) => i.id)).not.toContain('components');
  },
  'design-system-menu-link': async () => {
    const { Topbar } = await import('../components/shell/topbar');
    renderApp(<Topbar />);
    fireEvent.click(screen.getByRole('button', { name: /Roger Mansour/ }));
    expect(screen.getByRole('menuitem', { name: 'My work' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Design system' })).toBeNull();
  },
  'role-preview': async () => {
    const { Topbar } = await import('../components/shell/topbar');
    const { container } = renderApp(<Topbar />);
    expect(container.querySelector('#role-switch')).toBeNull();
  },
  'mock-session': async () => {
    const { getOptionalSession, getSession } = await import('./session');
    expect(await getOptionalSession()).toBeNull();
    await expect(getSession()).rejects.toThrow('NEXT_REDIRECT:/login');
  },
  'login-state-preview': async () => {
    const { LoginView } = await import('../app/(bare)/login/login-view');
    renderApp(<LoginView />);
    expect(screen.queryByLabelText('Preview state')).toBeNull();
    expect(screen.getByRole('button', { name: /Continue with SSO/ })).toBeInTheDocument(); // the real page still renders
  },
  'org-state-preview': async () => {
    const { SelectOrganizationView } =
      await import('../app/(bare)/select-organization/select-organization-view');
    renderApp(
      <SelectOrganizationView organizations={session.organizations} currentId="org-a" isOwner />,
    );
    expect(screen.queryByLabelText('Preview state')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Choose an organization' })).toBeInTheDocument();
  },
  'dashboard-sample-data': async () => {
    sessionOverride.current = session; // the page itself needs a user; production would redirect before rendering
    try {
      const { default: DashboardPage } = await import('../app/(shell)/dashboard/page');
      renderApp(await DashboardPage());
      expect(screen.queryByText(SAMPLE_PROJECTS[0]!.name.en)).toBeNull();
      expect(screen.queryByText('sampleNote')).toBeNull();
      expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(3);
    } finally {
      sessionOverride.current = null;
    }
  },
};

describe('dev/demo-only items are hidden when dev tools are disabled', () => {
  it('has a check for every registered item (and no stale ones)', () => {
    expect(Object.keys(checks).sort()).toEqual(DEV_ONLY_ITEMS.map((i) => i.id).sort());
  });

  for (const item of DEV_ONLY_ITEMS) {
    it(`${item.id}: ${item.what}`, async () => {
      asProd();
      await checks[item.id]();
    });
  }
});

describe('the same items are present while dev tools are enabled', () => {
  it('design system is reachable and listed; role preview and state switchers render', async () => {
    const { default: ComponentsPage } = await import('../app/(dev)/components/page');
    expect(() => ComponentsPage()).not.toThrow();

    const { Topbar } = await import('../components/shell/topbar');
    const top = renderApp(<Topbar />);
    expect(top.container.querySelector('#role-switch')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Roger Mansour/ }));
    expect(screen.getByRole('menuitem', { name: 'Design system' })).toBeInTheDocument();
    top.unmount();

    const { LoginView } = await import('../app/(bare)/login/login-view');
    const login = renderApp(<LoginView />);
    expect(screen.getByLabelText('Preview state')).toBeInTheDocument();
    login.unmount();

    const { getOptionalSession } = await import('./session');
    expect((await getOptionalSession())?.mock).toBe(true);
  });

  it('opting in with NEXT_PUBLIC_ENABLE_DEV_TOOLS=true re-enables them in production', async () => {
    asProd();
    vi.stubEnv('NEXT_PUBLIC_ENABLE_DEV_TOOLS', 'true');
    expect(visibleNav(NAV_ITEMS, ['*']).map((i) => i.id)).toContain('components');
    const { getOptionalSession } = await import('./session');
    expect(await getOptionalSession()).not.toBeNull();
  });
});
