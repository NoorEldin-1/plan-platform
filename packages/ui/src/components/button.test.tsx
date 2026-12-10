import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { setup } from '../test/utils';
import { Button } from './button';

describe('Button', () => {
  it('renders the default variant with reference classes', () => {
    setup(<Button>Save</Button>);
    const b = screen.getByRole('button', { name: 'Save' });
    expect(b).toHaveClass('btn');
    expect(b).not.toHaveClass('btn-dark');
    expect(b).toHaveAttribute('type', 'button');
  });

  it.each([
    ['dark', 'btn-dark'],
    ['primary', 'btn-primary'],
    ['ghost', 'btn-ghost'],
    ['danger', 'btn-danger'],
  ] as const)('maps variant %s to %s', (variant, cls) => {
    setup(<Button variant={variant}>x</Button>);
    expect(screen.getByRole('button')).toHaveClass(cls);
  });

  it('maps sizes and icon-only', () => {
    setup(
      <>
        <Button size="sm">a</Button>
        <Button size="lg">b</Button>
        <Button iconOnly icon="plus" aria-label="Add" />
      </>,
    );
    expect(screen.getByText('a').closest('button')).toHaveClass('btn-sm');
    expect(screen.getByText('b').closest('button')).toHaveClass('btn-lg');
    expect(screen.getByRole('button', { name: 'Add' })).toHaveClass('btn-icon');
  });

  it('fires onClick via mouse and keyboard (Enter and Space)', async () => {
    const onClick = vi.fn();
    const { user } = setup(<Button onClick={onClick}>Go</Button>);
    await user.click(screen.getByRole('button'));
    await user.keyboard('{Enter}');
    await user.keyboard(' ');
    expect(onClick).toHaveBeenCalledTimes(3);
  });

  it('is inert and busy while loading', async () => {
    const onClick = vi.fn();
    const { user } = setup(
      <Button loading onClick={onClick}>
        Saving
      </Button>,
    );
    const b = screen.getByRole('button');
    expect(b).toBeDisabled();
    expect(b).toHaveAttribute('aria-busy', 'true');
    await user.click(b);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('does not fire when disabled', async () => {
    const onClick = vi.fn();
    const { user } = setup(
      <Button disabled onClick={onClick}>
        No
      </Button>,
    );
    await user.click(screen.getByRole('button'));
    expect(onClick).not.toHaveBeenCalled();
  });
});
