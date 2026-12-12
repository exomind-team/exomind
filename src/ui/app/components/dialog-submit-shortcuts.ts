import type { KeyboardEvent } from 'react';

/** Some WebViews end composition just before dispatching the confirming key. */
export function isComposingKey(event: Pick<globalThis.KeyboardEvent, 'isComposing' | 'keyCode'>): boolean {
  return event.isComposing || event.keyCode === 229;
}

function isPrimaryModifierEnter(event: KeyboardEvent<HTMLElement>): boolean {
  return (
    !isComposingKey(event.nativeEvent)
    && !event.defaultPrevented
    && !event.repeat
    && (event.ctrlKey || event.metaKey)
    && !event.altKey
    && event.key === 'Enter'
  );
}

export function runActionOnPrimaryModifierEnter<T extends HTMLElement>(
  event: KeyboardEvent<T>,
  action: () => void,
): boolean {
  if (!isPrimaryModifierEnter(event)) {
    return false;
  }

  event.preventDefault();
  action();
  return true;
}

export function requestSubmitOnPrimaryModifierEnter<T extends HTMLElement>(
  event: KeyboardEvent<T>,
): boolean {
  if (!isPrimaryModifierEnter(event)) {
    return false;
  }

  event.preventDefault();
  const form = event.currentTarget.closest('form');
  form?.requestSubmit();
  return true;
}
