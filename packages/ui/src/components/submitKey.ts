import { isComposingKey, isSubmitKey } from '../commands/shortcut.ts';

/**
 * ⌘Enter (Ctrl+Enter off macOS) anywhere in a form does what clicking its primary button does: the same
 * validation, nothing when the button is disabled. A form with no primary button is submitted. Returns
 * true when it took the key, so it neither types a newline nor reaches a global shortcut.
 */
export function submitByKey(form: HTMLFormElement | null, e: KeyboardEvent): boolean {
  if (!form || isComposingKey(e) || !isSubmitKey(e)) return false;
  e.preventDefault();
  e.stopPropagation();
  const primary = form.querySelector<HTMLButtonElement>('.iou-button-primary');
  if (primary) {
    if (!primary.disabled) primary.click();
  } else form.requestSubmit();
  return true;
}
