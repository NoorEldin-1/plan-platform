// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { MyTask } from '../../lib/api/my-work';
import { TaskRows } from './task-rows';

const task = (over: Partial<MyTask>): MyTask => ({
  id: 't1',
  code: 'P1-1',
  title: 'Write copy',
  status: 'in_progress',
  version: 1,
  priority: 'high',
  startDate: null,
  dueDate: '2026-12-20',
  overdue: false,
  project: { id: 'p1', code: 'P1', title: 'Website', titleAr: 'الموقع' },
  ...over,
});
const text = {
  status: (s: string) => `S:${s}`,
  priority: (p: string) => `P:${p}`,
  overdue: 'Overdue',
  noDue: 'No due date',
  date: (d: string) => `D:${d}`,
};

describe('TaskRows', () => {
  it('links each task to its page and shows project, status, priority and due date', () => {
    render(<TaskRows items={[task({})]} locale="en" text={text} label="My tasks" />);
    const list = screen.getByRole('list', { name: 'My tasks' });
    const link = within(list).getByRole('link', { name: /Write copy/ });
    expect(link).toHaveAttribute('href', '/tasks/t1');
    expect(within(list).getByText('Website')).toBeInTheDocument();
    expect(within(list).getByText('S:in_progress')).toBeInTheDocument();
    expect(within(list).getByText('P:high')).toBeInTheDocument();
    expect(within(list).getByText(/D:2026-12-20/)).toBeInTheDocument();
  });

  it('uses the Arabic project title in Arabic and flags overdue / undated tasks', () => {
    render(
      <TaskRows
        items={[task({ overdue: true }), task({ id: 't2', dueDate: null })]}
        locale="ar"
        text={text}
        label="x"
      />,
    );
    expect(screen.getAllByText('الموقع')).toHaveLength(2);
    expect(screen.getByText(/Overdue/)).toBeInTheDocument();
    expect(screen.getByText(/No due date/)).toBeInTheDocument();
  });

  it('compact mode hides status and priority', () => {
    render(<TaskRows items={[task({})]} locale="en" text={text} label="x" compact />);
    expect(screen.queryByText('S:in_progress')).toBeNull();
  });

  it('shows the note of a task (the reason it is blocked) under its title', () => {
    render(
      <TaskRows
        items={[task({ id: 't1' }), task({ id: 't2' })]}
        locale="en"
        text={text}
        label="x"
        notes={{ t1: 'Waiting for the logo' }}
      />,
    );
    expect(screen.getAllByTestId('task-note')).toHaveLength(1);
    expect(screen.getByText('Waiting for the logo')).toBeInTheDocument();
  });
});
