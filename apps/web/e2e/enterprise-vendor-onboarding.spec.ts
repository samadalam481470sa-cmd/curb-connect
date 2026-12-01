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
    await expect(window.getByRole('main').getByRole('alert')).toContainText(
      'unavailable or expired',
    );
  } finally {
    await guest.close();
  }
});

test('submits the verified vendor profile through an authenticated return from the private invite', async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  const inbox = process.env.E2E_VENDOR_PROFILE_INBOX;
  test.skip(
    !inbox || process.env.E2E_ENTERPRISE_DEV !== '1',
    'Requires paired seeded accounts in the isolated fixture.',
  );
  test.setTimeout(120_000);
  const origin = new URL(baseURL ?? 'http://localhost:3000').origin;
  const mobile = testInfo.project.name.includes('mobile');
  const buyer = mobile ? 'demo-curb-owner' : 'demo-roof-owner';
  const vendor = mobile ? 'demo-roof-owner' : 'demo-curb-owner';
  const address = vendor + '@example.test';
  const nonce = randomUUID().slice(0, 8);
  const trade = 'Survey trade ' + nonce;
  await page.goto('/v1/auth/login/dev?returnTo=%2Fenterprise%2Fbids');
  await chooseDevIdentity(page, buyer);
  await page.waitForURL('**/enterprise/bids');
  const status = await page.request.get('/v1/enterprise/status');
  expect(status.ok()).toBe(true);
  if (!(await status.json()).enabled) {
    const activated = await page.request.put('/v1/enterprise/status', {
      headers: { origin },
      data: { enabled: true },
    });
    expect(activated.ok(), await activated.text()).toBe(true);
  }
  const prior = await page.request.get('/v1/enterprise/vendors/onboarding/invitations');
  expect(prior.ok(), await prior.text()).toBe(true);
  const existing = (await prior.json()).items.find(
    (row: {
      contactEmail: string;
      legalName: string;
      verificationReference: string;
      status: string;
    }) =>
      row.contactEmail === address &&
      row.legalName.startsWith('Profile workflow vendor ') &&
      row.verificationReference.startsWith('Verified synthetic business owner ') &&
      row.status === 'invited',
  );
  const legalName = existing?.legalName ?? 'Profile workflow vendor ' + nonce;
  const previousRevision = existing?.profileRevision ?? 0;
  if (!existing) {
    const template = await page.request.post('/v1/enterprise/bidding/scope-templates', {
      headers: { origin, 'if-match': '0' },
      data: {
        tradeId: null,
        trade,
        name: 'Verified trade ' + nonce,
        scope: 'Perform the site survey for this scope.',
        reason: 'Reviewed in the isolated verification tenant.',
        clientRequestId: randomUUID(),
      },
    });
    expect(template.status(), await template.text()).toBe(201);
    const added = await page.request.post('/v1/enterprise/vendors/onboarding/invitations', {
      headers: { origin },
      data: {
        legalName,
        contactEmail: address,
        tradeIds: [(await template.json()).tradeId],
        verificationReference: 'Verified synthetic business owner ' + nonce,
        clientRequestId: randomUUID(),
      },
    });
    expect(added.status(), await added.text()).toBe(201);
  }
  await page.reload();
  await page.locator('summary').filter({ hasText: 'Vendor onboarding' }).click();
  const receipt = page
    .getByRole('list', { name: 'Vendor onboarding invitations' })
    .getByRole('listitem')
    .filter({ hasText: legalName });
  await expect(receipt).toContainText('Delivery confirmed', { timeout: 30_000 });
  const mail = JSON.parse(await readFile(join(inbox!, address + '.json'), 'utf8')) as {
    text: string;
  };
  const href = mail.text.match(/http[^\s]+\/portal\/vendor\/onboarding\/[^\s]+/)?.[0];
  expect(href).toBeTruthy();
  const supplier = await browser.newContext();
  try {
    const portal = await supplier.newPage();
    await portal.goto(href!);
    await portal.getByRole('button', { name: 'Sign in to complete profile' }).click();
    await portal.waitForURL('**/interaction/**', { timeout: 30_000 });
    await chooseDevIdentity(portal, vendor);
    await expect(portal.getByRole('heading', { name: legalName })).toBeVisible();
    await portal
      .getByRole('button', {
        name: previousRevision ? 'Update submitted profile' : 'Complete profile',
        exact: true,
      })
      .click();
    await portal.getByLabel('Doing business as').fill('Survey team ' + nonce);
    await portal
      .getByRole('group', { name: 'Primary business contact' })
      .getByLabel('Contact name')
      .fill('Verified applicant');
    await expect(portal.getByLabel('Verified contact email')).toHaveValue(address);
    const regions = portal.getByRole('list', { name: 'Selected service regions' });
    if (!(await regions.textContent())?.includes('Texas')) {
      await portal
        .getByRole('combobox', { name: /^Service region/ })
        .selectOption({ label: 'Texas (US-TX)' });
      await portal.getByRole('button', { name: 'Add service region' }).click();
    }
    await expect(regions).toContainText('Texas');
    await portal.getByRole('button', { name: 'Submit profile for review' }).click();
    await expect(
      portal
        .getByRole('status')
        .filter({
          hasText: 'Profile revision ' + (previousRevision + 1) + ' submitted for review.',
        }),
    ).toBeVisible({ timeout: 20_000 });
    await expect(receipt).toContainText('Profile submitted · Revision ' + (previousRevision + 1), {
      timeout: 20_000,
    });
  } finally {
    await supplier.close();
  }
});
