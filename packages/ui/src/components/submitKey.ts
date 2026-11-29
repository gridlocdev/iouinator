import { isComposingKey, isSubmitKey } from '../commands/shortcut.ts';

/** The parts of a form `submitByKey` uses. */
export type SubmitForm = Pick<HTMLFormElement, 'querySelector' | 'requestSubmit'>;

/**
 * ⌘Enter (Ctrl+Enter off macOS) anywhere in a form does what clicking its primary button does: the same
 * validation, nothing when the button is disabled. A form with no primary button is submitted. A destructive
 * button (`iou-button-danger`: delete, empty, overwrite, discard) is never run by the key; it needs a click.
 * Returns true when it took the key, so it neither types a newline nor reaches a global shortcut.
 */
export function submitByKey(form: SubmitForm | null, e: KeyboardEvent): boolean {
  if (!form || isComposingKey(e) || !isSubmitKey(e)) return false;
  e.preventDefault();
  e.stopPropagation();
  const primary = form.querySelector<HTMLButtonElement>('.iou-button-primary');
  const target = primary ?? form.querySelector<HTMLButtonElement>('button[type="submit"]');
  if (target?.matches('.iou-button-danger')) return true;
  if (primary) {
    if (!primary.disabled) primary.click();
  } else form.requestSubmit();
  return true;
}
