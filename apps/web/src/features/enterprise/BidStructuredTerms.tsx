'use client';

import { BidComparisonDetails, BidComparisonUnit } from '@fieldline/contracts';
import { parseMoneyInput } from '@fieldline/ui';
import { useRef, useState } from 'react';

const units: Record<(typeof BidComparisonUnit.options)[number], string> = {
  ea: 'Each',
  in: 'Inches',
  ft: 'Feet',
  yd: 'Yards',
  m: 'Meters',
  sq_in: 'Square inches',
  sq_ft: 'Square feet',
  sq_yd: 'Square yards',
  sq_m: 'Square meters',
  cu_ft: 'Cubic feet',
  cu_yd: 'Cubic yards',
  cu_m: 'Cubic meters',
};

export function readBidComparisonDetails(form: FormData, usdAmount: number, locale: string) {
  const field = (name: string) => String(form.get(name) ?? '').trim();
  const sourceCurrency = field('sourceCurrency').toUpperCase();
  if (!/^[A-Z]{3}$/.test(sourceCurrency))
    throw new Error('Enter the currency shown on the source bid.');
  function price(name: string, allowNegative = false) {
    const parsed = parseMoneyInput(field(name), sourceCurrency, locale, { allowNegative });
    if (!parsed.ok) throw new Error('Enter valid quoted amounts in ' + sourceCurrency + '.');
    return parsed.minor === null ? null : Number(parsed.minor);
  }
  const sourceBaseMinor = price('sourceBase') ?? (sourceCurrency === 'USD' ? usdAmount : null);
  return BidComparisonDetails.parse({
    sourceCurrency,
    sourceBaseMinor,
    taxMinor: price('tax'),
    baseLines: form.getAll('baseLine').map((value) => {
      const id = String(value);
      return {
        scopeCode: field('code-' + id).toUpperCase(),
        label: field('label-' + id),
        quantity: field('quantity-' + id) || null,
        unit: field('unit-' + id),
        unitPriceMinor: price('unitPrice-' + id),
      };
    }),
    alternates: form.getAll('alternate').map((value) => {
      const id = String(value);
      const lead = field('alternateLead-' + id);
      return {
        scopeCode: field('alternateCode-' + id).toUpperCase(),
        label: field('alternateName-' + id),
        amountMinor: price('alternateAmount-' + id, true),
        leadDays: lead ? Number(lead) : null,
      };
    }),
    exclusions: field('exclusions')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean),
  });
}

export function BidStructuredTerms({ disabled }: { disabled: boolean }) {
  const [lines, setLines] = useState([1]);
  const [alternates, setAlternates] = useState<number[]>([]);
  const next = useRef(2);
  return (
    <fieldset disabled={disabled}>
      <legend>Source quote details</legend>
      <label>
        Source currency
        <input
          name="sourceCurrency"
          defaultValue="USD"
          maxLength={3}
          pattern="[A-Za-z]{3}"
          required
        />
      </label>
      <label>
        Source base amount
        <input name="sourceBase" inputMode="decimal" maxLength={22} />
      </label>
      <label>
        Tax amount
        <input name="tax" inputMode="decimal" maxLength={22} />
      </label>
      <p>
        Leave a value blank when the vendor did not quote it. Enter zero only when the vendor quoted
        zero.
      </p>
      {lines.map((id, index) => (
        <fieldset key={id}>
          <legend>Base scope line {index + 1}</legend>
          <input type="hidden" name="baseLine" value={id} />
          <label>
            Scope code
            <input name={'code-' + id} required maxLength={48} />
          </label>
          <label>
            Scope description
            <input name={'label-' + id} required minLength={2} maxLength={240} />
          </label>
          <label>
            Quantity
            <input name={'quantity-' + id} inputMode="decimal" maxLength={15} />
          </label>
          <label>
            Unit
            <select name={'unit-' + id}>
              {BidComparisonUnit.options.map((unit) => (
                <option key={unit} value={unit}>
                  {units[unit]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Unit price
            <input name={'unitPrice-' + id} inputMode="decimal" maxLength={22} />
          </label>
          {lines.length > 1 && (
            <button
              type="button"
              onClick={() => setLines((rows) => rows.filter((row) => row !== id))}
            >
              Remove scope line {index + 1}
            </button>
          )}
        </fieldset>
      ))}
      <button
        type="button"
        disabled={lines.length >= 60}
        onClick={() => {
          const id = next.current++;
          setLines((rows) => [...rows, id]);
        }}
      >
        Add scope line
      </button>
      {alternates.map((id, index) => (
        <fieldset key={id}>
          <legend>Alternate {index + 1}</legend>
          <input type="hidden" name="alternate" value={id} />
          <label>
            Alternate code
            <input name={'alternateCode-' + id} required maxLength={48} />
          </label>
          <label>
            Alternate description
            <input name={'alternateName-' + id} required minLength={2} maxLength={240} />
          </label>
          <label>
            Alternate price
            <input name={'alternateAmount-' + id} inputMode="decimal" maxLength={22} />
          </label>
          <label>
            Alternate lead days
            <input name={'alternateLead-' + id} type="number" min={0} max={3650} />
          </label>
          <button
            type="button"
            onClick={() => setAlternates((rows) => rows.filter((row) => row !== id))}
          >
            Remove alternate {index + 1}
          </button>
        </fieldset>
      ))}
      <button
        type="button"
        disabled={alternates.length >= 30}
        onClick={() => {
          const id = next.current++;
          setAlternates((rows) => [...rows, id]);
        }}
      >
        Add alternate
      </button>
      <label>
        Exclusions, one per line
        <textarea name="exclusions" maxLength={12_000} />
      </label>
    </fieldset>
  );
}
