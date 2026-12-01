import { Document, Page, Path, Svg, renderToBuffer } from '@react-pdf/renderer';
import { createElement } from 'react';

export function renderCadPlanSheet(input: {
  width: number;
  height: number;
  paths: string[];
  title: string;
  createdAt: Date;
}) {
  const { width, height, paths, title, createdAt } = input;
  const drawing = createElement(
    Svg,
    { width, height, viewBox: '0 0 ' + width + ' ' + height },
    ...paths.map((d, index) =>
      createElement(Path, { key: index, d, fill: 'none', stroke: '#111827', strokeWidth: 0.75 }),
    ),
  );
  return renderToBuffer(
    createElement(
      Document,
      { title, creationDate: createdAt, modificationDate: createdAt },
      createElement(Page, { size: { width, height }, wrap: false }, drawing),
    ),
  );
}
