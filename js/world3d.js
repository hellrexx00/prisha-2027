import * as THREE from '../vendor/three.module.js';
import {
  cl,
  pr,
  lerp,
  expoOut,
  backOut,
  settle,
  hash2,
  ridgedFbm,
  makeSeededRng,
  poissonScatter,
  buildVoxelTextures,
} from './textures.js';

const DIGIT_BITMAPS = {
  '2': ['1111', '0001', '1111', '1000', '1111'],
  '0': ['1111', '1001', '1001', '1001', '1111'],
  '7': ['1111', '0001', '0010', '0100', '0100'],
  P: ['111', '101', '111', '100', '100'],
  R: ['110', '101', '110', '101', '101'],
  I: ['111', '010', '010', '010', '111'],
  S: ['111', '100', '111', '001', '111'],
  H: ['101', '101', '111', '101', '101'],
  A: ['010', '101', '111', '101', '101'],
};

function makeContactShadowTexture() {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  const grad = ctx.createRadialGradient(32, 32, 4, 32, 32, 30);
  grad.addColorStop(0, 'rgba(32, 10, 34, 0.52)');
  grad.addColorStop(0.6, 'rgba(32, 10, 34, 0.18)');
  grad.addColorStop(1, 'rgba(32, 10, 34, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class PrishaWorld3D {
  constructor(canvas, fallbackCanvas, callbacks = {}) {
    this.canvas = canvas;
    this.fallbackCanvas = fallbackCanvas;
    this.onGiftOpen = callbacks.onGiftOpen || (() => {});
    this.onBeatChange = callbacks.onBeatChange || (() => {});
    this.onFirstInteract = callbacks.onFirstInteract || (() => {});
    this.onError = callbacks.onError || (() => {});

    this.disposed = false;
    this.useFallback = false;
    this.rafId = null;

    // Deterministic timeline & interactive wave boost
    this.timelineT = 0;
    this.manualSeekMode = false;
    this.waveTriggerAt = -10;
    this.lastBeatLabel = '';
    this.peakPlayed = false;

    // Orbit / Pan spherical rig (phone-friendly, auto-pulls back on portrait)
    const isPortrait = (this.canvas.parentElement?.clientWidth || 360) < 500;
    this.baseRadius = isPortrait ? 12.8 : 11.2;
    this.camTarget = new THREE.Vector3(-0.1, 1.85, -0.15);
    this.camState = { theta: 0.12, phi: 1.16, radius: this.baseRadius };
    this.camGoal = { theta: 0.12, phi: 1.16, radius: this.baseRadius };
    this.userInteracted = false;

    this.giftStates = [
      { opened: false, openAt: -10, lidPivot: null, hitMeshes: [], badge: null, pos: new THREE.Vector3() },
      { opened: false, openAt: -10, lidPivot: null, hitMeshes: [], badge: null, pos: new THREE.Vector3() },
      { opened: false, openAt: -10, lidPivot: null, hitMeshes: [], badge: null, pos: new THREE.Vector3() },
    ];

    this.fireworkParticles = [];
    this.lanterns = [];
    this.blossomCanopies = [];
    this.cloudPuffs = [];

    this.init();
  }

  init() {
    try {
      this.renderer = new THREE.WebGLRenderer({
        canvas: this.canvas,
        antialias: window.innerWidth >= 768,
        alpha: false,
        preserveDrawingBuffer: true,
        powerPreference: 'high-performance',
      });
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.25));
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.08;
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = THREE.PCFShadowMap;

      this.scene = new THREE.Scene();
      this.scene.fog = new THREE.FogExp2(0x3a1c3d, 0.017);

      const rect = this.canvas.parentElement.getBoundingClientRect();
      const w = Math.max(300, rect.width || 360);
      const h = Math.max(300, rect.height || 480);
      this.camera = new THREE.PerspectiveCamera(44, w / h, 0.1, 140);
      this.renderer.setSize(w, h, false);

      this.textures = buildVoxelTextures();
      this.contactShadowTex = makeContactShadowTexture();
      this.raycaster = new THREE.Raycaster();

      // Build all 7 Worldcraft Layers in strict bottom-up order
      this._buildLightingAndSky();     // Layer 5 base (sky dome, PMREM IBL, tight shadows)
      this._buildIslandAndSpline();    // Layer 1 (terrain voxels, spline path, pond, 2027 arch, trees)
      this._buildPrishaAvatar();       // Layer 1 + 4 (articulated Roblox Prisha + crown + sparkler)
      this._buildGiftBoxes();          // Layer 1 (3 interactive hinged gift boxes)
      this._buildPopulationScatter();  // Layer 2 (Poisson-disc InstancedMesh grass/flowers/rocks)
      this._buildVolumetricsAndFX();   // Layer 6 (eroded glow clouds, GPU petals, firework pool)

      this._bindControls();
      this._handleResize();
      window.addEventListener('resize', this._onResizeBound = () => this._handleResize());

      // Expose deterministic hook & ready state
      window.__seek = (t) => {
        this.manualSeekMode = true;
        this.seek(Number(t) || 0);
        this.renderer.render(this.scene, this.camera);
      };
      window.__ready = true;

      this.lastFrameMs = performance.now();
      this._tick(this.lastFrameMs);
    } catch (err) {
      this.onError(`3D preview switched to safe mode: ${err.message}`);
      this._initFallback2D();
    }
  }

  _initFallback2D() {
    this.useFallback = true;
    this.canvas.hidden = true;
    this.fallbackCanvas.hidden = false;
    const ctx = this.fallbackCanvas.getContext('2d', { willReadFrequently: true });

    const draw2D = (t) => {
      if (this.disposed) return;
      const w = (this.fallbackCanvas.width = this.fallbackCanvas.clientWidth || 360);
      const h = (this.fallbackCanvas.height = this.fallbackCanvas.clientHeight || 460);
      const grad = ctx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, '#1B0E24');
      grad.addColorStop(0.55, '#4A2146');
      grad.addColorStop(1, '#E78FA8');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      ctx.fillStyle = '#FFE6B0';
      ctx.font = '700 42px Georgia, serif';
      ctx.textAlign = 'center';
      ctx.fillText('2027', w / 2, h * 0.42 + Math.sin(t * 2) * 5);
      ctx.fillStyle = '#FFEAF2';
      ctx.font = '600 18px sans-serif';
      ctx.fillText('Happy New Year, Madam Jii ❤️', w / 2, h * 0.54);
      this.rafId = requestAnimationFrame(() => draw2D(performance.now() * 0.001));
    };
    window.__seek = (t) => draw2D(t);
    window.__ready = true;
    draw2D(0);
  }

  // --- LAYER 5: Sky Dome, Pixel Stars, Procedural PMREM IBL & Tight Key Shadows ---
  _buildLightingAndSky() {
    // Atmospheric Twilight Sky Dome Shader
    const skyGeo = new THREE.SphereGeometry(68, 24, 16);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
      },
      vertexShader: `
        varying vec3 vWorldDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(position);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        varying vec3 vWorldDir;
        uniform float uTime;
        void main() {
          float h = clamp(vWorldDir.y * 0.5 + 0.5, 0.0, 1.0);
          vec3 zenith = vec3(0.095, 0.045, 0.145);
          vec3 mid = vec3(0.32, 0.13, 0.30);
          vec3 horizon = vec3(0.95, 0.58, 0.68);
          vec3 col = mix(horizon, mid, smoothstep(0.34, 0.62, h));
          col = mix(col, zenith, smoothstep(0.60, 0.92, h));
          // Soft sun/moon horizon glow behind 2027 arch
          float glow = pow(max(0.0, dot(normalize(vWorldDir), normalize(vec3(0.0, 0.18, -1.0)))), 7.0);
          col += vec3(1.0, 0.72, 0.52) * glow * 0.42;
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.skyMat = skyMat;
    this.scene.add(new THREE.Mesh(skyGeo, skyMat));

    // Pixel Stars
    const starCount = 180;
    const starPos = new Float32Array(starCount * 3);
    const rng = makeSeededRng(1027);
    for (let i = 0; i < starCount; i++) {
      const th = rng() * Math.PI * 2;
      const ph = Math.acos(0.15 + rng() * 0.85);
      const r = 52 + rng() * 8;
      starPos[i * 3] = Math.sin(ph) * Math.cos(th) * r;
      starPos[i * 3 + 1] = Math.cos(ph) * r;
      starPos[i * 3 + 2] = Math.sin(ph) * Math.sin(th) * r;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
    const starMat = new THREE.PointsMaterial({
      color: 0xffe6c8,
      size: 0.42,
      transparent: true,
      opacity: 0.88,
      sizeAttenuation: true,
    });
    this.stars = new THREE.Points(starGeo, starMat);
    this.scene.add(this.stars);

    // Procedural IBL via PMREMGenerator for warm champagne gold & crown highlights
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color(0x9d6886);
    const warmPanel = new THREE.Mesh(
      new THREE.PlaneGeometry(18, 18),
      new THREE.MeshBasicMaterial({ color: 0xffe6bd, side: THREE.DoubleSide })
    );
    warmPanel.position.set(5, 8, 8);
    warmPanel.lookAt(0, 0, 0);
    envScene.add(warmPanel);
    const rosePanel = new THREE.Mesh(
      new THREE.PlaneGeometry(18, 14),
      new THREE.MeshBasicMaterial({ color: 0xffbcd4, side: THREE.DoubleSide })
    );
    rosePanel.position.set(-7, 5, -6);
    rosePanel.lookAt(0, 0, 0);
    envScene.add(rosePanel);
    this.scene.environment = pmrem.fromScene(envScene, 0.04).texture;
    this.scene.environmentIntensity = 1.15;
    pmrem.dispose();

    // Motivated 3200K Golden-Rose Key Light + Lavender Sky Fill (~3:1 ratio)
    const hemi = new THREE.HemisphereLight(0xf6b9d0, 0x3b2144, 0.82);
    this.scene.add(hemi);

    this.keyLight = new THREE.DirectionalLight(0xffd4a8, 2.15);
    this.keyLight.position.set(6.5, 11.5, 7.5);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(512, 512);
    this.keyLight.shadow.camera.near = 2;
    this.keyLight.shadow.camera.far = 28;
    const d = 8.5;
    this.keyLight.shadow.camera.left = -d;
    this.keyLight.shadow.camera.right = d;
    this.keyLight.shadow.camera.top = d;
    this.keyLight.shadow.camera.bottom = -d;
    this.keyLight.shadow.bias = -0.0006;
    this.scene.add(this.keyLight);

    const rimLight = new THREE.DirectionalLight(0xff94b8, 0.95);
    rimLight.position.set(-6, 5.5, -7);
    this.scene.add(rimLight);
  }

  _addContactShadow(parent, x, y, z, scale = 1.1) {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(scale, scale),
      new THREE.MeshBasicMaterial({
        map: this.contactShadowTex,
        transparent: true,
        depthWrite: false,
        opacity: 0.72,
      })
    );
    m.rotation.x = -Math.PI / 2;
    m.position.set(x, y + 0.015, z);
    parent.add(m);
    return m;
  }

  // --- LAYER 1 & 3: Stepped Voxel Island, Spline Path, Pond Shader, 2027 Monument, Sakura Trees ---
  _buildIslandAndSpline() {
    this.worldGroup = new THREE.Group();
    this.scene.add(this.worldGroup);

    // Build stepped voxel columns inside a sculpted organic radius (chunky Tier-2/3 mobile-safe density)
    const voxelSize = 0.72;
    const topGeo = new THREE.BoxGeometry(voxelSize, voxelSize, voxelSize);
    const topMat = new THREE.MeshStandardMaterial({
      map: this.textures.grassTop,
      roughness: 0.85,
      metalness: 0.02,
    });
    const cliffMat = new THREE.MeshStandardMaterial({
      map: this.textures.stoneCliff,
      roughness: 0.92,
      metalness: 0.04,
    });

    const topPositions = [];
    const cliffPositions = [];
    const gridR = 9;

    this.islandHeightAt = (wx, wz) => {
      const dist = Math.hypot(wx, wz);
      if (dist < 2.2) return 0.44;
      const n = ridgedFbm(wx * 0.18 + 3.1, wz * 0.18 - 1.4, 3);
      return 0.44 + Math.round((n - 0.45) * 2.0) * 0.18;
    };

    for (let gx = -gridR; gx <= gridR; gx++) {
      for (let gz = -gridR; gz <= gridR; gz++) {
        const wx = gx * voxelSize;
        const wz = gz * voxelSize;
        const dist = Math.hypot(wx, wz);
        const edgeNoise = ridgedFbm(wx * 0.24 + 5.2, wz * 0.24 + 2.7, 3) * 1.3;
        const maxR = 5.9 + edgeNoise;
        if (dist > maxR) continue;

        // Carve rose-lotus pond basin on left-front (-2.45, 0.85)
        const pondDist = Math.hypot(wx + 2.45, wz - 0.85);
        if (pondDist < 1.35) {
          cliffPositions.push([wx, -0.18, wz]);
          continue;
        }

        const nearGifts =
          Math.hypot(wx + 1.55, wz - 2.25) < 1.1 ||
          Math.hypot(wx - 1.95, wz - 1.85) < 1.1 ||
          Math.hypot(wx - 2.05, wz + 0.75) < 1.1;
        const topY = (dist < 3.1 || nearGifts)
          ? 0.08
          : 0.08 + Math.max(0, Math.round((ridgedFbm(wx * 0.2, wz * 0.2, 2) - 0.5) * 2)) * 0.24;
        topPositions.push([wx, topY, wz]);

        // Tapered floating island underside stalactite depth
        const depthLayers = Math.max(1, Math.round((1 - dist / maxR) * 3.8 + hash2(gx, gz) * 1.2));
        for (let d = 1; d <= depthLayers; d++) {
          cliffPositions.push([wx, topY - d * voxelSize, wz]);
        }
      }
    }

    const topInst = new THREE.InstancedMesh(topGeo, topMat, topPositions.length);
    topInst.receiveShadow = true;
    topInst.castShadow = false;
    const dummy = new THREE.Object3D();
    topPositions.forEach(([x, y, z], i) => {
      dummy.position.set(x, y, z);
      dummy.updateMatrix();
      topInst.setMatrixAt(i, dummy.matrix);
    });
    topInst.instanceMatrix.needsUpdate = true;
    this.worldGroup.add(topInst);

    const cliffInst = new THREE.InstancedMesh(topGeo, cliffMat, cliffPositions.length);
    cliffInst.receiveShadow = false;
    cliffInst.castShadow = false;
    cliffPositions.forEach(([x, y, z], i) => {
      dummy.position.set(x, y, z);
      dummy.updateMatrix();
      cliffInst.setMatrixAt(i, dummy.matrix);
    });
    cliffInst.instanceMatrix.needsUpdate = true;
    this.worldGroup.add(cliffInst);

    // Layer 3: Rose-Lotus Water Shader Pond
    this.pondMat = new THREE.ShaderMaterial({
      transparent: true,
      uniforms: {
        uTime: { value: 0 },
      },
      vertexShader: `
        varying vec2 vUv;
        uniform float uTime;
        void main() {
          vUv = uv;
          vec3 p = position;
          p.z += sin(p.x * 4.0 + uTime * 2.2) * 0.018 + cos(p.y * 4.5 - uTime * 1.8) * 0.015;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
        }
      `,
      fragmentShader: `
        varying vec2 vUv;
        uniform float uTime;
        void main() {
          float d = length(vUv - 0.5) * 2.0;
          float ripple = sin(d * 18.0 - uTime * 3.0) * 0.5 + 0.5;
          vec3 deepCol = vec3(0.45, 0.22, 0.44);
          vec3 crestCol = vec3(0.98, 0.72, 0.84);
          vec3 col = mix(deepCol, crestCol, ripple * 0.38 + smoothstep(0.65, 1.0, d) * 0.45);
          float alpha = 0.86 * (1.0 - smoothstep(0.92, 1.0, d));
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
    const pond = new THREE.Mesh(new THREE.CircleGeometry(1.42, 24), this.pondMat);
    pond.rotation.x = -Math.PI / 2;
    pond.position.set(-2.45, 0.26, 0.85);
    this.worldGroup.add(pond);

    // Glowing voxel lotus flower on pond
    const lotusMat = new THREE.MeshStandardMaterial({
      color: 0xffb3cd,
      emissive: 0xe64d84,
      emissiveIntensity: 0.45,
      roughness: 0.4,
    });
    const lotus = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.16, 0.32), lotusMat);
    lotus.position.set(-2.35, 0.34, 0.78);
    this.worldGroup.add(lotus);

    // Layer 1.2: Catmull-Rom Spline Cobblestone Path
    const pathCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(2.4, 0.45, 4.3),
      new THREE.Vector3(1.1, 0.45, 2.4),
      new THREE.Vector3(0.0, 0.45, 0.4),
      new THREE.Vector3(0.0, 0.45, -1.6),
      new THREE.Vector3(0.0, 0.45, -3.1),
    ]);
    this.pathSamples = pathCurve.getPoints(20);
    const stoneGeo = new THREE.BoxGeometry(0.68, 0.12, 0.56);
    const stoneMat = new THREE.MeshStandardMaterial({
      map: this.textures.cobble,
      roughness: 0.88,
      metalness: 0.04,
    });
    this.pathSamples.forEach((p, i) => {
      if (i % 2 !== 0) return;
      const tile = new THREE.Mesh(stoneGeo, stoneMat);
      tile.position.set(p.x, 0.44, p.z);
      tile.rotation.y = (hash2(i, 9) - 0.5) * 0.25;
      tile.receiveShadow = true;
      this.worldGroup.add(tile);
    });

    // Golden "2027" Voxel Monument Archway
    this._build2027Monument();

    // 3 Hero Voxel Cherry Blossom Trees (framed inside viewport)
    this._buildSakuraTree(-3.4, 0.44, -2.0, 1.08);
    this._buildSakuraTree(3.55, 0.44, -1.85, 0.98);
    this._buildSakuraTree(3.75, 0.44, 1.35, 0.82);

    // Floating Voxel Heart Crystal above the pond
    const heartGroup = new THREE.Group();
    const heartMat = new THREE.MeshStandardMaterial({
      color: 0xff5e93,
      emissive: 0xd82867,
      emissiveIntensity: 0.5,
      roughness: 0.25,
      metalness: 0.35,
    });
    const heartPattern = [
      '0110110',
      '1111111',
      '1111111',
      '0111110',
      '0011100',
      '0001000',
    ];
    const hVoxel = new THREE.BoxGeometry(0.14, 0.14, 0.14);
    heartPattern.forEach((row, ry) => {
      for (let rx = 0; rx < row.length; rx++) {
        if (row[rx] === '1') {
          const b = new THREE.Mesh(hVoxel, heartMat);
          b.position.set((rx - 3) * 0.14, (2.5 - ry) * 0.14, 0);
          heartGroup.add(b);
        }
      }
    });
    heartGroup.position.set(-2.45, 1.35, 0.85);
    this.heartCrystal = heartGroup;
    this.worldGroup.add(heartGroup);
  }

  _build2027Monument() {
    this.monumentGroup = new THREE.Group();
    this.monumentGroup.position.set(0, 0.45, -3.15);

    const pillarMat = new THREE.MeshStandardMaterial({
      map: this.textures.stoneCliff,
      roughness: 0.9,
      metalness: 0.05,
    });
    const goldMat = new THREE.MeshStandardMaterial({
      map: this.textures.goldVoxel,
      roughness: 0.24,
      metalness: 0.58,
      emissive: 0xd48d2a,
      emissiveIntensity: 0.42,
    });

    // Two stone & gold pillars
    [-2.15, 2.15].forEach((px) => {
      const col = new THREE.Mesh(new THREE.BoxGeometry(0.58, 2.4, 0.58), pillarMat);
      col.position.set(px, 1.2, 0);
      col.castShadow = true;
      col.receiveShadow = true;
      this.monumentGroup.add(col);

      const cap = new THREE.Mesh(new THREE.BoxGeometry(0.74, 0.26, 0.74), goldMat);
      cap.position.set(px, 2.48, 0);
      cap.castShadow = true;
      this.monumentGroup.add(cap);

      this._addContactShadow(this.worldGroup, px, 0.44, -3.15, 1.25);
    });

    // Beam
    const beam = new THREE.Mesh(new THREE.BoxGeometry(5.1, 0.34, 0.64), goldMat);
    beam.position.set(0, 2.66, 0);
    beam.castShadow = true;
    this.monumentGroup.add(beam);

    // "PRISHA" + "2027" Golden Voxel Text mounted atop the arch in matching 3D style
    this.digitsGroup = new THREE.Group();
    this.digitsGroup.position.set(0, 3.38, 0);

    const buildVoxelLine = (chars, voxelSize, spacing, yOff) => {
      const lineGrp = new THREE.Group();
      const geo = new THREE.BoxGeometry(voxelSize, voxelSize, voxelSize * 1.2);
      chars.forEach((ch, dIdx) => {
        const bmp = DIGIT_BITMAPS[ch];
        if (!bmp) return;
        const cols = bmp[0].length;
        const offsetX = (dIdx - (chars.length - 1) * 0.5) * spacing;
        bmp.forEach((row, ry) => {
          for (let rx = 0; rx < cols; rx++) {
            if (row[rx] === '1') {
              const cube = new THREE.Mesh(geo, goldMat);
              cube.position.set(
                offsetX + (rx - (cols - 1) * 0.5) * voxelSize,
                yOff + (2 - ry) * voxelSize,
                0
              );
              cube.castShadow = true;
              lineGrp.add(cube);
            }
          }
        });
      });
      return lineGrp;
    };

    // "2027" lower golden row + "PRISHA" golden row right above it!
    this.digitsGroup.add(buildVoxelLine(['2', '0', '2', '7'], 0.21, 1.05, 0.0));
    this.digitsGroup.add(buildVoxelLine(['P', 'R', 'I', 'S', 'H', 'A'], 0.16, 0.68, 1.25));

    this.monumentGroup.add(this.digitsGroup);
    this.worldGroup.add(this.monumentGroup);
  }

  _buildSakuraTree(x, y, z, scale = 1) {
    const tree = new THREE.Group();
    tree.position.set(x, y, z);
    tree.scale.setScalar(scale);

    const barkMat = new THREE.MeshStandardMaterial({
      color: 0x5c3a47,
      roughness: 0.92,
      metalness: 0.02,
    });
    const trunk1 = new THREE.Mesh(new THREE.BoxGeometry(0.42, 1.55, 0.42), barkMat);
    trunk1.position.set(0, 0.78, 0);
    trunk1.castShadow = true;
    tree.add(trunk1);

    const trunk2 = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.9, 0.3), barkMat);
    trunk2.position.set(0.24, 1.65, 0.08);
    trunk2.rotation.z = -0.35;
    trunk2.castShadow = true;
    tree.add(trunk2);

    // Layer 4: Wind-swaying blossom canopies (custom vertex displacement)
    const canopyMat = new THREE.MeshStandardMaterial({
      map: this.textures.blossom,
      roughness: 0.72,
      metalness: 0.02,
    });
    canopyMat.onBeforeCompile = (shader) => {
      shader.uniforms.uWindTime = { value: 0 };
      this.blossomCanopies.push(shader.uniforms.uWindTime);
      shader.vertexShader = `
        uniform float uWindTime;
        ${shader.vertexShader}
      `.replace(
        '#include <begin_vertex>',
        `
        #include <begin_vertex>
        float sway = sin(uWindTime * 1.9 + position.x * 1.7 + position.z * 1.3) * 0.065;
        transformed.x += sway * smoothstep(-0.3, 0.8, position.y);
        transformed.z += cos(uWindTime * 1.5 + position.y) * 0.03;
        `
      );
    };

    const puffs = [
      [0, 2.25, 0, 1.45, 0.85, 1.45],
      [0.65, 2.05, 0.35, 1.05, 0.7, 1.05],
      [-0.58, 1.95, -0.25, 0.95, 0.65, 0.95],
      [0.15, 2.75, -0.1, 0.9, 0.6, 0.9],
    ];
    puffs.forEach(([px, py, pz, sx, sy, sz]) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), canopyMat);
      m.position.set(px, py, pz);
      m.castShadow = true;
      m.receiveShadow = true;
      tree.add(m);
    });

    // Hanging glowing sakura lantern
    const lanternPivot = new THREE.Group();
    lanternPivot.position.set(0.65, 1.68, 0.35);
    const cord = new THREE.Mesh(
      new THREE.BoxGeometry(0.04, 0.32, 0.04),
      new THREE.MeshStandardMaterial({ color: 0x3a202d, roughness: 0.9 })
    );
    cord.position.y = -0.16;
    const bulb = new THREE.Mesh(
      new THREE.BoxGeometry(0.24, 0.32, 0.24),
      new THREE.MeshStandardMaterial({
        color: 0xffd5a6,
        emissive: 0xff9a62,
        emissiveIntensity: 1.15,
        roughness: 0.35,
      })
    );
    bulb.position.y = -0.44;
    lanternPivot.add(cord, bulb);
    tree.add(lanternPivot);
    this.lanterns.push(lanternPivot);

    this._addContactShadow(this.worldGroup, x, y, z, 1.35 * scale);
    this.worldGroup.add(tree);
  }

  // --- LAYER 1 & 4: Articulated Roblox-Style Prisha ("Madam Jii") Avatar ---
  _buildPrishaAvatar() {
    const root = new THREE.Group();
    root.position.set(0, 0.45, 0.45);
    this.avatarRoot = root;
    this.avatarShadow = this._addContactShadow(this.worldGroup, 0, 0.44, 0.45, 1.15);

    const skinMat = new THREE.MeshStandardMaterial({ color: 0xffe0cc, roughness: 0.65 });
    const hairMat = new THREE.MeshStandardMaterial({ color: 0x2a1628, roughness: 0.72 });
    const gownMat = new THREE.MeshStandardMaterial({
      map: this.textures.gown,
      roughness: 0.5,
      metalness: 0.08,
    });
    const skirtMat = new THREE.MeshStandardMaterial({
      color: 0xd84f7b,
      roughness: 0.54,
      metalness: 0.06,
    });
    const shoeMat = new THREE.MeshStandardMaterial({ color: 0xf0c06b, roughness: 0.32, metalness: 0.7 });
    const goldMat = new THREE.MeshStandardMaterial({
      map: this.textures.goldVoxel,
      roughness: 0.22,
      metalness: 0.58,
      emissive: 0xd48d2a,
      emissiveIntensity: 0.4,
    });

    // Pelvis -> Torso
    this.pelvis = new THREE.Group();
    this.pelvis.position.set(0, 0.72, 0);
    root.add(this.pelvis);

    const skirt = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.32, 0.46), skirtMat);
    skirt.position.set(0, -0.02, 0);
    skirt.castShadow = true;
    this.pelvis.add(skirt);

    this.torso = new THREE.Group();
    this.torso.position.set(0, 0.12, 0);
    this.pelvis.add(this.torso);

    const torsoMesh = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.68, 0.38), gownMat);
    torsoMesh.position.set(0, 0.34, 0);
    torsoMesh.castShadow = true;
    this.torso.add(torsoMesh);

    // Legs (Hinged at hips)
    const makeLeg = (xOff) => {
      const hip = new THREE.Group();
      hip.position.set(xOff, -0.1, 0);
      const legMesh = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.52, 0.28), skinMat);
      legMesh.position.set(0, -0.26, 0);
      legMesh.castShadow = true;
      const shoe = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.14, 0.32), shoeMat);
      shoe.position.set(0, -0.54, 0.02);
      shoe.castShadow = true;
      hip.add(legMesh, shoe);
      this.pelvis.add(hip);
      return hip;
    };
    this.leftHip = makeLeg(-0.18);
    this.rightHip = makeLeg(0.18);

    // Arms (Upper + Lower elbow pivot for Roblox R15 lag!)
    const makeArm = (side) => {
      const shoulder = new THREE.Group();
      shoulder.position.set(side * 0.47, 0.62, 0);
      const sleeve = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.3, 0.24), skirtMat);
      sleeve.position.set(0, -0.13, 0);
      sleeve.castShadow = true;
      shoulder.add(sleeve);

      const elbow = new THREE.Group();
      elbow.position.set(0, -0.28, 0);
      const forearm = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.32, 0.22), skinMat);
      forearm.position.set(0, -0.16, 0);
      forearm.castShadow = true;
      elbow.add(forearm);
      shoulder.add(elbow);
      this.torso.add(shoulder);
      return { shoulder, elbow };
    };
    this.leftArm = makeArm(-1);
    this.rightArm = makeArm(1);

    // Golden Star Sparkler Wand in Right Hand
    this.wandGroup = new THREE.Group();
    this.wandGroup.position.set(0, -0.32, 0.12);
    this.wandGroup.rotation.x = Math.PI * 0.35;
    const stick = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.56, 0.05), goldMat);
    stick.position.y = 0.24;
    const starTip = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.14, 0),
      new THREE.MeshStandardMaterial({
        color: 0xffe49e,
        emissive: 0xffb84d,
        emissiveIntensity: 1.5,
        roughness: 0.2,
      })
    );
    starTip.position.y = 0.55;
    this.wandStar = starTip;
    this.wandGroup.add(stick, starTip);
    this.rightArm.elbow.add(this.wandGroup);

    // Head Group + Face Swapper (Blink!) + Hair + Royal Crown
    this.headGroup = new THREE.Group();
    this.headGroup.position.set(0, 0.72, 0);
    this.torso.add(this.headGroup);

    this.faceMat = new THREE.MeshStandardMaterial({
      map: this.textures.faceOpen,
      roughness: 0.62,
    });
    const headMaterials = [
      skinMat, // +x
      skinMat, // -x
      hairMat, // +y
      skinMat, // -y
      this.faceMat, // +z (front!)
      hairMat, // -z
    ];
    const headMesh = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.54, 0.56), headMaterials);
    headMesh.position.set(0, 0.28, 0);
    headMesh.castShadow = true;
    this.headGroup.add(headMesh);

    // Side Hair Locks
    [-0.31, 0.31].forEach((hx) => {
      const lock = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.5, 0.44), hairMat);
      lock.position.set(hx, 0.24, -0.04);
      this.headGroup.add(lock);
    });

    // Lagged Flowing Ponytail (follows torso/head late)
    this.ponytail = new THREE.Group();
    this.ponytail.position.set(0, 0.34, -0.32);
    const tailMesh = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.52, 0.16), hairMat);
    tailMesh.position.set(0, -0.22, -0.06);
    tailMesh.castShadow = true;
    this.ponytail.add(tailMesh);
    this.headGroup.add(this.ponytail);

    // Golden Crown with Rose-Quartz Gem
    this.crown = new THREE.Group();
    this.crown.position.set(0, 0.58, 0.02);
    const band = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.11, 0.44), goldMat);
    this.crown.add(band);
    [-0.16, 0, 0.16].forEach((cx, idx) => {
      const spike = new THREE.Mesh(
        new THREE.BoxGeometry(0.09, idx === 1 ? 0.18 : 0.12, 0.09),
        goldMat
      );
      spike.position.set(cx, idx === 1 ? 0.12 : 0.09, 0.17);
      this.crown.add(spike);
    });
    const gem = new THREE.Mesh(
      new THREE.BoxGeometry(0.09, 0.09, 0.09),
      new THREE.MeshStandardMaterial({
        color: 0xff6da2,
        emissive: 0xe63577,
        emissiveIntensity: 0.65,
        roughness: 0.18,
      })
    );
    gem.position.set(0, 0.07, 0.23);
    this.crown.add(gem);
    this.headGroup.add(this.crown);

    this.worldGroup.add(root);
  }

  // --- LAYER 1: 3 Interactive Hinged Voxel Gift Boxes ---
  _buildGiftBoxes() {
    const spots = [
      { x: -1.55, y: 0.44, z: 2.25, tex: this.textures.gift0 },
      { x: 1.95, y: 0.44, z: 1.85, tex: this.textures.gift1 },
      { x: 2.05, y: 0.44, z: -0.75, tex: this.textures.gift2 },
    ];

    spots.forEach((spot, idx) => {
      const g = new THREE.Group();
      g.position.set(spot.x, spot.y, spot.z);

      const mat = new THREE.MeshStandardMaterial({
        map: spot.tex,
        roughness: 0.45,
        metalness: 0.12,
      });

      const base = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.54, 0.68), mat);
      base.position.y = 0.27;
      base.castShadow = true;
      base.receiveShadow = true;
      base.userData.giftIndex = idx;
      g.add(base);

      // Hinged lid at back edge
      const lidPivot = new THREE.Group();
      lidPivot.position.set(0, 0.54, -0.34);
      const lid = new THREE.Mesh(new THREE.BoxGeometry(0.74, 0.16, 0.74), mat);
      lid.position.set(0, 0.06, 0.34);
      lid.castShadow = true;
      lid.userData.giftIndex = idx;
      lidPivot.add(lid);

      const bow = new THREE.Mesh(
        new THREE.BoxGeometry(0.24, 0.12, 0.24),
        new THREE.MeshStandardMaterial({ color: 0xffe49e, roughness: 0.3, metalness: 0.65 })
      );
      bow.position.set(0, 0.18, 0.34);
      bow.userData.giftIndex = idx;
      lidPivot.add(bow);
      g.add(lidPivot);

      // Floating pixel star/heart indicator above unopened box
      const badge = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.14, 0),
        new THREE.MeshStandardMaterial({
          color: 0xffc6df,
          emissive: 0xe64d84,
          emissiveIntensity: 0.85,
          roughness: 0.25,
        })
      );
      badge.position.set(0, 1.05, 0);
      badge.userData.giftIndex = idx;
      g.add(badge);

      this._addContactShadow(this.worldGroup, spot.x, spot.y, spot.z, 1.05);
      this.worldGroup.add(g);

      this.giftStates[idx].lidPivot = lidPivot;
      this.giftStates[idx].badge = badge;
      this.giftStates[idx].hitMeshes = [base, lid, bow, badge];
      this.giftStates[idx].pos.set(spot.x, spot.y + 0.6, spot.z);
    });
  }

  // --- LAYER 2: Poisson-Disc Scatter + GPU InstancedMesh Foliage & Outer Satellite Rocks ---
  _buildPopulationScatter() {
    const rng = makeSeededRng(2027);
    const pts = poissonScatter({
      bounds: { minX: -5.6, maxX: 5.6, minZ: -5.2, maxZ: 5.2 },
      minDist: 0.72,
      maxCount: 78,
      rng,
      reject: (x, z) => {
        if (Math.hypot(x, z) > 5.7) return true;
        if (Math.hypot(x, z - 0.45) < 1.3) return true; // Keep avatar plaza clear
        if (Math.hypot(x + 2.45, z - 0.85) < 1.65) return true; // Keep pond clear
        if (Math.abs(x) < 1.1 && z < 0.8 && z > -3.8) return true; // Keep path clear
        return false;
      },
    });

    const bladeGeo = new THREE.BoxGeometry(0.11, 0.26, 0.11);
    const bladeMat = new THREE.MeshStandardMaterial({ color: 0xf7b9ce, roughness: 0.78 });
    const grassInst = new THREE.InstancedMesh(bladeGeo, bladeMat, pts.length);
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();

    pts.forEach((p, i) => {
      const s = 0.75 + rng() * 0.7;
      dummy.position.set(p.x, 0.48, p.z);
      dummy.rotation.set(0, rng() * Math.PI * 2, (rng() - 0.5) * 0.15);
      dummy.scale.set(s, s * (0.8 + rng() * 0.6), s);
      dummy.updateMatrix();
      grassInst.setMatrixAt(i, dummy.matrix);
      color.setHSL(0.93 + (rng() - 0.5) * 0.05, 0.68, 0.74 + rng() * 0.14);
      grassInst.setColorAt(i, color);
    });
    grassInst.instanceMatrix.needsUpdate = true;
    if (grassInst.instanceColor) grassInst.instanceColor.needsUpdate = true;
    this.worldGroup.add(grassInst);

    // Outer floating mini voxel rocks framing the horizon (below eye-line so 2027 arch stays clean)
    const rockGeo = new THREE.BoxGeometry(0.65, 0.48, 0.65);
    const rockMat = new THREE.MeshStandardMaterial({ map: this.textures.stoneCliff, roughness: 0.9 });
    this.orbitRocks = new THREE.InstancedMesh(rockGeo, rockMat, 12);
    for (let i = 0; i < 12; i++) {
      const ang = (i / 12) * Math.PI * 2 + 0.26;
      const rad = 8.6 + (i % 3) * 1.3;
      dummy.position.set(Math.cos(ang) * rad, -1.35 + Math.sin(i * 2.1) * 0.55, Math.sin(ang) * rad);
      dummy.rotation.set(rng() * 0.4, rng() * 3.1, rng() * 0.4);
      dummy.scale.setScalar(0.75 + rng() * 0.75);
      dummy.updateMatrix();
      this.orbitRocks.setMatrixAt(i, dummy.matrix);
    }
    this.orbitRocks.instanceMatrix.needsUpdate = true;
    this.worldGroup.add(this.orbitRocks);
  }

  // --- LAYER 6: Soft Noise-Eroded Glow Clouds, Drifting Blossom Petals & Pixel Fireworks ---
  _buildVolumetricsAndFX() {
    // Tier 2/3 Soft Noise-Eroded Cloud Puffs (never hard balloon spheres)
    const cloudMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        varying vec2 vUv;
        uniform float uTime;
        float hash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }
        float vnoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
                     mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
        }
        void main() {
          vec2 d = (vUv - 0.5) * 2.0;
          float dist = length(d);
          float n = vnoise(vUv * 4.5 + vec2(uTime * 0.12, 0.0));
          float alpha = smoothstep(0.92, 0.18, dist + (n - 0.5) * 0.45) * 0.34;
          vec3 col = mix(vec3(0.75, 0.46, 0.68), vec3(1.0, 0.86, 0.92), smoothstep(0.7, 0.0, dist));
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
    this.cloudMat = cloudMat;

    const cloudSpots = [
      [-6.5, -1.6, -4.5, 6.2],
      [6.2, -1.4, -3.2, 5.6],
      [-5.2, -2.0, 4.8, 5.2],
      [5.4, -1.9, 4.2, 5.8],
    ];
    cloudSpots.forEach(([x, y, z, s]) => {
      const puff = new THREE.Mesh(new THREE.PlaneGeometry(s, s * 0.58), cloudMat);
      puff.position.set(x, y, z);
      this.scene.add(puff);
      this.cloudPuffs.push(puff);
    });

    // GPU Drifting Cherry Blossom Petals + Stardust
    const petalCount = 220;
    const petalPos = new Float32Array(petalCount * 3);
    const petalSeed = new Float32Array(petalCount);
    const rng = makeSeededRng(7727);
    for (let i = 0; i < petalCount; i++) {
      petalPos[i * 3] = (rng() - 0.5) * 16;
      petalPos[i * 3 + 1] = rng() * 8 - 1;
      petalPos[i * 3 + 2] = (rng() - 0.5) * 16;
      petalSeed[i] = rng() * 100;
    }
    const petalGeo = new THREE.BufferGeometry();
    petalGeo.setAttribute('position', new THREE.BufferAttribute(petalPos, 3));
    petalGeo.setAttribute('aSeed', new THREE.BufferAttribute(petalSeed, 1));
    this.petalMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
      },
      vertexShader: `
        attribute float aSeed;
        uniform float uTime;
        varying float vAlpha;
        void main() {
          vec3 p = position;
          p.y = mod(p.y - uTime * 0.65 + aSeed, 9.0) - 1.2;
          p.x += sin(uTime * 0.9 + aSeed) * 0.65;
          p.z += cos(uTime * 0.75 + aSeed * 1.3) * 0.55;
          vAlpha = smoothstep(-1.2, 0.2, p.y) * (1.0 - smoothstep(6.2, 7.8, p.y));
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_PointSize = clamp(24.0 / max(1.0, -mv.z), 3.0, 9.0);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: `
        varying float vAlpha;
        void main() {
          vec2 c = abs(gl_PointCoord - 0.5);
          if (max(c.x, c.y) > 0.45) discard;
          gl_FragColor = vec4(1.0, 0.76, 0.87, vAlpha * 0.88);
        }
      `,
    });
    this.scene.add(new THREE.Points(petalGeo, this.petalMat));

    // Dynamic 3D Pixel Firework System (InstancedMesh cubes)
    this.maxFwCubes = 260;
    const fwGeo = new THREE.BoxGeometry(0.14, 0.14, 0.14);
    const fwMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.fwInst = new THREE.InstancedMesh(fwGeo, fwMat, this.maxFwCubes);
    this.fwInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.fwInst.frustumCulled = false;
    this.scene.add(this.fwInst);

    const zeroDummy = new THREE.Object3D();
    zeroDummy.scale.setScalar(0);
    zeroDummy.updateMatrix();
    for (let i = 0; i < this.maxFwCubes; i++) {
      this.fwInst.setMatrixAt(i, zeroDummy.matrix);
      this.fwInst.setColorAt(i, new THREE.Color(0xffc2d8));
    }
    this.fwInst.instanceMatrix.needsUpdate = true;
  }

  launchFireworkBurst(origin = null, heartShape = false) {
    const pos = origin
      ? origin.clone()
      : new THREE.Vector3((Math.random() - 0.5) * 6.5, 4.3 + Math.random() * 2.4, -2.5 + (Math.random() - 0.5) * 3.0);
    const palette = [0xff8ab4, 0xffd58e, 0xffffff, 0xf25c92, 0xc996ff];
    const count = heartShape ? 44 : 36;

    for (let i = 0; i < count; i++) {
      let vx, vy, vz;
      if (heartShape) {
        const a = (i / count) * Math.PI * 2;
        const hx = 16 * Math.pow(Math.sin(a), 3);
        const hy = 13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a);
        vx = hx * 0.15;
        vy = hy * 0.15 + 1.2;
        vz = (Math.random() - 0.5) * 0.9;
      } else {
        const th = Math.random() * Math.PI * 2;
        const ph = Math.acos(2 * Math.random() - 1);
        const spd = 2.4 + Math.random() * 2.3;
        vx = Math.sin(ph) * Math.cos(th) * spd;
        vy = Math.cos(ph) * spd + 1.1;
        vz = Math.sin(ph) * Math.sin(th) * spd;
      }
      this.fireworkParticles.push({
        x: pos.x,
        y: pos.y,
        z: pos.z,
        vx,
        vy,
        vz,
        age: 0,
        life: 1.35 + Math.random() * 0.45,
        color: new THREE.Color(palette[i % palette.length]),
      });
    }
    if (this.fireworkParticles.length > this.maxFwCubes) {
      this.fireworkParticles.splice(0, this.fireworkParticles.length - this.maxFwCubes);
    }
  }

  openGift(index) {
    const g = this.giftStates[index];
    if (!g) return;
    if (!g.opened) {
      g.opened = true;
      g.openAt = this.timelineT;
      if (g.badge) g.badge.visible = false;
    } else {
      g.openAt = this.timelineT;
    }
    this.launchFireworkBurst(new THREE.Vector3(g.pos.x, g.pos.y + 2.2, g.pos.z), true);
    this.onGiftOpen(index);
  }

  triggerWave() {
    this.waveTriggerAt = this.timelineT;
    this.launchFireworkBurst(new THREE.Vector3(0, 4.8, -1.2), true);
  }

  replayEntrance() {
    this.manualSeekMode = false;
    this.timelineT = 0;
    this.peakPlayed = false;
    this.userInteracted = false;
    this.camGoal = { theta: 0.12, phi: 1.16, radius: this.baseRadius };
  }

  resetView() {
    this.userInteracted = true;
    this.camGoal = { theta: 0.12, phi: 1.16, radius: this.baseRadius };
  }

  zoomBy(delta) {
    this.userInteracted = true;
    this.camGoal.radius = cl(this.camGoal.radius + delta, 5.8, 17.5);
  }

  // --- Deterministic Pure Function of Time: seek(t) ---
  seek(t) {
    this.timelineT = t;

    // Beat status reporting (5-Beat Story Arc with quiet before 4.2s Peak)
    let beatLabel = 'Free Pan · Tap Sky or Gifts';
    if (t < 1.5) beatLabel = 'Beat 1 · Twilight Push-In';
    else if (t < 3.2) beatLabel = 'Beat 2 · 2027 Monument Rise';
    else if (t < 4.15) beatLabel = 'Beat 3 · Quiet Before Midnight';
    else if (t < 6.0) beatLabel = 'Beat 4 · 2027 Peak Celebration!';

    if (beatLabel !== this.lastBeatLabel) {
      this.lastBeatLabel = beatLabel;
      this.onBeatChange(beatLabel, t);
    }

    // 1. "2027" Monument Rise (Anticipation dip then overshoot settle)
    const archP = pr(t, 1.35, 3.05);
    const archScale = t < 1.35 ? 0.01 : Math.max(0.01, backOut(archP));
    this.digitsGroup.scale.setScalar(archScale);
    this.digitsGroup.position.y = 3.38 + (1 - expoOut(archP)) * -0.9;

    // 2. Peak Firework Burst at t ≈ 4.2s (after 0.5s hush)
    if (!this.manualSeekMode && t >= 4.2 && !this.peakPlayed) {
      this.peakPlayed = true;
      this.launchFireworkBurst(new THREE.Vector3(-1.8, 4.9, -2.0), true);
      this.launchFireworkBurst(new THREE.Vector3(1.9, 5.2, -1.8), false);
    }

    // 3. Articulated Prisha Avatar Animation (Root first -> joints lag 0.07/0.14/0.20s, 0.035s L/R break)
    const dropP = pr(t, 0.25, 1.2);
    const dropY = (1 - settle(dropP, 0.2, 12, 5)) * 2.4;

    // Wave excitement factor (from 4.2s peak or user Wave button)
    const peakAge = t - 4.2;
    const btnAge = t - this.waveTriggerAt;
    const activeAge = btnAge >= 0 && btnAge < 2.2 ? btnAge : peakAge >= 0 && peakAge < 2.2 ? peakAge : -1;

    let jumpY = 0;
    let waveAmp = 0;
    if (activeAge >= 0) {
      // Wind-up crouch 0..0.32s, power jump 0.32..0.85s, damped wave settle
      if (activeAge < 0.32) {
        jumpY = -Math.sin((activeAge / 0.32) * Math.PI) * 0.14;
      } else {
        const jP = pr(activeAge, 0.32, 0.95);
        jumpY = Math.sin(jP * Math.PI) * 0.42;
      }
      waveAmp = Math.sin(activeAge * 10.5) * Math.exp(-activeAge * 1.15);
    }

    const breath = Math.sin(t * 2.2) * 0.025;
    this.avatarRoot.position.y = 0.45 + dropY + jumpY;
    this.pelvis.position.y = 0.72 + breath;

    // Squash & stretch on drop/jump landing
    const stretch = activeAge >= 0 && activeAge < 0.32 ? 0.92 : activeAge >= 0.32 && activeAge < 0.7 ? 1.07 : 1;
    this.avatarRoot.scale.set(1 / Math.sqrt(stretch), stretch, 1 / Math.sqrt(stretch));
    this.avatarShadow.scale.setScalar(1.15 * (1 - clamp01(dropY + jumpY) * 0.35));

    // Root torso sway -> lagged head/ponytail/arms
    this.torso.rotation.y = Math.sin(t * 1.35) * 0.08;
    this.torso.rotation.z = Math.sin((t - 0.05) * 1.35) * 0.035;

    this.headGroup.rotation.y = Math.sin((t - 0.07) * 1.35) * 0.11;
    this.headGroup.rotation.z = Math.sin((t - 0.09) * 1.6) * 0.05;
    this.crown.position.y = 0.58 + Math.sin((t - 0.12) * 2.6) * 0.02;

    // Periodic Eye Blink every 3.4s (never static dead face)
    const blinkCycle = t % 3.4;
    const isBlinking = blinkCycle > 3.18 && blinkCycle < 3.32;
    const desiredMap = isBlinking ? this.textures.faceBlink : this.textures.faceOpen;
    if (this.faceMat.map !== desiredMap) {
      this.faceMat.map = desiredMap;
      this.faceMat.needsUpdate = true;
    }

    // Ponytail lag (0.20s behind torso)
    this.ponytail.rotation.x = 0.16 + Math.sin((t - 0.2) * 2.2) * 0.1 + Math.max(0, jumpY) * 0.6;
    this.ponytail.rotation.z = Math.sin((t - 0.2) * 1.35) * 0.12;

    // Right arm sparkler wave + Left arm 0.035s offset
    this.rightArm.shoulder.rotation.z = 0.32 + Math.sin((t - 0.06) * 2.0) * 0.08 + waveAmp * 0.72 + (activeAge >= 0 ? 1.45 : 0.25);
    this.rightArm.shoulder.rotation.x = -0.35 + Math.cos((t - 0.06) * 1.8) * 0.06;
    this.rightArm.elbow.rotation.z = 0.35 + Math.sin((t - 0.14) * 3.0) * 0.14 + waveAmp * 0.45;
    this.wandStar.rotation.y = t * 2.5;

    this.leftArm.shoulder.rotation.z = -0.22 - Math.sin((t - 0.095) * 2.0) * 0.07;
    this.leftArm.elbow.rotation.z = -0.18 - Math.sin((t - 0.175) * 2.0) * 0.06;

    // Subtle leg bounce
    this.leftHip.rotation.x = Math.sin(t * 2.2) * 0.03;
    this.rightHip.rotation.x = Math.sin((t - 0.035) * 2.2) * 0.03;

    // 4. Hinged Gift Boxes + Bobbing Badges
    this.giftStates.forEach((g, idx) => {
      if (g.opened) {
        const op = pr(t, g.openAt, g.openAt + 0.65);
        g.lidPivot.rotation.x = -backOut(op) * 1.55;
      } else if (g.badge) {
        g.badge.position.y = 1.05 + Math.sin(t * 2.8 + idx * 1.3) * 0.12;
        g.badge.rotation.y = t * 1.8 + idx;
      }
    });

    // 5. Heart Crystal, Lanterns & Shaders
    this.heartCrystal.position.y = 1.35 + Math.sin(t * 2.1) * 0.16;
    this.heartCrystal.rotation.y = t * 0.9;
    this.lanterns.forEach((l, i) => {
      l.rotation.z = Math.sin(t * 1.6 + i * 2.1) * 0.11;
      l.rotation.x = Math.cos(t * 1.3 + i) * 0.06;
    });
    this.blossomCanopies.forEach((u) => { u.value = t; });
    this.pondMat.uniforms.uTime.value = t;
    this.skyMat.uniforms.uTime.value = t;
    this.cloudMat.uniforms.uTime.value = t;
    this.petalMat.uniforms.uTime.value = t;

    // Face cloud puffs toward camera
    this.cloudPuffs.forEach((p) => p.lookAt(this.camera.position));

    // 6. Camera Motion (Beat 1 Push-in -> Beat 4 Pull-back reveal -> Gentle Idle Drift OR User Orbit)
    if (!this.userInteracted && !this.manualSeekMode) {
      if (t < 4.15) {
        const p = expoOut(pr(t, 0, 4.1));
        this.camGoal.radius = lerp(this.baseRadius + 2.2, this.baseRadius - 0.9, p);
        this.camGoal.theta = lerp(-0.32, 0.12, p);
        this.camGoal.phi = lerp(1.06, 1.17, p);
      } else {
        const rev = expoOut(pr(t, 4.15, 5.8));
        const baseR = lerp(this.baseRadius - 0.9, this.baseRadius, rev);
        this.camGoal.radius = baseR;
        this.camGoal.theta = 0.12 + Math.sin((t - 4.15) * 0.32) * 0.22;
        this.camGoal.phi = 1.16 + Math.cos((t - 4.15) * 0.25) * 0.04;
      }
    }

    this._applyCamera();
  }

  _applyCamera() {
    this.camState.theta = lerp(this.camState.theta, this.camGoal.theta, 0.12);
    this.camState.phi = lerp(this.camState.phi, this.camGoal.phi, 0.12);
    this.camState.radius = lerp(this.camState.radius, this.camGoal.radius, 0.12);

    const { theta, phi, radius } = this.camState;
    const sinPhi = Math.sin(phi);
    this.camera.position.set(
      this.camTarget.x + radius * sinPhi * Math.sin(theta),
      this.camTarget.y + radius * Math.cos(phi),
      this.camTarget.z + radius * sinPhi * Math.cos(theta)
    );
    this.camera.lookAt(this.camTarget);
  }

  _stepFireworks(dt) {
    const dummy = new THREE.Object3D();
    for (let i = this.fireworkParticles.length - 1; i >= 0; i--) {
      const p = this.fireworkParticles[i];
      p.age += dt;
      if (p.age >= p.life) {
        this.fireworkParticles.splice(i, 1);
        continue;
      }
      p.vy -= 3.2 * dt;
      p.vx *= 0.98;
      p.vz *= 0.98;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
    }

    for (let i = 0; i < this.maxFwCubes; i++) {
      if (i < this.fireworkParticles.length) {
        const p = this.fireworkParticles[i];
        const fade = 1 - p.age / p.life;
        dummy.position.set(p.x, p.y, p.z);
        dummy.rotation.set(p.age * 4, p.age * 3, 0);
        dummy.scale.setScalar(Math.max(0.01, fade * 1.15));
        dummy.updateMatrix();
        this.fwInst.setMatrixAt(i, dummy.matrix);
        this.fwInst.setColorAt(i, p.color);
      } else {
        dummy.scale.setScalar(0);
        dummy.updateMatrix();
        this.fwInst.setMatrixAt(i, dummy.matrix);
      }
    }
    this.fwInst.instanceMatrix.needsUpdate = true;
    if (this.fwInst.instanceColor) this.fwInst.instanceColor.needsUpdate = true;
  }

  _tick(nowMs) {
    if (this.disposed) return;
    const dt = Math.min(0.05, Math.max(0.001, (nowMs - this.lastFrameMs) * 0.001));
    this.lastFrameMs = nowMs;

    if (!this.manualSeekMode) {
      this.seek(this.timelineT + dt);
    } else {
      this._applyCamera();
    }
    this._stepFireworks(dt);

    this.renderer.render(this.scene, this.camera);
    this.rafId = requestAnimationFrame((ms) => this._tick(ms));
  }

  _bindControls() {
    const el = this.canvas;
    const pointers = new Map();
    let downPos = null;
    let movedDist = 0;
    let prevPinchDist = null;

    const onPointerDown = (e) => {
      el.setPointerCapture?.(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 1) {
        downPos = { x: e.clientX, y: e.clientY };
        movedDist = 0;
      } else if (pointers.size === 2) {
        const pts = [...pointers.values()];
        prevPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      }
    };

    const onPointerMove = (e) => {
      if (!pointers.has(e.pointerId)) return;
      const prev = pointers.get(e.pointerId);
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (pointers.size === 1) {
        movedDist += Math.hypot(dx, dy);
        if (movedDist > 4) {
          this.userInteracted = true;
          this.onFirstInteract();
          this.camGoal.theta -= dx * 0.0085;
          this.camGoal.phi = cl(this.camGoal.phi - dy * 0.007, 0.35, 1.95);
        }
      } else if (pointers.size === 2) {
        const pts = [...pointers.values()];
        const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        if (prevPinchDist !== null) {
          this.userInteracted = true;
          this.camGoal.radius = cl(this.camGoal.radius - (dist - prevPinchDist) * 0.03, 5.8, 17.5);
        }
        prevPinchDist = dist;
      }
    };

    const onPointerUp = (e) => {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) prevPinchDist = null;
      if (pointers.size === 0 && downPos && movedDist < 8) {
        this._handleTap(e.clientX, e.clientY);
      }
    };

    const onWheel = (e) => {
      e.preventDefault();
      this.zoomBy(e.deltaY * 0.006);
      this.onFirstInteract();
    };

    el.addEventListener('pointerdown', onPointerDown);
    el.addEventListener('pointermove', onPointerMove);
    el.addEventListener('pointerup', onPointerUp);
    el.addEventListener('pointercancel', onPointerUp);
    el.addEventListener('wheel', onWheel, { passive: false });
  }

  _handleTap(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    this.raycaster.setFromCamera(ndc, this.camera);

    const allGiftMeshes = this.giftStates.flatMap((g) => g.hitMeshes);
    const hits = this.raycaster.intersectObjects(allGiftMeshes, false);
    if (hits.length > 0) {
      const idx = hits[0].object.userData.giftIndex;
      this.openGift(idx);
      return;
    }

    // Tap anywhere else -> launch a celebratory 3D firework along ray!
    const burstPos = this.raycaster.ray.origin
      .clone()
      .add(this.raycaster.ray.direction.clone().multiplyScalar(10.5));
    burstPos.y = Math.max(2.6, Math.min(7.5, burstPos.y));
    this.launchFireworkBurst(burstPos, Math.random() > 0.5);
  }

  _handleResize() {
    if (this.useFallback || !this.renderer) return;
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const w = Math.max(280, parent.clientWidth);
    const h = Math.max(320, parent.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  dispose() {
    this.disposed = true;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    if (this._onResizeBound) window.removeEventListener('resize', this._onResizeBound);
    this.renderer?.dispose();
  }
}

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}
