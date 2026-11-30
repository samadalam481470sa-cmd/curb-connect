import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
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

test('records the budget approval and exclusive outcome for a structured bid', async ({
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
          sourceCurrency: 'USD',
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
          alternates: [],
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
    await page.getByRole('button', { name: new RegExp(title) }).click();
    await page.getByRole('combobox', { name: 'Award decision' }).selectOption(first.id);
    const record = page.getByRole('button', { name: 'Record final decision' });
    await expect(record).toBeDisabled();
    const approval = page.getByRole('region', { name: 'Bid award approval' });
    const form = approval.getByRole('form', { name: 'Record award approval' });
    await form.getByRole('combobox', { name: 'Budget cost code' }).selectOption(code.id);
    await form
      .getByLabel('Approval reason')
      .fill('Checked the current approved $1,000 scope allowance.');
    await form.getByRole('button', { name: 'Record award approval' }).click();
    await expect(approval.getByText('$1,000.00', { exact: true })).toBeVisible();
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
      const deliveryAddressId = await delivery.inputValue();
      await order.getByRole('combobox', { name: 'Purchase cost code' }).selectOption('09');
      await copyLines.check();
      await order.getByRole('button', { name: 'Create draft purchase order' }).click();
      const lines = order.getByRole('table', { name: 'Approved award line items' });
      await expect(
        lines.getByRole('rowheader', { name: 'FLR · Installed finish', exact: true }),
      ).toBeVisible();
      await expect(
        lines
          .getByRole('row')
          .filter({ hasText: 'Approved total' })
          .getByText('$450.00', { exact: true }),
      ).toBeVisible();
      const result = await api('GET', path + '/purchase-order', 200);
      expect(result.order).toMatchObject({
        deliveryAddressId,
        status: 'draft',
        amountMinor: 45000,
        awardSource: {
          awardId: saved.package.award.id,
          quoteRevisionId: first.id,
          totalMinor: '45000',
        },
      });
      await order.getByRole('button', { name: 'Review and issue' }).click();
      await order.getByRole('button', { name: 'Issue purchase order' }).click();
      await expect(order.getByText('Issued · $450.00', { exact: true })).toBeVisible();
    });
  } finally {
    if (!suite.enabled) await api('PUT', '/enterprise/status', 200, { enabled: false });
  }
});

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
