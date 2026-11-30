// Layout tests for explicit (plan-imported) rooms: when a program carries
// rooms, the layout uses them as drawn; otherwise it generates rooms from the
// program counts exactly as before.
import { describe, expect, it } from 'vitest';
import { generateLayout, type HouseProgram } from './layout';

const BASE: HouseProgram = {
  lengthFt: 40,
  widthFt: 30,
  stories: 1,
  bedrooms: 3,
  bathrooms: 2,
  garage: 'none',
};

describe('generateLayout with explicit rooms (plan import)', () => {
  it('uses the traced rooms instead of generating from counts', () => {
    const layout = generateLayout({
      ...BASE,
      rooms: [
        { id: 'imp-a', name: 'Kitchen', kind: 'kitchen', level: 1, x: 0, y: 0, w: 15, h: 12 },
        { id: 'imp-b', name: 'Living', kind: 'living', level: 1, x: 15, y: 0, w: 25, h: 30 },
      ],
    });
    expect(layout.floors).toHaveLength(1);
    expect(layout.floors[0]?.rooms.map((r) => r.name)).toEqual(['Kitchen', 'Living']);
    expect(layout.warnings.some((w) => w.includes('measured from an imported plan'))).toBe(true);
  });

  it('groups rooms by level into floors', () => {
    const layout = generateLayout({
      ...BASE,
      stories: 2,
      rooms: [
        { id: 'imp-a', name: 'Living', kind: 'living', level: 1, x: 0, y: 0, w: 20, h: 15 },
        { id: 'imp-b', name: 'Bed 2', kind: 'bedroom', level: 2, x: 0, y: 0, w: 14, h: 12 },
      ],
    });
    expect(layout.floors.map((f) => f.level)).toEqual([1, 2]);
    expect(layout.floors[1]?.rooms[0]?.name).toBe('Bed 2');
  });

  it('still generates rooms from counts when no explicit rooms are present', () => {
    const layout = generateLayout(BASE);
    const names = layout.floors[0]?.rooms.map((r) => r.name) ?? [];
    expect(names).toContain('Primary bedroom');
    expect(names).toContain('Kitchen');
    expect(layout.warnings.some((w) => w.includes('imported plan'))).toBe(false);
  });

  it('an empty rooms array falls back to the generated layout', () => {
    const layout = generateLayout({ ...BASE, rooms: [] });
    expect(layout.floors[0]?.rooms.length).toBeGreaterThan(2);
  });
});
