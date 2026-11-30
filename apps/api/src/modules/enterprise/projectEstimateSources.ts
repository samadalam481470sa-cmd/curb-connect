import { ProjectEstimatePricingSnapshot } from '@fieldline/contracts';
import type { Tx } from '../../db/runtime';
import { problem } from '../../http/problem';
import { companyPricing, pickCatalogs, pickLaborRates } from './salesEstimateSources';
import { approvedTemplateList, templateSnapshot } from './salesEstimateTemplates';

export async function projectEstimateChoices(tx: Tx, orgId: string) {
  const company = await companyPricing(tx, orgId);
  const [catalogs, templates] = await Promise.all([
    pickCatalogs(tx, orgId, company.effectiveOn),
    approvedTemplateList(tx, orgId),
  ]);
  return {
    currency: company.currency,
    pricingAsOf: company.effectiveOn,
    catalogs,
    approvedTemplates: templates.map(({ row }) => templateSnapshot(row)),
  };
}

export async function projectEstimatePricing(
  tx: Tx,
  orgId: string,
  selection: {
    currency: string;
    catalogRevisionId?: string;
    templateRevisionId?: string;
  },
) {
  const options = await projectEstimateChoices(tx, orgId);
  const eligible = options.catalogs.filter(({ currency }) => currency === selection.currency);
  const books = new Set(eligible.map(({ id }) => id));
  const catalog = selection.catalogRevisionId
    ? eligible.find(({ revisionId }) => revisionId === selection.catalogRevisionId)
    : books.size === 1
      ? eligible[0]
      : undefined;
  if (selection.catalogRevisionId && !catalog) {
    throw problem('not_found', 'Choose an approved catalog in the estimate currency.');
  }
  const template = selection.templateRevisionId
    ? options.approvedTemplates.find(({ id }) => id === selection.templateRevisionId)
    : undefined;
  if (selection.templateRevisionId && !template) {
    throw problem('not_found', 'Choose an active approved estimate template.');
  }
  return ProjectEstimatePricingSnapshot.parse({
    pricingAsOf: options.pricingAsOf,
    requestedCatalogRevisionId: selection.catalogRevisionId ?? null,
    catalog: catalog ?? null,
    template: template ?? null,
    defaultLaborRates: catalog ? await pickLaborRates(tx, orgId, catalog.revisionId) : [],
  });
}
