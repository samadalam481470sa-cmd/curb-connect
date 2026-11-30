import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { pdfFromPages } from '../../api/test/fixtures/plan-pdf';
import { chooseDevIdentity } from './dev-identity';

test.use({ serviceWorkers: 'block' });

test('creates a blank commercial estimate and preserves approved quantities on the project route', async ({
  page,
  baseURL,
}) => {
  test.skip(
    process.env.E2E_ENTERPRISE_DEV !== '1',
    'Requires the seeded local development identity provider.',
  );
  test.setTimeout(60_000);
  const origin = new URL(baseURL ?? 'http://localhost:3000').origin;
  const headers = { origin };
  await page.goto('/v1/auth/login/dev?returnTo=%2Fenterprise%2Festimating');
  await page.waitForURL('**/enterprise/estimating');
  await expect(page.getByRole('navigation', { name: 'Enterprise Suite modules' })).toBeVisible();
  const status = await page.request.get('/v1/enterprise/status');
  expect(status.status()).toBe(200);
  const wasEnabled = (await status.json()).enabled === true;
  if (!wasEnabled) {
    await page.getByRole('button', { name: 'Enable isolated Enterprise Suite' }).click();
  }
  await expect(page.getByRole('button', { name: 'Disable access', exact: true })).toBeVisible();
  try {
    await page
      .getByRole('textbox', { name: 'New commercial project name' })
      .fill('Estimate browser fixture ' + randomUUID());
    await page.getByRole('textbox', { name: 'Original contract amount in dollars' }).fill('2500');
    const [projectResponse] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/v1/enterprise/projects' &&
          response.request().method() === 'POST',
      ),
      page.getByRole('button', { name: 'Add project', exact: true }).click(),
    ]);
    expect(projectResponse.status(), await projectResponse.text()).toBe(201);
    const project = await projectResponse.json();
    const picker = page.getByRole('combobox', { name: 'Commercial project', exact: true });
    await expect(picker).toHaveValue(project.id);
    await page.getByRole('link', { name: 'Open project estimate workspace' }).click();
    await expect(page).toHaveURL(new RegExp('/enterprise/projects/' + project.id + '/estimate$'));
    const workspace = page.getByRole('region', { name: 'Commercial estimates' });
    await expect(workspace.getByText('No estimates for this project yet.')).toBeVisible();
    await workspace.getByLabel('Estimate title').fill('Canopy quantity schedule');
    await workspace.getByLabel('Currency code').fill('CAD');
    await workspace.getByLabel('Quantity decimal places').fill('4');
    await workspace.getByRole('button', { name: 'Create blank draft' }).click();

    const detail = workspace.getByRole('region', { name: 'Estimate detail' });
    await expect(detail.getByRole('heading', { name: 'Canopy quantity schedule' })).toBeVisible();
    await expect(
      detail.getByText('Draft · Revision 1 · CAD · 4 quantity decimal places'),
    ).toBeVisible();
    await detail.getByLabel('Line description').fill('Canopy decking');
    await detail.getByLabel('Measurement unit').selectOption('sq_yd');
    await detail.getByLabel('Manual quantity (optional)').fill('12.5000');
    await detail.getByLabel('Unit price (CAD, optional)').fill('25.00');
    await detail.getByRole('button', { name: 'Add estimate line' }).click();
    await expect(detail.getByRole('row', { name: /Canopy decking.*12\.5.*sq yd/ })).toBeVisible();

    await detail
      .getByLabel('Quantity approval reason')
      .fill('Checked the recorded canopy quantity.');
    await detail.getByRole('button', { name: 'Approve quantity revision' }).click();
    await expect(detail.getByText(/Approved quantity revision · Revision 1/)).toBeVisible();
    await expect(detail.getByRole('button', { name: 'Add estimate line' })).toHaveCount(0);
    await page.reload();
    await expect(
      detail.getByText('Approval reason · Checked the recorded canopy quantity.'),
    ).toBeVisible();
    await expect(detail.getByRole('row', { name: /Canopy decking.*12\.5.*sq yd/ })).toBeVisible();

    await test.step('Create a new draft and reopen the unchanged approved estimate', async () => {
      await detail.getByText('Revise estimate', { exact: true }).click();
      await detail
        .getByLabel('Reason for the new revision')
        .fill('Allow a different surface finish.');
      await detail.getByRole('button', { name: 'Create draft revision' }).click();
      await expect(
        detail.getByText('Draft · Revision 2 · CAD · 4 quantity decimal places'),
      ).toBeVisible();
      await expect(
        detail.getByText('Revision reason · Allow a different surface finish.'),
      ).toBeVisible();
      await expect(detail.getByRole('row', { name: /Canopy decking.*12\.5.*sq yd/ })).toBeVisible();
      const revision = workspace.getByRole('combobox', { name: 'Estimate revision', exact: true });
      await revision.selectOption({ label: 'Canopy quantity schedule · 1 · approved' });
      await expect(
        detail.getByText('Approval reason · Checked the recorded canopy quantity.'),
      ).toBeVisible();
      await expect(detail.getByRole('row', { name: /Canopy decking.*12\.5.*sq yd/ })).toBeVisible();
      await expect(detail.getByRole('button', { name: 'Add estimate line' })).toHaveCount(0);
    });

    await test.step('Compare a changed unit price and scope with the approved values', async () => {
      const revision = workspace.getByRole('combobox', { name: 'Estimate revision', exact: true });
      await revision.selectOption({ label: 'Canopy quantity schedule · 2 · draft' });
      await detail.getByRole('button', { name: 'Edit Canopy decking', exact: true }).click();
      const edit = detail.getByRole('form', { name: 'Edit estimate line' });
      await edit.getByLabel('Line description').fill('Reinforced canopy decking');
      await edit.getByLabel('Manual quantity (optional)').fill('14.5');
      await edit.getByLabel('Unit price (CAD, optional)').fill('28.75');
      await edit
        .getByLabel('Reason for the line changes')
        .fill('Use reinforced boards and a longer deck span.');
      await edit.getByRole('button', { name: 'Save line changes' }).click();
      await expect(
        detail.getByRole('row', { name: /Reinforced canopy decking.*CAD 416\.88/ }),
      ).toBeVisible();
      await detail.getByText('Compare with source revision', { exact: true }).click();
      const comparison = detail.getByRole('region', { name: 'Revision comparison' });
      await expect(comparison.getByRole('columnheader', { name: 'Revision 1' })).toBeVisible();
      await expect(comparison.getByRole('columnheader', { name: 'Revision 2' })).toBeVisible();
      await expect(comparison.getByText('Unit price · CAD 25.00')).toBeVisible();
      await expect(comparison.getByText('Unit price · CAD 28.75')).toBeVisible();
      await expect(comparison.getByText('Extended cost · CAD 416.88')).toBeVisible();
      await expect(
        comparison.getByText('Use reinforced boards and a longer deck span.'),
      ).toBeVisible();
      await revision.selectOption({ label: 'Canopy quantity schedule · 1 · approved' });
      await expect(
        detail.getByRole('row', { name: /Canopy decking.*CAD 25\.00.*CAD 312\.50/ }),
      ).toBeVisible();
    });
  } finally {
    if (!wasEnabled)
      await page.request.put('/v1/enterprise/status', { headers, data: { enabled: false } });
  }
});

test('imports a current approved takeoff from the estimate and applies each mapping once', async ({
  page,
  baseURL,
}) => {
  test.skip(
    process.env.E2E_ENTERPRISE_DEV !== '1',
    'Requires the seeded local development identity provider.',
  );
  test.setTimeout(60_000);
  const headers = { origin: new URL(baseURL ?? 'http://localhost:3000').origin };
  await page.goto('/v1/auth/login/dev?returnTo=%2Fenterprise%2Festimating');
  await page.waitForURL('**/enterprise/estimating');
  await expect(page.getByRole('navigation', { name: 'Enterprise Suite modules' })).toBeVisible();
  const status = await page.request.get('/v1/enterprise/status');
  expect(status.status()).toBe(200);
  const wasEnabled = (await status.json()).enabled === true;
  if (!wasEnabled) {
    await page.getByRole('button', { name: 'Enable isolated Enterprise Suite' }).click();
  }
  await expect(page.getByRole('button', { name: 'Disable access', exact: true })).toBeVisible();
  async function create(path: string, data: object, revision?: number) {
    const response = await page.request.post(path, {
      headers: revision === undefined ? headers : { ...headers, 'if-match': '"' + revision + '"' },
      data,
    });
    expect(response.status(), await response.text()).toBe(201);
    return response.json();
  }
  try {
    const project = await create('/v1/enterprise/projects', {
      name: 'Approved import browser fixture ' + randomUUID(),
      originalContractMinor: 100000,
    });
    const root = '/v1/enterprise/projects/' + project.id;
    const drawing = await create(root + '/documents', {
      title: 'Canopy measurement drawing',
      filename: 'canopy-reviewed.pdf',
      category: 'plans',
      contentBase64: Buffer.from(pdfFromPages([{ width: 600, height: 600 }])).toString('base64'),
      clientRequestId: randomUUID(),
    });
    const takeoff = await create(root + '/takeoff/plan-sets', {
      title: 'Canopy transfer drawings',
      revisionLabel: 'B',
      versionIds: [drawing.id],
      clientRequestId: randomUUID(),
    });
    const planPath = root + '/takeoff/plan-sets/' + takeoff.id;
    const plan = await page.request.get(planPath);
    expect(plan.status()).toBe(200);
    const sheet = planPath + '/sheets/' + (await plan.json()).sheets[0].id;
    const calibrationPath = sheet + '/calibration';
    const input = {
      pointA: { x: 0, y: 0 },
      pointB: { x: 100, y: 0 },
      knownLength: 10,
      unit: 'ft',
      verification: { pointA: { x: 0, y: 10 }, pointB: { x: 250, y: 10 }, knownLength: 25 },
    };
    async function calibrationFor(scaleRevision: number) {
      if (scaleRevision === 0) {
        const saved = await create(calibrationPath, { ...input, clientRequestId: randomUUID() }, 0);
        return saved.id;
      }
      const requests = calibrationPath + '/change-requests';
      const proposed = await create(
        requests,
        {
          input,
          reason: 'Use the checked reference for the next measurement.',
          clientRequestId: randomUUID(),
        },
        scaleRevision,
      );
      const decision = await page.request.post(requests + '/' + proposed.id + '/decide', {
        headers: { ...headers, 'if-match': '"1"' },
        data: { decision: 'approved', reason: 'Verified the reference and the secondary check.' },
      });
      expect(decision.status(), await decision.text()).toBe(200);
      return (await decision.json()).appliedCalibrationId;
    }
    async function approveArea(scaleRevision: number, height: number) {
      const area = await create(sheet + '/areas', {
        calibrationId: await calibrationFor(scaleRevision),
        holes: [],
        exterior: [
          { x: 10, y: 20 },
          { x: 110, y: 20 },
          { x: 110, y: 20 + height },
          { x: 10, y: 20 + height },
        ],
        clientRequestId: randomUUID(),
      });
      const reviews = sheet + '/measurements/area/' + area.id + '/reviews';
      const review = await create(
        reviews,
        {
          note: 'Compare the exterior against the current drawing.',
          clientRequestId: randomUUID(),
        },
        1,
      );
      const approval = await page.request.post(reviews + '/' + review.id + '/decide', {
        headers: { ...headers, 'if-match': '"1"' },
        data: { decision: 'approved', note: 'Confirmed the area and check measurement.' },
      });
      expect(approval.status(), await approval.text()).toBe(200);
      return review;
    }
    const stale = await approveArea(0, 80);
    const active = await approveArea(1, 120);
    const draft = await create(root + '/estimates', {
      title: 'Canopy material takeoff',
      currency: 'USD',
      quantityPrecision: 4,
      clientRequestId: randomUUID(),
    });
    const estimate = root + '/estimates/' + draft.id;
    await create(
      estimate + '/lines',
      {
        description: 'Canopy covering',
        unit: 'sq_yd',
        quantity: null,
        clientRequestId: randomUUID(),
      },
      1,
    );

    await page.goto('/enterprise/projects/' + project.id + '/estimate');
    const detail = page.getByRole('region', { name: 'Estimate detail' });
    await detail.getByText('Import takeoff quantities', { exact: true }).click();
    const importPanel = detail.getByRole('region', { name: 'Import reviewed takeoff quantities' });
    const dropdown = importPanel.getByLabel('Approved takeoff measurement');
    await expect(dropdown.getByRole('option', { name: /120 sq ft/ })).toHaveCount(1);
    await expect(dropdown.locator('option[value="' + stale.id + '"]')).toHaveCount(0);
    await dropdown.selectOption(active.id);
    const transfer = importPanel.getByRole('region', { name: 'Transfer takeoff quantity' });
    await transfer.getByRole('checkbox', { name: /Canopy covering/ }).check();
    await transfer.getByRole('button', { name: 'Preview quantity transfer' }).click();
    await expect(transfer.getByText(/Before rounding · 13\.3333333333/)).toBeVisible();
    await expect(transfer.getByText('Quantity to save · 13.3333 sq yd')).toBeVisible();
    await transfer.getByRole('button', { name: 'Confirm quantity transfer' }).click();
    await expect(
      detail.getByRole('row', { name: /Canopy covering.*13\.3333.*Reviewed takeoff/ }),
    ).toBeVisible();

    await transfer.getByRole('checkbox', { name: /Canopy covering/ }).check();
    await transfer.getByRole('button', { name: 'Preview quantity transfer' }).click();
    await expect(transfer.getByText('This reviewed quantity is already linked.')).toBeVisible();
    await transfer.getByRole('button', { name: 'Confirm quantity transfer' }).click();
    await expect(transfer.getByText('This reviewed quantity was already linked.')).toBeVisible();
    const saved = await page.request.get(estimate);
    expect(saved.status()).toBe(200);
    expect(await saved.json()).toMatchObject({
      revision: 3,
      lines: [{ quantity: '13.3333', sourceReviewId: active.id }],
    });
  } finally {
    if (!wasEnabled)
      await page.request.put('/v1/enterprise/status', { headers, data: { enabled: false } });
  }
});

test('opens the saved estimate template and labor assumptions after a newer approval', async ({
  page,
  baseURL,
}) => {
  test.skip(process.env.E2E_ENTERPRISE_DEV !== '1', 'Requires the seeded development company.');
  test.setTimeout(80_000);
  const origin = new URL(baseURL ?? 'http://localhost:3000').origin;
  await page.goto('/v1/auth/login/dev?returnTo=%2Fenterprise%2Festimating');
  if (process.env.FIELDPRO_E2E_EVIDENCE_ACTORS === '1') {
    await chooseDevIdentity(page, 'demo-roof-owner');
  }
  await page.waitForURL('**/enterprise/estimating');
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

  const status = await api('GET', '/enterprise/status', 200);
  if (!status.enabled) {
    await page.getByRole('button', { name: 'Enable isolated Enterprise Suite' }).click();
  }
  await expect(page.getByRole('button', { name: 'Disable access', exact: true })).toBeVisible();
  try {
    const token = randomUUID().slice(0, 8);
    const project = await api('POST', '/enterprise/projects', 201, {
      name: 'Template scope ' + token,
      originalContractMinor: 200_000,
    });
    const template = await api('POST', '/estimate-templates', 201, {
      name: 'Framing template ' + token,
      budgetLines: [{ costCode: '06', label: 'Original framing scope', budgetMinor: 220_000 }],
    });
    const approve = (revision: number, laborAssumptions: string) =>
      api(
        'POST',
        '/enterprise/sales/estimate-templates/approval',
        201,
        {
          sourceTemplateId: template.id,
          laborAssumptions,
          reason: 'Checked this framing scope.',
          clientRequestId: randomUUID(),
        },
        revision,
      );
    const initial = await approve(0, 'Two-person framing crew.');
    const route = '/enterprise/projects/' + project.id + '/estimate';
    await page.goto(route);
    const workspace = page.getByRole('region', { name: 'Commercial estimates' });
    const form = workspace.getByRole('form', { name: 'Create estimate draft' });
    await form.getByLabel('Estimate title').fill('Framing draft');
    await form.getByLabel('Estimate template').selectOption(initial.id);
    await form.getByRole('button', { name: 'Create from approved template' }).click();
    const detail = workspace.getByRole('region', { name: 'Estimate detail' });
    await expect(detail.getByRole('heading', { name: 'Framing draft' })).toBeVisible();
    await expect(
      detail.getByRole('row', { name: /Original framing scope.*Awaiting quantity.*Unpriced/ }),
    ).toBeVisible();
    await api('PATCH', '/estimate-templates/' + template.id, 200, {
      budgetLines: [{ costCode: '06', label: 'Later framing scope', budgetMinor: 440_000 }],
    });
    await approve(1, 'Three-person framing crew.');
    await page.reload();
    await detail.getByText('Saved pricing and labor sources', { exact: true }).click();
    await expect(detail.getByText(template.name + ' · revision 1', { exact: true })).toBeVisible();
    await expect(detail.getByText('Two-person framing crew.', { exact: true })).toBeVisible();
    await expect(
      detail.getByRole('row', { name: /Original framing scope.*Awaiting quantity.*Unpriced/ }),
    ).toBeVisible();
  } finally {
    if (!status.enabled) await api('PUT', '/enterprise/status', 200, { enabled: false });
  }
});

test('publishes a flooring assembly and records its waste-adjusted lines in a draft', async ({
  page,
  baseURL,
}) => {
  test.skip(process.env.E2E_ENTERPRISE_DEV !== '1', 'Requires the seeded development company.');
  test.setTimeout(80_000);
  const origin = new URL(baseURL ?? 'http://localhost:3000').origin;
  await page.goto('/v1/auth/login/dev?returnTo=%2Fenterprise%2Festimating');
  if (process.env.FIELDPRO_E2E_EVIDENCE_ACTORS === '1') {
    await chooseDevIdentity(page, 'demo-roof-owner');
  }
  await page.waitForURL('**/enterprise/estimating');
  await expect(page.getByRole('navigation', { name: 'Enterprise Suite modules' })).toBeVisible();
  const status = await page.request.get('/v1/enterprise/status');
  expect(status.status()).toBe(200);
  const wasEnabled = (await status.json()).enabled === true;
  if (!wasEnabled) {
    await page.getByRole('button', { name: 'Enable isolated Enterprise Suite' }).click();
  }
  await expect(page.getByRole('button', { name: 'Disable access', exact: true })).toBeVisible();
  try {
    const token = randomUUID().slice(0, 8);
    const project = await page.request.post('/v1/enterprise/projects', {
      headers: { origin },
      data: { name: 'Assembly project ' + token, originalContractMinor: 250_000 },
    });
    expect(project.status(), await project.text()).toBe(201);
    const { id } = await project.json();
    const name = 'Flooring crew ' + token;
    await page.getByRole('link', { name: 'Manage estimate assemblies' }).click();
    const assembly = page.getByRole('form', { name: 'Publish immutable assembly revision' });
    await assembly.getByLabel('Assembly name').fill(name);
    const first = assembly.getByRole('group', { name: 'Component 1' });
    await first.getByLabel('Component code').fill('MAT');
    await first.getByLabel('Component name').fill('Floor panel');
    await first.getByLabel('Quantity per driver').fill('2');
    await first.getByLabel('Waste percent').fill('10');
    await first.getByLabel('Units per material package (optional)').fill('5');
    await first.getByLabel('Unit price (optional)').fill('10');
    await assembly.getByRole('button', { name: 'Add component' }).click();
    const second = assembly.getByRole('group', { name: 'Component 2' });
    await second.getByLabel('Component code').fill('LAB');
    await second.getByLabel('Component name').fill('Installation');
    await second.getByRole('combobox', { name: 'Component kind' }).selectOption('labor');
    await second.getByRole('combobox', { name: 'Component unit' }).selectOption('hr');
    await second.getByLabel('Quantity per driver').fill('0.75');
    await assembly.getByLabel('Publication reason').fill('Includes measured panel waste.');
    await assembly.getByRole('button', { name: 'Publish assembly revision' }).click();
    await expect(
      assembly.getByText(name + ' · Published revision 1', { exact: true }),
    ).toBeVisible();

    const route = '/enterprise/projects/' + id + '/estimate';
    await page.goto(route);
    const workspace = page.getByRole('region', { name: 'Commercial estimates' });
    await workspace.getByLabel('Estimate title').fill('Floor installation');
    await workspace.getByRole('button', { name: 'Create blank draft' }).click();
    const estimate = workspace.getByRole('region', { name: 'Estimate detail' });
    await estimate.getByText('Add published assembly', { exact: true }).click();
    const fill = estimate.getByRole('form', { name: 'Preview an assembly' });
    await fill
      .getByRole('combobox', { name: 'Published assembly' })
      .selectOption({ label: name + ' · revision 1' });
    await fill.getByLabel('Driver quantity (each)').fill('10');
    await fill.getByRole('checkbox', { name: 'Override Installation quantity' }).check();
    await fill.getByLabel('Override quantity (hours)').fill('8');
    await fill.getByLabel('Reason for override').fill('Reserve one full installation shift.');
    await fill.getByRole('button', { name: 'Preview assembly lines' }).click();
    const review = estimate.getByRole('region', { name: 'Assembly preview' });
    await expect(
      review.getByRole('row', { name: /Floor panel.*22 each.*25 each.*Package of 5/ }),
    ).toBeVisible();
    await expect(
      review.getByRole('row', {
        name: /Installation.*7.5 hours.*8 hours.*full installation shift/,
      }),
    ).toBeVisible();
    await review.getByRole('button', { name: 'Confirm assembly lines' }).click();
    await expect(estimate.getByText('Assembly lines added.')).toBeVisible();
    await page.reload();
    const lines = estimate.getByRole('table', { name: 'Estimate lines' });
    await expect(
      lines.getByRole('row', { name: /Floor panel.*25.*USD 250\.00.*revision 1/ }),
    ).toBeVisible();
    await expect(
      lines.getByRole('row', { name: /Installation.*8.*hours.*Unpriced.*revision 1/ }),
    ).toBeVisible();
  } finally {
    if (!wasEnabled)
      await page.request.put('/v1/enterprise/status', {
        headers: { origin },
        data: { enabled: false },
      });
  }
});

test('previews estimate rounding and retains the reviewed price after reload', async ({
  page,
  baseURL,
}) => {
  test.skip(process.env.E2E_ENTERPRISE_DEV !== '1', 'Requires the seeded development company.');
  test.setTimeout(80_000);
  const origin = new URL(baseURL ?? 'http://localhost:3000').origin;
  await page.goto('/v1/auth/login/dev?returnTo=%2Fenterprise%2Festimating');
  if (process.env.FIELDPRO_E2E_EVIDENCE_ACTORS === '1') {
    await chooseDevIdentity(page, 'demo-roof-owner');
  }
  await page.waitForURL('**/enterprise/estimating');
  await expect(page.getByRole('navigation', { name: 'Enterprise Suite modules' })).toBeVisible();
  const status = await page.request.get('/v1/enterprise/status');
  expect(status.status()).toBe(200);
  const wasEnabled = (await status.json()).enabled === true;
  if (!wasEnabled) {
    await page.getByRole('button', { name: 'Enable isolated Enterprise Suite' }).click();
  }
  await expect(page.getByRole('button', { name: 'Disable access', exact: true })).toBeVisible();
  try {
    const projectResponse = await page.request.post('/v1/enterprise/projects', {
      headers: { origin },
      data: { name: 'Pricing project ' + randomUUID(), originalContractMinor: 100_000 },
    });
    expect(projectResponse.status(), await projectResponse.text()).toBe(201);
    const project = await projectResponse.json();
    await page.goto('/enterprise/projects/' + project.id + '/estimate');
    const workspace = page.getByRole('region', { name: 'Commercial estimates' });
    await workspace.getByLabel('Estimate title').fill('Floor finish price');
    await workspace.getByRole('button', { name: 'Create blank draft' }).click();

    const estimate = workspace.getByRole('region', { name: 'Estimate detail' });
    await estimate.getByLabel('Line description').fill('Floor panel');
    await estimate.getByRole('combobox', { name: 'Measurement unit' }).selectOption('ea');
    await estimate.getByLabel('Manual quantity (optional)').fill('2.5');
    await estimate.getByLabel('Unit price (USD, optional)').fill('1.01');
    await estimate.getByRole('button', { name: 'Add estimate line' }).click();
    await expect(estimate.getByRole('row', { name: /Floor panel.*USD 2\.53/ })).toBeVisible();

    await estimate.getByText('Estimate pricing calculation', { exact: true }).click();
    const form = estimate.getByRole('form', { name: 'Preview estimate pricing' });
    await form.getByLabel('Overhead percent').fill('10');
    await form.getByRole('combobox', { name: 'Pricing method' }).selectOption('markup');
    await form.getByLabel('Markup percent').fill('20');
    await form.getByRole('combobox', { name: 'Tax treatment' }).selectOption('whole_subtotal');
    await form.getByLabel('Tax percent').fill('7.5');
    await form.getByLabel('Tax rule reference').fill('Test rule 17');
    await form.getByRole('button', { name: 'Preview pricing calculation' }).click();
    const preview = estimate.getByRole('region', { name: 'Estimate pricing preview' });
    await expect(preview.getByText('USD 3.59', { exact: true })).toBeVisible();
    await expect(preview.getByText(/Floor panel · 252.5 to 253 minor units/)).toBeVisible();
    await expect(preview.getByRole('row', { name: /Floor panel.*added.*USD 2\.53/ })).toBeVisible();
    await preview.getByRole('button', { name: 'Save reviewed calculation' }).click();
    await expect(estimate.getByText('Pricing calculation saved.')).toBeVisible();
    await page.reload();
    await estimate.getByText('Estimate pricing calculation', { exact: true }).click();
    const saved = estimate.getByRole('region', { name: 'Saved estimate calculation' });
    await expect(saved.getByText('USD 3.59', { exact: true })).toBeVisible();
    await saved.getByText('Saved rounding details', { exact: true }).click();
    await expect(saved.getByText(/Floor panel · 252.5 to 253 minor units/)).toBeVisible();
  } finally {
    if (!wasEnabled)
      await page.request.put('/v1/enterprise/status', {
        headers: { origin },
        data: { enabled: false },
      });
  }
});

test('reviews mapped estimate scope and publishes its schedule from the draft', async ({
  page,
  baseURL,
}) => {
  test.skip(process.env.E2E_ENTERPRISE_DEV !== '1', 'Requires the seeded development company.');
  test.setTimeout(80_000);
  const origin = new URL(baseURL ?? 'http://localhost:3000').origin;
  await page.goto('/v1/auth/login/dev?returnTo=%2Fenterprise%2Festimating');
  if (process.env.FIELDPRO_E2E_EVIDENCE_ACTORS === '1') {
    await chooseDevIdentity(page, 'demo-roof-owner');
  }
  await page.waitForURL('**/enterprise/estimating');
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
    const source = await api('POST', '/enterprise/projects', 201, {
      name: 'Template source ' + token,
      originalContractMinor: 200_000,
    });
    const target = await api('POST', '/enterprise/projects', 201, {
      name: 'Estimate schedule ' + token,
      originalContractMinor: 220_000,
    });
    const sourcePath = '/enterprise/projects/' + source.id + '/schedule';
    await api('POST', sourcePath + '/tasks', 201, {
      title: 'Install flooring',
      phase: 'Finish',
      startsOn: '2030-01-01',
      endsOn: '2030-01-03',
      predecessorId: null,
      lagDays: 0,
      progressPercent: 0,
      clientRequestId: randomUUID(),
    });
    const templateName = 'Floors ' + token;
    const template = await api('POST', sourcePath + '/templates', 201, {
      label: templateName,
      clientRequestId: randomUUID(),
    });
    const root = '/enterprise/projects/' + target.id;
    const estimate = await api('POST', root + '/estimates', 201, {
      title: 'Floor finish scope',
      currency: 'USD',
      clientRequestId: randomUUID(),
    });
    const priced = await api(
      'POST',
      root + '/estimates/' + estimate.id + '/lines',
      201,
      {
        description: 'Floor boards',
        unit: 'ea',
        quantity: '6',
        unitPriceMinor: 1025,
        clientRequestId: randomUUID(),
      },
      1,
    );
    await page.goto(root + '/estimate');
    const detail = page.getByRole('region', { name: 'Estimate detail' });
    await detail.getByText('Schedule drafts', { exact: true }).click();
    const form = detail.getByRole('form', { name: 'Generate estimate schedule' });
    await form.getByRole('combobox', { name: 'Schedule template' }).selectOption(template.id);
    await form.getByLabel('Planned start').fill('2032-07-05');
    await form
      .getByRole('listbox', { name: 'Install flooring estimate scope' })
      .selectOption(priced.lines[0].id);
    await form.getByRole('button', { name: 'Generate schedule draft' }).click();
    const draft = detail.getByRole('region', { name: templateName + ' schedule' });
    await expect(draft.getByText(/Awaiting schedule review/)).toBeVisible();
    await expect(
      draft.getByRole('row', {
        name: /Install flooring.*2032-07-05.*2032-07-07.*Floor boards.*USD 61\.50/,
      }),
    ).toBeVisible();
    expect((await api('GET', root + '/schedule', 200)).items).toHaveLength(0);
    await draft.getByLabel('Schedule review reason').fill('Dates and flooring scope verified.');
    await draft.getByRole('button', { name: 'Approve and publish schedule' }).click();
    await expect(draft.getByText(/Published · Start/)).toBeVisible();
    expect((await api('GET', root + '/schedule', 200)).items).toMatchObject([
      { title: 'Install flooring', forecastStartOn: '2032-07-05', forecastEndOn: '2032-07-07' },
    ]);
  } finally {
    if (!suite.enabled) await api('PUT', '/enterprise/status', 200, { enabled: false });
  }
});

test('shares an approved estimate questionnaire and reviews homeowner answers without repricing', async ({
  page,
  browser,
  baseURL,
}) => {
  test.skip(process.env.E2E_ENTERPRISE_DEV !== '1', 'Requires the seeded development company.');
  test.setTimeout(90_000);
  const origin = new URL(baseURL ?? 'http://localhost:3000').origin;
  await page.goto('/v1/auth/login/dev?returnTo=%2Fenterprise%2Festimating');
  if (process.env.FIELDPRO_E2E_EVIDENCE_ACTORS === '1') {
    await chooseDevIdentity(page, 'demo-roof-owner');
  }
  await page.waitForURL('**/enterprise/estimating');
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
  const flagPath = '/flags/enterprise.jobsite_media';
  const priorFlag = await api('GET', '/flags', 200);
  const flagWasEnabled = priorFlag.flags?.['enterprise.jobsite_media'] === true;
  const guest = await browser.newContext({
    baseURL,
    viewport: page.viewportSize(),
    serviceWorkers: 'block',
  });
  try {
    if (!flagWasEnabled)
      await api('PUT', flagPath, 200, {
        enabled: true,
        rolloutNote: 'Synthetic questionnaire browser fixture.',
      });
    const token = randomUUID().slice(0, 8);
    const project = await api('POST', '/enterprise/projects', 201, {
      name: 'Finish project ' + token,
      originalContractMinor: 250_000,
    });
    const root = '/enterprise/projects/' + project.id;
    const customer = await api('POST', '/customers', 201, {
      kind: 'person',
      displayName: 'Household ' + token,
    });
    const contact = await api('POST', '/customers/' + customer.id + '/contacts', 201, {
      displayName: 'Household member ' + token,
    });
    await api(
      'PUT',
      root + '/media/homeowner-shares/recipients/' + contact.id,
      200,
      {
        active: true,
        reason: 'Current approved homeowner recipient.',
        clientRequestId: randomUUID(),
      },
      0,
    );
    const name = 'Flooring choices ' + token;
    const template = await api('POST', '/estimate-templates', 201, {
      name,
      questionnaire: [
        {
          key: 'floor',
          prompt: 'Choose your floor finish',
          kind: 'choice',
          choices: ['Oak', 'Tile'],
        },
        { key: 'pets', prompt: 'Will pets be onsite?', kind: 'yes_no' },
      ],
    });
    const version = await api(
      'POST',
      '/enterprise/sales/estimate-templates/approval',
      201,
      {
        sourceTemplateId: template.id,
        laborAssumptions: 'Standard installation.',
        reason: 'Approved customer questionnaire.',
        clientRequestId: randomUUID(),
      },
      0,
    );
    const draft = await api('POST', root + '/estimates', 201, {
      title: 'Priced finish scope',
      currency: 'USD',
      clientRequestId: randomUUID(),
    });
    const estimate = root + '/estimates/' + draft.id;
    const priced = await api(
      'POST',
      estimate + '/lines',
      201,
      {
        description: 'Floor finish allowance',
        unit: 'ea',
        quantity: '1',
        unitPriceMinor: 30000,
        clientRequestId: randomUUID(),
      },
      1,
    );
    const approved = await api(
      'POST',
      estimate + '/approve',
      200,
      { reason: 'Verified figure for planning.' },
      2,
    );
    await page.goto(root + '/estimate');
    const staff = page.getByRole('region', { name: 'Estimate detail' });
    await staff.getByText('Homeowner scope questionnaires', { exact: true }).click();
    const prepare = staff.getByRole('form', { name: 'Prepare homeowner questionnaire' });
    await prepare
      .getByRole('combobox', { name: 'Approved questionnaire revision' })
      .selectOption(version.id);
    await prepare.getByRole('combobox', { name: 'Homeowner contact' }).selectOption(contact.id);
    await prepare.getByRole('button', { name: 'Prepare questionnaire link' }).click();
    const opening = staff.getByRole('link', { name: 'Open homeowner questionnaire' });
    await expect(opening).toBeVisible();
    const link = await opening.getAttribute('href');
    if (!link) throw new Error('Questionnaire link missing');
    const homeowner = await guest.newPage();
    await homeowner.goto(link);
    const answers = homeowner.getByRole('form', { name: 'Project questionnaire answers' });
    await answers.getByRole('combobox', { name: 'Choose your floor finish' }).selectOption('Oak');
    await answers.getByRole('button', { name: 'Save answers for review' }).click();
    await expect(homeowner.getByText('Answers saved for builder review.')).toBeVisible();
    await answers.getByRole('combobox', { name: 'Choose your floor finish' }).selectOption('Tile');
    await answers.getByRole('button', { name: 'Save answers for review' }).click();
    await expect(answers.getByRole('button', { name: 'Save answers for review' })).toBeEnabled();

    await page.reload();
    await staff.getByText('Homeowner scope questionnaires', { exact: true }).click();
    const review = staff.getByRole('region', { name: name + ' questionnaire' });
    await expect(review.getByText('Tile', { exact: true })).toBeVisible();
    await expect(review.getByText('Required answer outstanding', { exact: true })).toBeVisible();
    await review
      .getByRole('combobox', { name: 'Suggested estimate line for Choose your floor finish' })
      .selectOption(priced.lines[0].id);
    await review
      .getByLabel('Reason for releasing with required answers outstanding')
      .fill('Staff will coordinate pet access separately.');
    await review.getByLabel('Scope review reason').fill('Approved captured finish preference.');
    await review.getByRole('button', { name: 'Approve questionnaire scope' }).click();
    await expect(review.getByText(/Scope reviewed and released/)).toBeVisible();
    await expect(
      review.getByRole('list', { name: 'Reviewed estimate scope suggestions' }),
    ).toContainText('Tile · Floor finish allowance');
    expect(await api('GET', estimate, 200)).toEqual(approved);
  } finally {
    await guest.close();
    if (!flagWasEnabled)
      await api('PUT', flagPath, 200, { enabled: false, rolloutNote: 'Restore fixture flag.' });
    if (!suite.enabled) await api('PUT', '/enterprise/status', 200, { enabled: false });
  }
});

test('converts one accepted project proposal into the approved cost baseline', async ({
  page,
  browser,
  baseURL,
}) => {
  test.skip(process.env.E2E_ENTERPRISE_DEV !== '1', 'Requires the seeded development company.');
  test.setTimeout(90_000);
  const origin = new URL(baseURL ?? 'http://localhost:3000').origin;
  await page.goto('/v1/auth/login/dev?returnTo=%2Fenterprise%2Festimating');
  if (process.env.FIELDPRO_E2E_EVIDENCE_ACTORS === '1') {
    await chooseDevIdentity(page, 'demo-roof-owner');
  }
  await page.waitForURL('**/enterprise/estimating');
  await expect(page.getByRole('navigation', { name: 'Enterprise Suite modules' })).toBeVisible();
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
      headers: { origin, ...(revision === undefined ? {} : { 'if-match': '"' + revision + '"' }) },
    });
    expect(response.status(), await response.text()).toBe(status);
    return response.json();
  }
  const suite = await api('GET', '/enterprise/status', 200);
  if (!suite.enabled) await api('PUT', '/enterprise/status', 200, { enabled: true });
  try {
    const marker = randomUUID().slice(0, 8);
    const project = await api('POST', '/enterprise/projects', 201, {
      name: 'Proposal scope project ' + marker,
    });
    const root = '/enterprise/projects/' + project.id + '/estimates';
    const draft = await api('POST', root, 201, {
      title: 'Proposal scope estimate ' + marker,
      currency: 'USD',
      clientRequestId: randomUUID(),
    });
    const path = root + '/' + draft.id;
    await api(
      'POST',
      path + '/lines',
      201,
      {
        description: 'Internal installation inputs',
        unit: 'ea',
        quantity: '2',
        unitPriceMinor: 10000,
        clientRequestId: randomUUID(),
      },
      1,
    );
    const pricing = {
      overheadPercent: '0',
      pricingMode: { kind: 'markup', percent: '20' },
      tax: { kind: 'no_tax', reason: 'Recorded test fixture tax exemption.' },
    };
    const preview = await api('POST', path + '/recalculation/preview', 200, pricing, 2);
    const calculation = await api(
      'POST',
      path + '/recalculation',
      201,
      {
        ...pricing,
        fingerprint: preview.calculation.fingerprint,
        clientRequestId: randomUUID(),
      },
      2,
    );
    await api('POST', path + '/approve', 200, { reason: 'Reviewed installation quantities.' }, 3);
    const terms = await api(
      'POST',
      '/enterprise/sales/proposal-templates/approval',
      201,
      {
        name: 'Proposal terms ' + marker,
        terms: ['Changes require written approval.'],
        paymentTerms: ['Due upon completion.'],
        taxTreatment: 'No tax for this fixture.',
        reason: 'Reviewed the fixture terms.',
        clientRequestId: randomUUID(),
      },
      0,
    );
    await page.goto('/enterprise/projects/' + project.id + '/estimate');
    await page.getByRole('combobox', { name: 'Estimate revision' }).selectOption(draft.id);
    await page.getByText('Project proposal approval', { exact: true }).click();
    const form = page.getByRole('form', { name: 'Approve project proposal scope' });
    await expect(form.getByText('Reviewed total USD 240.00', { exact: true })).toBeVisible();
    await form.getByLabel('Proposal title').fill('Finish installation');
    await form.getByLabel('Approved customer terms').selectOption(terms.id);
    await form
      .getByLabel('Included scope, one item per line')
      .fill('Install flooring in two rooms.');
    await form.getByLabel('Exclusions, one item per line').fill('Electrical work.');
    await form.getByRole('button', { name: 'Add included allowance' }).click();
    await form.getByLabel('Allowance description').fill('Trim allowance');
    await form.getByLabel('Allowance in USD minor units').fill('3000');
    await form.getByLabel('Internal approval reason').fill('Checked approved scope and total.');
    await form.getByRole('button', { name: 'Approve proposal scope' }).click();
    const approved = page.getByRole('region', { name: 'Approved project proposal scope' });
    await expect(approved.getByRole('heading', { name: 'Finish installation' })).toBeVisible();
    await expect(approved.getByText('Approved total USD 240.00', { exact: true })).toBeVisible();
    await expect(approved.getByText('Trim allowance · USD 30.00', { exact: true })).toBeVisible();
    await expect(approved.getByText('Electrical work.', { exact: true })).toBeVisible();
    const receipt = await api('GET', path + '/proposal-approval', 200);
    expect(receipt.approved).toMatchObject({
      pricingCalculationId: calculation.id,
      templateRevisionId: terms.id,
      scope: { scopeMinor: 21000, taxMinor: 0, totalMinor: 24000 },
    });
    await test.step('issues a scoped private download and records acceptance', async () => {
      await api('PUT', '/flags/enterprise.jobsite_media', 200, {
        enabled: true,
        rolloutNote: 'Fixture project proposal contact.',
      });
      const household = await api('POST', '/customers', 201, {
        kind: 'person',
        displayName: 'Proposal browser household ' + marker,
      });
      const contact = await api('POST', '/customers/' + household.id + '/contacts', 201, {
        displayName: 'Authorized browser recipient',
      });
      await api(
        'PUT',
        '/enterprise/projects/' + project.id + '/media/homeowner-shares/recipients/' + contact.id,
        200,
        {
          active: true,
          reason: 'Approved fixture project contact.',
          clientRequestId: randomUUID(),
        },
        0,
      );
      await page.getByText('Send project proposal', { exact: true }).click();
      const issue = page.getByRole('form', { name: 'Issue project proposal' });
      await issue.getByLabel('Authorized homeowner').selectOption(contact.id);
      await issue.getByLabel('Valid through').fill('2099-12-31');
      await issue.getByRole('button', { name: 'Issue and queue proposal delivery' }).click();
      const issued = page.getByRole('region', { name: 'Issued project proposal' });
      await expect(issued.getByText(/Authorized browser recipient · USD 240.00/)).toBeVisible();
      const accessUrl = await issued.getByLabel('Private homeowner proposal link').inputValue();
      const packet = (await api('GET', path + '/proposal', 200)).packet;
      const publicBrowser = await browser.newContext({
        serviceWorkers: 'block',
        acceptDownloads: true,
      });
      try {
        const guest = await publicBrowser.newPage();
        await guest.goto(accessUrl);
        await expect(guest.getByRole('heading', { name: 'Finish installation' })).toBeVisible();
        await expect(
          guest.getByText('Install flooring in two rooms.', { exact: true }),
        ).toBeVisible();
        await expect(guest.getByText('Internal installation inputs', { exact: true })).toHaveCount(
          0,
        );
        const downloaded = guest.waitForEvent('download');
        await guest.getByRole('button', { name: 'Download approved proposal PDF' }).click();
        const file = await downloaded;
        const actual = createHash('sha256')
          .update(await readFile((await file.path())!))
          .digest('hex');
        expect(actual).toBe(packet.pdfSha256);
        const accept = guest.getByRole('button', { name: 'Accept proposal', exact: true });
        await expect(accept).toBeDisabled();
        await guest
          .getByRole('checkbox', { name: 'I accept the scope and price in this proposal.' })
          .check();
        await accept.click();
        await expect(guest.getByText(/Accepted on/)).toBeVisible();
        await guest.reload();
        await expect(guest.getByText(/Accepted on/)).toBeVisible();
        expect((await api('GET', path + '/proposal', 200)).packet.acceptedAt).toBeTruthy();
      } finally {
        await publicBrowser.close();
      }
    });
    await test.step('converts the reviewed cost into a mapped project baseline', async () => {
      await api(
        'POST',
        '/enterprise/projects/' + project.id + '/purchase-cost-codes',
        201,
        {
          code: '06',
          label: 'Installation budget code',
        },
      );
      const before = await api('GET', '/enterprise/projects/' + project.id + '/budget', 200);
      const code = before.availableCostCodes.find((item: { code: string }) => item.code === '06');
      await page.getByText('Convert accepted estimate to budget', { exact: true }).click();
      const mapping = page.getByRole('form', { name: 'Approve estimate budget mapping' });
      await mapping.getByRole('combobox', { name: /Cost code for line 1/ }).selectOption(code.id);
      await mapping
        .getByLabel('Mapping and approval reason')
        .fill('Approved matching installation cost code.');
      await mapping.getByRole('button', { name: 'Approve mapping and create baseline' }).click();
      const result = page.getByRole('region', { name: 'Converted project budget' });
      await expect(result.getByRole('heading', { name: 'Approved baseline' })).toBeVisible();
      await expect(
        result.getByText('06 · Installation budget code · USD 200.00', { exact: true }),
      ).toBeVisible();
      const budget = await api('GET', '/enterprise/projects/' + project.id + '/budget', 200);
      expect(budget.allocation).toMatchObject({ baselineMinor: '20000', currentMinor: '20000' });
      await result.getByRole('link', { name: 'Open project budget' }).click();
      await page.waitForURL('**/budget');
    });
  } finally {
    if (!suite.enabled) await api('PUT', '/enterprise/status', 200, { enabled: false });
  }
});
