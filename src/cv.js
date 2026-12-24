// Computer vision for document scanning, from scratch on typed arrays:
// grayscale, Gaussian blur, Sobel, Canny edges, Hough lines, quadrilateral search,
// homography (DLT) with perspective warp, and adaptive thresholding.

export function toGray(rgba, width, height) {
  const g = new Float32Array(width * height);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = 0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2];
  return { width, height, data: g };
}

// Downscale by an integer factor with box averaging (fast, anti-aliased) for detection.
export function downscale(img, f) {
  if (f <= 1) return img;
  const w = Math.floor(img.width / f), h = Math.floor(img.height / f), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0;
    for (let dy = 0; dy < f; dy++) for (let dx = 0; dx < f; dx++) s += img.data[(y * f + dy) * img.width + x * f + dx];
    out[y * w + x] = s / (f * f);
  }
  return { width: w, height: h, data: out };
}

export function gaussianBlur(img, sigma = 1.4) {
  const r = Math.ceil(sigma * 3), k = [];
  let sum = 0;
  for (let i = -r; i <= r; i++) { const v = Math.exp(-(i * i) / (2 * sigma * sigma)); k.push(v); sum += v; }
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  const { width: w, height: h } = img, tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0;
    for (let i = -r; i <= r; i++) s += k[i + r] * img.data[y * w + Math.min(w - 1, Math.max(0, x + i))];
    tmp[y * w + x] = s;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0;
    for (let i = -r; i <= r; i++) s += k[i + r] * tmp[Math.min(h - 1, Math.max(0, y + i)) * w + x];
    out[y * w + x] = s;
  }
  return { width: w, height: h, data: out };
}

export function sobel(img) {
  const { width: w, height: h, data: d } = img;
  const mag = new Float32Array(w * h), dir = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const gx = -d[i - w - 1] - 2 * d[i - 1] - d[i + w - 1] + d[i - w + 1] + 2 * d[i + 1] + d[i + w + 1];
    const gy = -d[i - w - 1] - 2 * d[i - w] - d[i - w + 1] + d[i + w - 1] + 2 * d[i + w] + d[i + w + 1];
    mag[i] = Math.hypot(gx, gy);
    dir[i] = Math.atan2(gy, gx);
  }
  return { mag, dir };
}

// Canny edge detector: gradient, non-maximum suppression, double threshold with hysteresis.
// Thresholds are chosen from the gradient distribution when not given.
export function canny(img, { low, high } = {}) {
  const { width: w, height: h } = img;
  const { mag, dir } = sobel(img);
  const thin = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, m = mag[i];
    if (!m) continue;
    let a = (dir[i] * 180) / Math.PI; if (a < 0) a += 180;
    let n1, n2;
    if (a < 22.5 || a >= 157.5) { n1 = mag[i - 1]; n2 = mag[i + 1]; }
    else if (a < 67.5) { n1 = mag[i - w - 1]; n2 = mag[i + w + 1]; }
    else if (a < 112.5) { n1 = mag[i - w]; n2 = mag[i + w]; }
    else { n1 = mag[i - w + 1]; n2 = mag[i + w - 1]; }
    if (m >= n1 && m >= n2) thin[i] = m;
  }
  if (high === undefined) {
    const vals = Array.from(thin).filter((v) => v > 0).sort((a, b) => a - b);
    high = vals.length ? vals[Math.floor(vals.length * 0.85)] : 1;
    low = high * 0.4;
  }
  const edges = new Uint8Array(w * h), stack = [];
  for (let i = 0; i < w * h; i++) if (thin[i] >= high) { edges[i] = 1; stack.push(i); }
  while (stack.length) {
    const i = stack.pop(), x = i % w, y = (i / w) | 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const j = ny * w + nx;
      if (!edges[j] && thin[j] >= low) { edges[j] = 1; stack.push(j); }
    }
  }
  return { width: w, height: h, data: edges };
}

// Hough transform for lines in (theta, rho) form: x cos(t) + y sin(t) = rho.
export function houghLines(edges, { thetaSteps = 180, maxLines = 24, minVotesFrac = 0.15 } = {}) {
  const { width: w, height: h, data } = edges;
  const diag = Math.ceil(Math.hypot(w, h));
  const nr = 2 * diag + 1;
  const acc = new Uint32Array(thetaSteps * nr);
  const cos = new Float32Array(thetaSteps), sin = new Float32Array(thetaSteps);
  for (let t = 0; t < thetaSteps; t++) { cos[t] = Math.cos((t * Math.PI) / thetaSteps); sin[t] = Math.sin((t * Math.PI) / thetaSteps); }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!data[y * w + x]) continue;
    for (let t = 0; t < thetaSteps; t++) acc[t * nr + Math.round(x * cos[t] + y * sin[t]) + diag]++;
  }
  let max = 0; for (const v of acc) if (v > max) max = v;
  const minVotes = Math.max(10, max * minVotesFrac);
  // Local maxima with suppression of nearby peaks.
  const peaks = [];
  for (let t = 0; t < thetaSteps; t++) for (let r = 0; r < nr; r++) {
    const v = acc[t * nr + r];
    if (v < minVotes) continue;
    let isMax = true;
    for (let dt = -3; dt <= 3 && isMax; dt++) {
      const tt = t + dt;
      if (tt < 0 || tt >= thetaSteps) continue;
      for (let dr = -6; dr <= 6; dr++) {
        const rr = r + dr;
        if (rr < 0 || rr >= nr || (dt === 0 && dr === 0)) continue;
        const u = acc[tt * nr + rr];
        if (u > v || (u === v && tt * nr + rr < t * nr + r)) { isMax = false; break; }
      }
    }
    if (isMax) peaks.push({ theta: (t * Math.PI) / thetaSteps, rho: r - diag, votes: v });
  }
  peaks.sort((a, b) => b.votes - a.votes);
  return peaks.slice(0, maxLines);
}

export function intersect(l1, l2) {
  const a1 = Math.cos(l1.theta), b1 = Math.sin(l1.theta), a2 = Math.cos(l2.theta), b2 = Math.sin(l2.theta);
  const det = a1 * b2 - a2 * b1;
  if (Math.abs(det) < 1e-6) return null;
  return { x: (l1.rho * b2 - l2.rho * b1) / det, y: (a1 * l2.rho - a2 * l1.rho) / det };
}

export function polygonArea(p) {
  let s = 0;
  for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; s += a.x * b.y - b.x * a.y; }
  return Math.abs(s) / 2;
}

function isConvex(p) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = p[i], b = p[(i + 1) % 4], c = p[(i + 2) % 4];
    const cr = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cr) < 1e-9) return false;
    if (!sign) sign = Math.sign(cr); else if (Math.sign(cr) !== sign) return false;
  }
  return true;
}

// Order corners as top-left, top-right, bottom-right, bottom-left.
export function orderCorners(pts) {
  const c = { x: pts.reduce((s, p) => s + p.x, 0) / 4, y: pts.reduce((s, p) => s + p.y, 0) / 4 };
  const sorted = pts.slice().sort((a, b) => Math.atan2(a.y - c.y, a.x - c.x) - Math.atan2(b.y - c.y, b.x - c.x));
  // atan2 order starts at the left (-pi) and goes clockwise in image coordinates: TL is the one with min x+y.
  let tl = 0;
  for (let i = 1; i < 4; i++) if (sorted[i].x + sorted[i].y < sorted[tl].x + sorted[tl].y) tl = i;
  return [0, 1, 2, 3].map((k) => sorted[(tl + k) % 4]);
}

// Find the document: the largest convex quadrilateral formed by two roughly parallel line
// pairs whose sides are backed by edge pixels.
export function findDocument(rgba, width, height) {
  const scale = Math.max(1, Math.round(Math.max(width, height) / 320));
  const gray = downscale(toGray(rgba, width, height), scale);
  const edges = canny(gaussianBlur(gray, 1.6));
  const lines = houghLines(edges);
  const w = gray.width, h = gray.height;
  const support = (a, b) => {
    // fraction of samples along a->b that sit on (or next to) an edge pixel
    const n = Math.max(8, Math.round(Math.hypot(b.x - a.x, b.y - a.y) / 2));
    let hit = 0;
    for (let i = 0; i <= n; i++) {
      const x = Math.round(a.x + ((b.x - a.x) * i) / n), y = Math.round(a.y + ((b.y - a.y) * i) / n);
      let found = false;
      for (let dy = -2; dy <= 2 && !found; dy++) for (let dx = -2; dx <= 2; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < w && yy < h && edges.data[yy * w + xx]) { found = true; break; }
      }
      if (found) hit++;
    }
    return hit / (n + 1);
  };
  const blurred = gaussianBlur(gray, 1);
  const at = (x, y) => blurred.data[Math.min(h - 1, Math.max(0, Math.round(y))) * w + Math.min(w - 1, Math.max(0, Math.round(x)))];
  const contrast = (q) => {
    // Average brightness difference just inside versus just outside each side.
    const c = { x: (q[0].x + q[1].x + q[2].x + q[3].x) / 4, y: (q[0].y + q[1].y + q[2].y + q[3].y) / 4 };
    let total = 0, n = 0;
    for (let s = 0; s < 4; s++) {
      const a = q[s], b = q[(s + 1) % 4];
      let nx = -(b.y - a.y), ny = b.x - a.x;
      const L = Math.hypot(nx, ny) || 1; nx /= L; ny /= L;
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      if ((c.x - mx) * nx + (c.y - my) * ny < 0) { nx = -nx; ny = -ny; } // make the normal point inwards
      for (let t = 0.1; t <= 0.9; t += 0.1) {
        const px = a.x + (b.x - a.x) * t, py = a.y + (b.y - a.y) * t;
        total += at(px + nx * 4, py + ny * 4) - at(px - nx * 4, py - ny * 4); n++;
      }
    }
    return total / n;
  };
  let best = null;
  for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) {
    const a = lines[i], b = lines[j];
    let da = Math.abs(a.theta - b.theta); da = Math.min(da, Math.PI - da);
    if (da > 0.35) continue; // first pair must be roughly parallel
    for (let k = 0; k < lines.length; k++) for (let l = k + 1; l < lines.length; l++) {
      if (k === i || k === j || l === i || l === j) continue;
      const c = lines[k], d = lines[l];
      let dc = Math.abs(c.theta - d.theta); dc = Math.min(dc, Math.PI - dc);
      let cross = Math.abs(a.theta - c.theta); cross = Math.min(cross, Math.PI - cross);
      if (dc > 0.35 || cross < 0.6) continue;
      const pts = [intersect(a, c), intersect(c, b), intersect(b, d), intersect(d, a)];
      if (pts.some((p) => !p || p.x < -w * 0.05 || p.y < -h * 0.05 || p.x > w * 1.05 || p.y > h * 1.05)) continue;
      const q = orderCorners(pts);
      if (!isConvex(q)) continue;
      const area = polygonArea(q);
      if (area < w * h * 0.12) continue;
      const s = (support(q[0], q[1]) + support(q[1], q[2]) + support(q[2], q[3]) + support(q[3], q[0])) / 4;
      if (s < 0.55) continue;
      const con = Math.abs(contrast(q));
      if (con < 12) continue;
      const score = area * s * s * con;
      if (!best || score > best.score) best = { score, q, support: s };
    }
  }
  if (!best) return null;
  const clamp = (p) => ({ x: Math.min(width - 1, Math.max(0, p.x * scale)), y: Math.min(height - 1, Math.max(0, p.y * scale)) });
  return { corners: best.q.map(clamp), confidence: Math.round(best.support * 100) / 100 };
}

// Solve the 3x3 homography H mapping src[i] -> dst[i] (four point pairs) by direct linear transform.
export function homography(src, dst) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i], { x: u, y: v } = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  const h = solve(A, b);
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

function solve(A, b) {
  const n = b.length, M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) throw new Error('degenerate points');
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

export function applyH(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  return { x: (H[0] * x + H[1] * y + H[2]) / w, y: (H[3] * x + H[4] * y + H[5]) / w };
}

// Output size: average opposite side lengths, so a photographed A4 page stays A4-shaped.
export function outputSize(c) {
  const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  return { width: Math.round((d(c[0], c[1]) + d(c[3], c[2])) / 2), height: Math.round((d(c[0], c[3]) + d(c[1], c[2])) / 2) };
}

// Warp the quadrilateral `corners` of an RGBA image to a flat outW x outH image (bilinear sampling).
export function warpPerspective(rgba, width, height, corners, outW, outH) {
  const dst = [{ x: 0, y: 0 }, { x: outW - 1, y: 0 }, { x: outW - 1, y: outH - 1 }, { x: 0, y: outH - 1 }];
  const H = homography(dst, corners); // inverse mapping: output pixel -> source position
  const out = new Uint8ClampedArray(outW * outH * 4);
  for (let y = 0; y < outH; y++) for (let x = 0; x < outW; x++) {
    const p = applyH(H, x, y);
    const x0 = Math.floor(p.x), y0 = Math.floor(p.y), fx = p.x - x0, fy = p.y - y0;
    const o = (y * outW + x) * 4;
    for (let ch = 0; ch < 4; ch++) {
      const px = (xx, yy) => rgba[(Math.min(height - 1, Math.max(0, yy)) * width + Math.min(width - 1, Math.max(0, xx))) * 4 + ch];
      out[o + ch] = (px(x0, y0) * (1 - fx) + px(x0 + 1, y0) * fx) * (1 - fy) + (px(x0, y0 + 1) * (1 - fx) + px(x0 + 1, y0 + 1) * fx) * fy;
    }
  }
  return out;
}

// Sauvola adaptive threshold using integral images: crisp black text on white even under uneven lighting.
export function sauvola(gray, { window = 25, k = 0.2, R = 128 } = {}) {
  const { width: w, height: h, data } = gray;
  const I = new Float64Array((w + 1) * (h + 1)), I2 = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0, row2 = 0;
    for (let x = 0; x < w; x++) {
      const v = data[y * w + x]; row += v; row2 += v * v;
      I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row;
      I2[(y + 1) * (w + 1) + x + 1] = I2[y * (w + 1) + x + 1] + row2;
    }
  }
  const out = new Uint8Array(w * h), r = window >> 1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const x1 = Math.max(0, x - r), y1 = Math.max(0, y - r), x2 = Math.min(w, x + r + 1), y2 = Math.min(h, y + r + 1);
    const n = (x2 - x1) * (y2 - y1);
    const s = I[y2 * (w + 1) + x2] - I[y1 * (w + 1) + x2] - I[y2 * (w + 1) + x1] + I[y1 * (w + 1) + x1];
    const s2 = I2[y2 * (w + 1) + x2] - I2[y1 * (w + 1) + x2] - I2[y2 * (w + 1) + x1] + I2[y1 * (w + 1) + x1];
    const mean = s / n, sd = Math.sqrt(Math.max(0, s2 / n - mean * mean));
    out[y * w + x] = data[y * w + x] > mean * (1 + k * (sd / R - 1)) ? 255 : 0;
  }
  return out;
}

// Colour clean-up: per-channel contrast stretch between the 2nd and 98th percentiles (also fixes colour casts).
export function autoContrast(rgba) {
  const out = new Uint8ClampedArray(rgba.length);
  for (let ch = 0; ch < 3; ch++) {
    const hist = new Uint32Array(256);
    for (let i = ch; i < rgba.length; i += 4) hist[rgba[i]]++;
    const total = rgba.length / 4;
    let lo = 0, hi = 255, acc = 0;
    for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= total * 0.02) { lo = v; break; } }
    acc = 0;
    for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= total * 0.02) { hi = v; break; } }
    const span = Math.max(1, hi - lo);
    for (let i = ch; i < rgba.length; i += 4) out[i] = ((rgba[i] - lo) * 255) / span;
  }
  for (let i = 3; i < rgba.length; i += 4) out[i] = rgba[i];
  return out;
}
