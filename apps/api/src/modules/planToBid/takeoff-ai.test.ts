// AI proposal reply validation tests (plan takeoff build). The model only
// suggests positions in normalized 0-1 sheet coordinates; everything else is
// validated and computed here. Invalid replies yield no proposals — never
// invented ones.
import { describe, expect, it } from 'vitest';
import { proposalsFromReply, roomProposalsFromReply } from './takeoff-ai';

const SHEET = { widthPoints: 612, heightPoints: 792 };

describe('proposalsFromReply', () => {
  it('converts normalized coordinates to sheet points', () => {
    const out = proposalsFromReply(
      {
        proposals: [
          {
            kind: 'area',
            label: 'Kitchen floor',
            trade: 'interior_finishes',
            points: [
              { x: 0, y: 0 },
              { x: 0.5, y: 0 },
              { x: 0.5, y: 0.5 },
              { x: 0, y: 0.5 },
            ],
          },
          {
            kind: 'count',
            label: 'Doors',
            trade: null,
            points: [{ x: 0.25, y: 0.75 }],
          },
        ],
      },
      SHEET,
    );
    expect(out).toHaveLength(2);
    expect(out[0]?.points[1]).toEqual({ x: 306, y: 0 });
    expect(out[0]?.points[2]).toEqual({ x: 306, y: 396 });
    expect(out[0]?.trade).toBe('interior_finishes');
    expect(out[1]?.points[0]).toEqual({ x: 153, y: 594 });
    expect(out[1]?.trade).toBeNull();
  });

  it('returns nothing for a malformed reply', () => {
    expect(proposalsFromReply(null, SHEET)).toEqual([]);
    expect(proposalsFromReply('proposals', SHEET)).toEqual([]);
    expect(proposalsFromReply({}, SHEET)).toEqual([]);
    expect(proposalsFromReply({ proposals: 'none' }, SHEET)).toEqual([]);
  });

  it('rejects the whole reply when a coordinate is out of range', () => {
    const out = proposalsFromReply(
      {
        proposals: [
          { kind: 'count', label: 'Doors', trade: null, points: [{ x: 1.5, y: 0.5 }] },
        ],
      },
      SHEET,
    );
    expect(out).toEqual([]);
  });

  it('drops proposals with too few points for their kind', () => {
    const out = proposalsFromReply(
      {
        proposals: [
          {
            kind: 'area',
            label: 'Room',
            trade: null,
            points: [
              { x: 0.1, y: 0.1 },
              { x: 0.2, y: 0.2 },
            ],
          },
          {
            kind: 'length',
            label: 'Wall',
            trade: 'framing',
            points: [
              { x: 0.1, y: 0.1 },
              { x: 0.2, y: 0.1 },
            ],
          },
        ],
      },
      SHEET,
    );
    expect(out.map((p) => p.label)).toEqual(['Wall']);
  });

  it('rejects an unknown trade value', () => {
    const out = proposalsFromReply(
      {
        proposals: [
          { kind: 'count', label: 'Things', trade: 'landscaping', points: [{ x: 0.1, y: 0.1 }] },
        ],
      },
      SHEET,
    );
    expect(out).toEqual([]);
  });

  it('caps the number of proposals', () => {
    const many = Array.from({ length: 31 }, (_, i) => ({
      kind: 'count',
      label: `Item ${i}`,
      trade: null,
      points: [{ x: 0.1, y: 0.1 }],
    }));
    expect(proposalsFromReply({ proposals: many }, SHEET)).toEqual([]);
  });
});

describe('roomProposalsFromReply (plan import)', () => {
  it('converts normalized room rectangles to four-corner area drafts', () => {
    const out = roomProposalsFromReply(
      { rooms: [{ name: 'Kitchen', rect: { x: 0.1, y: 0.2, w: 0.3, h: 0.25 } }] },
      SHEET,
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ kind: 'area', label: 'Kitchen', trade: null });
    const pts = out[0]?.points ?? [];
    expect(pts).toHaveLength(4);
    expect(pts[0]?.x).toBeCloseTo(61.2, 6);
    expect(pts[0]?.y).toBeCloseTo(158.4, 6);
    expect(pts[1]?.x).toBeCloseTo(244.8, 6);
    expect(pts[2]?.y).toBeCloseTo(356.4, 6);
  });

  it('drops degenerate rectangles and clamps into the sheet', () => {
    const out = roomProposalsFromReply(
      {
        rooms: [
          { name: 'Sliver', rect: { x: 0.5, y: 0.5, w: 0.001, h: 0.2 } },
          { name: 'Edge', rect: { x: 0.9, y: 0.9, w: 0.3, h: 0.3 } },
        ],
      },
      SHEET,
    );
    expect(out.map((p) => p.label)).toEqual(['Edge']);
    expect(out[0]?.points[2]).toEqual({ x: 612, y: 792 });
  });

  it('returns nothing for malformed replies — never invented rooms', () => {
    expect(roomProposalsFromReply({ rooms: [{ name: 'X' }] }, SHEET)).toEqual([]);
    expect(roomProposalsFromReply(null, SHEET)).toEqual([]);
    expect(roomProposalsFromReply({ rooms: 'Kitchen' }, SHEET)).toEqual([]);
  });
});
