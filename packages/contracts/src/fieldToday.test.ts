import { describe, expect, it } from 'vitest';
import {
  chicagoDateString,
  classifyFieldTasks,
  groupFieldTasksByJob,
  type FieldTask,
} from './fieldToday';

const task = (overrides: Partial<FieldTask>): FieldTask => ({
  id: '00000000-0000-4000-8000-000000000001',
  jobId: '00000000-0000-4000-8000-0000000000a1',
  jobNumber: 'J-101',
  jobTitle: 'Oak Ridge roof',
  title: 'Rough-in',
  startsOn: '2026-11-30',
  endsOn: '2026-11-30',
  status: 'not_started',
  progressPercent: 0,
  crewId: null,
  crewName: null,
  costCode: null,
  assigneeDisplayName: null,
  notes: null,
  revision: 1,
  updatedAt: '2026-11-30T12:00:00.000Z',
  ...overrides,
});

describe('chicagoDateString', () => {
  it('uses the Chicago calendar date, not UTC', () => {
    // 2026-12-01T02:00Z is still 2026-11-30 in Chicago (UTC-6).
    expect(chicagoDateString(new Date('2026-12-01T02:00:00.000Z'))).toBe('2026-11-30');
    expect(chicagoDateString(new Date('2026-12-01T08:00:00.000Z'))).toBe('2026-12-01');
  });
});

describe('classifyFieldTasks', () => {
  const today = '2026-11-30';

  it('puts a task ending today in today, not late', () => {
    const { today: t, late } = classifyFieldTasks([task({ endsOn: '2026-11-30' })], today);
    expect(t).toHaveLength(1);
    expect(late).toHaveLength(0);
  });

  it('puts a task that ended yesterday in late', () => {
    const { today: t, late } = classifyFieldTasks(
      [task({ startsOn: '2026-11-27', endsOn: '2026-11-29', status: 'in_progress' })],
      today,
    );
    expect(t).toHaveLength(0);
    expect(late).toHaveLength(1);
  });

  it('includes a spanning in-progress task in today', () => {
    const { today: t } = classifyFieldTasks(
      [task({ startsOn: '2026-11-28', endsOn: '2026-12-02', status: 'in_progress' })],
      today,
    );
    expect(t).toHaveLength(1);
  });

  it('excludes complete tasks from both buckets', () => {
    const done = task({ startsOn: '2026-11-20', endsOn: '2026-11-25', status: 'complete' });
    const { today: t, late } = classifyFieldTasks([done], today);
    expect(t).toHaveLength(0);
    expect(late).toHaveLength(0);
  });

  it('excludes future tasks from both buckets', () => {
    const future = task({ startsOn: '2026-12-05', endsOn: '2026-12-06' });
    const { today: t, late } = classifyFieldTasks([future], today);
    expect(t).toHaveLength(0);
    expect(late).toHaveLength(0);
  });

  it('keeps on-hold past-due tasks visible as late', () => {
    const held = task({ startsOn: '2026-11-20', endsOn: '2026-11-25', status: 'on_hold' });
    const { late } = classifyFieldTasks([held], today);
    expect(late).toHaveLength(1);
  });

  it('sorts late tasks oldest-due first', () => {
    const a = task({ id: '00000000-0000-4000-8000-000000000002', endsOn: '2026-11-28', startsOn: '2026-11-28' });
    const b = task({ id: '00000000-0000-4000-8000-000000000003', endsOn: '2026-11-25', startsOn: '2026-11-25' });
    const { late } = classifyFieldTasks([a, b], today);
    expect(late.map((x) => x.endsOn)).toEqual(['2026-11-25', '2026-11-28']);
  });
});

describe('groupFieldTasksByJob', () => {
  it('groups by job and orders jobs by number', () => {
    const a = task({ jobNumber: 'J-102', jobTitle: 'Beta' });
    const b = task({
      id: '00000000-0000-4000-8000-000000000004',
      jobId: '00000000-0000-4000-8000-0000000000a2',
      jobNumber: 'J-101',
      jobTitle: 'Alpha',
    });
    const groups = groupFieldTasksByJob([a, b]);
    expect(groups.map((g) => g.jobNumber)).toEqual(['J-101', 'J-102']);
    expect(groups[0]?.tasks).toHaveLength(1);
  });
});
