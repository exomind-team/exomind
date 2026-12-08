import { fireEvent, screen } from '@testing-library/react';

/** Select the same catalog value through the themed keyboard/touch surface.
 *
 * Uses synchronous queries on purpose: `waitFor`/`findBy*` poll by rendering
 * again, and Radix's Select dispatches focus/blur work on each render. Under
 * happy-dom that re-entry overflows the stack, so polling turns a working
 * interaction into a RangeError. The listbox is populated synchronously by the
 * keyDown above, so there is nothing to wait for. */
export async function selectField(trigger: HTMLElement, value: string): Promise<void> {
  if (trigger.hasAttribute('disabled')) {
    throw new Error('Selector is still preparing its current scope');
  }
  fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  const options = screen.getAllByRole('option');
  const option = options.find(candidate => candidate.getAttribute('data-option-value') === value);
  if (!option) throw new Error(`Expected a rendered option for ${value}`);
  fireEvent.click(option);
}
