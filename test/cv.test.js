import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toGray, gaussianBlur, canny, houghLines, intersect, homography, applyH, warpPerspective, findDocument, orderCorners, sauvola, outputSize, polygonArea, autoContrast } from '../src/cv.js';
import { makePDF } from '../src/pdf.js';

// Draw a light page (with some "text" lines) on a dark textured table, given its 4 corners.
function scene(W, H, corners, { noise = 12 } = {}) {
  const rgba = new Uint8ClampedArray(W * H * 4);
  let s = 7; const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const inside = (x, y) => {
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const a = corners[i], b = corners[(i + 1) % 4];
      const c = (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
      if (c === 0) continue; if (!sign) sign = Math.sign(c); else if (Math.sign(c) !== sign) return false;
    }
    return true;
  };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const o = (y * W + x) * 4;
    let v = inside(x, y) ? 225 : 70 + 30 * Math.sin(x / 9) * Math.sin(y / 13);
    v += (rnd() - 0.5) * noise;
    rgba[o] = v; rgba[o + 1] = v; rgba[o + 2] = v * 0.95; rgba[o + 3] = 255;
  }
  return rgba;
}

const near = (p, q, tol) => Math.hypot(p.x - q.x, p.y - q.y) <= tol;

test('homography maps the four points exactly and is consistent in between', () => {
  const src = [{ x: 10, y: 20 }, { x: 300, y: 40 }, { x: 280, y: 400 }, { x: 30, y: 380 }];
  const dst = [{ x: 0, y: 0 }, { x: 210, y: 0 }, { x: 210, y: 297 }, { x: 0, y: 297 }];
  const H = homography(src, dst);
  src.forEach((p, i) => assert.ok(near(applyH(H, p.x, p.y), dst[i], 1e-6)));
  const Hinv = homography(dst, src);
  const p = applyH(Hinv, ...Object.values(applyH(H, 150, 200)));
  assert.ok(near(p, { x: 150, y: 200 }, 1e-6));
});

test('corners are ordered TL, TR, BR, BL regardless of input order', () => {
  const pts = [{ x: 90, y: 95 }, { x: 10, y: 5 }, { x: 15, y: 100 }, { x: 100, y: 0 }];
  assert.deepEqual(orderCorners(pts), [{ x: 10, y: 5 }, { x: 100, y: 0 }, { x: 90, y: 95 }, { x: 15, y: 100 }]);
});

test('Canny finds a clean step edge and Hough finds the line', () => {
  const W = 120, H = 80, rgba = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const v = x < 60 ? 30 : 220; rgba.set([v, v, v, 255], (y * W + x) * 4); }
  const edges = canny(gaussianBlur(toGray(rgba, W, H), 1));
  let count = 0; for (let y = 5; y < H - 5; y++) for (let x = 0; x < W; x++) if (edges.data[y * W + x]) { count++; assert.ok(Math.abs(x - 59.5) <= 2); }
  assert.ok(count >= H - 12);
  const [line] = houghLines(edges);
  assert.ok(Math.abs(line.theta) < 0.05 || Math.abs(line.theta - Math.PI) < 0.05);
  assert.ok(Math.abs(Math.abs(line.rho) - 59.5) <= 2);
});

test('line intersection', () => {
  const p = intersect({ theta: 0, rho: 10 }, { theta: Math.PI / 2, rho: 20 });
  assert.ok(near(p, { x: 10, y: 20 }, 1e-9));
});

test('finds a tilted page in perspective within a few pixels', () => {
  const W = 640, H = 480;
  const truth = [{ x: 150, y: 60 }, { x: 470, y: 90 }, { x: 520, y: 420 }, { x: 110, y: 400 }];
  const found = findDocument(scene(W, H, truth), W, H);
  assert.ok(found, 'no document found');
  found.corners.forEach((c, i) => assert.ok(near(c, truth[i], 8), `corner ${i}: ${JSON.stringify(c)} vs ${JSON.stringify(truth[i])}`));
  assert.ok(found.confidence > 0.7);
});

test('returns null when there is no page', () => {
  const W = 320, H = 240;
  const rgba = new Uint8ClampedArray(W * H * 4).fill(128);
  assert.equal(findDocument(rgba, W, H), null);
});

test('perspective warp flattens a page and keeps its aspect ratio', () => {
  const W = 640, H = 480;
  const truth = [{ x: 150, y: 60 }, { x: 470, y: 90 }, { x: 520, y: 420 }, { x: 110, y: 400 }];
  const rgba = scene(W, H, truth, { noise: 0 });
  const size = outputSize(truth);
  const out = warpPerspective(rgba, W, H, truth, size.width, size.height);
  // Almost every output pixel should be page-coloured (bright), not table (dark).
  let bright = 0;
  for (let i = 0; i < out.length; i += 4) if (out[i] > 180) bright++;
  assert.ok(bright / (out.length / 4) > 0.97, `bright fraction ${bright / (out.length / 4)}`);
  assert.deepEqual(size, { width: 366, height: 338 }); // average of opposite side lengths
});

test('Sauvola binarises dark text under a strong lighting gradient', () => {
  const W = 200, H = 100, g = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const light = 90 + x * 0.8; // left side much darker than the right
    const text = y >= 40 && y < 46 && x % 20 < 12;
    g[y * W + x] = text ? light * 0.35 : light;
  }
  const bin = sauvola({ width: W, height: H, data: g }, { window: 31 });
  let errors = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const text = y >= 40 && y < 46 && x % 20 < 12;
    if ((bin[y * W + x] === 0) !== text) errors++;
  }
  assert.ok(errors / (W * H) < 0.02, `error rate ${errors / (W * H)}`);
});

test('auto contrast stretches a dull image to the full range', () => {
  const px = new Uint8ClampedArray(400 * 4);
  for (let i = 0; i < 400; i++) px.set([100 + (i % 50), 100 + (i % 50), 100 + (i % 50), 255], i * 4);
  const out = autoContrast(px);
  let lo = 255, hi = 0; for (let i = 0; i < out.length; i += 4) { lo = Math.min(lo, out[i]); hi = Math.max(hi, out[i]); }
  assert.ok(lo <= 5 && hi >= 250);
});

test('polygon area', () => {
  assert.equal(polygonArea([{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 3 }, { x: 0, y: 3 }]), 12);
});

test('PDF has a valid structure and correct cross-reference offsets', () => {
  const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const pdf = makePDF([{ jpeg: fakeJpeg, width: 100, height: 141 }, { jpeg: fakeJpeg, width: 141, height: 100 }]);
  const text = new TextDecoder('latin1').decode(pdf);
  assert.ok(text.startsWith('%PDF-1.4'));
  assert.ok(text.trimEnd().endsWith('%%EOF'));
  assert.match(text, /\/Count 2/);
  const xrefAt = Number(text.match(/startxref\n(\d+)/)[1]);
  assert.ok(text.slice(xrefAt).startsWith('xref'));
  const entries = [...text.slice(xrefAt).matchAll(/(\d{10}) 00000 n/g)].map((m) => Number(m[1]));
  entries.forEach((off, k) => assert.ok(text.slice(off).startsWith(`${k + 1} 0 obj`), `object ${k + 1}`));
});
