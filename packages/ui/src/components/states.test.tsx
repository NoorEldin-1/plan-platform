import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { EmptyState, ErrorState, LoadingState, NoAccessState, Skeleton } from './states';

describe('States', () => {
  it('LoadingState is a busy, labelled region with skeleton rows', () => {
    const { container } = render(<LoadingState rows={3} label="Loading projects" />);
    expect(screen.getByRole('status', { name: 'Loading projects' })).toHaveAttribute(
      'aria-busy',
      'true',
    );
    expect(container.querySelectorAll('.skeleton')).toHaveLength(3);
  });

  it('Skeleton accepts dimensions', () => {
    const { container } = render(<Skeleton width={120} height={20} />);
    expect(container.firstElementChild).toHaveStyle({ width: '120px', height: '20px' });
  });

  it('EmptyState shows title, description and action', () => {
    render(
      <EmptyState
        title="Nothing here yet"
        description="Items appear here."
        action={<button>Create</button>}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Nothing here yet' })).toBeInTheDocument();
    expect(screen.getByText('Items appear here.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create' })).toBeInTheDocument();
  });

  it('ErrorState is an alert and retry works with the keyboard', async () => {
    const onRetry = vi.fn();
    const user = userEvent.setup();
    render(
      <ErrorState
        title="Could not load"
        description="Network error"
        onRetry={onRetry}
        retryLabel="Try again"
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load');
    await user.tab();
    expect(screen.getByRole('button', { name: 'Try again' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('ErrorState without onRetry has no button', () => {
    render(<ErrorState title="Boom" />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('NoAccessState has sensible defaults and can be customised', () => {
    const { rerender } = render(<NoAccessState />);
    expect(screen.getByRole('heading', { name: "You don't have access" })).toBeInTheDocument();
    rerender(<NoAccessState title="Sin acceso" description="Pide permiso" />);
    expect(screen.getByRole('heading', { name: 'Sin acceso' })).toBeInTheDocument();
    expect(screen.getByText('Pide permiso')).toBeInTheDocument();
  });
});
