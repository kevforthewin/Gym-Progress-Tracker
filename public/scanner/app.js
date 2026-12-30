import { buildPdf, detectPage, enhance, isUsableQuad, outputSize, warp } from './scan.js';

const $ = (sel) => document.querySelector(sel);
const MAX_PHOTO = 2600; // längste Seite in Pixeln; hält den Speicher auf dem iPhone im Rahmen
const INSET = [{ x: 0.04, y: 0.04 }, { x: 0.96, y: 0.04 }, { x: 0.96, y: 0.96 }, { x: 0.04, y: 0.96 }];

/** @type {{file: File, turns: number, corners: {x:number,y:number}[], mode: string, jpeg: Uint8Array, width: number, height: number, url: string}[]} */
let pages = [];
let queue = []; // noch nicht zugeschnittene Fotos
let current = null; // {file, turns, corners, canvas, index} – index nur beim Bearbeiten einer fertigen Seite
let shared = true;

function show(id) {
  for (const main of document.querySelectorAll('main')) main.hidden = main.id !== id;
}

async function busy(work) {
  $('#busy').hidden = false;
  await new Promise((r) => setTimeout(r, 30)); // Hinweis erst zeichnen lassen
  try {
    return await work();
  } finally {
    $('#busy').hidden = true;
  }
}

function newCanvas(width, height) {
  return Object.assign(document.createElement('canvas'), { width, height });
}
const pixels = (canvas) => canvas.getContext('2d', { willReadFrequently: true });

/** Safari gibt Canvas-Speicher sonst erst spät frei. */
function release(canvas) {
  if (canvas) canvas.width = canvas.height = 0;
}

/* ---------- Foto laden ---------- */

async function loadPhoto(file, turns) {
  const img = new Image();
  img.src = URL.createObjectURL(file);
  try {
    await img.decode();
    const scale = Math.min(1, MAX_PHOTO / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.round(img.naturalWidth * scale), h = Math.round(img.naturalHeight * scale);
    const canvas = turns % 2 ? newCanvas(h, w) : newCanvas(w, h);
    const ctx = pixels(canvas);
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((turns * Math.PI) / 2);
    ctx.drawImage(img, -w / 2, -h / 2, w, h);
    return canvas;
  } finally {
    URL.revokeObjectURL(img.src);
  }
}

/** In Halbierungsschritten verkleinern, damit feine Muster keine falschen Kanten ergeben. */
function detect(canvas) {
  let small = canvas;
  while (Math.max(small.width, small.height) > 256) {
    const f = Math.max(0.5, 256 / Math.max(small.width, small.height));
    const next = newCanvas(Math.round(small.width * f), Math.round(small.height * f));
    pixels(next).drawImage(small, 0, 0, next.width, next.height);
    if (small !== canvas) release(small);
    small = next;
  }
  return detectPage(pixels(small).getImageData(0, 0, small.width, small.height));
}

/* ---------- Zuschneiden ---------- */

async function openCrop(next) {
  try {
    await busy(async () => {
      const canvas = await loadPhoto(next.file, next.turns);
      release(current?.canvas);
      current = { ...next, canvas, corners: next.corners ?? detect(canvas) ?? INSET.map((p) => ({ ...p })) };
    });
  } catch {
    alert('Dieses Foto lässt sich nicht öffnen.');
    return closeCrop();
  }
  $(`[name=mode][value=${next.mode ?? 'doc'}]`).checked = true;
  $('#cancel').textContent = next.index === undefined ? 'Abbrechen' : 'Seite löschen';
  show('crop');
  layout();
}

/** Nächstes wartendes Foto, sonst Übersicht. */
function closeCrop() {
  release(current?.canvas);
  current = null;
  if (queue.length) return openCrop({ file: queue.shift(), turns: 0 });
  renderPages();
}

function layout() {
  if (!current) return;
  const { canvas } = current;
  const stage = $('#stage');
  // 24 px Rand, damit Eckpunkte am Bildrand greifbar bleiben
  const scale = Math.min((stage.clientWidth - 24) / canvas.width, (stage.clientHeight - 24) / canvas.height);
  const w = canvas.width * scale, h = canvas.height * scale;
  $('#photo').style.width = `${w}px`;
  $('#photo').style.height = `${h}px`;
  const view = $('#view');
  view.width = Math.round(w * devicePixelRatio);
  view.height = Math.round(h * devicePixelRatio);
  view.getContext('2d').drawImage(canvas, 0, 0, view.width, view.height);
  drawCorners();
}

function drawCorners() {
  const photo = $('#photo');
  const w = photo.clientWidth, h = photo.clientHeight;
  document.querySelectorAll('.corner').forEach((el, i) => {
    el.style.left = `${current.corners[i].x * 100}%`;
    el.style.top = `${current.corners[i].y * 100}%`;
  });
  $('#outline polygon').setAttribute('points', current.corners.map((p) => `${p.x * w},${p.y * h}`).join(' '));
}

/** Verschiebt eine Ecke, solange das Viereck gültig bleibt. */
function moveCorner(i, x, y) {
  const corners = current.corners.map((p) => ({ ...p }));
  corners[i] = { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
  const { width, height } = current.canvas;
  if (!isUsableQuad(corners.map((p) => ({ x: p.x * width, y: p.y * height })))) return;
  current.corners = corners;
  drawCorners();
}

function drawLoupe(i) {
  const loupe = $('#loupe');
  const { canvas, corners } = current;
  const ctx = loupe.getContext('2d');
  const size = loupe.width;
  const span = Math.max(canvas.width, canvas.height) / 9;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, size, size);
  ctx.drawImage(canvas, corners[i].x * canvas.width - span / 2, corners[i].y * canvas.height - span / 2, span, span, 0, 0, size, size);
  ctx.strokeStyle = '#3898ff';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(size / 2, size / 2 - 30); ctx.lineTo(size / 2, size / 2 + 30);
  ctx.moveTo(size / 2 - 30, size / 2); ctx.lineTo(size / 2 + 30, size / 2);
  ctx.stroke();
  // Lupe auf die Seite legen, auf der der Finger nicht ist
  loupe.style.left = corners[i].x < 0.5 ? 'auto' : '0';
  loupe.style.right = corners[i].x < 0.5 ? '0' : 'auto';
  loupe.hidden = false;
}

document.querySelectorAll('.corner').forEach((el, i) => {
  let grab = null; // Abstand Finger ↔ Ecke, damit nichts springt
  el.addEventListener('pointerdown', (e) => {
    const r = $('#photo').getBoundingClientRect();
    grab = { x: current.corners[i].x * r.width - (e.clientX - r.left), y: current.corners[i].y * r.height - (e.clientY - r.top) };
    el.setPointerCapture(e.pointerId);
    drawLoupe(i);
  });
  el.addEventListener('pointermove', (e) => {
    if (!grab) return;
    const r = $('#photo').getBoundingClientRect();
    moveCorner(i, (e.clientX - r.left + grab.x) / r.width, (e.clientY - r.top + grab.y) / r.height);
    drawLoupe(i);
  });
  el.addEventListener('lostpointercapture', () => { grab = null; $('#loupe').hidden = true; });
  el.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!step) return;
    e.preventDefault();
    moveCorner(i, current.corners[i].x + step[0] * 0.005, current.corners[i].y + step[1] * 0.005);
  });
});

$('#rotate').addEventListener('click', () => {
  // Ecken mitdrehen (90° im Uhrzeigersinn), oben-links bleibt vorn
  const [tl, tr, br, bl] = current.corners.map((p) => ({ x: 1 - p.y, y: p.x }));
  openCrop({ ...current, turns: (current.turns + 1) % 4, corners: [bl, tl, tr, br], mode: $('[name=mode]:checked').value });
});

$('#cancel').addEventListener('click', () => {
  if (current.index !== undefined) {
    if (!confirm('Diese Seite löschen?')) return;
    URL.revokeObjectURL(pages[current.index].url);
    pages.splice(current.index, 1);
    shared = false;
  }
  closeCrop();
});

$('#done').addEventListener('click', async () => {
  const { file, turns, corners, canvas, index } = current;
  const mode = $('[name=mode]:checked').value;
  try {
    const page = await busy(async () => {
      const src = pixels(canvas).getImageData(0, 0, canvas.width, canvas.height);
      const quad = corners.map((p) => ({ x: p.x * src.width, y: p.y * src.height }));
      const { width, height } = outputSize(quad, src.width, src.height);
      const out = new ImageData(width, height);
      warp(src, quad, out);
      if (mode === 'doc') enhance(out);
      const target = newCanvas(width, height);
      target.getContext('2d').putImageData(out, 0, 0);
      const blob = await new Promise((r) => target.toBlob(r, 'image/jpeg', 0.82));
      release(target);
      if (!blob) throw new Error('JPEG fehlgeschlagen');
      return { file, turns, corners, mode, width, height, jpeg: new Uint8Array(await blob.arrayBuffer()), url: URL.createObjectURL(blob) };
    });
    if (index === undefined) {
      if (!pages.length) $('#name').value = defaultName();
      pages.push(page);
    } else {
      URL.revokeObjectURL(pages[index].url);
      pages[index] = page;
    }
    shared = false;
  } catch {
    alert('Das hat nicht geklappt. Bitte nochmal versuchen.');
    return;
  }
  closeCrop();
});

/* ---------- Seiten & Teilen ---------- */

function defaultName() {
  const d = new Date();
  const two = (n) => String(n).padStart(2, '0');
  return `Scan ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

function renderPages() {
  if (!pages.length) return show('start');
  $('#list').classList.toggle('single', pages.length === 1);
  $('#list').replaceChildren(...pages.map((page, index) => {
    const button = document.createElement('button');
    const img = Object.assign(new Image(), { src: page.url, alt: '' });
    button.append(img, `Seite ${index + 1} bearbeiten`);
    button.addEventListener('click', () => openCrop({ ...page, index }));
    return button;
  }));
  show('pages');
}

$('#share').addEventListener('click', async () => {
  // Bis navigator.share darf nichts gewartet werden, sonst blockt iOS das Teilen-Menü.
  const name = $('#name').value.replace(/[\\/:*?"<>|]/g, '-').trim() || defaultName();
  const file = new File([buildPdf(pages)], `${name}.pdf`, { type: 'application/pdf' });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      shared = true;
    } catch (e) {
      if (e.name !== 'AbortError') alert('Teilen hat nicht geklappt. Bitte nochmal versuchen.');
    }
    return;
  }
  // Browser ohne Datei-Teilen (z. B. am Computer): herunterladen
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: file.name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  shared = true;
});

$('#new').addEventListener('click', () => {
  if (!shared && !confirm('Dieser Scan wurde noch nicht geteilt. Trotzdem verwerfen?')) return;
  pages.forEach((p) => URL.revokeObjectURL(p.url));
  pages = [];
  shared = true;
  renderPages();
});

document.querySelectorAll('input[type=file]').forEach((input) => {
  input.addEventListener('change', () => {
    queue = [...input.files];
    input.value = ''; // dasselbe Foto darf nochmal gewählt werden
    if (queue.length) openCrop({ file: queue.shift(), turns: 0 });
  });
});

addEventListener('resize', layout);
navigator.serviceWorker?.register('sw.js').catch(() => undefined);
