import { findDocument, warpPerspective, outputSize, toGray, sauvola, autoContrast, orderCorners } from './cv.js';
import { makePDF } from './pdf.js';

const $ = (id) => document.getElementById(id);
const src = $('src'), sctx = src.getContext('2d');
const out = $('out'), octx = out.getContext('2d');
let photo = null;       // ImageData of the full photo
let display = 1;        // canvas scale relative to the photo
let corners = null;     // in photo pixel coordinates
let flat = null;        // { data, width, height } flattened original
const pages = [];
const MAX_SIDE = 2200;

function loadImage(img) {
  const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  photo = c.getContext('2d').getImageData(0, 0, c.width, c.height);
  display = Math.min(1, 900 / Math.max(c.width, c.height));
  src.width = Math.round(c.width * display); src.height = Math.round(c.height * display);
  $('status').textContent = 'Finding the page…';
  setTimeout(() => {
    const t = performance.now();
    const found = findDocument(photo.data, photo.width, photo.height);
    const inset = 0.08;
    corners = found ? found.corners : [
      { x: photo.width * inset, y: photo.height * inset }, { x: photo.width * (1 - inset), y: photo.height * inset },
      { x: photo.width * (1 - inset), y: photo.height * (1 - inset) }, { x: photo.width * inset, y: photo.height * (1 - inset) }];
    $('status').textContent = found
      ? `Page found in ${Math.round(performance.now() - t)} ms (edge support ${Math.round(found.confidence * 100)}%). Adjust the corners if needed.`
      : 'No clear page edges found. Drag the corners onto the page.';
    $('scan').disabled = false;
    $('hint').hidden = true;
    draw();
  }, 20);
}

function draw() {
  if (!photo) return;
  const c = document.createElement('canvas'); c.width = photo.width; c.height = photo.height;
  c.getContext('2d').putImageData(photo, 0, 0);
  sctx.drawImage(c, 0, 0, src.width, src.height);
  if (!corners) return;
  sctx.save();
  sctx.fillStyle = 'rgba(15,118,110,.18)'; sctx.strokeStyle = '#14b8a6'; sctx.lineWidth = 3;
  sctx.beginPath();
  corners.forEach((p, i) => (i ? sctx.lineTo : sctx.moveTo).call(sctx, p.x * display, p.y * display));
  sctx.closePath(); sctx.fill(); sctx.stroke();
  for (const p of corners) { sctx.beginPath(); sctx.arc(p.x * display, p.y * display, 11, 0, Math.PI * 2); sctx.fillStyle = '#fff'; sctx.fill(); sctx.stroke(); }
  sctx.restore();
}

// Dragging corners
let dragging = -1;
function pos(e) { const r = src.getBoundingClientRect(); return { x: ((e.clientX - r.left) / r.width) * src.width / display, y: ((e.clientY - r.top) / r.height) * src.height / display }; }
src.addEventListener('pointerdown', (e) => {
  if (!corners) return;
  const p = pos(e);
  let best = -1, bd = 40 / display;
  corners.forEach((c, i) => { const d = Math.hypot(c.x - p.x, c.y - p.y); if (d < bd) { bd = d; best = i; } });
  dragging = best;
  if (best >= 0) src.setPointerCapture(e.pointerId);
});
src.addEventListener('pointermove', (e) => {
  if (dragging < 0) return;
  const p = pos(e);
  corners[dragging] = { x: Math.max(0, Math.min(photo.width - 1, p.x)), y: Math.max(0, Math.min(photo.height - 1, p.y)) };
  draw();
});
src.addEventListener('pointerup', () => { if (dragging >= 0) corners = orderCorners(corners); dragging = -1; draw(); });

function render() {
  if (!flat) return;
  const mode = $('mode').value;
  let rgba = flat.data;
  if (mode === 'color') rgba = autoContrast(flat.data);
  else if (mode === 'bw') {
    const g = toGray(flat.data, flat.width, flat.height);
    const bin = sauvola(g, { window: Math.max(15, Math.round(flat.width / 40) | 1), k: 0.15 });
    rgba = new Uint8ClampedArray(flat.width * flat.height * 4);
    for (let i = 0; i < bin.length; i++) { rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = bin[i]; rgba[i * 4 + 3] = 255; }
  }
  out.width = flat.width; out.height = flat.height;
  octx.putImageData(new ImageData(new Uint8ClampedArray(rgba), flat.width, flat.height), 0, 0);
}

$('scan').onclick = () => {
  $('status').textContent = 'Flattening…';
  setTimeout(() => {
    const t = performance.now();
    let { width, height } = outputSize(corners);
    const s = Math.min(1, 2000 / Math.max(width, height));
    width = Math.round(width * s); height = Math.round(height * s);
    flat = { data: warpPerspective(photo.data, photo.width, photo.height, corners, width, height), width, height };
    render();
    $('status').textContent = `Flattened to ${width} × ${height} in ${Math.round(performance.now() - t)} ms.`;
    $('add').disabled = false; $('png').disabled = false;
  }, 20);
};
$('mode').onchange = render;

$('add').onclick = () => {
  out.toBlob((blob) => {
    blob.arrayBuffer().then((buf) => {
      pages.push({ jpeg: new Uint8Array(buf), width: out.width, height: out.height, url: URL.createObjectURL(blob) });
      renderPages();
    });
  }, 'image/jpeg', 0.88);
};

function renderPages() {
  const box = $('pages'); box.replaceChildren();
  pages.forEach((p, i) => {
    const fig = document.createElement('figure');
    const img = document.createElement('img'); img.src = p.url; img.alt = `Page ${i + 1}`;
    const del = document.createElement('button'); del.textContent = '×'; del.setAttribute('aria-label', `Remove page ${i + 1}`);
    del.onclick = () => { URL.revokeObjectURL(p.url); pages.splice(i, 1); renderPages(); };
    fig.append(img, del); box.appendChild(fig);
  });
  $('count').textContent = `(${pages.length})`;
  $('pdf').disabled = !pages.length;
}

function download(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
$('pdf').onclick = () => download(new Blob([makePDF(pages)], { type: 'application/pdf' }), `scan-${new Date().toISOString().slice(0, 10)}.pdf`);
$('png').onclick = () => out.toBlob((b) => download(b, 'scan.png'), 'image/png');

$('file').onchange = (e) => {
  const f = e.target.files[0]; if (!f) return;
  const img = new Image();
  img.onload = () => { loadImage(img); URL.revokeObjectURL(img.src); };
  img.src = URL.createObjectURL(f);
};

// A generated sample: a printed page lying at an angle on a wooden desk.
$('sample').onclick = () => {
  const c = document.createElement('canvas'); c.width = 1200; c.height = 900;
  const g = c.getContext('2d');
  const wood = g.createLinearGradient(0, 0, 1200, 900); wood.addColorStop(0, '#6b4a2f'); wood.addColorStop(1, '#3e2a1a');
  g.fillStyle = wood; g.fillRect(0, 0, 1200, 900);
  for (let i = 0; i < 60; i++) { g.strokeStyle = `rgba(0,0,0,${0.05 + Math.random() * 0.08})`; g.beginPath(); g.moveTo(0, i * 16 + Math.random() * 8); g.bezierCurveTo(400, i * 15, 800, i * 17, 1200, i * 16); g.stroke(); }
  g.save();
  g.setTransform(1, 0.06, -0.12, 0.95, 330, 70);
  const light = g.createLinearGradient(0, 0, 560, 0); light.addColorStop(0, '#d9d6cf'); light.addColorStop(1, '#fbfaf6');
  g.fillStyle = light; g.fillRect(0, 0, 560, 760);
  g.fillStyle = '#222'; g.font = 'bold 34px Georgia'; g.fillText('Quarterly Notes', 50, 80);
  g.font = '19px Georgia';
  const words = 'The scanner finds the page edges with a Canny edge detector and a Hough transform, then maps the four corners to a flat rectangle with a homography. Adaptive thresholding turns uneven lighting into crisp black text.'.split(' ');
  let y = 140, line = '';
  for (const w of words.concat(words)) { if (g.measureText(line + w).width > 460) { g.fillText(line, 50, y); y += 32; line = ''; } line += w + ' '; }
  g.fillText(line, 50, y);
  g.restore();
  const img = new Image(); img.onload = () => loadImage(img); img.src = c.toDataURL('image/jpeg', 0.92);
};
