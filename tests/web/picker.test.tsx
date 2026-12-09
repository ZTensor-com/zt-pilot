// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Picker } from '../../web/src/components/Picker';

afterEach(cleanup);

const options = [
  { value: '', label: 'All branches' },
  { value: 'main', label: 'main' },
  { value: 'dev', label: 'dev' },
];

function Host({ initial = '', onChange = () => {}, disabled = false }: { initial?: string; onChange?: (v: string) => void; disabled?: boolean }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <Picker label="Branch" value={value} options={options} disabled={disabled} onChange={(v) => { setValue(v); onChange(v); }} />
      <button type="button">elsewhere</button>
    </>
  );
}

describe('Picker', () => {
  it('shows the chosen option and keeps the list closed until asked', () => {
    render(<Host initial="main" />);
    const box = screen.getByRole('combobox', { name: 'Branch' });
    expect(box).toHaveTextContent('main');
    expect(box).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('lists the options in the page when clicked, and picks one with a click', async () => {
    const onChange = vi.fn();
    render(<Host onChange={onChange} />);
    await userEvent.click(screen.getByRole('combobox', { name: 'Branch' }));
    const list = screen.getByRole('listbox', { name: 'Branch' });
    expect(within(list).getAllByRole('option').map((o) => o.textContent)).toEqual(['All branches', 'main', 'dev']);
    expect(within(list).getByRole('option', { name: 'All branches' })).toHaveAttribute('aria-selected', 'true');
    await userEvent.click(within(list).getByRole('option', { name: 'dev' }));
    expect(onChange).toHaveBeenCalledWith('dev');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Branch' })).toHaveTextContent('dev');
  });

  it('works from the keyboard: open, move, choose', async () => {
    const onChange = vi.fn();
    render(<Host onChange={onChange} />);
    screen.getByRole('combobox', { name: 'Branch' }).focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{Enter}');
    expect(onChange).toHaveBeenCalledWith('dev');
    expect(screen.getByRole('combobox', { name: 'Branch' })).toHaveFocus();
  });

  it('does not run past either end of the list', async () => {
    const onChange = vi.fn();
    render(<Host initial="main" onChange={onChange} />);
    screen.getByRole('combobox', { name: 'Branch' }).focus();
    await userEvent.keyboard('{Enter}{ArrowDown}{ArrowDown}{ArrowDown}{Enter}');
    expect(onChange).toHaveBeenLastCalledWith('dev');
    await userEvent.keyboard('{Enter}{ArrowUp}{ArrowUp}{ArrowUp}{ArrowUp}{Enter}');
    expect(onChange).toHaveBeenLastCalledWith('');
  });

  it('does not report a choice that is the one already shown', async () => {
    const onChange = vi.fn();
    render(<Host initial="main" onChange={onChange} />);
    await userEvent.click(screen.getByRole('combobox', { name: 'Branch' }));
    await userEvent.click(screen.getByRole('option', { name: 'main' }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('closes with Escape, or a click elsewhere, without choosing', async () => {
    const onChange = vi.fn();
    render(<Host onChange={onChange} />);
    await userEvent.click(screen.getByRole('combobox', { name: 'Branch' }));
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('combobox', { name: 'Branch' }));
    await userEvent.click(screen.getByRole('button', { name: 'elsewhere' }));
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('jumps to an option by typing its first letters', async () => {
    const onChange = vi.fn();
    render(<Host onChange={onChange} />);
    screen.getByRole('combobox', { name: 'Branch' }).focus();
    await userEvent.keyboard('{Enter}de{Enter}');
    expect(onChange).toHaveBeenCalledWith('dev');
  });

  it('does nothing while disabled', async () => {
    render(<Host disabled />);
    await userEvent.click(screen.getByRole('combobox', { name: 'Branch' }));
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('shows the first option when the value matches none', () => {
    render(<Host initial="gone" />);
    expect(screen.getByRole('combobox', { name: 'Branch' })).toHaveTextContent('All branches');
  });
});
