import { describe, expect, it } from 'vitest';
import {
  elapsedShare,
  paceOf,
  keyResultProgress,
  objectiveProgress,
  ratioString,
  worstConfidence,
} from './goals.progress.js';

describe('keyResultProgress', () => {
  it('is the share of the way from start to target', () => {
    expect(keyResultProgress(0, 100, 25)).toBe(0.25);
    expect(keyResultProgress(10, 20, 15)).toBe(0.5);
  });
  it('works for targets that go down', () => {
    expect(keyResultProgress(100, 50, 75)).toBe(0.5);
  });
  it('clamps below start and above target', () => {
    expect(keyResultProgress(0, 10, -5)).toBe(0);
    expect(keyResultProgress(0, 10, 99)).toBe(1);
  });
  it('treats a zero-length range as no progress instead of dividing by zero', () => {
    expect(keyResultProgress(5, 5, 5)).toBe(0);
  });
});

describe('objectiveProgress', () => {
  it('averages the key results and is null without any', () => {
    expect(objectiveProgress([])).toBeNull();
    expect(objectiveProgress([0, 1])).toBe(0.5);
  });
});

describe('worstConfidence', () => {
  it('picks the most severe value', () => {
    expect(worstConfidence([])).toBeNull();
    expect(worstConfidence(['on_track', 'at_risk'])).toBe('at_risk');
    expect(worstConfidence(['at_risk', 'off_track', 'on_track'])).toBe('off_track');
  });
});

describe('ratioString', () => {
  it('formats four decimals', () => {
    expect(ratioString(0.5)).toBe('0.5000');
    expect(ratioString(null)).toBeNull();
  });
});

describe('pace of a goal', () => {
  it('compares progress with the share of the period that has passed', () => {
    expect(elapsedShare('2027-01-01', '2027-01-10', '2027-01-06')).toBe(0.5);
    expect(elapsedShare('2027-01-01', '2027-01-10', '2026-12-01')).toBe(0);
    expect(paceOf(0.4, '2027-01-01', '2027-01-10', '2027-01-06')).toBe('on_track');
    expect(paceOf(0.3, '2027-01-01', '2027-01-10', '2027-01-06')).toBe('behind');
    expect(paceOf(null, '2027-01-01', '2027-01-10', '2027-01-06')).toBe('behind');
    expect(paceOf(0.9, '2027-01-01', '2027-01-10', '2027-01-11')).toBe('late');
    expect(paceOf(1, '2027-01-01', '2027-01-10', '2027-01-11')).toBe('done');
  });
});
