// @vitest-environment jsdom
import { act, render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

let pathname = '/tasks';
let search = '';
vi.mock('next/navigation', () => ({
  usePathname: () => pathname,
  useSearchParams: () => new URLSearchParams(search),
}));

import {
  NAV_PROGRESS_MAX_MS,
  NAV_START_EVENT,
  NavProgress,
  isInternalNavigation,
} from './nav-progress';

const here = new URL('https://plan.example/tasks?view=list');

function click(html: string, init: MouseEventInit = {}): MouseEvent {
  const host = document.createElement('div');
  host.innerHTML = html;
  const a = host.querySelector('a') as HTMLAnchorElement;
  document.body.append(host);
  const e = new MouseEvent('click', { bubbles: true, button: 0, ...init });
  Object.defineProperty(e, 'target', { value: a });
  return e;
}

describe('isInternalNavigation', () => {
  it('counts a plain click on an in-app link to another page', () => {
    expect(isInternalNavigation(click('<a href="/approvals/inbox">x</a>'), here)).toBe(true);
    expect(isInternalNavigation(click('<a href="/tasks?view=board">x</a>'), here)).toBe(true);
  });

  it('does not count downloads, file routes and exports (the page never changes)', () => {
    for (const href of [
      '/admin/audit/export?format=csv',
      '/auth/logout',
      '/files/report.pdf',
      '/api/v1/files/1/download',
    ])
      expect(isInternalNavigation(click(`<a href="${href}">x</a>`), here), href).toBe(false);
  });

  it('counts a click whose default was prevented by the link component itself', () => {
    const e = click('<a href="/approvals/inbox">x</a>');
    e.preventDefault();
    expect(isInternalNavigation(e, here)).toBe(true);
  });

  it('ignores the current page, anchors, other origins, new tabs, downloads and modified clicks', () => {
    expect(isInternalNavigation(click('<a href="/tasks?view=list">x</a>'), here)).toBe(false);
    expect(isInternalNavigation(click('<a href="#top">x</a>'), here)).toBe(false);
    expect(isInternalNavigation(click('<a href="https://other.example/x">x</a>'), here)).toBe(
      false,
    );
    expect(isInternalNavigation(click('<a href="/x" target="_blank">x</a>'), here)).toBe(false);
    expect(isInternalNavigation(click('<a href="/x" download>x</a>'), here)).toBe(false);
    expect(isInternalNavigation(click('<a href="/x">x</a>', { ctrlKey: true }), here)).toBe(false);
    expect(isInternalNavigation(click('<a href="/x">x</a>', { button: 1 }), here)).toBe(false);
  });
});

describe('NavProgress', () => {
  beforeEach(() => {
    pathname = '/tasks';
    search = '';
    document.body.innerHTML = '';
  });

  it('starts on a link click and completes when the route changes', () => {
    const { container, rerender } = render(<NavProgress />);
    const bar = container.querySelector('.nav-progress') as HTMLElement;
    expect(bar.dataset.state).toBe('idle');

    const host = document.createElement('div');
    host.innerHTML = '<a href="/approvals/inbox">go</a>';
    document.body.append(host);
    act(() => {
      (host.firstElementChild as HTMLElement).dispatchEvent(
        new MouseEvent('click', { bubbles: true, button: 0 }),
      );
    });
    expect(bar.dataset.state).toBe('loading');

    pathname = '/approvals/inbox';
    rerender(<NavProgress />);
    expect(bar.dataset.state).toBe('done');
  });

  it('stops by itself when the navigation never commits (cancelled, failed or a download)', () => {
    vi.useFakeTimers();
    try {
      const { container } = render(<NavProgress />);
      const bar = container.querySelector('.nav-progress') as HTMLElement;
      const host = document.createElement('div');
      host.innerHTML = '<a href="/approvals/inbox">go</a>';
      document.body.append(host);
      act(() => {
        (host.firstElementChild as HTMLElement).dispatchEvent(
          new MouseEvent('click', { bubbles: true, button: 0 }),
        );
      });
      expect(bar.dataset.state).toBe('loading');
      act(() => void vi.advanceTimersByTime(NAV_PROGRESS_MAX_MS - 1));
      expect(bar.dataset.state).toBe('loading');
      act(() => void vi.advanceTimersByTime(1));
      expect(bar.dataset.state).toBe('idle');
    } finally {
      vi.useRealTimers();
    }
  });

  it('also starts for programmatic navigation, but not towards a file or another site', () => {
    const { container } = render(<NavProgress />);
    const bar = container.querySelector('.nav-progress') as HTMLElement;
    const fire = (href: string) =>
      act(() => void window.dispatchEvent(new CustomEvent(NAV_START_EVENT, { detail: { href } })));
    fire('/admin/audit/export');
    fire('https://other.example/x');
    expect(bar.dataset.state).toBe('idle');
    fire('/approvals/inbox');
    expect(bar.dataset.state).toBe('loading');
  });
});
