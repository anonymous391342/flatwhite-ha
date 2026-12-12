import { describe, expect, test } from 'bun:test';
import { pickAnchor, correction } from '../src/scroll-anchor';

describe('scroll anchor', () => {
  const box = (top: number, bottom: number) => ({ top, bottom });
  test('keeps the topmost card that still reaches onto the screen', () => {
    const items = [{ item: 'a', box: box(-900, -100) }, { item: 'b', box: box(-200, 300) }, { item: 'c', box: box(320, 700) }];
    expect(pickAnchor(items, 0)).toBe('b');
  });
  test('a card side by side with another in the same row: either, the one starting higher', () => {
    expect(pickAnchor([{ item: 'right', box: box(40, 400) }, { item: 'left', box: box(20, 500) }], 0)).toBe('left');
  });
  test('ignores cards above the screen and empty ones', () => {
    expect(pickAnchor([{ item: 'gone', box: box(-500, 0) }, { item: 'empty', box: box(10, 10) }], 0)).toBeUndefined();
  });
  test('a scrolling panel: measured from its own top edge', () => {
    expect(pickAnchor([{ item: 'under-header', box: box(20, 60) }, { item: 'first', box: box(80, 400) }], 64)).toBe('first');
  });
  test('scrolls by how far the anchor moved, nothing for less than a pixel', () => {
    expect(correction(100, 340)).toBe(240);
    expect(correction(100, 20)).toBe(-80);
    expect(correction(100, 100.4)).toBe(0);
  });
});
