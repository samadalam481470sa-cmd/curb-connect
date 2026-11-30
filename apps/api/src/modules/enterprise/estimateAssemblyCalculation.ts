import { createHash } from 'node:crypto';
import type {
  EstimateAssemblyPreview,
  PreviewEstimateAssembly,
  PublishedEstimateAssembly,
} from '@fieldline/contracts';
import { dec, PricingDecimal } from '@fieldline/pricing';
import type { z } from 'zod';
import { problem } from '../../http/problem';

type Input = z.infer<typeof PreviewEstimateAssembly>;
type Published = z.infer<typeof PublishedEstimateAssembly>;
type Preview = z.infer<typeof EstimateAssemblyPreview>;

export function assemblyPreview(
  assembly: Published,
  estimate: { id: string; currency: string; revision: number; quantityPrecision: number },
  input: Input,
): Preview {
  if (assembly.driverUnit !== input.unit) {
    throw problem('validation_failed', 'Use the measurement unit of the published assembly.');
  }
  if (assembly.currency !== estimate.currency) {
    throw problem('validation_failed', 'Choose an assembly published in the estimate currency.');
  }
  const components = new Set(assembly.components.map(({ code }) => code.toUpperCase()));
  const overrides = new Map<string, Input['overrides'][number]>();
  for (const override of input.overrides) {
    const code = override.componentCode.toUpperCase();
    if (!components.has(code) || overrides.has(code)) {
      throw problem('validation_failed', 'Override each selected assembly component once.');
    }
    overrides.set(code, override);
  }

  const driver = dec(input.driverQuantity);
  const lines = assembly.components.map((component) => {
    const calculated = driver
      .times(component.quantityPerDriver)
      .times(dec(component.wastePercent).div(100).plus(1));
    const override = overrides.get(component.code.toUpperCase());
    const pack = component.packageQuantity ? dec(component.packageQuantity) : null;
    if (pack && !override && pack.decimalPlaces() > estimate.quantityPrecision) {
      throw problem(
        'validation_failed',
        'The estimate precision cannot represent packages for ' + component.label + '.',
      );
    }
    const orderQuantity = pack ? calculated.div(pack).ceil().times(pack) : calculated;
    const quantity = (override ? dec(override.quantity) : orderQuantity).toDecimalPlaces(
      estimate.quantityPrecision,
      PricingDecimal.ROUND_HALF_UP,
    );
    if (quantity.gte('10000000000000000')) {
      throw problem(
        'validation_failed',
        'An expanded component quantity exceeds the estimate limit.',
      );
    }
    return {
      component,
      calculatedQuantity: calculated.toFixed(),
      quantity: quantity.toFixed(),
      overrideReason: override?.reason ?? null,
    };
  });
  const data = {
    assemblyRevisionId: assembly.id,
    name: assembly.name,
    revisionNumber: assembly.revisionNumber,
    driverQuantity: driver.toFixed(),
    unit: input.unit,
    currency: assembly.currency,
    estimateRevision: estimate.revision,
    lines,
  };
  return {
    ...data,
    fingerprint: createHash('sha256')
      .update(JSON.stringify([estimate.id, data]))
      .digest('hex'),
  };
}
