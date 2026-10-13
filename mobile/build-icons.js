/**
 * Regenerates the launcher icon set from assets/krios-mark.png.
 *
 * Run: node build-icons.js
 *
 * Why a script rather than hand-edited PNGs: the app icon has to exist in
 * several coordinated variants (full plate, adaptive foreground, monochrome
 * themed layer). Regenerating them together keeps the mark's scale and padding
 * identical across all three, which is what makes an icon look intentional
 * rather than assembled.
 *
 * Nothing here runs in the app. This is a build-time asset step, so there is no
 * runtime cost.
 */
const fs = require('fs');
const path = require('path');
const { PNG } = require('pngjs');

const ASSETS = path.join(__dirname, 'assets');
const MARK = path.join(ASSETS, 'krios-mark.png');

/** Brand violet ramp, matching the app's primary colour. */
const PLATE_FROM = [99, 102, 241];   // #6366f1
const PLATE_TO = [139, 92, 246];     // #8b5cf6
const PLATE_TOP = [76, 29, 149];     // deeper violet at the top edge

/** Adaptive icons are masked to the middle ~66%, so the mark must sit inside it. */
const ADAPTIVE_MARK_SCALE = 0.46;
const PLATE_MARK_SCALE = 0.62;
const SPLASH_MARK_SCALE = 0.34;

const read = (file) => PNG.sync.read(fs.readFileSync(file));

/** Box-filter downscale of an RGBA buffer. Good enough for logo artwork. */
function resize(src, targetW, targetH) {
  if (src.width === targetW && src.height === targetH) return src;
  const out = new PNG({ width: targetW, height: targetH });
  const sx = src.width / targetW;
  const sy = src.height / targetH;
  for (let y = 0; y < targetH; y++) {
    const y0 = Math.floor(y * sy);
    const y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
    for (let x = 0; x < targetW; x++) {
      const x0 = Math.floor(x * sx);
      const x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let yy = y0; yy < y1 && yy < src.height; yy++) {
        for (let xx = x0; xx < x1 && xx < src.width; xx++) {
          const i = (yy * src.width + xx) * 4;
          r += src.data[i]; g += src.data[i + 1]; b += src.data[i + 2]; a += src.data[i + 3];
          n++;
        }
      }
      const o = (y * targetW + x) * 4;
      out.data[o] = n ? r / n : 0;
      out.data[o + 1] = n ? g / n : 0;
      out.data[o + 2] = n ? b / n : 0;
      out.data[o + 3] = n ? a / n : 0;
    }
  }
  return out;
}

function newCanvas(size, fill) {
  const png = new PNG({ width: size, height: size });
  for (let y = 0; y < size; y++) {
    const t = y / (size - 1);
    const r = Math.round(PLATE_TOP[0] + (PLATE_FROM[0] - PLATE_TOP[0]) * t);
    const g = Math.round(PLATE_TOP[1] + (PLATE_FROM[1] - PLATE_TOP[1]) * t);
    const b = Math.round(PLATE_TOP[2] + (PLATE_FROM[2] - PLATE_TOP[2]) * t);
    for (let x = 0; x < size; x++) {
      const u = x / (size - 1);
      const o = (y * size + x) * 4;
      png.data[o] = Math.round(r + (PLATE_TO[0] - r) * u);
      png.data[o + 1] = Math.round(g + (PLATE_TO[1] - g) * u);
      png.data[o + 2] = Math.round(b + (PLATE_TO[2] - b) * u);
      png.data[o + 3] = 255;
    }
  }
  if (fill) fill(png);
  return png;
}

/** Alpha-composite `mark` centred on `base`, scaled to `scale` of the canvas. */
function compositeMark(base, mark, scale) {
  const size = Math.round(base.width * scale);
  const m = resize(mark, size, Math.round(mark.height * (size / mark.width)));
  const offsetX = Math.round((base.width - size) / 2);
  const offsetY = Math.round((base.height - m.height) / 2);

  for (let y = 0; y < m.height; y++) {
    const ty = offsetY + y;
    if (ty < 0 || ty >= base.height) continue;
    for (let x = 0; x < m.width; x++) {
      const tx = offsetX + x;
      if (tx < 0 || tx >= base.width) continue;
      const si = (y * m.width + x) * 4;
      const alpha = m.data[si + 3] / 255;
      if (alpha === 0) continue;
      const di = (ty * base.width + tx) * 4;
      // The mark is a light pastel, so lift it toward white where it overlaps
      // the violet plate to keep the edges crisp.
      base.data[di] = Math.round(base.data[di] * (1 - alpha) + 255 * alpha);
      base.data[di + 1] = Math.round(base.data[di + 1] * (1 - alpha) + 255 * alpha);
      base.data[di + 2] = Math.round(base.data[di + 2] * (1 - alpha) + 255 * alpha);
      base.data[di + 3] = 255;
    }
  }
  return base;
}

/** Flat white silhouette on transparent — Android themed (monochrome) icons. */
function monochrome(mark, size = 1024) {
  const out = new PNG({ width: size, height: size });
  const scale = 0.52;
  const mSize = Math.round(size * scale);
  const m = resize(mark, mSize, Math.round(mark.height * (mSize / mark.width)));
  const ox = Math.round((size - mSize) / 2);
  const oy = Math.round((size - m.height) / 2);
  for (let y = 0; y < m.height; y++) {
    for (let x = 0; x < m.width; x++) {
      const si = (y * m.width + x) * 4;
      if (m.data[si + 3] < 24) continue;
      const di = ((oy + y) * size + (ox + x)) * 4;
      out.data[di] = 255; out.data[di + 1] = 255; out.data[di + 2] = 255;
      out.data[di + 3] = 255;
    }
  }
  return out;
}

function write(name, png) {
  const file = path.join(ASSETS, name);
  fs.writeFileSync(file, PNG.sync.write(png));
  console.log(`  wrote ${name.padEnd(22)} ${png.width}x${png.height}  ${(fs.statSync(file).size / 1024).toFixed(0)} KB`);
}

const mark = read(MARK);
console.log(`source mark: ${mark.width}x${mark.height}`);

console.log('generating:');
// Full plate — the square iOS and older Android use.
write('icon.png', compositeMark(newCanvas(1024), mark, PLATE_MARK_SCALE));

// Adaptive foreground — transparent, mark kept inside the masked safe zone.
write('adaptive-icon.png', compositeMark(newCanvas(1024, p => p.data.fill(0)), mark, ADAPTIVE_MARK_SCALE));

// Themed icon layer for Android 13+; the OS recolours this to match the
// user's wallpaper, which is the closest a launcher icon gets to "follows mode".
write('monochrome-icon.png', monochrome(mark, 1024));

// Splash — stays dark so the logo reads against the dark launch window.
write('splash-icon.png', compositeMark(newCanvas(1024), mark, SPLASH_MARK_SCALE));

console.log('done');
