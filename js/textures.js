import * as THREE from '../vendor/three.module.js';

// --- AE / Animation-Director Math & Easing Helpers ---
export const cl = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
export const pr = (t, a, b) => cl((t - a) / Math.max(1e-6, b - a));
export const lerp = (a, b, t) => a + (b - a) * t;

export function cubicBezier(p1x, p1y, p2x, p2y, x) {
  const t = cl(x, 0, 1);
  let u = t;
  for (let i = 0; i < 6; i++) {
    const inv = 1 - u;
    const bx = 3 * inv * inv * u * p1x + 3 * inv * u * u * p2x + u * u * u;
    const dbx = 3 * inv * inv * p1x + 6 * inv * u * (p2x - p1x) + 3 * u * u * (1 - p2x);
    u = cl(u - (bx - t) / Math.max(1e-4, dbx), 0, 1);
  }
  const inv = 1 - u;
  return 3 * inv * inv * u * p1y + 3 * inv * u * u * p2y + u * u * u;
}

export const expoOut = (t) => cubicBezier(0.16, 1, 0.3, 1, t);
export const backOut = (t) => {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  const u = cl(t, 0, 1) - 1;
  return 1 + c3 * u * u * u + c1 * u * u;
};
export const easyEase = (t) => cubicBezier(0.75, 0, 0.25, 1, t);
export const settle = (t, amp = 0.14, freq = 14, decay = 5.5) => {
  const u = cl(t, 0, 1);
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  return 1 - Math.exp(-decay * u) * Math.cos(freq * u) * (1 - amp * u);
};

// --- Deterministic Noise & Poisson-Disc Scatter ---
export function hash2(x, z) {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

export function noise2(x, z) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

export function ridgedFbm(x, z, octaves = 4) {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    const n = 1 - Math.abs(noise2(x * freq, z * freq) * 2 - 1);
    sum += n * n * amp;
    norm += amp;
    freq *= 2.05;
    amp *= 0.48;
  }
  return sum / norm;
}

export function makeSeededRng(seed = 2027) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function poissonScatter({ bounds, minDist, maxCount, reject, rng }) {
  const cell = minDist / Math.SQRT2;
  const cols = Math.max(1, Math.ceil((bounds.maxX - bounds.minX) / cell));
  const rows = Math.max(1, Math.ceil((bounds.maxZ - bounds.minZ) / cell));
  const grid = new Int32Array(cols * rows).fill(-1);
  const pts = [];
  const active = [];

  const tryInsert = (x, z) => {
    const gx = Math.floor((x - bounds.minX) / cell);
    const gz = Math.floor((z - bounds.minZ) / cell);
    if (gx < 0 || gz < 0 || gx >= cols || gz >= rows) return false;
    for (let dz = -2; dz <= 2; dz++) {
      for (let dx = -2; dx <= 2; dx++) {
        const nx = gx + dx;
        const nz = gz + dz;
        if (nx < 0 || nz < 0 || nx >= cols || nz >= rows) continue;
        const idx = grid[nz * cols + nx];
        if (idx === -1) continue;
        const p = pts[idx];
        if ((p.x - x) ** 2 + (p.z - z) ** 2 < minDist * minDist) return false;
      }
    }
    if (reject && reject(x, z)) return false;
    grid[gz * cols + gx] = pts.length;
    pts.push({ x, z });
    active.push(pts.length - 1);
    return true;
  };

  for (let s = 0; s < 8 && active.length === 0; s++) {
    const sx = lerp(bounds.minX, bounds.maxX, 0.25 + rng() * 0.5);
    const sz = lerp(bounds.minZ, bounds.maxZ, 0.25 + rng() * 0.5);
    tryInsert(sx, sz);
  }

  while (active.length && pts.length < maxCount) {
    const aIdx = Math.floor(rng() * active.length);
    const base = pts[active[aIdx]];
    let placed = false;
    for (let k = 0; k < 22; k++) {
      const ang = rng() * Math.PI * 2;
      const rad = minDist * (1 + rng());
      if (tryInsert(base.x + Math.cos(ang) * rad, base.z + Math.sin(ang) * rad)) {
        placed = true;
        break;
      }
    }
    if (!placed) active.splice(aIdx, 1);
  }
  return pts;
}

// --- Crisp Pixel-Art CanvasTexture Generator (willReadFrequently: true) ---
function createPixelTex(size, drawFn) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = false;
  drawFn(ctx, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function buildVoxelTextures() {
  const makeFaceTex = (mode) =>
    createPixelTex(16, (ctx) => {
      // Warm soft skin tone with subtle cheek shading
      ctx.fillStyle = '#FFE0CC';
      ctx.fillRect(0, 0, 16, 16);
      ctx.fillStyle = '#F6CEB8';
      ctx.fillRect(0, 14, 16, 2);
      ctx.fillRect(0, 0, 1, 16);
      ctx.fillRect(15, 0, 1, 16);

      // Hair bangs peeking at top corners
      ctx.fillStyle = '#2B1829';
      ctx.fillRect(0, 0, 16, 2);
      ctx.fillRect(2, 2, 3, 1);
      ctx.fillRect(11, 2, 3, 1);

      // Rosy cheeks
      ctx.fillStyle = '#F28AA8';
      ctx.fillRect(2, 9, 2, 1);
      ctx.fillRect(12, 9, 2, 1);

      if (mode === 'blink') {
        ctx.fillStyle = '#241226';
        ctx.fillRect(3, 7, 3, 1);
        ctx.fillRect(10, 7, 3, 1);
      } else {
        // Sparkle anime/Roblox eyes
        ctx.fillStyle = '#241226';
        ctx.fillRect(3, 5, 3, 4);
        ctx.fillRect(10, 5, 3, 4);
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(4, 5, 1, 1);
        ctx.fillRect(11, 5, 1, 1);
        ctx.fillStyle = '#E8739B';
        ctx.fillRect(4, 8, 2, 1);
        ctx.fillRect(10, 8, 2, 1);
      }

      // Sweet pixel smile
      ctx.fillStyle = '#B84266';
      ctx.fillRect(6, 11, 4, 1);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(7, 11, 2, 1);
    });

  const grassTop = createPixelTex(16, (ctx) => {
    ctx.fillStyle = '#E99EB8';
    ctx.fillRect(0, 0, 16, 16);
    const tones = ['#F2B5CA', '#DF8AA9', '#F8CADB', '#D57D9D'];
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const h = hash2(x * 3.1, y * 7.3);
        if (h > 0.62) {
          ctx.fillStyle = tones[Math.floor(h * 17) % tones.length];
          ctx.fillRect(x, y, 1, 1);
        }
      }
    }
  });

  const stoneCliff = createPixelTex(16, (ctx) => {
    ctx.fillStyle = '#533B59';
    ctx.fillRect(0, 0, 16, 16);
    const tones = ['#654A6B', '#442F49', '#73577A', '#3B273F'];
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const h = hash2(x * 5.7, y * 2.9);
        ctx.fillStyle = tones[Math.floor(h * 11) % tones.length];
        ctx.fillRect(x, y, 1, 1);
      }
    }
    // Top moss rim
    ctx.fillStyle = '#C97595';
    ctx.fillRect(0, 0, 16, 2);
  });

  const cobble = createPixelTex(16, (ctx) => {
    ctx.fillStyle = '#EAD5DF';
    ctx.fillRect(0, 0, 16, 16);
    ctx.fillStyle = '#D7BAC7';
    ctx.fillRect(1, 1, 6, 6);
    ctx.fillRect(9, 2, 6, 5);
    ctx.fillRect(2, 9, 5, 6);
    ctx.fillRect(9, 9, 6, 5);
    ctx.fillStyle = '#F7EBF0';
    ctx.fillRect(2, 2, 4, 1);
    ctx.fillRect(10, 3, 4, 1);
  });

  const goldVoxel = createPixelTex(16, (ctx) => {
    ctx.fillStyle = '#E6B35A';
    ctx.fillRect(0, 0, 16, 16);
    ctx.fillStyle = '#FFD98E';
    ctx.fillRect(1, 1, 14, 2);
    ctx.fillRect(1, 1, 2, 14);
    ctx.fillStyle = '#BA8130';
    ctx.fillRect(0, 14, 16, 2);
    ctx.fillRect(14, 0, 2, 16);
  });

  const makeGiftTex = (baseHex, ribbonHex, highlightHex) =>
    createPixelTex(16, (ctx) => {
      ctx.fillStyle = baseHex;
      ctx.fillRect(0, 0, 16, 16);
      ctx.fillStyle = highlightHex;
      ctx.fillRect(1, 1, 5, 5);
      ctx.fillRect(10, 10, 5, 5);
      // Cross ribbon
      ctx.fillStyle = ribbonHex;
      ctx.fillRect(6, 0, 4, 16);
      ctx.fillRect(0, 6, 16, 4);
      ctx.fillStyle = '#FFF5D6';
      ctx.fillRect(7, 0, 1, 16);
      ctx.fillRect(0, 7, 16, 1);
    });

  const blossom = createPixelTex(16, (ctx) => {
    ctx.fillStyle = '#F7AFC8';
    ctx.fillRect(0, 0, 16, 16);
    const tones = ['#FFD4E4', '#F491B4', '#FFE7F0', '#E5799F'];
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const h = hash2(x * 4.3, y * 6.1);
        ctx.fillStyle = tones[Math.floor(h * 13) % tones.length];
        ctx.fillRect(x, y, 1, 1);
      }
    }
  });

  const gown = createPixelTex(16, (ctx) => {
    ctx.fillStyle = '#C9406C';
    ctx.fillRect(0, 0, 16, 16);
    ctx.fillStyle = '#E0628C';
    ctx.fillRect(1, 1, 14, 3);
    // Pixel heart crest on chest
    ctx.fillStyle = '#FFD78A';
    ctx.fillRect(6, 5, 1, 1);
    ctx.fillRect(9, 5, 1, 1);
    ctx.fillRect(5, 6, 6, 2);
    ctx.fillRect(6, 8, 4, 1);
    ctx.fillRect(7, 9, 2, 1);
    // Gold trim hem
    ctx.fillStyle = '#F0C06B';
    ctx.fillRect(0, 13, 16, 2);
  });

  return {
    faceOpen: makeFaceTex('open'),
    faceBlink: makeFaceTex('blink'),
    grassTop,
    stoneCliff,
    cobble,
    goldVoxel,
    blossom,
    gown,
    gift0: makeGiftTex('#F595B6', '#F5C469', '#FFB5CE'),
    gift1: makeGiftTex('#A97AD4', '#FFD88D', '#C59AE8'),
    gift2: makeGiftTex('#F2749A', '#FFFFFF', '#FF99B8'),
  };
}
