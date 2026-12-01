import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { chooseDevIdentity } from './dev-identity';

test.use({ actionTimeout: 15_000, serviceWorkers: 'block' });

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

const approveAndCopyBid = (currency: 'USD' | 'JPY', selectAlternates = false, automatic = false) => async ({ page, baseURL }: { page: Page; baseURL: string | undefined }) => {
  test.skip(process.env.E2E_ENTERPRISE_DEV !== '1', 'Requires the seeded development company.');
  test.setTimeout(90_000);
  const origin = new URL(baseURL ?? 'http://localhost:3000').origin;
  await page.goto('/v1/auth/login/dev?returnTo=%2Fenterprise%2Fbids');
  if (process.env.FIELDPRO_E2E_EVIDENCE_ACTORS === '1') {
    await chooseDevIdentity(page, 'demo-roof-owner');
  }
  await page.waitForURL('**/enterprise/bids');
  await expect(page.getByRole('navigation', { name: 'Enterprise Suite modules' })).toBeVisible();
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
      headers: { origin, ...(revision === undefined ? {} : { 'if-match': '"' + revision + '"' }) },
    });
    expect(response.status(), await response.text()).toBe(expected);
    return response.json();
  }
  const suite = await api('GET', '/enterprise/status', 200);
  if (!suite.enabled)
    await page.getByRole('button', { name: 'Enable isolated Enterprise Suite' }).click();
  await expect(page.getByRole('button', { name: 'Disable access', exact: true })).toBeVisible();
  try {
    const token = randomUUID().slice(0, 8);
    const project = await api('POST', '/enterprise/projects', 201, {
      name: 'Award project ' + token,
      originalContractMinor: 500_000,
    });
    const root = '/enterprise/projects/' + project.id;
    await api('POST', root + '/purchase-cost-codes', 201, { code: '09', label: 'Floor finish' });
    const budgetRoot = root + '/budget';
    const options = await api('GET', budgetRoot, 200);
    const code = options.availableCostCodes.find((item: { code: string }) => item.code === '09');
    const budget = await api(
      'POST',
      budgetRoot,
      201,
      { currency: 'USD', effectiveOn: options.asOf, clientRequestId: randomUUID() },
      0,
    );
    const budgetPath = budgetRoot + '/' + budget.id;
    await api(
      'POST',
      budgetPath + '/lines',
      201,
      {
        costCodeId: code.id,
        amountMinor: 100000,
        currency: 'USD',
        description: 'Floor allowance',
        unit: 'lump_sum',
        phase: 'Finish',
        fundingSource: 'Base contract',
        clientRequestId: randomUUID(),
      },
      1,
    );
    await api(
      'POST',
      budgetPath + '/approval',
      201,
      {
        reason: 'Budget checked for finish installation.',
        clientRequestId: randomUUID(),
      },
      2,
    );
    const fxReference = 'Checked purchasing rate ' + token;
    const fundedMinor = selectAlternates ? 32927 : currency === 'JPY' ? 30240 : 45000;
    const fundedDisplay = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
      .format(fundedMinor / 100);
    if (currency === 'JPY') {
      const rates = '/enterprise/bidding/exchange-rates';
      const existing = await api('GET', rates +
        '?sourceCurrency=JPY&targetCurrency=USD&effectiveOn=' + options.asOf, 200);
      await api('POST', rates, 201, {
        sourceCurrency: 'JPY', targetCurrency: 'USD', effectiveOn: options.asOf,
        rate: '0.00672', sourceReference: fxReference,
        approvalReason: 'Approved treasury reference for the floor finish.',
        expectedRevision: existing.items[0]?.revision ?? 0, clientRequestId: randomUUID(),
      });
    }
    const title = 'Floor finish package ' + token;
    const pack = await api('POST', root + '/bid-packages', 201, {
      title,
      scope: 'Furnish the complete floor finish.',
      dueOn: '2099-10-09',
      clientRequestId: randomUUID(),
    });
    const path = root + '/bid-packages/' + pack.id;
    const first = await api(
      'POST',
      path + '/quotes',
      201,
      {
        vendorName: 'Floor Installer ' + token,
        amountMinor: 45000,
        validThrough: '2099-11-01',
        leadDays: 5,
        qualifications: 'Approved installer',
        comparisonDetails: {
          sourceCurrency: currency,
          sourceBaseMinor: 45000,
          taxMinor: 0,
          baseLines: [
            {
              scopeCode: 'FLR',
              label: 'Installed finish',
              unit: 'ea',
              quantity: '1',
              unitPriceMinor: 45000,
            },
          ],
          alternates: selectAlternates ? [
            { scopeCode: 'ALT', label: 'Premium finish', amountMinor: 5500, leadDays: null, inclusion: 'optional' },
            { scopeCode: 'CREDIT', label: 'Pallet credit', amountMinor: -1501, leadDays: null },
            { scopeCode: 'UNPRICED', label: 'Unpriced finish', amountMinor: null, leadDays: null },
          ] : [],
          exclusions: [],
        },
        clientRequestId: randomUUID(),
      },
      1,
    );
    const other = await api(
      'POST',
      path + '/quotes',
      201,
      {
        vendorName: 'Alternate Installer ' + token,
        amountMinor: 46000,
        validThrough: '2099-11-01',
        leadDays: 6,
        qualifications: '',
        clientRequestId: randomUUID(),
      },
      2,
    );
    await api(
      'POST',
      path + '/quotes/' + first.id + '/reviews',
      201,
      {
        outcome: 'responsive',
        checklist: [
          {
            criterion: 'scope',
            result: 'meets',
            evidence: 'Furnishes the complete flooring scope.',
          },
          { criterion: 'schedule', result: 'meets', evidence: 'Scheduled within the work window.' },
          {
            criterion: 'qualifications',
            result: 'meets',
            evidence: 'Vendor insurance and certification verified.',
          },
        ],
        rationale: 'Confirmed complete response.',
        exceptionNote: null,
        clientRequestId: randomUUID(),
      },
      3,
    );
    await page.reload();
    await page
      .getByRole('combobox', { name: 'Commercial project', exact: true })
      .selectOption(project.id);
    let automaticAddressId: string | undefined;
    if (automatic) {
      const address = await api('POST', root + '/purchase-delivery-addresses', 201, {
        label: 'Approved warehouse', address: '82 Fixture Road, Springfield, IL 62704',
        clientRequestId: randomUUID(),
      });
      automaticAddressId = address.id;
      await page.getByText('Automatic purchase drafts', { exact: true }).click();
      const policy = page.getByRole('form', { name: 'Change automatic purchase draft policy' });
      const state = policy.getByRole('checkbox');
      await expect(state).toBeChecked();
      await state.uncheck();
      await policy.getByLabel('Reason').fill('Pause drafts during procurement review ' + token);
      await policy.getByRole('button', { name: 'Save automatic draft policy' }).click();
      await expect(page.getByRole('list', { name: 'Automatic purchase draft policy history' }))
        .toContainText('Disabled · Pause drafts during procurement review ' + token);
      await state.check();
      await policy.getByLabel('Reason').fill('Resume separate draft preparation ' + token);
      await policy.getByRole('button', { name: 'Save automatic draft policy' }).click();
      await expect(page.getByRole('list', { name: 'Automatic purchase draft policy history' }))
        .toContainText('Enabled · Resume separate draft preparation ' + token);
    }
    await page.getByRole('button', { name: new RegExp(title) }).click();
    await page.getByRole('combobox', { name: 'Award decision' }).selectOption(first.id);
    const record = page.getByRole('button', { name: 'Record final decision' });
    await expect(record).toBeDisabled();
    const approval = page.getByRole('region', { name: 'Bid award approval' });
    const form = approval.getByRole('form', { name: 'Record award approval' });
    await form.getByRole('combobox', { name: 'Budget cost code' }).selectOption(code.id);
    if (automaticAddressId)
      await form.getByLabel('Automatic purchase draft delivery address').selectOption(automaticAddressId);

    if (selectAlternates) {
      const scope = form.getByRole('group', { name: 'Alternate scope to award' });
      await expect(scope.getByRole('checkbox', { name: /UNPRICED/ })).toBeDisabled();
      await scope.getByRole('checkbox', { name: /^ALT/ }).check();
      await scope.getByRole('checkbox', { name: /^CREDIT/ }).check();
    }
    await form
      .getByLabel('Approval reason')
      .fill('Checked the current approved $1,000 scope allowance.');
    await form.getByRole('button', { name: 'Record award approval' }).click();
    await expect(approval.getByText('$1,000.00', { exact: true })).toBeVisible();
    if (currency === 'JPY') {
      await expect(approval.getByText('JPY 45000', { exact: true })).toBeVisible();
      await expect(approval.getByText(fxReference, { exact: false })).toBeVisible();
      await expect(approval.getByText(fundedDisplay, { exact: true })).toBeVisible();
    }
    if (selectAlternates) {
      await expect(approval.getByText('ALT, CREDIT', { exact: true })).toBeVisible();
      await expect(approval.getByText('JPY 48999', { exact: true })).toBeVisible();
    }
    await page.getByLabel('Award or close reason').fill('Approved complete installation scope.');
    await record.click();
    const outcomes = page.getByRole('list', { name: 'Recorded award outcomes' });
    await expect(outcomes.getByText('Floor Installer ' + token + ' · Selected')).toBeVisible();
    await expect(outcomes.getByText('Alternate Installer ' + token + ' · Declined')).toBeVisible();
    const saved = await api('GET', path, 200);
    expect(saved.package.award.outcomes).toEqual(
      expect.arrayContaining([
        { responseRevisionId: first.id, outcome: 'selected' },
        { responseRevisionId: other.id, outcome: 'declined' },
      ]),
    );
    await test.step('copies the winning quote to a purchase order with saved delivery', async () => {
      const order = page.getByRole('region', { name: 'Award purchase order' });
      let deliveryAddressId = automaticAddressId ?? '';
      if (automaticAddressId) {
        await expect(order.getByText('Draft · ' + fundedDisplay, { exact: true })).toBeVisible();
        await expect(order.getByRole('button', { name: 'Issue purchase order' })).toHaveCount(0);
        expect((await api('GET', root + '/purchase-orders', 200)).committedTotalMinor).toBe('0');
      } else {
        await order.getByRole('button', { name: 'Prepare purchase order' }).click();
        const copyLines = order.getByRole('checkbox', { name: /Copy exact awarded line items/ });
        await expect(copyLines).toBeDisabled();
        await order.getByText('Save a project delivery address', { exact: true }).click();
        const location = order.getByRole('form', { name: 'Save project delivery address' });
        await location.getByLabel('Delivery location name').fill('Finish delivery gate');
        await location
          .getByLabel('Full delivery address')
          .fill('82 Fixture Road, Springfield, IL 62704');
        await location.getByRole('button', { name: 'Save delivery address' }).click();
        const delivery = order.getByRole('combobox', { name: 'Saved project delivery address' });
        await delivery.selectOption({ label: 'Finish delivery gate' });
        deliveryAddressId = await delivery.inputValue();
        await order.getByRole('combobox', { name: 'Purchase cost code' }).selectOption('09');
        if (currency === 'JPY') await expect(copyLines).toBeChecked();
        else await copyLines.check();
        await order.getByRole('button', { name: 'Create draft purchase order' }).click();
      }
      const lines = order.getByRole('table', { name: 'Approved award line items' });
      await expect(
        lines.getByRole('rowheader', { name: 'FLR · Installed finish', exact: true }),
      ).toBeVisible();
      await expect(
        lines
          .getByRole('row')
          .filter({ hasText: 'Approved total' })
          .getByText(fundedDisplay, { exact: true }),
      ).toBeVisible();
      const result = await api('GET', path + '/purchase-order', 200);
      expect(result.order).toMatchObject({
        deliveryAddressId,
        status: 'draft',
        amountMinor: fundedMinor,
        awardSource: {
          awardId: saved.package.award.id,
          quoteRevisionId: first.id,
          totalMinor: String(fundedMinor),
        },
      });
      if (currency === 'JPY') {
        await expect(order.getByText(fxReference, { exact: false })).toBeVisible();
        await expect(lines.getByText('JPY 45000 quoted', { exact: true })).toHaveCount(2);
      }
      if (selectAlternates) {
        await expect(lines.getByRole('row', { name: /ALT · Premium finish/ })).toContainText('$36.96');
        await expect(lines.getByRole('row', { name: /CREDIT · Pallet credit/ })).toContainText('-$10.09');
      }
      await order.getByRole('button', { name: 'Review and issue' }).click();
      await order.getByRole('button', { name: 'Issue purchase order' }).click();
      await expect(order.getByText('Issued · ' + fundedDisplay, { exact: true })).toBeVisible();
    });
  } finally {
    if (!suite.enabled) await api('PUT', '/enterprise/status', 200, { enabled: false });
  }
};

test('records the budget approval and exclusive outcome for a structured bid', approveAndCopyBid('USD'));
test('uses the approved foreign-currency rate to issue the exact purchase total', approveAndCopyBid('JPY'));

test('awards separately priced alternates and preserves signed purchase adjustments', approveAndCopyBid('JPY', true));

test('automatically prepares an approved purchase draft and requires separate issue', approveAndCopyBid('USD', false, true));

test('selects and preserves a saved project delivery address on the awarded order', async ({
  page,
  baseURL,
}) => {
  test.skip(process.env.E2E_ENTERPRISE_DEV !== '1', 'Requires the seeded development company.');
  test.setTimeout(90_000);
  const origin = new URL(baseURL ?? 'http://localhost:3000').origin;
  await page.goto('/v1/auth/login/dev?returnTo=%2Fenterprise%2Fbids');
  if (process.env.FIELDPRO_E2E_EVIDENCE_ACTORS === '1') {
    await chooseDevIdentity(page, 'demo-roof-owner');
  }
  await page.waitForURL('**/enterprise/bids');
  await expect(page.getByRole('navigation', { name: 'Enterprise Suite modules' })).toBeVisible();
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
      headers: { origin, ...(revision === undefined ? {} : { 'if-match': '"' + revision + '"' }) },
    });
    expect(response.status(), await response.text()).toBe(expected);
    return response.json();
  }
  const suite = await api('GET', '/enterprise/status', 200);
  if (!suite.enabled)
    await page.getByRole('button', { name: 'Enable isolated Enterprise Suite' }).click();
  await expect(page.getByRole('button', { name: 'Disable access', exact: true })).toBeVisible();
  try {
    const token = randomUUID().slice(0, 8);
    const project = await api('POST', '/enterprise/projects', 201, {
      name: 'Delivery project ' + token,
      originalContractMinor: 400_000,
    });
    const root = '/enterprise/projects/' + project.id;
    await api('POST', root + '/purchase-cost-codes', 201, {
      code: '06',
      label: 'Framing supplies',
    });
    const title = 'Framing supplies ' + token;
    const pack = await api('POST', root + '/bid-packages', 201, {
      title,
      scope: 'Deliver reviewed framing materials.',
      dueOn: '2099-04-21',
      clientRequestId: randomUUID(),
    });
    const path = root + '/bid-packages/' + pack.id;
    const quote = await api(
      'POST',
      path + '/quotes',
      201,
      {
        vendorName: 'Fixture framing supplier',
        amountMinor: 60_000,
        leadDays: 3,
        validThrough: '2099-05-01',
        qualifications: '',
        clientRequestId: randomUUID(),
      },
      1,
    );
    await api(
      'POST',
      path + '/decision',
      200,
      { quoteId: quote.id, note: 'Approved reviewed scope and price.' },
      2,
    );
    await page.reload();
    await page
      .getByRole('combobox', { name: 'Commercial project', exact: true })
      .selectOption(project.id);
    await page.getByRole('button', { name: new RegExp(title) }).click();
    const order = page.getByRole('region', { name: 'Award purchase order' });
    await order.getByRole('button', { name: 'Prepare purchase order' }).click();
    await order.getByText('Save a project delivery address', { exact: true }).click();
    const save = order.getByRole('form', { name: 'Save project delivery address' });
    const address = '120 Fixture Road, North Gate, Springfield, IL 62704';
    await save.getByLabel('Delivery location name').fill('Loading dock');
    await save.getByLabel('Full delivery address').fill(address);
    await save.getByRole('button', { name: 'Save delivery address' }).click();
    const choose = order.getByRole('combobox', { name: 'Saved project delivery address' });
    await choose.selectOption({ label: 'Loading dock' });
    const id = await choose.inputValue();
    await order.getByRole('combobox', { name: 'Purchase cost code' }).selectOption('06');
    await order.getByRole('button', { name: 'Create draft purchase order' }).click();
    await expect(order.getByRole('button', { name: 'Review and issue' })).toBeVisible();
    await expect(order.getByText(address, { exact: true })).toBeVisible();
    const before = await api('GET', path + '/purchase-order', 200);
    expect(before.order).toMatchObject({
      deliveryAddressId: id,
      deliveryAddress: address,
      status: 'draft',
    });
    await order.getByRole('button', { name: 'Review and issue' }).click();
    await order.getByRole('button', { name: 'Issue purchase order' }).click();
    await expect(order.getByText('Issued · $600.00', { exact: true })).toBeVisible();
    const issued = await api('GET', path + '/purchase-order', 200);
    expect(issued.order).toMatchObject({
      id: before.order.id,
      deliveryAddressId: id,
      deliveryAddress: address,
      status: 'issued',
    });
  } finally {
    if (!suite.enabled) await api('PUT', '/enterprise/status', 200, { enabled: false });
  }
});

test('prepares and freezes a reviewed RFQ with the original plan revision', async ({
  page,
  baseURL,
}) => {
  const fixtureDirectory = process.env.E2E_RFQ_SCANNER_FIXTURES;
  test.skip(
    process.env.E2E_ENTERPRISE_DEV !== '1' || !fixtureDirectory,
    'Requires a seeded workspace and the isolated plan scanner fixtures.',
  );
  test.setTimeout(120_000);
  const origin = new URL(baseURL ?? 'http://localhost:3000').origin;

  async function api(
    method: string,
    path: string,
    status: number,
    data?: object,
    revision?: number,
  ) {
    const response = await page.request.fetch('/v1' + path, {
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
  if (!(await api('GET', '/enterprise/status', 200)).enabled)
    await api('PUT', '/enterprise/status', 200, { enabled: true });
  const marker = randomUUID().slice(0, 8);
  const project = await api('POST', '/enterprise/projects', 201, { name: 'RFQ project ' + marker });
  const root = '/enterprise/projects/' + project.id;
  const [first, second] = await Promise.all([
    readFile(join(fixtureDirectory!, 'plan-a.pdf')),
    readFile(join(fixtureDirectory!, 'plan-b.pdf')),
  ]);
  const plan = await api('POST', root + '/documents', 201, {
    title: 'Finish floor plan',
    category: 'plans',
    filename: 'Original floor.pdf',
    contentBase64: first.toString('base64'),
    clientRequestId: randomUUID(),
  });
  expect(plan.scanStatus).toBe('clean');
  const approve = (versionId: string) =>
    api('POST', root + '/document-versions/' + versionId + '/review', 200, {
      decision: 'approved',
      note: 'Reviewed the exact RFQ plan.',
    });
  await approve(plan.id);
  await api('POST', root + '/purchase-cost-codes', 201, { code: '09', label: 'Flooring' });

  await page.goto('/enterprise/bids');
  await page
    .getByRole('combobox', { name: 'Commercial project', exact: true })
    .selectOption(project.id);
  await page.getByText('Reviewed RFQs', { exact: true }).click();
  await page.getByText('Approve scope templates', { exact: true }).click();
  const template = page.getByRole('form', { name: 'Publish RFQ scope template' });
  await template.getByLabel('Approved trade name').fill('Flooring ' + marker);
  await template.getByLabel('Scope template name').fill('Approved floor scope');
  await template
    .getByLabel('Template scope')
    .fill('Provide floor installation labor and material.');
  await template
    .getByLabel('Template approval reason')
    .fill('Reviewed the complete flooring scope.');
  await template.getByRole('button', { name: 'Publish scope template' }).click();

  const title = 'Floor finish RFQ ' + marker;
  const draft = page.getByRole('form', { name: 'Prepare reviewed RFQ' });
  await draft.getByLabel('RFQ title').fill(title);
  await draft.getByLabel('Approved trade scope').selectOption({
    label: 'Flooring ' + marker + ' · Approved floor scope · Revision 1',
  });
  await expect(draft.getByLabel('Work scope')).toHaveValue(
    'Provide floor installation labor and material.',
  );
  await draft.getByLabel('Response deadline').fill('2099-07-10T15:35');
  await draft.getByRole('checkbox', { name: /Original_floor\.pdf/ }).check();
  await draft.getByRole('checkbox', { name: '09 · Flooring', exact: true }).check();
  await draft.getByRole('button', { name: 'Prepare reviewed draft' }).click();
  const saved = page.getByRole('region', { name: title + ' reviewed RFQ' });
  await expect(saved.getByText(/Draft prepared/)).toBeVisible();

  const newer = await api(
    'POST',
    root + '/documents/' + plan.documentSetId + '/versions',
    201,
    {
      filename: 'New floor.pdf',
      revisionNote: 'Updated after the reviewed RFQ draft.',
      contentBase64: second.toString('base64'),
      clientRequestId: randomUUID(),
    },
    1,
  );
  await approve(newer.id);
  await saved
    .getByLabel('Issue review reason')
    .fill('Approved for issue with the original pinned plan.');
  await saved.getByRole('button', { name: 'Freeze reviewed issue' }).click();
  await expect(saved.getByText(/Issue frozen/)).toBeVisible();
  const pinned = saved.getByRole('link', { name: /Revision 1 · Original_floor\.pdf/ });
  await expect(pinned).toHaveAttribute(
    'href',
    root.replace('/enterprise', '/v1/enterprise') + '/document-versions/' + plan.id + '/download',
  );
  const download = page.waitForEvent('download');
  await pinned.click();
  const downloadedPath = await (await download).path();
  expect(await readFile(downloadedPath)).toEqual(first);
  await expect(saved.getByRole('link', { name: /New_floor\.pdf/ })).toHaveCount(0);
  await expect(saved.getByText(/Cost codes 09 · Flooring/)).toBeVisible();
});

test('reviews vendor eligibility and saves a scoped RFQ invitation', async ({ page, baseURL }) => {
  const fixtureDirectory = process.env.E2E_RFQ_SCANNER_FIXTURES;
  test.skip(
    process.env.E2E_ENTERPRISE_DEV !== '1' || !fixtureDirectory,
    'Requires a seeded workspace and the isolated plan scanner fixtures.',
  );
  test.setTimeout(120_000);
  const origin = new URL(baseURL ?? 'http://localhost:3000').origin;
  async function api(
    method: string,
    path: string,
    status: number,
    data?: object,
    revision?: number,
  ) {
    const response = await page.request.fetch('/v1' + path, {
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
  if (!(await api('GET', '/enterprise/status', 200)).enabled)
    await api('PUT', '/enterprise/status', 200, { enabled: true });
  const marker = randomUUID().slice(0, 8);
  const project = await api('POST', '/enterprise/projects', 201, {
    name: 'RFQ invitations ' + marker,
  });
  const root = '/enterprise/projects/' + project.id;
  const trade = 'Finish work ' + marker;
  const template = await api(
    'POST',
    '/enterprise/bidding/scope-templates',
    201,
    {
      tradeId: null,
      trade,
      name: 'Reviewed finish work',
      scope: 'Supply approved labor and materials.',
      reason: 'Verified trade scope.',
      clientRequestId: randomUUID(),
    },
    0,
  );
  const contents = await readFile(join(fixtureDirectory!, 'plan-a.pdf'));
  const plan = await api('POST', root + '/documents', 201, {
    title: 'Finish plan',
    category: 'plans',
    filename: 'Finish_plan.pdf',
    contentBase64: contents.toString('base64'),
    clientRequestId: randomUUID(),
  });
  expect(plan.scanStatus).toBe('clean');
  await api('POST', root + '/document-versions/' + plan.id + '/review', 200, {
    decision: 'approved',
    note: 'Reviewed this plan revision.',
  });
  await api('POST', root + '/purchase-cost-codes', 201, { code: '09', label: 'Finish work' });
  const reviewed = root + '/reviewed-rfqs';
  const options = await api('GET', reviewed + '/options', 200);
  const draft = await api('POST', reviewed, 201, {
    tradeId: template.tradeId,
    templateRevisionId: template.id,
    title: 'Finish invitation ' + marker,
    scope: template.scope,
    dueAt: '2099-07-10T15:35:00.000Z',
    planRevisionIds: [plan.id],
    costCodeIds: [options.costCodes[0].id],
    clientRequestId: randomUUID(),
  });
  const blocked = 'Out-of-region ' + marker;
  await api(
    'POST',
    '/enterprise/bidding/vendors',
    201,
    {
      vendorId: null,
      name: blocked,
      recipientEmail: 'excluded-' + marker + '@example.test',
      tradeIds: [template.tradeId],
      regions: ['US-NY'],
      invitationConsent: false,
      consentReference: '',
      insuranceValidThrough: null,
      insuranceReviewReference: '',
      approvalReason: 'Recorded the current limitations.',
      clientRequestId: randomUUID(),
    },
    0,
  );

  await page.goto('/enterprise/bids');
  await page
    .getByRole('combobox', { name: 'Commercial project', exact: true })
    .selectOption(project.id);
  await page.getByText('Reviewed RFQs', { exact: true }).click();
  await page.getByText('Approve vendor qualifications', { exact: true }).click();
  const profile = page.getByRole('form', { name: 'Approve RFQ vendor' });
  const name = 'Qualified finish vendor ' + marker;
  const email = 'approved-' + marker + '@example.test';
  await profile.getByLabel('Vendor name').fill(name);
  await profile.getByLabel('Invitation email').fill(email);
  await profile.getByRole('checkbox', { name: trade, exact: true }).check();
  await profile.getByLabel('Service regions, separated by commas').fill('US-TX');
  await profile.getByLabel('Insurance valid through').fill('2099-07-10');
  await profile.getByLabel('Insurance review reference').fill('Reviewed fictional COI');
  await profile.getByLabel('Recipient consents to RFQ invitations').check();
  await profile.getByLabel('Consent reference').fill('Recorded test recipient consent');
  await profile
    .getByLabel('Qualification review reason')
    .fill('The approved trade, insurance and consent were reviewed.');
  await profile.getByRole('button', { name: 'Save reviewed qualification' }).click();
  await expect(profile.getByText('Approved qualification revision 1')).toBeVisible();

  const panel = page.getByRole('region', { name: draft.title + ' reviewed RFQ' });
  await panel.getByText('Qualify and invite vendors', { exact: true }).click();
  await panel.getByRole('textbox', { name: 'Procurement region' }).fill('US-TX');
  await panel.getByRole('button', { name: 'Check vendor eligibility' }).click();
  const excluded = panel.getByRole('checkbox', {
    name: new RegExp(blocked + '.*Outside procurement region'),
  });
  await expect(excluded).toBeDisabled();
  const eligible = panel.getByRole('checkbox', { name: name + ' · Eligible', exact: true });
  await eligible.check();
  await panel.getByRole('button', { name: 'Save recipient invitations' }).click();
  const receipts = panel.getByRole('list', { name: 'Saved recipient invitations' });
  await expect(receipts.getByRole('listitem')).toHaveCount(1);
  await expect(receipts).toContainText(name + ' · ' + email);
  await expect(receipts).not.toContainText(blocked);
});

test('sends an approved vendor link and opens the exact plan in a guest browser', async ({
  page,
  browser,
  baseURL,
}) => {
  const fixtureDirectory = process.env.E2E_RFQ_SCANNER_FIXTURES;
  const inboxDirectory = process.env.E2E_RFQ_DELIVERY_INBOX;
  test.skip(
    process.env.E2E_ENTERPRISE_DEV !== '1' || !fixtureDirectory || !inboxDirectory,
    'Requires the isolated PDF scanner and local vendor outbox.',
  );
  test.setTimeout(140_000);
  const origin = new URL(baseURL ?? 'http://localhost:3000').origin;
  async function api(
    method: string,
    path: string,
    status: number,
    data?: object,
    revision?: number,
  ) {
    const response = await page.request.fetch('/v1' + path, {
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
  if (!(await api('GET', '/enterprise/status', 200)).enabled)
    await api('PUT', '/enterprise/status', 200, { enabled: true });
  const marker = randomUUID().slice(0, 8);
  const project = await api('POST', '/enterprise/projects', 201, {
    name: 'Vendor dispatch ' + marker,
  });
  const root = '/enterprise/projects/' + project.id;
  const template = await api(
    'POST',
    '/enterprise/bidding/scope-templates',
    201,
    {
      tradeId: null,
      trade: 'Foundation ' + marker,
      name: 'Foundation scope',
      scope: 'Furnish the foundation per the approved plan.',
      reason: 'Reviewed the procurement scope.',
      clientRequestId: randomUUID(),
    },
    0,
  );
  const planBytes = await readFile(join(fixtureDirectory!, 'plan-a.pdf'));
  const plan = await api('POST', root + '/documents', 201, {
    title: 'Foundation plan',
    category: 'plans',
    filename: 'Foundation.pdf',
    contentBase64: planBytes.toString('base64'),
    clientRequestId: randomUUID(),
  });
  expect(plan.scanStatus).toBe('clean');
  await api('POST', root + '/document-versions/' + plan.id + '/review', 200, {
    decision: 'approved',
    note: 'Reviewed for vendor delivery.',
  });
  await api('POST', root + '/purchase-cost-codes', 201, {
    code: '03',
    label: 'Private cost center',
  });
  const reviewed = root + '/reviewed-rfqs';
  const options = await api('GET', reviewed + '/options', 200);
  const draft = await api('POST', reviewed, 201, {
    tradeId: template.tradeId,
    templateRevisionId: template.id,
    title: 'Foundation RFQ ' + marker,
    scope: template.scope,
    dueAt: '2099-08-10T15:35:00.000Z',
    planRevisionIds: [plan.id],
    costCodeIds: [options.costCodes[0].id],
    clientRequestId: randomUUID(),
  });
  const vendorName = 'Approved foundation team ' + marker;
  const recipient = 'approved-dispatch-' + marker + '@example.test';
  const vendor = await api(
    'POST',
    '/enterprise/bidding/vendors',
    201,
    {
      vendorId: null,
      name: vendorName,
      recipientEmail: recipient,
      tradeIds: [template.tradeId],
      regions: ['US-TX'],
      invitationConsent: true,
      consentReference: 'Reviewed vendor consent.',
      insuranceValidThrough: '2099-08-10',
      insuranceReviewReference: 'Reviewed insurance.',
      approvalReason: 'Approved the recorded vendor qualification.',
      clientRequestId: randomUUID(),
    },
    0,
  );
  const target = reviewed + '/' + draft.packageId;
  await api('POST', target + '/invitations', 201, {
    vendorIds: [vendor.vendorId],
    region: 'US-TX',
    clientRequestId: randomUUID(),
  });
  await api(
    'POST',
    target + '/issue',
    201,
    {
      reason: 'Reviewed the clean plan and document history.',
      clientRequestId: randomUUID(),
    },
    draft.packageRevision,
  );

  await page.goto('/enterprise/bids');
  await page
    .getByRole('combobox', { name: 'Commercial project', exact: true })
    .selectOption(project.id);
  await page.getByText('Reviewed RFQs', { exact: true }).click();
  const panel = page.getByRole('region', { name: draft.title + ' reviewed RFQ' });
  await panel.getByText('Qualify and invite vendors', { exact: true }).click();
  const delivery = panel.getByRole('region', { name: 'RFQ secure delivery' });
  await delivery
    .getByRole('checkbox', { name: vendorName + ' · ' + recipient, exact: true })
    .check();
  await delivery.getByRole('button', { name: 'Send private RFQ links' }).click();
  await expect(delivery.getByText(/Accepted by mail service/)).toBeVisible({ timeout: 30_000 });

  const recordPath = join(inboxDirectory!, recipient + '.json');
  const note = JSON.parse(await readFile(recordPath, 'utf8'));
  const link = note.text.match(/https?:\/\/\S+#rfq=[a-zA-Z0-9_-]+/)?.[0];
  expect(Boolean(link)).toBe(true);
  const guest = await browser.newContext({ baseURL: origin });
  try {
    const visitor = await guest.newPage();
    await visitor.goto(link);
    await expect(visitor.getByRole('heading', { name: draft.title })).toBeVisible();
    await expect(visitor.getByText(template.scope, { exact: true })).toBeVisible();
    await expect(visitor.getByText('Private cost center')).toHaveCount(0);
    const download = visitor.waitForEvent('download');
    await visitor.getByRole('button', { name: 'Download Foundation.pdf' }).click();
    expect(await readFile(await (await download).path())).toEqual(planBytes);
    const answers = visitor.getByRole('region', { name: 'Your quote and receipt history' });
    await answers.getByRole('button', { name: 'Prepare quote' }).click();
    await expect(answers.getByRole('button', { name: 'Add alternate' })).toHaveCount(0);
    const unauthenticated = new URL(link);
    unauthenticated.hash = '';
    await visitor.goto(unauthenticated.toString());
    await expect(visitor.getByText('This RFQ link is unavailable.')).toBeVisible();
  } finally {
    await guest.close();
  }
});

test('preserves private quote revisions, reviews the offer and opens its award receipt', async ({
  page,
  browser,
  baseURL,
}) => {
  const fixtureDirectory = process.env.E2E_RFQ_SCANNER_FIXTURES;
  const inboxDirectory = process.env.E2E_RFQ_DELIVERY_INBOX;
  test.skip(
    process.env.E2E_ENTERPRISE_DEV !== '1' || !fixtureDirectory || !inboxDirectory,
    'Requires the isolated PDF scanner and local vendor outbox.',
  );
  test.setTimeout(140_000);
  const origin = new URL(baseURL ?? 'http://localhost:3000').origin;
  async function api(
    method: string,
    path: string,
    status: number,
    data?: object,
    revision?: number,
  ) {
    const response = await page.request.fetch('/v1' + path, {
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
  if (!(await api('GET', '/enterprise/status', 200)).enabled)
    await api('PUT', '/enterprise/status', 200, { enabled: true });
  const marker = randomUUID().slice(0, 8);
  const project = await api('POST', '/enterprise/projects', 201, {
    name: 'Vendor dispatch ' + marker,
  });
  const root = '/enterprise/projects/' + project.id;
  const template = await api(
    'POST',
    '/enterprise/bidding/scope-templates',
    201,
    {
      tradeId: null,
      trade: 'Foundation ' + marker,
      name: 'Foundation scope',
      scope: 'Furnish the foundation per the approved plan.',
      reason: 'Reviewed the procurement scope.',
      clientRequestId: randomUUID(),
    },
    0,
  );
  const planBytes = await readFile(join(fixtureDirectory!, 'plan-a.pdf'));
  const plan = await api('POST', root + '/documents', 201, {
    title: 'Foundation plan',
    category: 'plans',
    filename: 'Foundation.pdf',
    contentBase64: planBytes.toString('base64'),
    clientRequestId: randomUUID(),
  });
  expect(plan.scanStatus).toBe('clean');
  await api('POST', root + '/document-versions/' + plan.id + '/review', 200, {
    decision: 'approved',
    note: 'Reviewed for vendor delivery.',
  });
  await api('POST', root + '/purchase-cost-codes', 201, {
    code: '03',
    label: 'Private cost center',
  });
  const reviewed = root + '/reviewed-rfqs';
  const options = await api('GET', reviewed + '/options', 200);
  const draft = await api('POST', reviewed, 201, {
    tradeId: template.tradeId,
    templateRevisionId: template.id,
    title: 'Foundation RFQ ' + marker,
    allowAlternates: true,
    siteVisitRequired: true,
    scope: template.scope,
    dueAt: '2099-08-10T15:35:00.000Z',
    planRevisionIds: [plan.id],
    costCodeIds: [options.costCodes[0].id],
    clientRequestId: randomUUID(),
  });
  const vendorName = 'Approved foundation team ' + marker;
  const recipient = 'approved-dispatch-' + marker + '@example.test';
  const vendor = await api(
    'POST',
    '/enterprise/bidding/vendors',
    201,
    {
      vendorId: null,
      name: vendorName,
      recipientEmail: recipient,
      tradeIds: [template.tradeId],
      regions: ['US-TX'],
      invitationConsent: true,
      consentReference: 'Reviewed vendor consent.',
      insuranceValidThrough: '2099-08-10',
      insuranceReviewReference: 'Reviewed insurance.',
      approvalReason: 'Approved the recorded vendor qualification.',
      clientRequestId: randomUUID(),
    },
    0,
  );
  const target = reviewed + '/' + draft.packageId;
  await api('POST', target + '/invitations', 201, {
    vendorIds: [vendor.vendorId],
    region: 'US-TX',
    clientRequestId: randomUUID(),
  });
  await api(
    'POST',
    target + '/issue',
    201,
    {
      reason: 'Reviewed the clean plan and document history.',
      clientRequestId: randomUUID(),
    },
    draft.packageRevision,
  );

  await page.goto('/enterprise/bids');
  await page
    .getByRole('combobox', { name: 'Commercial project', exact: true })
    .selectOption(project.id);
  await page.getByText('Reviewed RFQs', { exact: true }).click();
  const panel = page.getByRole('region', { name: draft.title + ' reviewed RFQ' });
  await panel.getByText('Qualify and invite vendors', { exact: true }).click();
  const delivery = panel.getByRole('region', { name: 'RFQ secure delivery' });
  await delivery
    .getByRole('checkbox', { name: vendorName + ' · ' + recipient, exact: true })
    .check();
  await delivery.getByRole('button', { name: 'Send private RFQ links' }).click();
  await expect(delivery.getByText(/Accepted by mail service/)).toBeVisible({ timeout: 30_000 });

  await test.step('records a reminder override and restores enabled scheduling', async () => {
    await panel.getByText('Deadline reminders', { exact: true }).click();
    const policy = panel.getByRole('form', { name: 'Change deadline reminder policy' });
    const setting = policy.getByLabel('Send reminders before the deadline');
    await expect(setting).toBeChecked();
    await expect(panel.getByRole('list', { name: 'Scheduled reminder receipts' }))
      .toContainText(vendorName + ' · Scheduled');
    await setting.uncheck();
    await policy.getByLabel('Reason').fill('Pause reminders while reviewing this scope.');
    await policy.getByRole('button', { name: 'Save reminder policy' }).click();
    await expect(panel.getByText('Reminders disabled', { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(setting).not.toBeChecked();
    await setting.check();
    await policy.getByLabel('Reason').fill('Resume reminders for qualified recipients.');
    await policy.getByRole('button', { name: 'Save reminder policy' }).click();
    await expect(panel.getByText('Reminders enabled', { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(panel.getByRole('list', { name: 'Reminder policy history' }).getByRole('listitem')).toHaveCount(2);
  });

  const recordPath = join(inboxDirectory!, recipient + '.json');
  const note = JSON.parse(await readFile(recordPath, 'utf8'));
  const link = note.text.match(/https?:\/\/\S+#rfq=[a-zA-Z0-9_-]+/)?.[0];
  expect(Boolean(link)).toBe(true);
  const viewport = page.viewportSize();
  const guest = await browser.newContext({ baseURL: origin, ...(viewport ? { viewport } : {}) });
  try {
    const visitor = await guest.newPage();
    await visitor.goto(link);
    await expect(visitor.getByRole('heading', { name: draft.title })).toBeVisible();
    await expect(visitor.getByText(template.scope, { exact: true })).toBeVisible();
    await expect(visitor.getByText('Private cost center')).toHaveCount(0);
    const download = visitor.waitForEvent('download');
    await visitor.getByRole('button', { name: 'Download Foundation.pdf' }).click();
    expect(await readFile(await (await download).path())).toEqual(planBytes);
    const answers = visitor.getByRole('region', { name: 'Your quote and receipt history' });
    await answers.getByRole('button', { name: 'Prepare quote' }).click();
    const quote = answers.getByRole('form', { name: 'Submit your quote' });
    await test.step('enforces attendance or a waiver for the exact invited vendor', async () => {
      const attendance = quote.getByRole('checkbox', { name: 'I attended the required site visit' });
      await expect(attendance).toBeVisible();
      await expect(attendance).toHaveAttribute('required', '');
      await panel.getByText('Site visit waivers', { exact: true }).click();
      const waiver = panel.getByRole('form', { name: 'Approve site visit waiver' });
      await waiver.getByLabel('Vendor invitation').selectOption({ label: vendorName });
      const reason = 'Verified equivalent plan review with the site superintendent.';
      await waiver.getByLabel('Waiver reason').fill(reason);
      await waiver.getByRole('button', { name: 'Record site visit waiver' }).click();
      await expect(panel.getByText('Site visit waiver recorded.', { exact: true })).toBeVisible();
      await visitor.getByRole('button', { name: 'Check for an approved site visit waiver' }).click();
      await expect(visitor.getByText('Buyer approved a site visit waiver.')).toBeVisible();
      await expect(attendance).toHaveCount(0);
      await expect(visitor.getByText(reason)).toHaveCount(0);
    });
    await quote.getByLabel('Scope code').fill('SLAB');
    await quote.getByLabel('Line description').fill('Foundation labor');
    await quote.getByLabel('Quantity').fill('2');
    await quote.getByLabel('Unit price').fill('12.50');
    await quote.getByLabel('Tax amount').fill('2.00');
    await quote.getByLabel('Lead time in days').fill('9');
    await quote.getByLabel('Quote valid through').fill('2099-08-10');
    await quote.getByLabel('Inclusions, one per line').fill('Authorized foundation scope.');
    await quote.getByLabel('Exclusions, one per line').fill('No excavation.');
    await quote
      .getByLabel('PDF quote attachments')
      .setInputFiles(join(fixtureDirectory!, 'plan-b.pdf'));
    await quote.getByRole('button', { name: 'Submit quote revision' }).click();
    const original = answers.getByText('Revision 1 · USD 27.00', { exact: true });
    await expect(original).toBeVisible();
    await original.click();
    await expect(answers.getByText('Approved site visit waiver', { exact: true })).toBeVisible();
    const originalReceipt = answers
      .locator('details')
      .filter({ hasText: /Revision 1 · USD 27\.00/ })
      .getByText(/Received .* · Receipt /);
    const received = await originalReceipt.textContent();
    await expect(answers.getByRole('button', { name: 'Download plan-b.pdf' })).toBeVisible();
    await answers.getByRole('button', { name: 'Revise latest quote' }).click();
    await expect(quote.getByLabel('Quantity')).toHaveValue('2');
    await quote.getByLabel('Quantity').fill('3');
    await quote.getByRole('button', { name: 'Add alternate' }).click();
    const firstAlternate = quote.getByRole('group', { name: 'Alternate 1', exact: true });
    await firstAlternate.getByLabel('Alternate scope code').fill('STAGING');
    await firstAlternate.getByLabel('Alternate description').fill('Reuse staging panels');
    await firstAlternate.getByLabel('Alternate price adjustment').fill('-35.00');
    await firstAlternate.getByLabel('Alternate lead time in days').fill('2');
    await firstAlternate.getByLabel('Alternate scope inclusion').selectOption('included');
    await quote.getByRole('button', { name: 'Add alternate' }).click();
    const secondAlternate = quote.getByRole('group', { name: 'Alternate 2', exact: true });
    await secondAlternate.getByLabel('Alternate scope code').fill('OPTIONAL');
    await secondAlternate.getByLabel('Alternate description').fill('Optional site cover');

    await quote.getByRole('button', { name: 'Submit quote revision' }).click();
    await expect(answers.getByText('Revision 2 · USD 39.50', { exact: true })).toBeVisible();
    await expect(originalReceipt).toHaveText(received!);
    await answers.getByText('Revision 2 · USD 39.50', { exact: true }).click();
    const ownAlternates = answers.getByRole('list', { name: 'Quoted alternates' });
    await expect(ownAlternates).toContainText('Reuse staging panels');
    await expect(ownAlternates).toContainText('Price unquoted');
    await expect(ownAlternates).toContainText('Included scope');

    await visitor.reload();
    await expect(answers.getByText('Revision 2 · USD 39.50', { exact: true })).toBeVisible();
    await expect(original).toBeVisible();
    await panel.getByText('Vendor response history', { exact: true }).click();
    const staff = panel.getByText(vendorName + ' · Revision 2 · USD 39.50', { exact: true });
    await expect(staff).toBeVisible();
    await staff.click();
    await expect(panel.getByText(/SLAB · Foundation labor · 3 ea/)).toBeVisible();
    const compare = panel.getByRole('button', { name: 'Compare submitted bids' });
    await compare.click();
    const comparison = panel.getByRole('region', { name: 'Normalized bid comparison' });
    await comparison.getByRole('checkbox', { name: /Revision 2/ }).check();
    await comparison.getByRole('button', { name: 'Build comparison' }).click();
    await expect(comparison.getByRole('table')).toBeVisible();
    await expect(comparison.getByRole('row', { name: /^Comparable base/ })).toContainText('37.50');
    await comparison.getByRole('checkbox', { name: /Revision 1/ }).check();
    await comparison.getByRole('button', { name: 'Build comparison' }).click();
    await expect(comparison.getByText(/Normalized quantities differ/)).toHaveCount(2);
    await comparison.getByRole('button', { name: 'Close comparison' }).click();
    await expect(compare).toBeFocused();
    await compare.click();
    await expect(comparison.getByRole('checkbox', { name: /Revision 1/ })).toBeChecked();
    await expect(comparison.getByRole('checkbox', { name: /Revision 2/ })).toBeChecked();

    await comparison.getByRole('button', { name: 'Close comparison' }).click();
    await page.getByText('Approved bid exchange rates', { exact: true }).click();
    const rates = page.getByRole('form', { name: 'Record approved bid exchange rate' });
    const reference = 'Checked finance rate ' + marker;
    await rates.getByLabel('Target currency').fill('JPY');
    await rates.getByLabel('Effective date').fill('2020-01-01');
    await rates.getByLabel('Target units per source unit').fill('152.5');
    await rates.getByLabel('Checked source reference').fill(reference);
    await rates
      .getByLabel('Approval reason')
      .fill('Reviewed the submitted rate against finance evidence.');
    await rates.getByRole('button', { name: 'Record approved exchange rate' }).click();
    await expect(rates.getByRole('status')).toContainText('recorded');
    await compare.click();
    await comparison.getByRole('checkbox', { name: /Revision 1/ }).uncheck();
    await comparison.getByLabel('Comparison currency').fill('JPY');
    await comparison.getByRole('button', { name: 'Build comparison' }).click();
    const converted = comparison.getByRole('row', { name: /^Comparable base/ });
    await expect(converted).toContainText('5,719');
    await expect(converted).toContainText(reference);
    await expect(comparison.getByRole('row', { name: /^Quoted source base/ })).toContainText(
      '37.50',
    );
    const pricedAlternates = comparison.getByRole('row', { name: /^Alternates/ });
    await expect(pricedAlternates).toContainText('Reuse staging panels');
    await expect(pricedAlternates).toContainText('Optional site cover');
    await expect(pricedAlternates).toContainText('Included scope');
    await expect(comparison.getByText(/OPTIONAL · Alternate price unquoted/)).toBeVisible();

    await comparison.getByRole('button', { name: 'Close comparison' }).click();
    await panel.getByRole('button', { name: 'Prepare responsiveness review' }).click();
    await expect(panel.getByText('Prepared for responsiveness review.')).toBeVisible();
    await panel.getByRole('button', { name: 'Open responsiveness review' }).click();
    const native = page.getByRole('region', { name: 'Selected bid package details' });
    const exactQuote = native.locator('li[id^="bid-quote-"]').filter({ hasText: vendorName });
    await expect(exactQuote).toBeFocused();
    await exactQuote.getByRole('button', { name: 'Review responsiveness' }).click();
    for (const criterion of ['scope', 'schedule', 'qualifications']) {
      await native.locator('select[name="' + criterion + '"]').selectOption('meets');
      await native
        .locator('textarea[name="' + criterion + 'Evidence"]')
        .fill('Confirmed against the submitted vendor revision.');
    }
    await native.getByLabel('Responsiveness decision').selectOption('responsive');
    await native
      .getByLabel('Review rationale')
      .fill('The current scope and qualifications satisfy this request.');
    await native.getByRole('button', { name: 'Save responsiveness review' }).click();
    await expect(native.getByText(/Responsive · Review at revision/)).toBeVisible();
    await expect(native.getByText(/ · Awarded/)).toHaveCount(0);

    const nativePath = root + '/bid-packages/' + draft.packageId;
    const evaluated = await api('GET', nativePath, 200);
    const [reviewedQuote] = evaluated.quotes;
    const revision = evaluated.package.revision;
    const budgetPath = root + '/budget';
    const { asOf } = await api('GET', budgetPath, 200);
    const budget = await api('POST', budgetPath, 201, {
      currency: 'USD', effectiveOn: asOf, clientRequestId: randomUUID(),
    }, 0);
    const version = budgetPath + '/' + budget.id;
    await api('POST', version + '/lines', 201, {
      currency: 'USD', costCodeId: options.costCodes[0].id, amountMinor: 100_000,
      description: 'Foundation allowance', unit: 'lump_sum', phase: 'Foundation',
      fundingSource: 'Approved project cost plan', clientRequestId: randomUUID(),
    }, 1);
    await api('POST', version + '/approval', 201, {
      reason: 'Approved the planned foundation budget.', clientRequestId: randomUUID(),
    }, 2);
    const approval = await api('POST', nativePath + '/award-approvals', 201, {
      responseRevisionId: reviewedQuote.id, costCodeId: options.costCodes[0].id,
      reason: 'Reviewed the qualified revision against allocated funds.', clientRequestId: randomUUID(),
    }, revision);
    const internalReason = 'Selected after a private procurement review.';
    await api('POST', nativePath + '/decision', 200, {
      quoteId: reviewedQuote.id, approvalId: approval.id, note: internalReason,
    }, revision);
    if (process.env.E2E_RFQ_OUTCOME_NOTICES === '1') {
      const noticePath = join(inboxDirectory!, recipient + '.outcome.json');
      await expect.poll(async () => {
        const receipt = await api('GET', target + '/responses', 200);
        return receipt.items.find((item: { revision: number }) => item.revision === 2)
          ?.awardOutcome?.notification;
      }, { timeout: 30_000 }).toBe('confirmed');
      const notice = JSON.parse(await readFile(noticePath, 'utf8'));
      expect(notice).toMatchObject({
        to: recipient, subject: 'A decision is available for your RFQ response',
      });
      expect(notice.text).toContain(link);
      expect(notice.text).not.toContain(internalReason);
    }
    await visitor.reload();
    await expect(visitor.getByText('Your quote was selected.')).toBeVisible();
    await expect(visitor.getByText(/Quote revision 2 · Decision recorded/)).toBeVisible();
    await expect(visitor.getByText(internalReason)).toHaveCount(0);

    const unauthenticated = new URL(link);
    unauthenticated.hash = '';
    await visitor.goto(unauthenticated.toString());
    await expect(visitor.getByText('This RFQ link is unavailable.')).toBeVisible();
  } finally {
    await guest.close();
  }
});

test('asks a private vendor question and checks the recorded deadline extension', async ({
  page,
  browser,
  baseURL,
}) => {
  const fixtureDirectory = process.env.E2E_RFQ_SCANNER_FIXTURES;
  const inboxDirectory = process.env.E2E_RFQ_DELIVERY_INBOX;
  test.skip(
    process.env.E2E_ENTERPRISE_DEV !== '1' || !fixtureDirectory || !inboxDirectory,
    'Requires the isolated PDF scanner and local vendor outbox.',
  );
  test.setTimeout(140_000);
  const origin = new URL(baseURL ?? 'http://localhost:3000').origin;
  async function api(
    method: string,
    path: string,
    status: number,
    data?: object,
    revision?: number,
  ) {
    const response = await page.request.fetch('/v1' + path, {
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
  if (!(await api('GET', '/enterprise/status', 200)).enabled)
    await api('PUT', '/enterprise/status', 200, { enabled: true });
  const marker = randomUUID().slice(0, 8);
  const project = await api('POST', '/enterprise/projects', 201, {
    name: 'Vendor dispatch ' + marker,
  });
  const root = '/enterprise/projects/' + project.id;
  const template = await api(
    'POST',
    '/enterprise/bidding/scope-templates',
    201,
    {
      tradeId: null,
      trade: 'Foundation ' + marker,
      name: 'Foundation scope',
      scope: 'Furnish the foundation per the approved plan.',
      reason: 'Reviewed the procurement scope.',
      clientRequestId: randomUUID(),
    },
    0,
  );
  const planBytes = await readFile(join(fixtureDirectory!, 'plan-a.pdf'));
  const plan = await api('POST', root + '/documents', 201, {
    title: 'Foundation plan',
    category: 'plans',
    filename: 'Foundation.pdf',
    contentBase64: planBytes.toString('base64'),
    clientRequestId: randomUUID(),
  });
  expect(plan.scanStatus).toBe('clean');
  await api('POST', root + '/document-versions/' + plan.id + '/review', 200, {
    decision: 'approved',
    note: 'Reviewed for vendor delivery.',
  });
  await api('POST', root + '/purchase-cost-codes', 201, {
    code: '03',
    label: 'Private cost center',
  });
  const reviewed = root + '/reviewed-rfqs';
  const options = await api('GET', reviewed + '/options', 200);
  const draft = await api('POST', reviewed, 201, {
    tradeId: template.tradeId,
    templateRevisionId: template.id,
    title: 'Foundation RFQ ' + marker,
    scope: template.scope,
    dueAt: '2099-08-10T15:35:00.000Z',
    planRevisionIds: [plan.id],
    costCodeIds: [options.costCodes[0].id],
    clientRequestId: randomUUID(),
  });
  const vendorName = 'Approved foundation team ' + marker;
  const recipient = 'approved-dispatch-' + marker + '@example.test';
  const vendor = await api(
    'POST',
    '/enterprise/bidding/vendors',
    201,
    {
      vendorId: null,
      name: vendorName,
      recipientEmail: recipient,
      tradeIds: [template.tradeId],
      regions: ['US-TX'],
      invitationConsent: true,
      consentReference: 'Reviewed vendor consent.',
      insuranceValidThrough: '2099-08-12',
      insuranceReviewReference: 'Reviewed insurance.',
      approvalReason: 'Approved the recorded vendor qualification.',
      clientRequestId: randomUUID(),
    },
    0,
  );
  const target = reviewed + '/' + draft.packageId;
  await api('POST', target + '/invitations', 201, {
    vendorIds: [vendor.vendorId],
    region: 'US-TX',
    clientRequestId: randomUUID(),
  });
  await api(
    'POST',
    target + '/issue',
    201,
    {
      reason: 'Reviewed the clean plan and document history.',
      clientRequestId: randomUUID(),
    },
    draft.packageRevision,
  );

  await page.goto('/enterprise/bids');
  await page
    .getByRole('combobox', { name: 'Commercial project', exact: true })
    .selectOption(project.id);
  await page.getByText('Reviewed RFQs', { exact: true }).click();
  const panel = page.getByRole('region', { name: draft.title + ' reviewed RFQ' });
  await panel.getByText('Qualify and invite vendors', { exact: true }).click();
  const delivery = panel.getByRole('region', { name: 'RFQ secure delivery' });
  await delivery
    .getByRole('checkbox', { name: vendorName + ' · ' + recipient, exact: true })
    .check();
  await delivery.getByRole('button', { name: 'Send private RFQ links' }).click();
  await expect(delivery.getByText(/Accepted by mail service/)).toBeVisible({ timeout: 30_000 });

  const recordPath = join(inboxDirectory!, recipient + '.json');
  const note = JSON.parse(await readFile(recordPath, 'utf8'));
  const link = note.text.match(/https?:\/\/\S+#rfq=[a-zA-Z0-9_-]+/)?.[0];
  expect(Boolean(link)).toBe(true);
  const viewport = page.viewportSize();
  const guest = await browser.newContext({ baseURL: origin, ...(viewport ? { viewport } : {}) });
  try {
    const visitor = await guest.newPage();
    await visitor.goto(link);
    await expect(visitor.getByRole('heading', { name: draft.title })).toBeVisible();
    await expect(visitor.getByText(template.scope, { exact: true })).toBeVisible();
    await expect(visitor.getByText('Private cost center')).toHaveCount(0);
    const download = visitor.waitForEvent('download');
    await visitor.getByRole('button', { name: 'Download Foundation.pdf' }).click();
    expect(await readFile(await (await download).path())).toEqual(planBytes);
    const answers = visitor.getByRole('region', { name: 'Your quote and receipt history' });
    await answers.getByRole('button', { name: 'Prepare quote' }).click();
    const quote = answers.getByRole('form', { name: 'Submit your quote' });
    await quote.getByLabel('Scope code').fill('SLAB');
    await quote.getByLabel('Line description').fill('Foundation labor');
    await quote.getByLabel('Quantity').fill('2');
    await quote.getByLabel('Unit price').fill('12.50');
    await quote.getByLabel('Tax amount').fill('2.00');
    await quote.getByLabel('Lead time in days').fill('9');
    await quote.getByLabel('Quote valid through').fill('2099-08-10');
    await quote.getByLabel('Inclusions, one per line').fill('Authorized foundation scope.');
    await quote.getByLabel('Exclusions, one per line').fill('No excavation.');
    await quote
      .getByLabel('PDF quote attachments')
      .setInputFiles(join(fixtureDirectory!, 'plan-b.pdf'));
    await quote.getByRole('button', { name: 'Submit quote revision' }).click();
    const original = answers.getByText('Revision 1 · USD 27.00', { exact: true });
    await expect(original).toBeVisible();
    await original.click();
    const originalReceipt = answers
      .locator('details')
      .filter({ hasText: /Revision 1 · USD 27\.00/ })
      .getByText(/Received .* · Receipt /);
    const received = await originalReceipt.textContent();
    await expect(answers.getByRole('button', { name: 'Download plan-b.pdf' })).toBeVisible();
    await answers.getByRole('button', { name: 'Revise latest quote' }).click();
    await expect(quote.getByLabel('Quantity')).toHaveValue('2');
    await quote.getByLabel('Quantity').fill('3');
    await quote.getByRole('button', { name: 'Submit quote revision' }).click();
    await expect(answers.getByText('Revision 2 · USD 39.50', { exact: true })).toBeVisible();
    await expect(originalReceipt).toHaveText(received!);
    await visitor.reload();
    await expect(answers.getByText('Revision 2 · USD 39.50', { exact: true })).toBeVisible();
    await expect(original).toBeVisible();
    await panel.getByText('Vendor response history', { exact: true }).click();
    const staff = panel.getByText(vendorName + ' · Revision 2 · USD 39.50', { exact: true });
    await expect(staff).toBeVisible();
    await staff.click();
    await expect(panel.getByText(/SLAB · Foundation labor · 3 ea/)).toBeVisible();

    await panel.getByText('RFQ clarifications', { exact: true }).click();
    const clarification = panel.getByRole('form', { name: 'Request RFQ clarification' });
    await clarification
      .getByRole('combobox', { name: 'Vendor', exact: true })
      .selectOption({ label: vendorName });
    await clarification
      .getByRole('combobox', { name: 'Quote revision' })
      .selectOption({ label: 'Revision 2' });
    const question = 'Can the crew use the north entry?';
    await clarification.getByLabel('Private question').fill(question);
    await clarification.getByRole('button', { name: 'Send private question' }).click();
    const buyerThread = panel.getByRole('article', { name: question });
    await expect(buyerThread.getByText('Private clarification', { exact: true })).toBeVisible();
    await clarification.getByRole('combobox', { name: 'Visibility' }).selectOption('all');
    await clarification
      .getByLabel('Publication review reason')
      .fill('Reviewed this general guidance for publication.');
    await clarification.getByLabel(/I reviewed this message/).check();
    const guidance = 'Allow for unloading at the marked staging area.';
    await clarification.getByLabel('Shared vendor-neutral guidance').fill(guidance);
    await clarification.getByRole('button', { name: 'Publish shared clarification' }).click();
    await expect(panel.getByRole('article', { name: guidance })).toBeVisible();

    await visitor.reload();
    const portalClarifications = visitor.getByRole('region', { name: 'RFQ clarifications' });
    const privateThread = portalClarifications.getByRole('article', { name: question });
    await expect(privateThread.getByText(question, { exact: true })).toBeVisible();
    const sharedThread = portalClarifications.getByRole('article', { name: guidance });
    await expect(sharedThread.getByText(guidance, { exact: true })).toBeVisible();
    await expect(sharedThread.getByRole('button', { name: 'Write a private reply' })).toHaveCount(
      0,
    );
    await privateThread.getByRole('button', { name: 'Write a private reply' }).click();
    const answer = 'We will confirm the north entry with the site lead.';
    await privateThread.getByLabel('Private reply').fill(answer);
    await privateThread.getByRole('button', { name: 'Send private reply' }).click();
    await expect(privateThread.getByText(answer, { exact: true })).toBeVisible();
    await page.reload();
    await page
      .getByRole('combobox', { name: 'Commercial project', exact: true })
      .selectOption(project.id);
    await page.getByText('Reviewed RFQs', { exact: true }).click();
    await panel.getByText('RFQ clarifications', { exact: true }).click();
    await expect(buyerThread.getByText(answer, { exact: true })).toBeVisible();

    await portalClarifications
      .getByRole('button', { name: 'Request private clarification' })
      .click();
    const askBuyer = portalClarifications.getByRole('form', { name: 'Ask the buyer privately' });
    const vendorQuestion = 'Can the crew get a staging diagram before delivery?';
    await askBuyer.getByLabel('Question for the buyer').fill(vendorQuestion);
    await askBuyer.getByRole('button', { name: 'Send private question' }).click();
    await expect(portalClarifications.getByRole('article', { name: vendorQuestion })).toContainText(
      'Vendor question',
    );
    await page.reload();
    await page
      .getByRole('combobox', { name: 'Commercial project', exact: true })
      .selectOption(project.id);
    await page.getByText('Reviewed RFQs', { exact: true }).click();
    await panel.getByText('RFQ clarifications', { exact: true }).click();
    await expect(panel.getByRole('article', { name: vendorQuestion })).toContainText(vendorName);

    await panel.getByText('Response deadline', { exact: true }).click();
    await panel.getByRole('button', { name: 'Extend response deadline' }).click();
    const extension = panel.getByRole('form', { name: 'Extend RFQ response deadline' });
    const newDeadline = '2099-08-11T12:30';
    const extendedIso = await page.evaluate((value) => new Date(value).toISOString(), newDeadline);
    const extensionReason = 'Buyer approved extra time for all invited vendors.';
    await extension.getByLabel('New response deadline').fill(newDeadline);
    await extension.getByLabel('Extension reason').fill(extensionReason);
    await extension.getByRole('button', { name: 'Record deadline extension' }).click();
    const extensionHistory = panel.getByRole('list', { name: 'Recorded deadline extensions' });
    await expect(extensionHistory.getByText(extensionReason, { exact: false })).toBeVisible();
    await expect(extensionHistory.locator('time')).toHaveAttribute('datetime', extendedIso);
    await visitor.reload();
    await expect(visitor.locator('time[datetime="' + extendedIso + '"]')).toBeVisible();
    await expect(visitor.getByRole('button', { name: 'Revise latest quote' })).toBeVisible();
    await expect(visitor.getByText(extensionReason, { exact: true })).toHaveCount(0);

    const unauthenticated = new URL(link);
    unauthenticated.hash = '';
    await visitor.goto(unauthenticated.toString());
    await expect(visitor.getByText('This RFQ link is unavailable.')).toBeVisible();
  } finally {
    await guest.close();
  }
});
