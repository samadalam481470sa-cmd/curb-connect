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
      portal.getByRole('status').filter({
        hasText: 'Profile revision ' + (previousRevision + 1) + ' submitted for review.',
      }),
    ).toBeVisible({ timeout: 20_000 });
    await expect(receipt).toContainText('Profile submitted · Revision ' + (previousRevision + 1), {
      timeout: 20_000,
    });
    const fixturePdf = process.env.E2E_VENDOR_COMPLIANCE_PDF;
    if (fixturePdf)
      await test.step('scans a private W-9 and opens the exact file as an authorized reviewer', async () => {
        await portal.locator('summary').filter({ hasText: 'Compliance documents' }).click();
        await portal.getByRole('button', { name: 'Upload compliance document' }).click();
        await portal.getByLabel('Credential type').selectOption('w9');
        const bytes = await readFile(fixturePdf);
        await portal.getByLabel('Private credential file').setInputFiles({
          name: 'Synthetic W-9-' + nonce + '.pdf',
          mimeType: 'application/pdf',
          buffer: bytes,
        });
        await portal.getByRole('button', { name: 'Submit credential for review' }).click();
        await expect(portal.getByRole('list', { name: 'Credential history' })).toContainText(
          'Synthetic_W-9-' + nonce + '.pdf',
          { timeout: 20_000 },
        );
        await receipt.locator('summary').filter({ hasText: 'Review compliance documents' }).click();
        const reviewed = receipt.getByRole('list', { name: 'Credential review tasks' });
        await expect(reviewed).toContainText('Synthetic_W-9-' + nonce + '.pdf', {
          timeout: 20_000,
        });
        const href = await reviewed
          .getByRole('link', { name: 'Download Synthetic_W-9-' + nonce + '.pdf' })
          .getAttribute('href');
        expect(href).toBeTruthy();
        const download = await page.request.get(href!);
        expect(download.status()).toBe(200);
        expect(download.headers()['cache-control']).toBe('private, no-store');
        expect((await download.body()).equals(bytes)).toBe(true);
      });

    if (fixturePdf && process.env.E2E_VENDOR_QUALIFICATION === '1') {
      await test.step('reviews current insurance and license revisions and approves the vendor', async () => {
        const bytes = await readFile(fixturePdf);
        for (const [value, label] of [
          ['insurance', 'Insurance certificate'],
          ['license', 'License'],
        ] as const) {
          await portal.getByRole('button', { name: 'Upload compliance document' }).click();
          await portal.getByLabel('Credential type').selectOption(value);
          await portal.getByLabel('Credential expiration').fill('2099-01-01');
          await portal.getByLabel('Private credential file').setInputFiles({
            name: 'Synthetic-' + value + '-' + nonce + '.pdf',
            mimeType: 'application/pdf',
            buffer: bytes,
          });
          await portal.getByRole('button', { name: 'Submit credential for review' }).click();
          await expect(
            portal.getByRole('status').filter({ hasText: label + ' was submitted for review.' }),
          ).toBeVisible({ timeout: 20_000 });
        }
        await page.locator('summary').filter({ hasText: 'Vendor qualification review' }).click();
        await page
          .getByRole('combobox', { name: /^Vendor to review/ })
          .selectOption({ label: legalName });
        const qualification = page.getByRole('region', { name: legalName + ' qualification' });
        await qualification.getByRole('button', { name: 'Record qualification decision' }).click();
        await qualification.getByLabel('Risk review outcome').selectOption('acceptable');
        await qualification
          .getByLabel('Risk review reference')
          .fill('Verified synthetic risk register ' + nonce);
        await qualification
          .getByRole('checkbox', { name: /^Insurance certificate · Revision/ })
          .check();
        await qualification.getByRole('checkbox', { name: /^License · Revision/ }).check();
        await qualification
          .getByLabel('Decision note')
          .fill('Reviewed the current insurance and license evidence.');
        await qualification.getByRole('button', { name: 'Save qualification decision' }).click();
        await expect(
          qualification.getByRole('status').filter({ hasText: 'Vendor qualification approved.' }),
        ).toBeVisible({ timeout: 20_000 });
        await expect(
          qualification.getByRole('list', { name: 'Qualification decisions' }),
        ).toContainText(/Insurance certificate revision [1-9]\d*, License revision [1-9]\d*/);
      });
    }

    if (fixturePdf && process.env.E2E_VENDOR_RENEWAL === '1') {
      await test.step('renews from the owned profile and retains the earlier reviewed document', async () => {
        await portal.goto('/portal/vendor/profile');
        const chooser = portal.getByRole('combobox', { name: /^Vendor profile/ });
        const selected = await chooser
          .getByRole('option', { name: new RegExp('^' + legalName) })
          .getAttribute('value');
        expect(selected).toBeTruthy();
        await chooser.selectOption(selected!);
        await portal.locator('summary').filter({ hasText: 'Compliance documents' }).click();
        await portal.getByRole('button', { name: 'Renew insurance certificate' }).click();
        await portal.getByLabel('Credential expiration').fill('2099-12-31');
        await portal.getByLabel('Private credential file').setInputFiles({
          name: 'Synthetic-renewal-' + nonce + '.pdf',
          mimeType: 'application/pdf',
          buffer: await readFile(fixturePdf),
        });
        await portal.getByRole('button', { name: 'Submit credential renewal' }).click();
        await expect(
          portal
            .getByRole('status')
            .filter({ hasText: 'Insurance certificate renewal was submitted for review.' }),
        ).toBeVisible({ timeout: 20_000 });
        const history = portal.getByRole('list', { name: 'Credential history' });
        await expect(history).toContainText('Insurance certificate · Revision 1');
        await expect(history).toContainText('Synthetic-renewal-' + nonce);
        await expect(history).toContainText('Renewal');
      });
    }

    if (process.env.E2E_VENDOR_ASSIGNMENT === '1') {
      await test.step('grants access to one approved project and its exact trade scope', async () => {
        const projectName = 'Assigned vendor project ' + nonce;
        const hiddenName = 'Unassigned project ' + nonce;
        const project = await page.request.post('/v1/enterprise/projects', {
          headers: { origin },
          data: { name: projectName, originalContractMinor: 100_000 },
        });
        expect(project.status(), await project.text()).toBe(201);
        const hidden = await page.request.post('/v1/enterprise/projects', {
          headers: { origin },
          data: { name: hiddenName, originalContractMinor: 600_000 },
        });
        expect(hidden.status(), await hidden.text()).toBe(201);
        const projectId = (await project.json()).id;
        await page.reload();
        await page
          .getByRole('combobox', { name: 'Commercial project', exact: true })
          .selectOption(projectId);
        await page.locator('summary').filter({ hasText: 'Project vendor assignments' }).click();
        await page.getByRole('button', { name: 'Set project assignment policy' }).click();
        const policy = page.getByRole('form', { name: 'Project assignment policy' });
        await policy
          .getByRole('combobox', { name: /^Project service region/ })
          .selectOption('US-TX');
        await policy.getByLabel('Vendor capacity').fill('3');
        await policy
          .getByLabel('Policy reason')
          .fill('Approved the project market and available trade capacity.');
        await policy.getByRole('button', { name: 'Save project assignment policy' }).click();
        await page.getByRole('button', { name: 'Assign vendor to project' }).click();
        const editor = page.getByRole('form', { name: 'Project vendor assignment' });
        await editor
          .getByRole('combobox', { name: /^Qualified vendor/ })
          .selectOption({ label: legalName });
        await editor.getByRole('combobox', { name: /^Assigned trade/ }).selectOption({ index: 1 });
        await editor.getByRole('combobox', { name: /^Vendor access/ }).selectOption('trade_scope');
        await editor
          .getByLabel('Assignment reason')
          .fill('Assigned only the approved scope for this trade.');
        await editor.getByRole('button', { name: 'Save vendor assignment' }).click();
        await expect(page.getByRole('list', { name: 'Approved vendor assignments' })).toContainText(
          legalName,
        );
        await portal.goto('/portal/vendor/profile');
        const chooser = portal.getByRole('combobox', { name: /^Vendor profile/ });
        const selected = await chooser
          .getByRole('option', { name: new RegExp('^' + legalName) })
          .getAttribute('value');
        expect(selected).toBeTruthy();
        await chooser.selectOption(selected!);
        await portal.locator('summary').filter({ hasText: 'Assigned projects' }).click();
        const granted = portal.getByRole('list', { name: 'Your approved project assignments' });
        await expect(granted).toContainText(projectName);
        await expect(granted).toContainText('Perform the site survey for this scope.');
        await expect(granted).not.toContainText(hiddenName);
      });
    }

    if (process.env.E2E_VENDOR_SUSPENSION === '1') {
      await test.step('suspends new vendor work while retaining the approved project records', async () => {
        await page.locator('summary').filter({ hasText: 'Vendor qualification review' }).click();
        await page
          .getByRole('combobox', { name: /^Vendor to review/ })
          .selectOption({ label: legalName });
        const qualification = page.getByRole('region', { name: legalName + ' qualification' });
        await qualification.getByRole('button', { name: 'Suspend vendor', exact: true }).click();
        const form = qualification.getByRole('form', { name: 'Suspend vendor' });
        await form.getByRole('combobox', { name: /^Suspension reason/ }).selectOption('safety');
        await form
          .getByLabel('Suspension note')
          .fill('Recorded a failed synthetic safety inspection.');
        await form.getByLabel('Remediation plan').fill('Submit an updated inspection for review.');
        await form.getByRole('button', { name: 'Confirm vendor suspension' }).click();
        await expect(qualification.getByText('Suspended', { exact: true })).toBeVisible({
          timeout: 20_000,
        });
        await expect(qualification.getByLabel('Suspension receipt')).toContainText(
          'updated inspection',
        );
        await expect(
          portal.getByRole('list', { name: 'Your approved project assignments' }),
        ).toContainText('Assigned vendor project ' + nonce);
      });
    }
    if (process.env.E2E_VENDOR_DIRECTORY === '1') {
      await test.step('opens the vendor directory, retains search, and opens the scoped record route', async () => {
        await page.goto('/enterprise/bids');
        const shortcuts = page.getByRole('navigation', { name: 'Vendor management shortcuts' });
        await shortcuts.getByRole('link', { name: 'Vendor onboarding' }).click();
        await expect(page.getByRole('heading', { name: 'Vendor onboarding' })).toBeVisible();
        await expect(
          page.getByRole('list', { name: 'Vendor onboarding invitations' }),
        ).toContainText(legalName);
        await page
          .getByRole('navigation', { name: 'Vendor management', exact: true })
          .getByRole('link', { name: 'Vendor directory' })
          .click();
        const filter = page.getByRole('form', { name: 'Filter vendors' });
        await filter.getByRole('searchbox', { name: 'Search by vendor name' }).fill(legalName);
        await filter.getByRole('button', { name: 'Apply vendor filters' }).click();
        const list = page.getByRole('list', { name: 'Vendor directory', exact: true });
        await expect(list.getByRole('listitem')).toHaveCount(1);
        await list.getByRole('link', { name: legalName }).click();
        await expect(page.getByRole('heading', { name: 'Vendor record' })).toBeVisible();
        await expect(
          page.getByRole('region', { name: legalName + ' qualification' }),
        ).toBeVisible();
        await page.goBack();
        await expect(filter.getByRole('searchbox')).toHaveValue(legalName);
        await expect(list.getByRole('link', { name: legalName })).toBeVisible();
      });
    }

    if (process.env.E2E_VENDOR_EXPIRY_WARNING === '1') {
      await test.step('saves the company expiry warning policy and checks its scheduled alert receipts', async () => {
        await page.goto('/enterprise/bids');
        const section = page.locator('details').filter({
          has: page.locator('summary').getByText('Credential expiry warnings', { exact: true }),
        });
        await section.locator('summary').click();
        let form = section.getByRole('form', { name: 'Credential expiry warning policy' });
        await expect(
          form.getByRole('checkbox', { name: 'Send credential expiry alerts' }),
        ).toBeChecked();
        const receipts = section.getByRole('list', { name: 'Credential warning receipts' });
        for (const days of [60, 30, 14, 7])
          await expect(receipts).toContainText(days + '-day warning');
        await form.getByRole('checkbox', { name: 'Send credential expiry alerts' }).uncheck();
        await form
          .getByLabel('Policy change reason')
          .fill('Pause scheduled alerts for the synthetic policy check.');
        await form.getByRole('button', { name: 'Save expiry warning policy' }).click();
        await expect(section.getByText(/Warnings disabled/)).toBeVisible({ timeout: 20_000 });
        await page.reload();
        await section.locator('summary').click();
        form = section.getByRole('form', { name: 'Credential expiry warning policy' });
        await expect(
          form.getByRole('checkbox', { name: 'Send credential expiry alerts' }),
        ).not.toBeChecked();
        await form.getByRole('checkbox', { name: 'Send credential expiry alerts' }).check();
        await form
          .getByLabel('Policy change reason')
          .fill('Resume company credential expiry alerts.');
        await form.getByRole('button', { name: 'Save expiry warning policy' }).click();
        await expect(
          section.getByRole('list', { name: 'Expiry warning policy history' }),
        ).toContainText('Resume company credential expiry alerts.', { timeout: 20_000 });
      });
    }
  } finally {
    await supplier.close();
  }
});

test('pauses and restores company bidding invitations after reload', async ({ page }, testInfo) => {
  test.skip(process.env.E2E_VENDOR_BIDDING_POLICY !== '1', 'Requires an isolated buyer workspace.');
  test.setTimeout(90_000);
  const buyer = testInfo.project.name.includes('mobile') ? 'demo-curb-owner' : 'demo-roof-owner';
  await page.goto('/v1/auth/login/dev?returnTo=%2Fenterprise%2Fbids');
  await chooseDevIdentity(page, buyer);
  await page.waitForURL('**/enterprise/bids');
  const origin = new URL(page.url()).origin;
  const status = await page.request.get('/v1/enterprise/status');
  expect(status.ok()).toBe(true);
  if (!(await status.json()).enabled) {
    const activated = await page.request.put('/v1/enterprise/status', {
      headers: { origin },
      data: { enabled: true },
    });
    expect(activated.ok()).toBe(true);
    await page.reload();
  }
  const workspace = page.locator('details').filter({
    has: page.locator('summary').getByText('Bidding invitation policy', { exact: true }),
  });
  await workspace.locator('summary').click();
  const toggle = workspace.getByRole('checkbox', { name: 'Allow bidding invitations' });
  const reason = workspace.getByLabel('Policy change reason');
  const save = workspace.getByRole('button', { name: 'Save bidding invitation policy' });
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await expect(workspace.getByText(/Queued invitations cannot start/)).toBeVisible();
  await reason.fill('Pause invitations for a purchasing review.');
  await save.click();
  await expect(workspace.getByText(/Invitations disabled/)).toBeVisible();
  await page.reload();
  await workspace.locator('summary').click();
  await expect(toggle).not.toBeChecked();
  const history = workspace.getByRole('list', { name: 'Bidding invitation policy history' });
  await expect(history).toContainText('Pause invitations for a purchasing review.');
  await toggle.check();
  await reason.fill('Resume approved vendor invitations.');
  await save.click();
  await expect(workspace.getByText(/Invitations enabled/)).toBeVisible();
  await expect(history).toContainText('Resume approved vendor invitations.');
});

test('filters credential expirations and opens the scoped vendor record', async ({
  page,
}, testInfo) => {
  test.skip(
    process.env.E2E_VENDOR_EXPIRATIONS !== '1',
    'Requires a saved synthetic vendor credential.',
  );
  test.setTimeout(90_000);
  const buyer = testInfo.project.name.includes('mobile') ? 'demo-curb-owner' : 'demo-roof-owner';
  await page.goto('/v1/auth/login/dev?returnTo=%2Fenterprise%2Fvendors');
  await chooseDevIdentity(page, buyer);
  await page.waitForURL('**/enterprise/vendors');
  await page
    .getByRole('navigation', { name: 'Vendor management' })
    .getByRole('link', { name: 'Credential expirations' })
    .click();
  await expect(page.getByRole('heading', { name: 'Credential expirations' })).toBeVisible();
  const range = page.getByLabel('Expiration range');
  await expect(range).toHaveValue('60');
  await range.selectOption('all');
  await expect(page).toHaveURL(/\?range=all$/);
  const records = page.getByRole('list', { name: 'Credential expiration records' });
  const insurance = records.getByRole('listitem').filter({ hasText: 'Insurance' }).first();
  await expect(insurance).toContainText(/Revision \d+.*Expires/);
  const vendor = insurance.getByRole('link');
  const vendorName = await vendor.innerText();
  await vendor.click();
  await expect(page.getByRole('heading', { name: 'Vendor record' })).toBeVisible();
  await expect(page.getByRole('region', { name: vendorName + ' qualification' })).toBeVisible();
  await page.goBack();
  await expect(range).toHaveValue('all');
});

test('restores an owned vendor record and denies the same link in another account', async ({
  page,
  browser,
}, testInfo) => {
  test.skip(
    process.env.E2E_VENDOR_PROFILE_SUMMARY !== '1',
    'Requires a suspended synthetic vendor profile.',
  );
  test.setTimeout(90_000);
  const mobile = testInfo.project.name.includes('mobile');
  const owner = mobile ? 'demo-roof-owner' : 'demo-curb-owner';
  const other = mobile ? 'demo-curb-owner' : 'demo-roof-owner';
  const returnTo = '/v1/auth/login/dev?returnTo=%2Fportal%2Fvendor%2Fprofile';
  await page.goto(returnTo);
  await chooseDevIdentity(page, owner);
  await page.waitForURL('**/portal/vendor/profile');
  const picker = page.getByRole('combobox', { name: 'Vendor profile' });
  await expect(picker.locator('option').nth(1)).toBeAttached();
  const vendorId = await picker.locator('option').nth(1).getAttribute('value');
  expect(vendorId).toBeTruthy();
  await picker.selectOption(vendorId!);
  await expect(page).toHaveURL(/\?vendor=/);
  const ownLink = page.url();
  const record = page.getByRole('region', { name: /vendor profile$/ });
  await expect(record).toContainText('Suspended');
  await expect(record).toContainText('Profile revision 1');
  await expect(record).toContainText('Service regions');
  await page.reload();
  await expect(record).toContainText('Suspended');
  await page.getByRole('link', { name: 'Back to vendor profiles' }).click();
  await expect(picker).toHaveValue('');
  await expect(record).toHaveCount(0);

  const outsider = await browser.newContext();
  try {
    const stranger = await outsider.newPage();
    await stranger.goto(new URL(returnTo, ownLink).href);
    await chooseDevIdentity(stranger, other);
    await stranger.waitForURL('**/portal/vendor/profile');
    await stranger.goto(ownLink);
    await expect(stranger.getByRole('main').getByRole('alert')).toContainText(
      'This vendor profile is unavailable for your account.',
    );
    await expect(stranger.getByRole('region', { name: /vendor profile$/ })).toHaveCount(0);
  } finally {
    await outsider.close();
  }
});

test('shows insufficient history for a vendor without closed RFQs', async ({ page }, testInfo) => {
  test.skip(process.env.E2E_VENDOR_PERFORMANCE !== '1', 'Requires a vendor without a closed RFQ.');
  test.setTimeout(90_000);
  const buyer = testInfo.project.name.includes('mobile') ? 'demo-curb-owner' : 'demo-roof-owner';
  await page.goto('/v1/auth/login/dev?returnTo=%2Fenterprise%2Fvendors');
  await chooseDevIdentity(page, buyer);
  await page.waitForURL('**/enterprise/vendors');
  const directory = page.getByRole('list', { name: 'Vendor directory', exact: true });
  await directory
    .getByRole('link', { name: /Profile workflow vendor/ })
    .first()
    .click();
  await page.getByText('Vendor performance', { exact: true }).click();
  const response = page.getByRole('region', { name: 'RFQ response performance' });
  await expect(response).toContainText('Insufficient RFQ history for this date range.');
  await expect(response).not.toContainText('0%');
  const filters = page.getByRole('form', { name: 'Performance dates' });
  await filters.getByLabel('Start date').fill('2021-01-01');
  await filters.getByLabel('End date').fill('2021-01-02');
  await filters.getByRole('button', { name: 'Apply performance dates' }).click();
  await expect(filters.getByLabel('Start date')).toHaveValue('2021-01-01');
  await expect(response).toContainText('Insufficient RFQ history for this date range.');
});

test('shares only the selected vendor fields and withdraws partner access', async ({
  page,
  browser,
}, testInfo) => {
  test.skip(
    process.env.E2E_VENDOR_PARTNER_SHARING !== '1',
    'Requires synthetic connected companies.',
  );
  test.setTimeout(100_000);
  const mobile = testInfo.project.name.includes('mobile');
  const vendor = mobile ? 'demo-roof-owner' : 'demo-curb-owner';
  const recipient = mobile ? 'demo-curb-owner' : 'demo-roof-owner';
  await page.goto('/v1/auth/login/dev?returnTo=%2Fportal%2Fvendor%2Fprofile');
  await chooseDevIdentity(page, vendor);
  await page.waitForURL('**/portal/vendor/profile');
  const picker = page.getByRole('combobox', { name: 'Vendor profile' });
  await expect(picker.locator('option').nth(1)).toBeAttached();
  await picker.selectOption({ index: 1 });
  await page.getByText('Share selected profile fields', { exact: true }).click();
  const sharing = page.getByRole('form', { name: /Sharing with/ });
  await expect(sharing).toContainText('Profile sharing is off.');
  await sharing.getByRole('checkbox', { name: 'Trades', exact: true }).check();
  await sharing.getByLabel('Sharing reason').fill('Share only trades with this synthetic builder.');
  await sharing.getByRole('button', { name: 'Save sharing decision' }).click();
  await expect(sharing).toContainText('Shared fields: Trades');

  const receiving = await browser.newContext();
  try {
    const target = await receiving.newPage();
    const origin = new URL(page.url()).origin;
    await target.goto(origin + '/v1/auth/login/dev?returnTo=%2Fenterprise%2Fvendors%2Fpartners');
    await chooseDevIdentity(target, recipient);
    await target.waitForURL('**/enterprise/vendors/partners');
    const records = target.getByRole('list', { name: 'Shared vendor profiles' });
    await expect(records.getByRole('heading', { name: 'Shared profile' })).toBeVisible();
    await expect(records).toContainText('Survey trade');
    await expect(records).not.toContainText('Profile workflow vendor');
    await expect(records).not.toContainText('Service regions');

    await sharing.getByRole('checkbox', { name: 'Trades', exact: true }).uncheck();
    await sharing
      .getByLabel('Sharing reason')
      .fill('Withdraw this synthetic builder sharing decision.');
    await sharing.getByRole('button', { name: 'Save sharing decision' }).click();
    await expect(sharing).toContainText('Profile sharing is off.');
    await expect(sharing.getByRole('list', { name: 'Sharing decision history' })).toContainText(
      'Withdraw this synthetic builder sharing decision.',
    );
    await target.reload();
    await expect(
      target.getByText('No connected vendors have opted', { exact: false }),
    ).toBeVisible();
  } finally {
    await receiving.close();
  }
});

test('archives a reviewed vendor and keeps the linked invoice readable', async ({
  page,
}, testInfo) => {
  test.skip(
    process.env.E2E_VENDOR_ARCHIVE !== '1',
    'Requires a suspended synthetic vendor profile.',
  );
  test.setTimeout(100_000);
  const buyer = testInfo.project.name.includes('mobile') ? 'demo-curb-owner' : 'demo-roof-owner';
  await page.goto('/v1/auth/login/dev?returnTo=%2Fenterprise%2Fvendors');
  await chooseDevIdentity(page, buyer);
  await page.waitForURL('**/enterprise/vendors');
  const vendor = page
    .getByRole('list', { name: 'Vendor directory', exact: true })
    .getByRole('link', { name: /Profile workflow vendor/ })
    .first();
  const vendorName = await vendor.innerText();
  await vendor.click();
  const origin = new URL(page.url()).origin;
  const invoiceNumber = 'ARCHIVE-' + randomUUID().slice(0, 8);
  const captured = await page.request.post('/v1/job-cost/ap-invoices', {
    headers: { origin },
    data: { vendorName, invoiceNumber, amountMinor: 125_000, source: 'manual' },
  });
  expect(captured.status(), await captured.text()).toBe(201);
  const { id } = await captured.json();
  const approved = await page.request.post('/v1/job-cost/ap-invoices/' + id + '/decide', {
    headers: { origin },
    data: { decision: 'approve' },
  });
  expect(approved.status(), await approved.text()).toBe(200);
  await page.getByText('Vendor purchase and invoice history', { exact: true }).click();
  await page.getByRole('button', { name: 'Link an existing invoice' }).click();
  const reference = page.getByRole('form', { name: 'Link existing invoice' });
  await reference.getByRole('combobox', { name: 'Invoice', exact: true }).selectOption(id);
  await reference
    .getByLabel('Verification reason')
    .fill('Verified the archived vendor and approved fixture invoice.');
  await reference.getByRole('button', { name: 'Save invoice reference' }).click();
  const invoices = page.getByRole('list', { name: 'Vendor invoices' });
  await expect(invoices).toContainText(invoiceNumber);

  await page.getByText('Vendor archive', { exact: true }).click();
  await page.getByRole('button', { name: 'Review archive' }).click();
  const archive = page.getByRole('form', { name: 'Archive vendor' });
  await expect(page.getByRole('list', { name: 'Vendor obligations reviewed' })).toContainText(
    invoiceNumber,
  );
  await expect(archive.getByRole('button', { name: 'Archive vendor' })).toBeDisabled();
  await archive.getByRole('checkbox', { name: /I reviewed the listed/ }).check();
  await archive
    .getByLabel('Archive reason')
    .fill('Reviewed the project grants and fixture invoice before archiving.');
  await archive.getByRole('button', { name: 'Archive vendor' }).click();
  await expect(page.getByLabel('Vendor archive receipt')).toContainText('Archived');
  await expect(invoices).toContainText(invoiceNumber);
  await page.reload();
  await page.getByText('Vendor purchase and invoice history', { exact: true }).click();
  await expect(invoices).toContainText(invoiceNumber);
});

test('saves a dispatch revision and previews its work order', async ({ page }, testInfo) => {
  const projectId = process.env.E2E_DISPATCH_PROJECT_ID;
  test.skip(!projectId, 'Requires a synthetic dispatch draft with approved source records.');
  test.setTimeout(100_000);
  const buyer = testInfo.project.name.includes('mobile') ? 'demo-curb-owner' : 'demo-roof-owner';
  const dispatch = '/enterprise/projects/' + projectId + '/dispatch';
  await page.goto('/v1/auth/login/dev?returnTo=' + encodeURIComponent(dispatch));
  await chooseDevIdentity(page, buyer);
  await page.waitForURL('**' + dispatch);

  const draft = page
    .getByRole('list', { name: 'Work-order drafts' })
    .getByRole('button', { name: /Open Utility Design Fixture/ });
  const originalLabel = await draft.innerText();
  await draft.click();
  await page.getByRole('button', { name: 'Preview email' }).click();
  const email = page.getByRole('region', { name: 'Work-order email preview' });
  await expect(email).toContainText(/Subject.*work order/i);
  await expect(email).toContainText(/contractor compensation/i);

  await page.getByRole('checkbox', { name: 'Include contractor compensation' }).uncheck();
  await expect(email).toBeVisible();
  await expect(email).not.toContainText(/contractor compensation/i);
  const pdfLink = page.getByRole('link', { name: 'Preview PDF' });
  const pdf = await page.request.get((await pdfLink.getAttribute('href'))!);
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()['content-type']).toContain('application/pdf');
  expect((await pdf.body()).subarray(0, 4).toString()).toBe('%PDF');

  const safety = page.getByLabel('Safety instructions');
  const note = 'Keep the marked area clear during fixture work ' + randomUUID().slice(0, 8);
  await safety.fill(note);
  await page.getByRole('button', { name: 'Save dispatch draft' }).click();
  await expect(draft).not.toHaveText(originalLabel);
  await page.reload();
  await draft.click();
  await expect(safety).toHaveValue(note);
  await page.getByRole('button', { name: 'Preview email' }).click();
  await expect(email).toContainText(note);
});

test('records independent approval for an exact work-order revision', async ({ browser, page }) => {
  const projectId = process.env.E2E_DISPATCH_APPROVAL_PROJECT_ID;
  test.skip(
    !projectId,
    'Requires a synthetic dispatch approval fixture and three buyer identities.',
  );
  test.setTimeout(120_000);
  const dispatch = '/enterprise/projects/' + projectId + '/dispatch';
  const view = async (target: typeof page, identity: string) => {
    await target.goto('/v1/auth/login/dev?returnTo=' + encodeURIComponent(dispatch));
    await chooseDevIdentity(target, identity);
    await target.waitForURL('**' + dispatch);
    const draft = target
      .getByRole('list', { name: 'Work-order drafts' })
      .getByRole('button', { name: /Open Utility Design Fixture/ });
    await draft.click();
    return draft;
  };

  const draft = await view(page, 'demo-roof-reviewer');
  const reason = 'Confirm marked utility access ' + randomUUID().slice(0, 8);
  await page.getByLabel('Safety instructions').fill(reason);
  const original = await draft.innerText();
  await page.getByRole('button', { name: 'Save dispatch draft' }).click();
  await expect(draft).not.toHaveText(original);
  await draft.click();

  const workOrder = page.getByRole('region', { name: 'Work-order approval' });
  await expect(workOrder).toContainText('Purchase amount');
  await page.getByRole('checkbox', { name: 'Include contractor compensation' }).uncheck();
  await workOrder.getByRole('button', { name: 'Request approval' }).click();
  await expect(workOrder).toContainText('Awaiting purchasing review');
  await expect(workOrder).toContainText('Contractor compensation omitted');
  await expect(workOrder.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);

  const baseURL = new URL(page.url()).origin;
  const purchaser = await browser.newContext({ baseURL });
  const spender = await browser.newContext({ baseURL });
  try {
    const purchaserPage = await purchaser.newPage();
    await view(purchaserPage, 'demo-roof-owner');
    const purchaseDecision = purchaserPage.getByRole('form', {
      name: 'Record a work-order decision',
    });
    await purchaseDecision
      .getByLabel('Decision reason')
      .fill('Reviewed the exact plan and PO revision.');
    await purchaseDecision.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(purchaserPage.getByRole('region', { name: 'Work-order approval' })).toContainText(
      'Awaiting separate spending approval',
    );
    await expect(purchaseDecision).toHaveCount(0);

    const spenderPage = await spender.newPage();
    await view(spenderPage, 'demo-curb-owner');
    const spendDecision = spenderPage.getByRole('form', { name: 'Record a work-order decision' });
    await spendDecision
      .getByLabel('Decision reason')
      .fill('Confirmed independent authority for the exact spend.');
    await spendDecision.getByRole('button', { name: 'Approve', exact: true }).click();
    const approved = spenderPage.getByRole('region', { name: 'Work-order approval' });
    await expect(approved.getByRole('status')).toHaveText('Approved');
    const manifest = approved.getByRole('link', { name: 'Open the PDF saved for approval' });
    const file = await spenderPage.request.get((await manifest.getAttribute('href'))!);
    expect(file.status()).toBe(200);
    expect(file.headers()['x-content-sha256']).toMatch(/^[a-f0-9]{64}$/);
    expect((await file.body()).subarray(0, 4).toString()).toBe('%PDF');
  } finally {
    await purchaser.close();
    await spender.close();
  }
});

test('issues an approved work order to the verified contractor', async ({ page }) => {
  const projectId = process.env.E2E_DISPATCH_ISSUE_PROJECT_ID;
  test.skip(
    !projectId,
    'Requires an approved synthetic work order and an active contractor connection.',
  );
  test.setTimeout(100_000);
  const dispatch = '/enterprise/projects/' + projectId + '/dispatch';
  await page.goto('/v1/auth/login/dev?returnTo=' + encodeURIComponent(dispatch));
  await chooseDevIdentity(page, 'demo-roof-owner');
  await page.waitForURL('**' + dispatch);
  const draft = page
    .getByRole('list', { name: 'Work-order drafts' })
    .getByRole('button', { name: /Open Utility Design Fixture/ });
  await draft.click();
  await page.getByRole('button', { name: 'Review job for sending' }).click();

  const confirmation = page.getByRole('region', { name: 'Send job confirmation' });
  await expect(confirmation).toContainText('Isolated synthetic delivery site');
  await expect(confirmation).toContainText('verified-plan.pdf');
  const form = confirmation.getByRole('form', { name: 'Confirm work-order send' });
  const recipient = form.getByLabel('Verified contractor recipient');
  await expect(
    recipient.getByRole('option', { name: /Contractor dispatch fixture/ }),
  ).toContainText('q•••@example.test');
  await expect(recipient).not.toContainText('qualified-vendor@example.test');
  await confirmation.getByRole('button', { name: 'Back to work-order preview' }).click();
  await expect(confirmation).toHaveCount(0);

  await page.getByRole('button', { name: 'Review job for sending' }).click();
  await recipient.selectOption({ label: 'Contractor dispatch fixture · q•••@example.test' });
  await form.getByRole('button', { name: 'Send job', exact: true }).click();
  await expect(confirmation.getByRole('status')).toContainText('Work order issued');
  await expect(confirmation.getByRole('status')).toContainText('Contractor dispatch fixture');
  await page.reload();
  await draft.click();
  await page.getByRole('button', { name: 'Review job for sending' }).click();
  await expect(confirmation.getByRole('status')).toContainText('Work order issued');
  await expect(form).toHaveCount(0);
});

test('accepts the exact contractor offer after reviewing the terms', async ({ page }) => {
  const offerId = process.env.E2E_DISPATCH_RESPONSE_OFFER_ID;
  test.skip(!offerId, 'Requires a synthetic issued work-order offer.');
  const path = '/portal/vendor/dispatch/' + offerId;
  await page.goto('/v1/auth/login/dev?returnTo=' + encodeURIComponent(path));
  await chooseDevIdentity(page, 'demo-roof-reviewer');
  await page.waitForURL('**' + path);

  await expect(page.getByRole('heading', { name: 'Work-order offer' })).toBeVisible();
  const choices = page.getByRole('region', { name: 'Respond to work order' });
  await choices.getByRole('button', { name: 'Accept', exact: true }).click();
  const form = choices.getByRole('form', { name: 'Confirm work-order response' });
  await form.getByRole('checkbox', { name: 'I reviewed the work scope' }).check();
  await form.getByRole('checkbox', { name: 'I reviewed the requested dates' }).check();
  await form.getByRole('button', { name: 'Record response' }).click();
  await expect(form).toBeVisible();
  await form.getByRole('checkbox', { name: /I reviewed the .*compensation/ }).check();
  await form.getByRole('button', { name: 'Record response' }).click();

  const response = page.getByRole('region', { name: 'Work-order response' });
  await expect(response.getByRole('status')).toHaveText('Accepted');
  await page.reload();
  await expect(response.getByRole('status')).toHaveText('Accepted');
  await expect(choices).toHaveCount(0);
});

test('lists only the contractor workspace work order in the inbox', async ({ page }) => {
  const offerId = process.env.E2E_DISPATCH_RESPONSE_OFFER_ID;
  test.skip(!offerId, 'Requires a synthetic issued work-order offer.');
  const inbox = '/portal/vendor/dispatch';
  await page.goto('/v1/auth/login/dev?returnTo=' + encodeURIComponent(inbox));
  await chooseDevIdentity(page, 'demo-roof-reviewer');
  await page.waitForURL('**' + inbox);
  const orders = page.getByRole('list', { name: 'Available work orders' });
  await expect(orders.getByRole('listitem')).toHaveCount(1);
  await expect(orders).toContainText('Accepted');
  await orders.getByRole('link').click();
  await page.waitForURL('**' + inbox + '/' + offerId);
  await expect(page.getByRole('region', { name: 'Work-order response' })).toContainText('Accepted');
});

test('confirms an available crew for the accepted work window', async ({ page }) => {
  const offerId = process.env.E2E_DISPATCH_RESPONSE_OFFER_ID;
  test.skip(!offerId, 'Requires an accepted synthetic work order and an active contractor crew.');
  const path = '/portal/vendor/dispatch/' + offerId;
  await page.goto('/v1/auth/login/dev?returnTo=' + encodeURIComponent(path));
  await chooseDevIdentity(page, 'demo-roof-reviewer');
  await page.waitForURL('**' + path);
  const schedule = page.getByRole('region', { name: 'Crew schedule' });
  const form = schedule.getByRole('form', { name: 'Confirm crew schedule' });
  await form
    .getByRole('combobox', { name: 'Crew', exact: true })
    .selectOption({ label: 'Dispatch browser fixture crew' });
  await form.getByLabel('Crew notes').fill('Bring the fixture safety materials.');
  await form.getByRole('button', { name: 'Confirm schedule' }).click();
  await expect(schedule.getByRole('status')).toContainText(
    'Dispatch browser fixture crew confirmed',
  );
  await page.reload();
  await expect(schedule.getByRole('status')).toContainText(
    'Dispatch browser fixture crew confirmed',
  );
  await expect(form).toHaveCount(0);
});

test('replays a queued field action after the contractor reconnects', async ({ page, context }) => {
  const date = process.env.E2E_DISPATCH_FIELD_DATE;
  test.skip(!date, 'Requires a synthetic reservation assigned to the signed-in crew.');
  test.setTimeout(90_000);
  const path = '/portal/vendor/dispatch-field';
  await page.route('**/v1/portal/vendor/dispatch-field/today', (route) => {
    const url = new URL(route.request().url());
    url.searchParams.set('date', date!);
    return route.continue({ url: url.href });
  });
  await page.goto('/v1/auth/login/dev?returnTo=' + encodeURIComponent(path));
  await chooseDevIdentity(page, 'demo-roof-reviewer');
  await page.waitForURL('**' + path);
  await page.getByText('Task updates', { exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Ready to start' })).toBeVisible();

  await context.setOffline(true);
  await page.getByRole('button', { name: 'Start task', exact: true }).click();
  await page
    .getByRole('form', { name: 'Start task' })
    .getByRole('button', { name: 'Start task' })
    .click();
  await expect(
    page.getByRole('status').filter({ hasText: '1 queued on this device.' }),
  ).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Ready to start' })).toBeVisible();

  await context.setOffline(false);
  await expect(page.getByRole('status').filter({ hasText: 'In progress' })).toBeVisible();
  await expect(page.getByText('1 queued on this device.')).toHaveCount(0);
  await page.getByRole('button', { name: 'Add note', exact: true }).click();
  const note = 'Fixture note recorded after reconnecting.';
  const add = page.getByRole('form', { name: 'Add note' });
  await add.getByLabel('Note', { exact: true }).fill(note);
  await add.getByRole('button', { name: 'Add note' }).click();
  await expect(page.getByRole('list', { name: 'Recorded field updates' })).toContainText(note);
});

test('keeps crew field assignments out of an unrelated builder workspace', async ({ page }) => {
  const date = process.env.E2E_DISPATCH_FIELD_DATE;
  test.skip(!date, 'Requires an assigned crew and an unrelated synthetic builder workspace.');
  const path = '/portal/vendor/dispatch-field';
  await page.route('**/v1/portal/vendor/dispatch-field/today', (route) => {
    const url = new URL(route.request().url());
    url.searchParams.set('date', date!);
    return route.continue({ url: url.href });
  });
  await page.goto('/v1/auth/login/dev?returnTo=' + encodeURIComponent(path));
  await chooseDevIdentity(page, 'demo-curb-owner');
  await page.waitForURL('**' + path);
  await expect(page.getByText('No assignments for your crews today.')).toBeVisible();
  await expect(page.getByText('Task updates', { exact: true })).toHaveCount(0);
});

test('submits the crew checklist and accepts the inspected completion in Dispatch', async ({
  page,
  browser,
  baseURL,
}) => {
  const date = process.env.E2E_DISPATCH_FIELD_DATE;
  const projectId = process.env.E2E_DISPATCH_COMPLETION_PROJECT_ID;
  test.skip(
    !date || !projectId,
    'Requires a started synthetic assignment with an approved checklist.',
  );
  test.setTimeout(90_000);
  const fieldPath = '/portal/vendor/dispatch-field';
  await page.route('**/v1/portal/vendor/dispatch-field/today', (route) => {
    const url = new URL(route.request().url());
    url.searchParams.set('date', date!);
    return route.continue({ url: url.href });
  });
  await page.goto('/v1/auth/login/dev?returnTo=' + encodeURIComponent(fieldPath));
  await chooseDevIdentity(page, 'demo-roof-reviewer');
  await page.waitForURL('**' + fieldPath);
  await page.getByText('Task updates', { exact: true }).click();
  const completion = page.getByRole('region', { name: 'Work-order completion' });
  const form = completion.getByRole('form', { name: 'Submit work-order completion' });
  const summary = 'Completed the fixture utility work and cleared the scheduled work area.';
  await form.getByLabel('Completion summary').fill(summary);
  await form.getByRole('button', { name: 'Submit completion' }).click();
  await expect(form).toBeVisible();
  await form.getByRole('checkbox', { name: /Check marked utility area/ }).check();
  await form.getByRole('button', { name: 'Submit completion' }).click();
  await expect(completion.getByRole('status')).toHaveText('Submitted for review');

  const dispatch = '/enterprise/projects/' + projectId + '/dispatch';
  const builder = await browser.newContext({ baseURL });
  const unrelated = await browser.newContext({ baseURL });
  try {
    const manager = await builder.newPage();
    await manager.goto('/v1/auth/login/dev?returnTo=' + encodeURIComponent(dispatch));
    await chooseDevIdentity(manager, 'demo-roof-owner');
    await manager.waitForURL('**' + dispatch);
    await manager.getByRole('link', { name: 'Review completions' }).click();
    const record = manager
      .getByRole('region', { name: /completion$/ })
      .filter({ hasText: summary });
    await expect(record.getByRole('list', { name: 'Submitted checklist' })).toContainText(
      'Check marked utility area · Complete',
    );
    const inspection = record.getByRole('form', { name: 'Record completion inspection' });
    await inspection
      .getByRole('combobox', { name: 'Inspection result', exact: true })
      .selectOption('passed');
    await inspection.getByRole('button', { name: 'Save inspection' }).click();
    await expect(record.getByRole('status')).toHaveText('Inspection passed');
    const decision = record.getByRole('form', { name: 'Decide work-order completion' });
    await decision
      .getByRole('combobox', { name: 'Decision', exact: true })
      .selectOption('accepted');
    await decision.getByRole('button', { name: 'Save builder decision' }).click();
    await expect(record.getByRole('status')).toHaveText('Accepted by builder');
    await manager.reload();
    await expect(record.getByRole('status')).toHaveText('Accepted by builder');

    const foreignManager = await unrelated.newPage();
    await foreignManager.goto(
      '/v1/auth/login/dev?returnTo=' + encodeURIComponent(dispatch + '/completions'),
    );
    await chooseDevIdentity(foreignManager, 'demo-curb-owner');
    await foreignManager.waitForURL('**' + dispatch + '/completions');
    await expect(foreignManager.getByRole('button', { name: 'Retry completions' })).toBeVisible();
    await expect(foreignManager.getByText(summary)).toHaveCount(0);
    const foreignRead = await foreignManager.request.get('/v1' + dispatch + '-completions');
    expect(foreignRead.status()).toBe(404);

    await page.reload();
    await page.getByText('Task updates', { exact: true }).click();
    await expect(completion.getByRole('status')).toHaveText('Accepted by builder');
  } finally {
    await builder.close();
    await unrelated.close();
  }
});

test('accepts measured work and reviews the remaining quantity after a correction', async ({
  page,
  browser,
  baseURL,
}) => {
  const date = process.env.E2E_DISPATCH_FIELD_DATE;
  const projectId = process.env.E2E_DISPATCH_MEASURED_PROJECT_ID;
  test.skip(!date || !projectId, 'Requires an isolated measured work-order completion fixture.');
  test.setTimeout(90_000);
  const queue = '/enterprise/projects/' + projectId + '/dispatch/completions';
  await page.goto('/v1/auth/login/dev?returnTo=' + encodeURIComponent(queue));
  await chooseDevIdentity(page, 'demo-roof-owner');
  await page.waitForURL('**' + queue);
  const original = page.getByRole('region', { name: /completion$/ }).filter({
    hasText: 'Completion revision 1',
  });
  const inspect = original.getByRole('form', { name: 'Record completion inspection' });
  await inspect.getByRole('combobox', { name: 'Inspection result' }).selectOption('passed');
  await inspect.getByRole('button', { name: 'Save inspection' }).click();
  const partial = original.getByRole('form', { name: 'Record partial work-order acceptance' });
  await partial.getByLabel(/Marked conduit/).fill('3.125');
  await partial
    .getByLabel('Remaining work')
    .fill('Install the remaining conduit after clearing the gate.');
  await partial.getByRole('button', { name: 'Accept measured work' }).click();
  await expect(original.getByRole('status')).toHaveText('Partially accepted');
  await expect(original.getByRole('list', { name: 'Accepted quantities' })).toContainText('3.125');

  const contractor = await browser.newContext({ baseURL });
  try {
    const field = await contractor.newPage();
    const fieldPath = '/portal/vendor/dispatch-field';
    await field.route('**/v1/portal/vendor/dispatch-field/today', (route) => {
      const url = new URL(route.request().url());
      url.searchParams.set('date', date!);
      return route.continue({ url: url.href });
    });
    await field.goto('/v1/auth/login/dev?returnTo=' + encodeURIComponent(fieldPath));
    await chooseDevIdentity(field, 'demo-roof-reviewer');
    await field.waitForURL('**' + fieldPath);
    await field.getByText('Task updates', { exact: true }).click();
    await field.getByRole('button', { name: 'Mark blocked', exact: true }).click();
    const blocked = field.getByRole('form', { name: 'Mark blocked' });
    await blocked.getByLabel('Blocker details').fill('The synthetic gate must be cleared.');
    await blocked.getByRole('button', { name: 'Mark blocked' }).click();
    await expect(field.getByRole('status').filter({ hasText: /^Blocked$/ })).toBeVisible();

    const reopen = original.getByRole('form', { name: 'Reopen work-order completion' });
    await reopen
      .getByLabel('Reopening instructions')
      .fill('Clear the gate and complete the remaining conduit.');
    await reopen.getByRole('button', { name: 'Reopen completion' }).click();
    await expect(original.getByRole('status')).toHaveText('Reopened for correction');

    await field.reload();
    await field.getByText('Task updates', { exact: true }).click();
    await field.getByRole('button', { name: 'Resolve blocker', exact: true }).click();
    const resolution = field.getByRole('form', { name: 'Resolve blocker' });
    await resolution
      .getByLabel('Resolution details')
      .fill('Cleared the gate and installed the remaining conduit.');
    await resolution.getByRole('button', { name: 'Resolve blocker' }).click();
    const revision = field.getByRole('form', { name: 'Submit work-order completion' });
    await revision.getByRole('checkbox', { name: /Check marked utility area/ }).check();
    const summary = 'Verified the remaining 4.875 feet of conduit.';
    await revision.getByLabel('Completion summary').fill(summary);
    await revision.getByRole('button', { name: 'Submit completion' }).click();
    await expect(
      field.getByRole('region', { name: 'Work-order completion' }).getByRole('status'),
    ).toHaveText('Submitted for review');

    await page.reload();
    const corrected = page
      .getByRole('region', { name: /completion$/ })
      .filter({ hasText: summary });
    const correctedInspection = corrected.getByRole('form', {
      name: 'Record completion inspection',
    });
    await correctedInspection
      .getByRole('combobox', { name: 'Inspection result' })
      .selectOption('passed');
    await correctedInspection.getByRole('button', { name: 'Save inspection' }).click();
    const finalDecision = corrected.getByRole('form', { name: 'Decide work-order completion' });
    await finalDecision
      .getByRole('combobox', { name: 'Decision', exact: true })
      .selectOption('accepted');
    await finalDecision.getByRole('button', { name: 'Save builder decision' }).click();
    await expect(corrected.getByRole('status')).toHaveText('Accepted by builder');
    await expect(corrected.getByRole('list', { name: 'Accepted quantities' })).toContainText(
      '4.875',
    );
    await expect(original.getByRole('list', { name: 'Accepted quantities' })).toContainText(
      '3.125',
    );
  } finally {
    await contractor.close();
  }
});

test('recovers a queued dispatch photo and retries an interrupted upload', async ({
  page,
  context,
}) => {
  const date = process.env.E2E_DISPATCH_FIELD_DATE;
  test.skip(
    !date || process.env.E2E_DISPATCH_PHOTO !== '1',
    'Requires an isolated field assignment with jobsite photo intake enabled.',
  );
  test.setTimeout(90_000);
  const field = '/portal/vendor/dispatch-field';
  await page.route('**/v1/portal/vendor/dispatch-field/today', (route) => {
    const url = new URL(route.request().url());
    url.searchParams.set('date', date!);
    return route.continue({ url: url.href });
  });
  await page.goto('/v1/auth/login/dev?returnTo=' + encodeURIComponent(field));
  await chooseDevIdentity(page, 'demo-roof-reviewer');
  await page.waitForURL('**' + field);
  await page.getByText('Task updates', { exact: true }).click();
  const photo = page.getByRole('form', { name: 'Upload jobsite photo' });
  await expect(photo).toBeVisible();
  await context.setOffline(true);
  const filename = 'dispatch-photo-fixture.png';
  await photo.getByLabel('Jobsite photo', { exact: true }).setInputFiles({
    name: filename,
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=',
      'base64',
    ),
  });
  await expect(photo.getByRole('status').filter({ hasText: '1 photo queued' })).toBeVisible();
  await expect(photo.getByRole('button', { name: 'Upload photo' })).toBeDisabled();
  await context.setOffline(false);
  await page.reload();
  await page.getByText('Task updates', { exact: true }).click();
  await expect(photo.getByRole('combobox').getByRole('option', { name: filename })).toHaveCount(1);

  let interrupted = false;
  await page.route('**/media/upload-sessions/*/parts/*', (route) => {
    if (interrupted) return route.continue();
    interrupted = true;
    return route.abort('failed');
  });
  await photo.getByRole('button', { name: 'Upload photo' }).click();
  await expect(photo.getByRole('button', { name: 'Retry upload' })).toBeVisible();
  await photo.getByRole('button', { name: 'Retry upload' }).click();
  await expect(
    page.getByRole('status').filter({ hasText: filename + ' received for safety scanning.' }),
  ).toBeVisible();
  await expect(photo.getByRole('status').filter({ hasText: '1 photo queued' })).toHaveCount(0);
});
