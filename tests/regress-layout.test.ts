import { describe, expect, it } from 'vitest';
import { view, text } from '../src/core/node.js';
import { layout, rect } from './helpers.js';

describe('audit layout', () => {
  it('stretched child honours maxWidth (column)', () => {
    const c = view({ maxWidth: 300, height: 10 });
    const root = view({ width: 800 }, [c]);
    layout(root);
    expect(rect(c).w).toBe(300);
  });
  it('stretched child honours minWidth (column)', () => {
    const c = view({ minWidth: 300, height: 10 });
    const root = view({ width: 100 }, [view({ width: 100 }, [c])]);
    layout(root);
    expect(rect(c).w).toBe(300);
  });
  it('stretched child in row honours maxHeight', () => {
    const c = view({ maxHeight: 50, width: 10 });
    const root = view({ flexDirection: 'row', height: 400 }, [c]);
    layout(root);
    expect(rect(c).h).toBe(50);
  });
  it('flexBasis 0 with padding does not go below padding', () => {
    const c = view({ flexBasis: 0, padding: 10 });
    const root = view({ height: 400 }, [c]);
    layout(root);
    expect(rect(c).h).toBe(20);
  });
  it('text in stretched maxWidth box wraps to maxWidth', () => {
    const t = text('aaaa bbbb cccc dddd eeee');
    const c = view({ maxWidth: 70 }, [t]);
    const root = view({ width: 800 }, [c]);
    layout(root);
    expect(rect(c).w).toBe(70);
  });
});
