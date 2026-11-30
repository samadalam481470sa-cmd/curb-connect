import { Document, Image, Page, renderToBuffer } from '@react-pdf/renderer';
import { createElement } from 'react';

export function renderRasterPlanSheet(input: {
  image: Buffer;
  width: number;
  height: number;
  title: string;
  createdAt: Date;
}) {
  const { image, width, height, title, createdAt } = input;
  const size = { width, height };
  const sheet = createElement(
    Page,
    { size, wrap: false },
    createElement(Image, { src: image, style: size }),
  );
  return renderToBuffer(
    createElement(Document, { title, creationDate: createdAt, modificationDate: createdAt }, sheet),
  );
}
