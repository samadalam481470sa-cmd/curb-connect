'use client';

import type { SalesPipelineFilters } from '@fieldline/contracts';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';
import type { z } from 'zod';
import { salesPipelinePath } from './SalesPipelineFilterPanel';

type Filters = z.infer<typeof SalesPipelineFilters>;
const delayMs = 350;

export function SalesPipelineSearch({
  filters,
  address,
  columns,
}: {
  filters: Filters;
  address: (next: Filters) => string;
  columns?: readonly string[];
}) {
  const router = useRouter();
  const field = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const current = useRef({ filters, address });
  const search = filters.search ?? '';
  useEffect(() => {
    current.current = { filters, address };
  }, [address, filters]);
  useEffect(() => {
    if (field.current && document.activeElement !== field.current) field.current.value = search;
  }, [search]);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  function cancel() {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }
  function apply() {
    const value = field.current?.value.trim() || undefined;
    const active = current.current;
    if (value !== active.filters.search) {
      router.replace(active.address({ ...active.filters, search: value }), { scroll: false });
    }
  }
  return (
    <form
      action={salesPipelinePath}
      method="get"
      role="search"
      aria-label="Search Sales pipeline"
      className="enterprise-form"
      onSubmit={(event) => {
        event.preventDefault();
        cancel();
        apply();
      }}
    >
      {columns && (
        <input type="hidden" name="columns" value={columns.length ? columns.join(',') : 'none'} />
      )}
      {Object.entries(filters)
        .filter(([name, value]) => name !== 'search' && value)
        .map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={value} />
        ))}
      <label>
        Search lead names
        <input
          ref={field}
          name="search"
          type="search"
          maxLength={160}
          defaultValue={search}
          onChange={() => {
            cancel();
            timer.current = setTimeout(apply, delayMs);
          }}
        />
      </label>
      <button type="submit">Search pipeline</button>
      {search && (
        <Link
          href={address({ ...filters, search: undefined })}
          onClick={() => {
            cancel();
            if (field.current) field.current.value = '';
          }}
        >
          Clear search
        </Link>
      )}
    </form>
  );
}
