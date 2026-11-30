import { describe, expect, it } from 'vitest';
import { connectorStateLabel, createAccountReady, parseBudgetMinor, parseZips } from './ads';

describe('parseBudgetMinor', () => {
  it('parses whole and decimal dollars into minor units', () => {
    expect(parseBudgetMinor('25')).toBe(2500);
    expect(parseBudgetMinor('25.5')).toBe(2550);
    expect(parseBudgetMinor('25.50')).toBe(2550);
    expect(parseBudgetMinor(' 10.99 ')).toBe(1099);
  });

  it('keeps blank and invalid entries unset (never a guessed budget)', () => {
    expect(parseBudgetMinor('')).toBeNull();
    expect(parseBudgetMinor('   ')).toBeNull();
    expect(parseBudgetMinor('abc')).toBeNull();
    expect(parseBudgetMinor('-5')).toBeNull();
    expect(parseBudgetMinor('0')).toBeNull();
    expect(parseBudgetMinor('1.234')).toBeNull();
  });
});

describe('parseZips', () => {
  it('splits comma and space separated ZIPs', () => {
    expect(parseZips('75001, 75002')).toEqual(['75001', '75002']);
    expect(parseZips('75001 75002 75003')).toEqual(['75001', '75002', '75003']);
  });

  it('drops entries that are not 5-digit ZIPs', () => {
    expect(parseZips('75001, abc, 1234, 75002')).toEqual(['75001', '75002']);
    expect(parseZips('')).toEqual([]);
  });
});

describe('connectorStateLabel', () => {
  it('labels every connector state in plain words', () => {
    expect(connectorStateLabel('not_configured')).toContain('not configured');
    expect(connectorStateLabel('not_connected')).toBe('Not connected');
    expect(connectorStateLabel('connected')).toBe('Connected');
    expect(connectorStateLabel('token_expired')).toContain('expired');
    expect(connectorStateLabel('revoked')).toBe('Disconnected');
    expect(connectorStateLabel('no_ad_account')).toContain('pick an ad account');
  });
});

describe('createAccountReady', () => {
  it('requires a business name, 3-letter currency and a timezone', () => {
    expect(createAccountReady('Sam and Tim Construction', 'USD', 'America/Chicago')).toBe(true);
    expect(createAccountReady('', 'USD', 'America/Chicago')).toBe(false);
    expect(createAccountReady('Sam and Tim', 'US', 'America/Chicago')).toBe(false);
    expect(createAccountReady('Sam and Tim', 'usd', 'America/Chicago')).toBe(false);
    expect(createAccountReady('Sam and Tim', 'USD', '')).toBe(false);
  });
});
