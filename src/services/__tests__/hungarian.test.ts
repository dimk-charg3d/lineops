import { describe, it, expect } from 'vitest';
import { hungarianMinCost } from '../hungarian';

describe('hungarianMinCost', () => {
  it('returns empty assignment for empty matrix', () => {
    expect(hungarianMinCost([])).toEqual({ assignment: [], totalCost: 0 });
    expect(hungarianMinCost([[]])).toEqual({ assignment: [], totalCost: 0 });
  });

  it('solves simple 1x1 matrix', () => {
    expect(hungarianMinCost([[5]])).toEqual({ assignment: [0], totalCost: 5 });
  });

  it('solves simple 2x2 matrix', () => {
    const cost = [
      [4, 1],
      [1, 3],
    ];
    // Row 0 -> col 1 (cost 1), Row 1 -> col 0 (cost 1) => total 2
    expect(hungarianMinCost(cost)).toEqual({ assignment: [1, 0], totalCost: 2 });
  });

  it('solves rectangular matrix where rows < cols', () => {
    const cost = [
      [10, 2, 5],
      [3, 8, 1],
    ];
    // Optimal: row 0 -> col 1 (2), row 1 -> col 2 (1) => cost 3
    expect(hungarianMinCost(cost)).toEqual({ assignment: [1, 2], totalCost: 3 });
  });

  it('handles negative costs safely', () => {
    const cost = [
      [-10, -5],
      [-2, -8],
    ];
    // Row 0 -> col 0 (-10), Row 1 -> col 1 (-8) => -18
    expect(hungarianMinCost(cost)).toEqual({ assignment: [0, 1], totalCost: -18 });
  });

  it('handles Infinity / disconnected edges without crashing or throwing', () => {
    const cost = [
      [Infinity, 5],
      [Infinity, Infinity],
    ];
    const res = hungarianMinCost(cost);
    expect(res.assignment).toHaveLength(2);
    expect(res.assignment[0]).toBe(1);
    expect(res.assignment[1]).toBe(-1); // disconnected row assigned -1
    expect(res.totalCost).toBe(5);
  });

  it('handles NaN gracefully', () => {
    const cost = [
      [NaN, 1],
      [2, 3],
    ];
    const res = hungarianMinCost(cost);
    expect(res.assignment).toEqual([1, 0]);
    expect(res.totalCost).toBe(3);
  });
});
