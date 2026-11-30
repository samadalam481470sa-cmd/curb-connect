import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { chooseDevIdentity } from './dev-identity';

const leads = '/enterprise/sales/leads';
const pipeline = '/enterprise/sales/pipeline';

test('exports the selected Sales pipeline and downloads only the consented contacts', async ({
  page,
  baseURL,
}) => {
  test.skip(
    process.env.E2E_ENTERPRISE_DEV !== '1' ||
      process.env.E2E_ENTERPRISE_SALES_REPORT_WORKER !== '1',
    'Requires seeded development data and the Sales report worker.',
  );
  test.setTimeout(90_000);
  const origin = new URL(baseURL ?? 'http://localhost:3000').origin;
  async function api(
    method: string,
    route: string,
    status: number,
    data?: object,
    revision?: number,
  ) {
    const response = await page.request.fetch('/v1' + route, {
      method,
      data,
      headers: { origin, ...(revision === undefined ? {} : { 'if-match': String(revision) }) },
    });
    expect(response.status(), await response.text()).toBe(status);
    return response.json();
  }

  await page.goto('/v1/auth/login/dev?returnTo=%2Fenterprise');
  if (process.env.FIELDPRO_E2E_EVIDENCE_ACTORS === '1')
    await chooseDevIdentity(page, 'demo-roof-owner');
  await page.waitForURL('**/enterprise');
  await expect(page.getByRole('heading', { name: 'Commercial Construction Suite' })).toBeVisible();
  const suite = await api('GET', '/enterprise/status', 200);
  if (!suite.enabled) await api('PUT', '/enterprise/status', 200, { enabled: true });

  const label = 'Report evidence ' + randomUUID().slice(0, 8);
  const source = await api('POST', leads + '/sources', 201, { name: label });
  const good = randomUUID() + '@consent.example';
  const excluded = randomUUID() + '@declined.example';
  for (const [suffix, email, consent] of [
    ['consented', good, 'granted'],
    ['declined', excluded, 'declined'],
  ]) {
    const input = {
      name: label + ' ' + suffix,
      email,
      sourceId: source.id,
      contactMethod: 'email',
      consent: { inquiry: { email: 'granted' }, marketing: { email: consent } },
    };
    const preview = await api('POST', leads + '/preview', 200, input);
    await api(
      'POST',
      leads,
      201,
      { ...input, clientRequestId: randomUUID(), previewFingerprint: preview.previewFingerprint },
      0,
    );
  }
  await page.goto(pipeline + '?stage=new');
  await expect(page.getByRole('heading', { name: 'Sales pipeline', exact: true })).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search lead names' }).fill(label);
  await expect(page).toHaveURL(/search=Report/);
  await expect(page.getByRole('link', { name: 'New (2)', exact: true })).toBeVisible();
  const sort = page.getByRole('navigation', { name: 'Sort opportunities' });
  await sort.getByRole('link', { name: 'Lead name', exact: true }).click();
  await expect(page).toHaveURL(/sort=name_asc/);
  await expect(sort.getByRole('link', { name: 'Lead name · ascending' })).toBeVisible({
    timeout: 15_000,
  });
  await page.getByRole('link', { name: 'Export sales report' }).click();

  const form = page.getByRole('region', { name: 'Review sales export' });
  await form.getByRole('checkbox', { name: 'Email', exact: true }).check();
  await form.getByRole('combobox', { name: 'Contact consent to use' }).selectOption('marketing');
  await form.getByRole('button', { name: 'Review export' }).click();
  await expect(
    form.getByText('2 rows match the selected pipeline.', { exact: true }),
  ).toBeVisible();
  const queued = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/v1/enterprise/sales/reports',
  );
  await form.getByRole('button', { name: 'Queue export' }).click();
  const receipt = await queued;
  expect(receipt.status()).toBe(201);
  const { id } = await receipt.json();
  await expect(
    form.getByText('Export queued. Check export history for the download.'),
  ).toBeVisible();

  const history = page.getByRole('region', { name: 'Prior sales exports' });
  const fileLink = 'a[href="/v1/enterprise/sales/reports/' + id + '/file"]';
  const link = history.locator(fileLink);
  await expect(link).toBeVisible({ timeout: 30_000 });
  await expect(
    history
      .getByRole('listitem')
      .filter({ has: page.locator(fileLink) })
      .getByText(/Available through/),
  ).toBeVisible();
  const download = page.waitForEvent('download');
  await link.click();
  const saved = await download;
  const file = await saved.path();
  expect(file).toBeTruthy();
  const text = await readFile(file!, 'utf8');
  const rows = text.trimEnd().split('\r\n');
  expect(rows).toHaveLength(3);
  expect(rows[1]).toContain(label + ' consented');
  expect(rows[2]).toContain(label + ' declined');
  expect(text).toContain(label + ' consented');
  expect(text).toContain(label + ' declined');
  expect(text).toContain(good);
  expect(text).not.toContain(excluded);
  await page.reload();
  await expect(link).toBeVisible();
});
