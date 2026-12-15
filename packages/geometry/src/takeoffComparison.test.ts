import { describe, expect, it } from 'vitest';
import { markPlanPixelDifferences, takeoffComparisonLayout } from './takeoffComparison';

const px = (r: number, g: number, b: number, a: number) => [r, g, b, a];

describe('markPlanPixelDifferences', () => {
  it('counts added and removed ink', () => {
    const earlier = new Uint8ClampedArray([...px(0, 0, 0, 255), ...px(255, 255, 255, 255)]);
    const current = new Uint8ClampedArray([...px(255, 255, 255, 255), ...px(0, 0, 0, 255)]);
    const r = markPlanPixelDifferences(earlier, current);
    expect(r.removedPixels).toBe(1);
    expect(r.addedPixels).toBe(1);
  });

  it('transparent pixels are not ink, whatever their RGB says', () => {
    // A transparent-black pixel becoming opaque white is not removed ink.
    const earlier = new Uint8ClampedArray([...px(0, 0, 0, 0)]);
    const current = new Uint8ClampedArray([...px(255, 255, 255, 255)]);
    const r = markPlanPixelDifferences(earlier, current);
    expect(r.removedPixels).toBe(0);
    expect(r.addedPixels).toBe(0);
    // Opaque ink appearing over transparency is added ink.
    const r2 = markPlanPixelDifferences(current, new Uint8ClampedArray([...px(0, 0, 0, 255)]));
    expect(r2.addedPixels).toBe(1);
  });
});

describe('takeoffComparisonLayout', () => {
  const sheet = { widthPoints: 612, heightPoints: 792, rotation: 0 };
  const alignment = { offsetX: 0, offsetY: 0, scale: 1, rotation: 0 };

  it('lays out identical sheets at the capped resolution', () => {
    const layout = takeoffComparisonLayout(sheet, sheet, alignment);
    expect(layout.width).toBeLessThanOrEqual(1200);
    expect(layout.height).toBeLessThanOrEqual(1200);
    expect(layout.earlier.x).toBe(0);
    expect(layout.current.x).toBe(0);
  });

  it('rejects a non-positive alignment scale or sheet size', () => {
    expect(() => takeoffComparisonLayout(sheet, sheet, { ...alignment, scale: 0 })).toThrow(
      /positive scale/,
    );
    expect(() => takeoffComparisonLayout(sheet, sheet, { ...alignment, scale: -1 })).toThrow(
      /positive scale/,
    );
    expect(() =>
      takeoffComparisonLayout({ ...sheet, widthPoints: Number.NaN }, sheet, alignment),
    ).toThrow(/positive sheet size/);
  });
});
