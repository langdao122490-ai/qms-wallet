import { describe, expect, it } from 'vitest';
import { defaultSettings } from '../../src/background/store';

describe('default settings', () => {
  it('defaults a fresh profile to English', () => {
    expect(defaultSettings().locale).toBe('en-US');
  });
});
