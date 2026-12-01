import { createHash } from 'node:crypto';
import {
  TAKEOFF_TILE_EDGE,
  TakeoffTileManifest,
  type TakeoffTileLevel,
} from '@fieldline/contracts';
import type { PDFPageProxy } from 'pdfjs-dist';
import sharp from 'sharp';
import type { z } from 'zod';
import { createPlanCanvas, withPlanDocument } from './plan-pdf';

const targets = [900, 1800, 3600];
const fileLimit = 32 * 1024 * 1024;
type Level = z.infer<typeof TakeoffTileLevel>;
type Piece = { level: number; row: number; column: number; png: Buffer };

export async function renderTakeoffTiles(input: {
  bytes: Buffer;
  pageNumber: number;
  sourceSha256: string;
}) {
  const { bytes, pageNumber, sourceSha256 } = input;
  return withPlanDocument(new Uint8Array(bytes), 25_000, true, async (document) => {
    const page = await document.getPage(pageNumber);
    const base = page.getViewport({ scale: 1, rotation: 0 });
    const longest = Math.max(base.width, base.height);
    if (!Number.isFinite(longest) || longest <= 0)
      throw new Error('Invalid source sheet dimensions.');
    const scales = [...new Set(targets.map((target) => Math.min(6, target / longest)))];
    const output: Piece[] = [];
    const levels: Level[] = [];
    let encodedBytes = 0;
    for (const [level, pixelsPerPoint] of scales.entries()) {
      const viewport = page.getViewport({ scale: pixelsPerPoint, rotation: 0 });
      const width = Math.min(3600, Math.ceil(viewport.width));
      const height = Math.min(3600, Math.ceil(viewport.height));
      const { canvas, context } = createPlanCanvas(document, width, height);
      await page.render({
        canvas: canvas as unknown as Parameters<PDFPageProxy['render']>[0]['canvas'],
        viewport,
        background: '#ffffff',
        annotationMode: 0,
      }).promise;
      const tiles: Level['tiles'] = [];
      for (let row = 0; row * TAKEOFF_TILE_EDGE < height; row += 1) {
        for (let column = 0; column * TAKEOFF_TILE_EDGE < width; column += 1) {
          const x = column * TAKEOFF_TILE_EDGE;
          const y = row * TAKEOFF_TILE_EDGE;
          const tileWidth = Math.min(TAKEOFF_TILE_EDGE, width - x);
          const tileHeight = Math.min(TAKEOFF_TILE_EDGE, height - y);
          const { data } = context.getImageData(x, y, tileWidth, tileHeight);
          const rgba = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
          const png = await sharp(rgba, {
            raw: { width: tileWidth, height: tileHeight, channels: 4 },
          })
            .png()
            .toBuffer();
          encodedBytes += png.length;
          if (encodedBytes > fileLimit)
            throw new Error('The sheet exceeds the tile storage limit.');
          const sha256 = createHash('sha256').update(png).digest('hex');
          tiles.push({
            column,
            row,
            width: tileWidth,
            height: tileHeight,
            sha256,
            bytes: png.length,
          });
          output.push({ level, row, column, png });
        }
      }
      levels.push({ level, width, height, pixelsPerPoint, tiles });
    }
    return {
      manifest: TakeoffTileManifest.parse({ sourceSha256, edge: TAKEOFF_TILE_EDGE, levels }),
      output,
    };
  });
}
