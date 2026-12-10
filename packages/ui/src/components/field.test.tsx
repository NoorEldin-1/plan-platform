import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { setup } from '../test/utils';
import { Field, Input, Textarea } from './field';

describe('Field + Input', () => {
  it('associates label, hint and control', () => {
    setup(
      <Field label="Email" hint="We never share it" required>
        <Input />
      </Field>,
    );
    const input = screen.getByLabelText(/Email/);
    expect(input).toBeRequired();
    expect(input).not.toHaveAttribute('aria-invalid');
    expect(input).toHaveAccessibleDescription('We never share it');
  });

  it('shows error, sets aria-invalid and describes the control with the error', () => {
    setup(
      <Field label="Name" error="Name is required." hint="ignored">
        <Input />
      </Field>,
    );
    const input = screen.getByLabelText('Name');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('Name is required.');
    expect(screen.queryByText('ignored')).toBeNull();
  });

  it('typing works and fires onChange', async () => {
    const onChange = vi.fn();
    const { user } = setup(
      <Field label="Title">
        <Input onChange={onChange} />
      </Field>,
    );
    await user.type(screen.getByLabelText('Title'), 'hi');
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText('Title')).toHaveValue('hi');
  });

  it('works standalone with invalid prop', () => {
    setup(<Input aria-label="x" invalid />);
    expect(screen.getByLabelText('x')).toHaveAttribute('aria-invalid', 'true');
  });

  it('disabled from Field propagates', () => {
    setup(
      <Field label="Locked" disabled>
        <Input />
      </Field>,
    );
    expect(screen.getByLabelText('Locked')).toBeDisabled();
  });
});

describe('Textarea', () => {
  it('is labelled, invalid-aware and editable', async () => {
    const { user } = setup(
      <Field label="Notes" error="Too short">
        <Textarea />
      </Field>,
    );
    const ta = screen.getByLabelText('Notes');
    expect(ta.tagName).toBe('TEXTAREA');
    expect(ta).toHaveAttribute('aria-invalid', 'true');
    expect(ta).toHaveClass('textarea');
    await user.type(ta, 'abc');
    expect(ta).toHaveValue('abc');
  });
});
