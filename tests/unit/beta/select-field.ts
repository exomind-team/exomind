import { fireEvent, screen } from '@testing-library/react';

/** Select the same catalog value through the themed keyboard/touch surface.
 *
 * Radix renders listbox items on a later tick, so a synchronous read right
 * after keyDown can miss them. `findAllByRole` would wait, but it waits by
 * re-rendering through `act`; inside a Dialog's FocusScope that re-entry sends
 * a second pointer/focus event into the Select and overflows the stack under
 * happy-dom. Polling the DOM directly waits for the same mount without that
 * replay. */
async function waitForOptions(read: () => HTMLElement[], budgetMs = 3000): Promise<HTMLElement[]> {
  const started = Date.now();
  for (;;) {
    const options = read();
    if (options.length > 0) return options;
    if (Date.now() - started > budgetMs) throw new Error('options did not mount in time');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

export async function selectField(trigger: HTMLElement, value: string): Promise<void> {
  if (trigger.hasAttribute('disabled')) {
    throw new Error('Selector is still preparing its current scope');
  }
  fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  const options = await waitForOptions(() => screen.queryAllByRole('option'));
  const option = options.find(candidate => candidate.getAttribute('data-option-value') === value);
  if (!option) throw new Error(`Expected a rendered option for ${value}`);
  fireEvent.click(option);
}
