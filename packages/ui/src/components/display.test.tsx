import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Avatar, AvatarGroup, initialsOf } from './avatar';
import { Badge } from './badge';
import { Card } from './card';
import { Kbd } from './kbd';
import { Progress } from './progress';

describe('Card', () => {
  it('renders head with title, sub and actions', () => {
    render(
      <Card title="Projects" sub="Active" actions={<button>All</button>}>
        body
      </Card>,
    );
    expect(screen.getByRole('heading', { name: 'Projects' })).toBeInTheDocument();
    expect(screen.getByText('Active')).toHaveClass('sub');
    expect(screen.getByRole('button', { name: 'All' })).toBeInTheDocument();
    expect(screen.getByText('body')).toBeInTheDocument();
  });

  it('omits head without title/actions and supports inset/flat', () => {
    const { container } = render(
      <Card inset flat>
        x
      </Card>,
    );
    expect(container.querySelector('.card-head')).toBeNull();
    expect(container.firstElementChild).toHaveClass('card', 'inset', 'flat');
  });
});

describe('Badge', () => {
  it('applies tone class and optional dot', () => {
    const { container } = render(
      <Badge tone="green" dot>
        On track
      </Badge>,
    );
    expect(screen.getByText('On track')).toHaveClass('badge', 'b-green');
    expect(container.querySelector('.dot')).toHaveAttribute('aria-hidden', 'true');
  });

  it('gray has no tone class', () => {
    render(<Badge>Draft</Badge>);
    expect(screen.getByText('Draft').className).toBe('badge');
  });
});

describe('Kbd', () => {
  it('renders a kbd element', () => {
    render(<Kbd>⌘K</Kbd>);
    expect(screen.getByText('⌘K').tagName).toBe('KBD');
  });
});

describe('Avatar', () => {
  it('derives initials and is labelled by name', () => {
    render(<Avatar name="Salma Nabil" />);
    const a = screen.getByRole('img', { name: 'Salma Nabil' });
    expect(a).toHaveTextContent('SN');
  });

  it('computes initials', () => {
    expect(initialsOf('single')).toBe('S');
    expect(initialsOf('  ahmed  mostafa  hassan ')).toBe('AH');
  });

  it('group collapses overflow into +N', () => {
    render(
      <AvatarGroup
        max={2}
        people={[{ name: 'A One' }, { name: 'B Two' }, { name: 'C Three' }, { name: 'D Four' }]}
      />,
    );
    expect(screen.getAllByRole('img')).toHaveLength(2);
    expect(screen.getByText('+2')).toBeInTheDocument();
  });
});

describe('Progress', () => {
  it('exposes progressbar semantics and clamps', () => {
    const { rerender } = render(<Progress value={0.42} label="Done" />);
    const p = screen.getByRole('progressbar', { name: 'Done' });
    expect(p).toHaveAttribute('aria-valuenow', '42');
    rerender(<Progress value={3} label="Done" />);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100');
    rerender(<Progress value={-1} label="Done" />);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0');
  });

  it('brand variant', () => {
    render(<Progress value={0.5} brand />);
    expect(screen.getByRole('progressbar')).toHaveClass('progress', 'brand');
  });
});
