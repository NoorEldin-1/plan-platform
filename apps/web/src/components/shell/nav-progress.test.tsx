// @vitest-environment jsdom
import { act, render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

let pathname = '/tasks';
let search = '';
vi.mock('next/navigation', () => ({
  usePathname: () => pathname,
  useSearchParams: () => new URLSearchParams(search),
}));

import { NavProgress, isInternalNavigation } from './nav-progress';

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
});
