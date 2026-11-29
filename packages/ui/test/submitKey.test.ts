import { describe, expect, it, vi } from 'vitest';
import { submitByKey } from '../src/index.ts';

const key = (over: Partial<KeyboardEvent> = {}) =>
  ({
    key: 'Enter',
    metaKey: true,
    ctrlKey: true,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    keyCode: 13,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    ...over,
  }) as unknown as KeyboardEvent;

/** A form with an optional primary button, by its class names. */
function form(primary?: { classes: string[]; disabled?: boolean }) {
  const click = vi.fn();
  const button = primary && {
    disabled: !!primary.disabled,
    click,
    matches: (sel: string) => primary.classes.includes(sel.slice(1)),
  };
  const requestSubmit = vi.fn();
  return {
    click,
    requestSubmit,
    form: {
      querySelector: (sel: string) => (sel === '.iou-button-primary' ? (button ?? null) : null),
      requestSubmit,
    },
  };
}

describe('submitByKey', () => {
  it('clicks the primary button, or submits a form without one', () => {
    const save = form({ classes: ['iou-button', 'iou-button-primary'] });
    expect(submitByKey(save.form as never, key())).toBe(true);
    expect(save.click).toHaveBeenCalledOnce();
    const plain = form();
    submitByKey(plain.form as never, key());
    expect(plain.requestSubmit).toHaveBeenCalledOnce();
  });

  it('never runs a destructive or disabled button, but still takes the key', () => {
    const del = form({ classes: ['iou-button', 'iou-button-primary', 'iou-button-danger'] });
    const e = key();
    expect(submitByKey(del.form as never, e)).toBe(true);
    expect(del.click).not.toHaveBeenCalled();
    expect(del.requestSubmit).not.toHaveBeenCalled();
    expect(e.preventDefault).toHaveBeenCalled();
    const off = form({ classes: ['iou-button-primary'], disabled: true });
    submitByKey(off.form as never, key());
    expect(off.click).not.toHaveBeenCalled();
  });

  it('leaves plain Enter and IME composition alone', () => {
    const save = form({ classes: ['iou-button-primary'] });
    expect(submitByKey(save.form as never, key({ metaKey: false, ctrlKey: false }))).toBe(false);
    expect(submitByKey(save.form as never, key({ isComposing: true }))).toBe(false);
    expect(save.click).not.toHaveBeenCalled();
  });
});
