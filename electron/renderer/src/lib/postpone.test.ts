import { expect, it } from 'vitest';
import { humanDate, postpone } from './due-date';
it('extends a deadline without bringing future work forward',()=>{
  const now=new Date(2026,11,14);
  expect(postpone('2027-03-31',now)).toBe('2027-04-07');
  expect(humanDate('2026-12-15',now)).toBe('Tomorrow');
  expect(humanDate('2026-12-14',now)).toBe('Today');
  expect(postpone(null,now)).toBe('2026-12-21');
  expect(postpone('2026-03-30',now)).toBe('2026-12-21');
});
