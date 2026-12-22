import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BetaInputPreferencesSettings } from '@/beta/BetaInputPreferencesSettings';
import { selectField } from './select-field';

const spacingKey = 'exomind:beta:paste-block-spacing';

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('formatted paste spacing preference', () => {
  it('defaults to caret-aware spacing and lets the user select each supported strategy', async () => {
    render(<BetaInputPreferencesSettings />);
    const spacing = screen.getByRole('combobox', { name: '格式块末尾空行' });

    expect(spacing).toHaveTextContent('根据光标位置自动选择');
    expect(localStorage.getItem(spacingKey)).toBeNull();

    await selectField(spacing, 'none');
    expect(spacing).toHaveTextContent('始终不插入双空行');
    expect(localStorage.getItem(spacingKey)).toBe('none');

    await selectField(spacing, 'always');
    expect(spacing).toHaveTextContent('始终插入末尾双空行');
    expect(localStorage.getItem(spacingKey)).toBe('always');

    await selectField(spacing, 'cursor');
    expect(spacing).toHaveTextContent('根据光标位置自动选择');
    expect(localStorage.getItem(spacingKey)).toBe('cursor');
  });
});
