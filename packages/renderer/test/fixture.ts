import { applyOps } from '../../governance/src/index.js';
import { ctx, brand, library, makeDoc, set } from '../../governance/test/fixtures.js';
import { compileVariants } from '../../compiler/src/index.js';
import type { AssetResolver } from '../src/index.js';

const doc = applyOps(makeDoc(), [{ op: 'apply_segment_set', moduleId: 1, set, segments: [{ segment: 'hnw', elements: [{ id: 1, patch: { content: [{ type: 'heading', level: 1, runs: [{ text: 'Private advice' }] }] } }] }] }], ctx).doc;
export const variants = compileVariants(doc, { brand, library, resolveAsset: (s) => s });
export const email = variants[0]!.html;
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="300"><rect width="600" height="300" fill="#C9A227"/><circle cx="300" cy="150" r="90" fill="#0B2545"/></svg>';
export const assetResolver: AssetResolver = (url) => (url === 'https://cdn.acme.example/a.png' ? { body: Buffer.from(svg), contentType: 'image/svg+xml' } : null);
