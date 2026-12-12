import { describe, expect, test } from 'bun:test';
import { taskDue } from '../src/maintenance';

// A local date and time (the tests' clock runs in its own time zone; taskDue reads the helper's date as local).
const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h);

describe('maintenance tasks', () => {
  test('a weekly task is due seven days after the day it was done', () => {
    expect(taskDue('2026-12-05 07:30:00', 7, at(2026, 12, 12))?.days).toBe(0);
    expect(taskDue('2026-12-05 07:30:00', 7, at(2026, 12, 11))?.days).toBe(1);
    expect(taskDue('2026-12-05 07:30:00', 7, at(2026, 12, 14))?.days).toBe(-2);
  });

  test('done a day late, the next one moves a day later too', () => {
    // Usually Thursday; done on Friday, the next is the Friday after.
    const due = taskDue('2026-12-11 21:10:00', 7, at(2026, 12, 12));
    expect(due?.days).toBe(6);
    expect(due?.due.getDay()).toBe(5);
  });

  test('counts calendar days, not hours: done late in the evening, due any time that day a week on', () => {
    expect(taskDue('2026-12-05 23:59:00', 7, at(2026, 12, 12, 0))?.days).toBe(0);
    expect(taskDue('2026-12-05 00:01:00', 7, at(2026, 12, 12, 23))?.days).toBe(0);
  });

  test('crosses months and years', () => {
    expect(taskDue('2026-12-28 10:00:00', 7, at(2027, 1, 4))?.days).toBe(0);
  });

  test('a helper with no date yet has no due day', () => {
    expect(taskDue('unknown', 7)).toBeUndefined();
    expect(taskDue(undefined, 7)).toBeUndefined();
  });
});
