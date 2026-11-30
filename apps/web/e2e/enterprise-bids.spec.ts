import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { chooseDevIdentity } from './dev-identity';

test.use({ actionTimeout: 15_000 });

test('compares normalized bid quantities and keeps missing vendor terms unavailable', async ({
  page,
  baseURL,
}) => {
  test.skip(process.env.E2E_ENTERPRISE_DEV !== '1', 'Requires the seeded development company.');
  test.setTimeout(100_000);
  const origin = new URL(baseURL ?? 'http://localhost:3000').origin;
  async function api(
    method: string,
    path: string,
    expected: number,
    data?: object,
    revision?: number,
  ) {
    const response = await page.request.fetch('/v1' + path, {
      method,
      data,
      headers: { origin, ...(revision === undefined ? {} : { 'if-match': String(revision) }) },
    });
    expect(response.status(), await response.text()).toBe(expected);
    return response.json();
  }

  await page.goto('/v1/auth/login/dev?returnTo=%2Fenterprise');
  if (process.env.FIELDPRO_E2E_EVIDENCE_ACTORS === '1')
    await chooseDevIdentity(page, 'demo-roof-owner');
  await page.waitForURL('**/enterprise');
  await expect(page.getByRole('heading', { name: 'Commercial Construction Suite' })).toBeVisible();
  const suite = await api('GET', '/enterprise/status', 200);
  if (!suite.enabled) await api('PUT', '/enterprise/status', 200, { enabled: true });

  const token = randomUUID().slice(0, 8);
  const project = await api('POST', '/enterprise/projects', 201, {
    name: 'Bid evidence ' + token,
    originalContractMinor: 20_000_000,
  });
  const packages = '/enterprise/projects/' + project.id + '/bid-packages';
  const bid = await api('POST', packages, 201, {
    title: 'Flooring bids ' + token,
    scope: 'Install finish flooring and quote alternates.',
    dueOn: '2099-01-10',
    clientRequestId: randomUUID(),
  });
  const path = packages + '/' + bid.id;
  await page.goto('/enterprise/bids');
  await page
    .getByRole('combobox', { name: 'Commercial project', exact: true })
    .selectOption(project.id);
  await page.getByRole('button', { name: new RegExp(bid.title) }).click();
  await page.locator('summary').filter({ hasText: 'Record a vendor quote' }).click();
  await page.getByLabel('Vendor name').fill('Yards vendor ' + token);
  await page.getByLabel('Bid amount (USD)').fill('200');
  await page.getByLabel('Lead time in days').fill('8');
  await page.getByLabel('Valid through').fill('2099-02-01');
  await page.getByRole('checkbox', { name: 'Record comparison terms' }).check();
  await page.getByLabel('Tax amount').fill('12');
  const base = page.getByRole('group', { name: 'Base scope line 1' });
  await base.getByLabel('Scope code').fill('FLOOR');
  await base.getByLabel('Scope description').fill('Install finish flooring');
  await base.getByLabel('Quantity', { exact: true }).fill('2');
  await base.getByRole('combobox', { name: 'Unit', exact: true }).selectOption('sq_yd');
  await base.getByLabel('Unit price').fill('100');
  await page.getByRole('button', { name: 'Add alternate' }).click();
  const alternate = page.getByRole('group', { name: 'Alternate 1' });
  await alternate.getByLabel('Alternate code').fill('ALT');
  await alternate.getByLabel('Alternate description').fill('Alternate finish');
  await alternate.getByLabel('Alternate price').fill('15');
  await page.getByLabel('Exclusions, one per line').fill('Subfloor repairs');
  await page.getByRole('button', { name: 'Save vendor quote' }).click();
  await expect(
    page.getByText('Yards vendor ' + token + ' · $200.00', { exact: true }),
  ).toBeVisible();

  await api(
    'POST',
    path + '/quotes',
    201,
    {
      vendorName: 'Unpriced quantity ' + token,
      amountMinor: 19_000,
      leadDays: 6,
      validThrough: '2099-02-01',
      qualifications: '',
      comparisonDetails: {
        sourceCurrency: 'USD',
        sourceBaseMinor: 19_000,
        taxMinor: null,
        alternates: [],
        exclusions: [],
        baseLines: [
          {
            scopeCode: 'FLOOR',
            label: 'Install finish flooring',
            quantity: null,
            unit: 'sq_ft',
            unitPriceMinor: 1000,
          },
        ],
      },
      clientRequestId: randomUUID(),
    },
    2,
  );
  await page.reload();
  await page
    .getByRole('combobox', { name: 'Commercial project', exact: true })
    .selectOption(project.id);
  await page.getByRole('button', { name: new RegExp(bid.title) }).click();
  const trigger = page.getByRole('button', { name: 'Compare submitted bids' });
  await trigger.click();
  const compare = page.getByRole('region', { name: 'Normalized bid comparison' });
  await compare.getByRole('checkbox', { name: new RegExp('Yards vendor ' + token) }).check();
  await compare.getByRole('checkbox', { name: new RegExp('Unpriced quantity ' + token) }).check();
  await compare.getByRole('button', { name: 'Build comparison' }).click();
  const output = compare.getByRole('table');
  await expect(output.getByText('18 sq_ft', { exact: false })).toBeVisible();
  await expect(output.getByText('FLOOR · Quantity unquoted')).toBeVisible();
  await expect(output.getByText('$212.00', { exact: true })).toBeVisible();
  await expect(output.getByText('Alternate finish · $15.00')).toBeVisible();
  await expect(output.getByText('Subfloor repairs')).toBeVisible();
  await compare.getByRole('button', { name: 'Close comparison' }).click();
  await expect(trigger).toBeFocused();
  const current = await api('GET', path, 200);
  expect(current.package.revision).toBe(3);
  expect(current.quotes.map(({ amountMinor }: { amountMinor: number }) => amountMinor)).toEqual([
    19_000, 20_000,
  ]);
});
