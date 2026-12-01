import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { chooseDevIdentity } from './dev-identity';

test.use({ actionTimeout: 15_000, serviceWorkers: 'block' });

test('sends a vendor onboarding invitation without granting a project membership', async ({
  page,
  browser,
  baseURL,
}) => {
  const inbox = process.env.E2E_VENDOR_ONBOARDING_INBOX;
  test.skip(
    !inbox || process.env.E2E_ENTERPRISE_DEV !== '1',
    'Requires an isolated synthetic SMTP adapter.',
  );
  test.setTimeout(100_000);
  const origin = new URL(baseURL ?? 'http://localhost:3000').origin;
  const nonce = randomUUID().slice(0, 8);
  const legalName = 'Synthetic vendor ' + nonce;
  const email = 'onboarding-' + nonce + '@example.test';
  const trade = 'Trade ' + nonce;
  await page.goto('/v1/auth/login/dev?returnTo=%2Fenterprise%2Fbids');
  if (process.env.FIELDPRO_E2E_EVIDENCE_ACTORS === '1')
    await chooseDevIdentity(page, 'demo-roof-owner');
  await page.waitForURL('**/enterprise/bids');
  const status = await page.request.get('/v1/enterprise/status');
  expect(status.ok()).toBe(true);
  if (!(await status.json()).enabled) {
    const activation = await page.request.put('/v1/enterprise/status', {
      headers: { origin },
      data: { enabled: true },
    });
    expect(activation.ok(), await activation.text()).toBe(true);
    await page.reload();
  }
  const template = await page.request.post('/v1/enterprise/bidding/scope-templates', {
    headers: { origin, 'if-match': '0' },
    data: {
      tradeId: null,
      trade,
      name: 'Approved trade ' + nonce,
      scope: 'Install the qualified materials in the reviewed scope.',
      reason: 'Published for a synthetic onboarding workflow.',
      clientRequestId: randomUUID(),
    },
  });
  expect(template.status(), await template.text()).toBe(201);

  await page.locator('summary').filter({ hasText: 'Vendor onboarding' }).click();
  await page.getByRole('button', { name: 'Invite vendor', exact: true }).click();
  await page.getByLabel('Legal business name').fill('Cancelled vendor');
  await page.getByRole('button', { name: 'Cancel invitation' }).click();
  await expect(page.getByText('Cancelled vendor')).toHaveCount(0);
  await page.getByRole('button', { name: 'Invite vendor', exact: true }).click();
  await page.getByLabel('Legal business name').fill(legalName);
  await page.getByLabel('Verified business email').fill(email);
  await page
    .getByLabel('Contact verification reference')
    .fill('Confirmed business directory listing ' + nonce);
  await page.getByRole('checkbox', { name: trade, exact: true }).check();
  await page.getByRole('button', { name: 'Send onboarding invitation' }).click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Invitation recorded for ' + legalName }),
  ).toBeVisible();
  const receipt = page
    .getByRole('list', { name: 'Vendor onboarding invitations' })
    .getByRole('listitem')
    .filter({ hasText: legalName });
  await expect(receipt).toContainText('Pending profile');
  await expect(receipt).toContainText('Delivery confirmed', { timeout: 30_000 });

  const message = JSON.parse(await readFile(join(inbox!, email + '.json'), 'utf8')) as {
    text: string;
  };
  const guestUrl = message.text.match(/http[^\s]+\/portal\/vendor\/onboarding\/[^\s]+/)?.[0];
  expect(guestUrl).toBeTruthy();
  const guest = await browser.newContext();
  try {
    const window = await guest.newPage();
    await window.goto(guestUrl!);
    await expect(window.getByRole('heading', { name: legalName })).toBeVisible();
    await expect(window.getByRole('list', { name: 'Invited trades' })).toContainText(trade);
    expect((await guest.request.get(origin + '/v1/enterprise/projects')).status()).toBe(401);
    await window.goto(guestUrl!.split('#')[0]! + '#invite=' + 'z'.repeat(43));
    await expect(window.getByRole('main').getByRole('alert')).toContainText('unavailable or expired');
  } finally {
    await guest.close();
  }
});
