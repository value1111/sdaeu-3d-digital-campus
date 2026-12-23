
/* ===== 00_imports.js ===== */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/* ===== 01_core.js ===== */
/* ==========================================================================
   01 · 核心场景、材质、程序化立面与通用建造原语
   ========================================================================== */

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => Array.from(root.querySelectorAll(s));
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const TAU = Math.PI * 2;
const FONT_SANS = '"Noto Sans SC","Microsoft YaHei","PingFang SC",sans-serif';
const FONT_SERIF = '"Noto Serif SC","Songti SC","STSong",serif';
const FONT_CALLI = '"STXingkai","华文行楷","FZKai-Z03","KaiTi","STKaiti","Noto Serif SC",serif';

function seeded(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function pointInPoly(x, z, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], zi = poly[i][1], xj = poly[j][0], zj = poly[j][1];
    if (((zi > z) !== (zj > z)) && (x < (xj - xi) * (z - zi) / (zj - zi) + xi)) inside = !inside;
  }
  return inside;
}

function distToSegment(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az;
  const len2 = dx * dx + dz * dz || 1e-6;
  const t = clamp(((px - ax) * dx + (pz - az) * dz) / len2, 0, 1);
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}

function distToPolyline(x, z, pts) {
  let d = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    d = Math.min(d, distToSegment(x, z, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]));
  }
  return d;
}

function distToPolygonEdge(x, z, poly) {
  let d = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    d = Math.min(d, distToSegment(x, z, poly[j][0], poly[j][1], poly[i][0], poly[i][1]));
  }
  return d;
}

/* --------------------------------------------------------------------------
   渲染器与相机
   -------------------------------------------------------------------------- */
const canvas = $('#scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.04;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const MAX_ANISO = Math.min(16, renderer.capabilities.getMaxAnisotropy());

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0xd8e7f0, 620, 2150);

const camera = new THREE.PerspectiveCamera(40, window.innerWidth / window.innerHeight, 1.5, 6000);
camera.position.set(548, 352, 580);

const controls = new OrbitControls(camera, canvas);
controls.target.set(12, 10, 26);
controls.enableDamping = true;
controls.dampingFactor = 0.075;
controls.minDistance = 32;
controls.maxDistance = 1500;
controls.minPolarAngle = 0.1;
controls.maxPolarAngle = Math.PI / 2 - 0.035;
controls.rotateSpeed = 0.55;
controls.panSpeed = 0.8;
controls.zoomSpeed = 0.9;
controls.screenSpacePanning = false;
controls.update();

/* --------------------------------------------------------------------------
   全局状态
   -------------------------------------------------------------------------- */
const state = {
  campus: 'zibo',
  mode: 'day',
  selected: null,
  touring: false,
  tourIndex: 0,
  labels: true,
  sidebarOpen: false
};
const campuses = {};
let activeCampus = null;
let buildTarget = null;
let EXCL = [];
let roads = [];
let cameraAnim = null;
const clock = new THREE.Clock();
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
const tempObj = new THREE.Object3D();
const tempColor = new THREE.Color();

const emissives = [];
const signMats = [];
const waterMats = [];
const flags = [];
const cloudMats = [];
const glowSprites = [];

function tagPick(obj, id) {
  if (!id || !buildTarget) return;
  obj.userData.landmarkId = id;
  buildTarget.pickables.push(obj);
}

/* --------------------------------------------------------------------------
   天空、太阳、环境光与云
   -------------------------------------------------------------------------- */
const skyUniforms = {
  topColor: { value: new THREE.Color('#5e9ddb') },
  horizonColor: { value: new THREE.Color('#dfeef9') },
  bottomColor: { value: new THREE.Color('#eaf0f3') },
  sunDir: { value: new THREE.Vector3(0.48, 0.72, 0.5).normalize() },
  sunColor: { value: new THREE.Color('#fff2d8') },
  starAmt: { value: 0 }
};
const skyMat = new THREE.ShaderMaterial({
  uniforms: skyUniforms,
  side: THREE.BackSide,
  depthWrite: false,
  fog: false,
  vertexShader: `
    varying vec3 vDir;
    void main() {
      vDir = normalize(position);
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    varying vec3 vDir;
    uniform vec3 topColor;
    uniform vec3 horizonColor;
    uniform vec3 bottomColor;
    uniform vec3 sunColor;
    uniform vec3 sunDir;
    uniform float starAmt;
    float hash31(vec3 p) {
      p = fract(p * vec3(0.1031, 0.1030, 0.0973));
      p += dot(p, p.yzx + 33.33);
      return fract((p.x + p.y) * p.z);
    }
    void main() {
      vec3 d = normalize(vDir);
      vec3 col = mix(horizonColor, topColor, pow(clamp(d.y, 0.0, 1.0), 0.52));
      col = mix(col, bottomColor, smoothstep(0.0, -0.14, d.y));
      vec3 sd = normalize(sunDir);
      float s = max(dot(d, sd), 0.0);
      col += sunColor * (pow(s, 900.0) * 2.2 + pow(s, 26.0) * 0.22 + pow(s, 4.0) * 0.045);
      vec3 q = floor(d * 420.0);
      float rnd = hash31(q);
      float star = step(0.9972, rnd) * smoothstep(0.02, 0.24, d.y) * starAmt;
      float tw = 0.65 + 0.35 * sin(rnd * 400.0 + d.x * 30.0);
      col += vec3(0.82, 0.90, 1.0) * star * tw * 1.35;
      gl_FragColor = vec4(col, 1.0);
    }
  `
});
const skyDome = new THREE.Mesh(new THREE.SphereGeometry(2800, 40, 20), skyMat);
skyDome.renderOrder = -10;
skyDome.frustumCulled = false;
scene.add(skyDome);

const hemiLight = new THREE.HemisphereLight(0xd7eaff, 0x7f926c, 1.05);
scene.add(hemiLight);

const sunLight = new THREE.DirectionalLight(0xfff2d8, 2.8);
sunLight.castShadow = true;
sunLight.shadow.mapSize.set(2048, 2048);
sunLight.shadow.camera.left = -560;
sunLight.shadow.camera.right = 560;
sunLight.shadow.camera.top = 520;
sunLight.shadow.camera.bottom = -520;
sunLight.shadow.camera.near = 60;
sunLight.shadow.camera.far = 1900;
sunLight.shadow.bias = -0.00035;
sunLight.shadow.normalBias = 0.7;
sunLight.target.position.set(0, 0, 0);
scene.add(sunLight, sunLight.target);

const fillLight = new THREE.DirectionalLight(0xbcd6ff, 0.28);
fillLight.position.set(-420, 320, -380);
scene.add(fillLight);

const ringGlow = new THREE.Sprite(new THREE.SpriteMaterial({
  map: makeGlowTexture(), color: 0xff6b3a, transparent: true, opacity: 0,
  blending: THREE.AdditiveBlending, depthWrite: false, fog: false
}));
ringGlow.position.set(30, 34, 40);
ringGlow.scale.set(190, 190, 1);
scene.add(ringGlow);

function makeGlowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const x = c.getContext('2d');
  const g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.22, 'rgba(255,255,255,.62)');
  g.addColorStop(0.55, 'rgba(255,255,255,.16)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = g;
  x.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

function makeCloudTexture() {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 128;
  const x = c.getContext('2d');
  const blobs = [[70, 72, 44], [118, 58, 54], [166, 68, 46], [202, 82, 32], [46, 86, 30], [130, 86, 38]];
  for (const [bx, by, br] of blobs) {
    const g = x.createRadialGradient(bx, by - br * 0.15, 2, bx, by, br);
    g.addColorStop(0, 'rgba(255,255,255,.88)');
    g.addColorStop(0.55, 'rgba(255,255,255,.46)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = g;
    x.beginPath();
    x.arc(bx, by, br, 0, TAU);
    x.fill();
  }
  return new THREE.CanvasTexture(c);
}

const cloudGroup = new THREE.Group();
scene.add(cloudGroup);
(function buildClouds() {
  const tex = makeCloudTexture();
  const rnd = seeded(4127);
  for (let i = 0; i < 4; i++) {
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, opacity: 0.5, depthWrite: false, fog: false, color: 0xffffff });
    mat.userData = { base: 0.45 + i * 0.1, mode: 'day' };
    cloudMats.push(mat);
  }
  for (let i = 0; i < 11; i++) {
    const sp = new THREE.Sprite(cloudMats[i % cloudMats.length]);
    const ang = rnd() * TAU;
    const rad = 520 + rnd() * 900;
    sp.position.set(Math.cos(ang) * rad, 215 + rnd() * 190, Math.sin(ang) * rad);
    const sc = 190 + rnd() * 240;
    sp.scale.set(sc, sc * 0.42, 1);
    sp.userData.phase = rnd() * TAU;
    sp.userData.speed = 0.6 + rnd() * 0.8;
    cloudGroup.add(sp);
  }
})();

/* --------------------------------------------------------------------------
   时间氛围
   -------------------------------------------------------------------------- */
const MODE_DEFS = {
  day: {
    weights: [1, 0, 0], top: '#5e9ddb', horizon: '#dfeef9', bottom: '#eaf0f3', fog: '#d8e7f0',
    fogNear: 620, fogFar: 2150, sun: '#fff2d8', sunInt: 2.8, sunDir: [0.48, 0.72, 0.5],
    hemiSky: '#d7eaff', hemiGround: '#7f926c', hemiInt: 1.05, fill: 0.28, exposure: 1.04,
    stars: 0, cloud: 0.58, waterDeep: '#1f6c97', waterSpec: 1.15, ring: 0, sunScale: 1
  },
  dusk: {
    weights: [0, 1, 0], top: '#344674', horizon: '#f4a768', bottom: '#6f6f84', fog: '#d9a98f',
    fogNear: 560, fogFar: 1950, sun: '#ff9a57', sunInt: 2.15, sunDir: [0.86, 0.17, 0.46],
    hemiSky: '#ffd7b0', hemiGround: '#6d5b52', hemiInt: 0.58, fill: 0.16, exposure: 1.03,
    stars: 0.16, cloud: 0.38, waterDeep: '#394c76', waterSpec: 1.6, ring: 0.25, sunScale: 1.3
  },
  night: {
    weights: [0, 0, 1], top: '#030814', horizon: '#152744', bottom: '#070e1a', fog: '#0c1728',
    fogNear: 480, fogFar: 1750, sun: '#86a9ff', sunInt: 0.36, sunDir: [-0.45, 0.6, -0.36],
    hemiSky: '#3a5480', hemiGround: '#0a0f14', hemiInt: 0.34, fill: 0.1, exposure: 1.16,
    stars: 1, cloud: 0.07, waterDeep: '#051427', waterSpec: 0.45, ring: 1, sunScale: 0.7
  }
};
for (const k in MODE_DEFS) {
  const d = MODE_DEFS[k];
  d.cTop = new THREE.Color(d.top); d.cHorizon = new THREE.Color(d.horizon); d.cBottom = new THREE.Color(d.bottom);
  d.cFog = new THREE.Color(d.fog); d.cSun = new THREE.Color(d.sun); d.cHemiSky = new THREE.Color(d.hemiSky);
  d.cHemiGround = new THREE.Color(d.hemiGround); d.cDeep = new THREE.Color(d.waterDeep);
  d.vDir = new THREE.Vector3(...d.sunDir).normalize();
}
const envCur = {
  w: [1, 0, 0],
  top: new THREE.Color(MODE_DEFS.day.top), horizon: new THREE.Color(MODE_DEFS.day.horizon),
  bottom: new THREE.Color(MODE_DEFS.day.bottom), fog: new THREE.Color(MODE_DEFS.day.fog),
  sun: new THREE.Color(MODE_DEFS.day.sun), hemiSky: new THREE.Color(MODE_DEFS.day.hemiSky),
  hemiGround: new THREE.Color(MODE_DEFS.day.hemiGround), deep: new THREE.Color(MODE_DEFS.day.waterDeep),
  dir: new THREE.Vector3(...MODE_DEFS.day.sunDir).normalize(),
  sunInt: MODE_DEFS.day.sunInt, hemiInt: MODE_DEFS.day.hemiInt, fill: MODE_DEFS.day.fill,
  fogNear: MODE_DEFS.day.fogNear, fogFar: MODE_DEFS.day.fogFar, exposure: MODE_DEFS.day.exposure,
  stars: 0, cloud: MODE_DEFS.day.cloud, waterSpec: MODE_DEFS.day.waterSpec, ring: 0
};

function setMode(mode) {
  if (!MODE_DEFS[mode]) return;
  state.mode = mode;
  $$('#dayCtrl button').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
}

function updateEnvironment(dt) {
  const def = MODE_DEFS[state.mode];
  const k = 1 - Math.exp(-dt * 3.1);
  for (let i = 0; i < 3; i++) envCur.w[i] = lerp(envCur.w[i], def.weights[i], k);
  const sum = envCur.w[0] + envCur.w[1] + envCur.w[2] || 1;
  const w0 = envCur.w[0] / sum, w1 = envCur.w[1] / sum, w2 = envCur.w[2] / sum;

  envCur.top.lerp(def.cTop, k); envCur.horizon.lerp(def.cHorizon, k); envCur.bottom.lerp(def.cBottom, k);
  envCur.fog.lerp(def.cFog, k); envCur.sun.lerp(def.cSun, k); envCur.hemiSky.lerp(def.cHemiSky, k);
  envCur.hemiGround.lerp(def.cHemiGround, k); envCur.deep.lerp(def.cDeep, k);
  envCur.dir.lerp(def.vDir, k).normalize();
  envCur.sunInt = lerp(envCur.sunInt, def.sunInt, k);
  envCur.hemiInt = lerp(envCur.hemiInt, def.hemiInt, k);
  envCur.fill = lerp(envCur.fill, def.fill, k);
  envCur.fogNear = lerp(envCur.fogNear, def.fogNear, k);
  envCur.fogFar = lerp(envCur.fogFar, def.fogFar, k);
  envCur.exposure = lerp(envCur.exposure, def.exposure, k);
  envCur.stars = lerp(envCur.stars, def.stars, k);
  envCur.cloud = lerp(envCur.cloud, def.cloud, k);
  envCur.waterSpec = lerp(envCur.waterSpec, def.waterSpec, k);
  envCur.ring = lerp(envCur.ring, def.ring, k);

  skyUniforms.topColor.value.copy(envCur.top);
  skyUniforms.horizonColor.value.copy(envCur.horizon);
  skyUniforms.bottomColor.value.copy(envCur.bottom);
  skyUniforms.sunColor.value.copy(envCur.sun);
  skyUniforms.sunDir.value.copy(envCur.dir);
  skyUniforms.starAmt.value = envCur.stars;

  scene.fog.color.copy(envCur.fog);
  scene.fog.near = envCur.fogNear;
  scene.fog.far = envCur.fogFar;
  renderer.toneMappingExposure = envCur.exposure;

  sunLight.color.copy(envCur.sun);
  sunLight.intensity = envCur.sunInt;
  sunLight.position.copy(envCur.dir).multiplyScalar(820);
  hemiLight.color.copy(envCur.hemiSky);
  hemiLight.groundColor.copy(envCur.hemiGround);
  hemiLight.intensity = envCur.hemiInt;
  fillLight.intensity = envCur.fill;
  fillLight.color.copy(envCur.sun);

  for (const e of emissives) {
    e.mat.emissiveIntensity = e.vals[0] * w0 + e.vals[1] * w1 + e.vals[2] * w2;
  }
  for (const s of signMats) {
    s.opacity = s.userData.day * w0 + s.userData.dusk * w1 + s.userData.night * w2;
  }
  for (const m of cloudMats) m.opacity = envCur.cloud * m.userData.base;
  for (const m of waterMats) {
    m.uniforms.uSky.value.copy(envCur.horizon).lerp(envCur.top, 0.35);
    m.uniforms.uDeep.value.copy(envCur.deep);
    m.uniforms.uSunDir.value.copy(envCur.dir);
    m.uniforms.uSunColor.value.copy(envCur.sun);
    m.uniforms.uSpec.value = envCur.waterSpec;
    m.uniforms.uNight.value = w2;
  }
  ringGlow.material.opacity = envCur.ring * 0.42;
  const glowBase = glowSprites.length ? glowSprites[0].material : null;
  if (glowBase) glowBase.opacity = (0.05 * w0 + 0.5 * w1 + 0.95 * w2);
}

/* --------------------------------------------------------------------------
   纹理与程序化立面
   -------------------------------------------------------------------------- */
function canvasTexture(c, srgb = true) {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = MAX_ANISO;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

const STYLE = {
  teach: { wall: '#e9e7e0', wall2: '#dedcd4', frame: '#f8f7f3', glassA: '#6691b0', glassB: '#2d4e66', base: '#cfcdc5', bays: 4.4, winW: 0.58, winH: 0.56 },
  dorm: { wall: '#e4dfd4', wall2: '#d7d1c4', frame: '#f6f4ef', glassA: '#5e86a2', glassB: '#2d4b60', base: '#c9c4b8', bays: 3.9, winW: 0.5, winH: 0.5 },
  lab: { wall: '#dcdfdc', wall2: '#cdd2cf', frame: '#f2f3f1', glassA: '#608ba8', glassB: '#2b4a61', base: '#bfc3c1', bays: 4.2, winW: 0.62, winH: 0.58 },
  admin: { wall: '#e6dfd2', wall2: '#d8cfbf', frame: '#f8f5ef', glassA: '#5d88a5', glassB: '#2d4c62', base: '#c5bcae', bays: 4.0, winW: 0.56, winH: 0.6 },
  canteen: { wall: '#e3e2dc', wall2: '#d4d4ce', frame: '#f7f6f2', glassA: '#6096b4', glassB: '#264a62', base: '#b7b8b4', bays: 5.8, winW: 0.76, winH: 0.68 },
  gym: { wall: '#d7dad8', wall2: '#c6ccca', frame: '#f0f1ef', glassA: '#6089a4', glassB: '#2d4a5e', base: '#b3b8b6', bays: 6.4, winW: 0.62, winH: 0.62 },
  library: { wall: '#eceae4', wall2: '#e1dfd7', frame: '#fbfaf7', glassA: '#6691b0', glassB: '#2c4e67', base: '#d5d2ca', bays: 2.45, winW: 0.46, winH: 0.66 },
  tower: { wall: '#d8d1c5', wall2: '#cac2b5', frame: '#f0ede7', glassA: '#6087a2', glassB: '#2e4b5f', base: '#b8b1a5', bays: 3.6, winW: 0.52, winH: 0.58 },
  curtain: { wall: '#2e526b', wall2: '#27475e', frame: '#d8dde0', glassA: '#6a9bbc', glassB: '#254a66', base: '#2a4a61', bays: 2.8, winW: 0.84, winH: 0.82 },
  libraryglass: { wall: '#31566e', wall2: '#284960', frame: '#cfd9df', glassA: '#6d9fbe', glassB: '#234a67', base: '#31566e', bays: 2.6, winW: 0.84, winH: 0.82 }
};

function makeFacadeMaps(wM, hM, floors, opt = {}) {
  const styleName = opt.style || 'teach';
  const st = STYLE[styleName] || STYLE.teach;
  const accent = opt.accent || '#3d6c50';
  const name = opt.name || '';
  const noName = !!opt.noName || !name;
  const litRatio = opt.lit ?? 0.36;
  const seed = opt.seed ?? Math.round(wM * 13 + floors * 7 + (name.charCodeAt(0) || 3));
  const rnd = seeded(seed * 7919 + 17);
  const bays = Math.max(2, Math.round(wM / st.bays));
  const W = clamp(bays * 50, 200, 1360);
  const topBand = 36;
  const floorH = 56;
  const H = topBand + floors * floorH;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d');
  const e = document.createElement('canvas'); e.width = W; e.height = H;
  const ex = e.getContext('2d');
  ex.fillStyle = '#000';
  ex.fillRect(0, 0, W, H);
  const isCurtain = styleName === 'curtain' || styleName === 'libraryglass';
  const isMasonry = styleName === 'teach' || styleName === 'lab' || styleName === 'admin';

  /* ---------- 墙面底层：粉刷渐变 + 颗粒斑驳 + 板缝 ---------- */
  const grd = x.createLinearGradient(0, 0, 0, H);
  grd.addColorStop(0, st.wall); grd.addColorStop(0.55, st.wall); grd.addColorStop(1, st.wall2);
  x.fillStyle = grd; x.fillRect(0, 0, W, H);
  for (let i = 0; i < 240; i++) {
    const px = rnd() * W, py = topBand + rnd() * (H - topBand), rr = 3 + rnd() * 15;
    x.fillStyle = rnd() < 0.5 ? `rgba(255,255,255,${0.015 + rnd() * 0.045})` : `rgba(28,34,30,${0.012 + rnd() * 0.035})`;
    x.beginPath(); x.ellipse(px, py, rr, rr * (0.4 + rnd() * 0.5), rnd() * 3.14, 0, 6.3); x.fill();
  }
  for (let b = 0; b <= bays; b++) {
    const px = Math.round(b * W / bays) + 0.5;
    x.strokeStyle = 'rgba(20,25,22,.075)'; x.lineWidth = 1.5;
    x.beginPath(); x.moveTo(px, topBand); x.lineTo(px, H); x.stroke();
    x.strokeStyle = 'rgba(255,255,255,.16)'; x.lineWidth = 1;
    x.beginPath(); x.moveTo(px + 1.6, topBand); x.lineTo(px + 1.6, H); x.stroke();
  }
  // 女儿墙顶部的雨水流痕
  const streaks = Math.min(16, bays * 2 + 2);
  for (let i = 0; i < streaks; i++) {
    const px = 6 + rnd() * (W - 12), len = 16 + rnd() * Math.min(110, H * 0.4);
    const g2 = x.createLinearGradient(0, topBand, 0, topBand + len);
    g2.addColorStop(0, 'rgba(38,44,40,.11)'); g2.addColorStop(1, 'rgba(38,44,40,0)');
    x.fillStyle = g2; x.fillRect(px, topBand, 1.5 + rnd() * 3.5, len);
  }
  /* ---------- 顶部女儿墙压顶带 ---------- */
  x.fillStyle = st.wall2; x.fillRect(0, 0, W, topBand);
  const tb = x.createLinearGradient(0, 0, 0, topBand);
  tb.addColorStop(0, 'rgba(255,255,255,.46)'); tb.addColorStop(0.22, 'rgba(255,255,255,.08)');
  tb.addColorStop(0.82, 'rgba(0,0,0,0)'); tb.addColorStop(1, 'rgba(0,0,0,.24)');
  x.fillStyle = tb; x.fillRect(0, 0, W, topBand);
  if (opt.stripe) {
    x.fillStyle = accent; x.fillRect(0, topBand - 8, W, 8);
    x.fillStyle = 'rgba(255,255,255,.28)'; x.fillRect(0, topBand - 8, W, 1.6);
  } else {
    x.fillStyle = 'rgba(20,25,22,.2)'; x.fillRect(0, topBand - 2.5, W, 2.5);
    x.fillStyle = 'rgba(255,255,255,.2)'; x.fillRect(0, topBand - 4, W, 1.2);
  }
  x.textBaseline = 'middle';
  if (!noName) {
    const fs = Math.min(24, Math.max(15, W / (name.length * 1.35)));
    x.font = `700 ${fs}px ${FONT_SANS}`;
    x.fillStyle = opt.textColor || '#46554e';
    x.textAlign = 'left';
    x.fillText(name, 16, topBand / 2 + 1);
    const tw = x.measureText(name).width;
    // 名称左侧小竖条 + 右侧英文缩写
    x.fillStyle = accent; x.fillRect(6, topBand / 2 - 8, 4, 16);
    if (tw + 88 < W) {
      x.textAlign = 'right'; x.font = `700 10px ${FONT_SANS}`;
      x.fillStyle = 'rgba(70,85,78,.6)';
      x.fillText('SDAEU', W - 12, topBand / 2 + 1);
      x.fillStyle = 'rgba(70,85,78,.28)'; x.fillRect(W - 66, topBand / 2 + 9, 54, 1.5);
    }
  } else if (!isCurtain) {
    x.fillStyle = 'rgba(23,37,30,.13)';
    x.fillRect(14, topBand / 2 - 1.5, Math.min(52, W * 0.16), 3);
  } else {
    x.fillStyle = 'rgba(255,255,255,.2)'; x.fillRect(0, 8, W, 2);
  }

  const bayW = W / bays;
  const curtainCols = ['rgba(247,242,230,.86)', 'rgba(230,235,240,.82)', 'rgba(241,229,211,.86)', 'rgba(214,224,231,.82)', 'rgba(250,247,240,.9)', 'rgba(226,233,226,.84)'];

  for (let f = 0; f < floors; f++) {
    const rowTop = topBand + f * floorH;
    const isGround = f === floors - 1;
    // 楼层线脚：浅色压顶 + 深色投影
    x.fillStyle = 'rgba(255,255,255,.34)'; x.fillRect(0, rowTop, W, 2.5);
    x.fillStyle = 'rgba(20,25,22,.16)'; x.fillRect(0, rowTop + 2.5, W, 2);
    x.fillStyle = 'rgba(20,25,22,.1)'; x.fillRect(0, rowTop + floorH - 2.5, W, 2.5);

    for (let b = 0; b < bays; b++) {
      const bx = b * bayW;
      // 壁柱受光/背光边
      x.fillStyle = 'rgba(255,255,255,.24)'; x.fillRect(bx + 3, rowTop, 1.5, floorH);
      const cdist = Math.abs((b + 0.5) - bays / 2);
      const isDoorBay = isGround && cdist < Math.min(0.9, bays * 0.17) && (isMasonry || styleName === 'canteen' || styleName === 'dorm' || styleName === 'tower');
      let ww, wh, wx, wy;
      if (isCurtain) {
        ww = bayW * 0.92; wh = floorH * 0.86; wx = bx + (bayW - ww) / 2; wy = rowTop + floorH * 0.08;
      } else if (isDoorBay) {
        ww = bayW * 0.84; wh = floorH * 0.82; wx = bx + (bayW - ww) / 2; wy = rowTop + floorH * 0.09;
      } else if (styleName === 'dorm') {
        ww = bayW * 0.5; wh = floorH * 0.44; wx = bx + (bayW - ww) / 2; wy = rowTop + floorH * 0.18;
      } else if (styleName === 'canteen') {
        ww = bayW * 0.78; wh = floorH * 0.62; wx = bx + (bayW - ww) / 2; wy = rowTop + floorH * 0.17;
      } else {
        ww = bayW * st.winW; wh = floorH * st.winH; wx = bx + (bayW - ww) / 2; wy = rowTop + (floorH - wh) / 2 + 1;
      }

      /* ---- 窗套：外阴影、窗台石、过梁 ---- */
      if (!isCurtain) {
        x.fillStyle = 'rgba(20,25,22,.1)'; x.fillRect(wx - 3, wy - 3, ww + 6, wh + 7);
        // 窗台
        x.fillStyle = '#f3f1ea'; x.fillRect(wx - 5, wy + wh + 2, ww + 10, 4.5);
        x.fillStyle = 'rgba(255,255,255,.5)'; x.fillRect(wx - 5, wy + wh + 2, ww + 10, 1.2);
        x.fillStyle = 'rgba(20,25,22,.24)'; x.fillRect(wx - 4, wy + wh + 6.5, ww + 8, 2.2);
        // 窗台下的雨渍
        if (rnd() < 0.4) {
          const gs = x.createLinearGradient(0, wy + wh + 8, 0, wy + wh + 28);
          gs.addColorStop(0, 'rgba(40,46,42,.14)'); gs.addColorStop(1, 'rgba(40,46,42,0)');
          x.fillStyle = gs; x.fillRect(wx + rnd() * ww * 0.5, wy + wh + 8, 3 + rnd() * 5, 20);
        }
        // 过梁线
        x.fillStyle = 'rgba(255,255,255,.42)'; x.fillRect(wx - 4, wy - 5, ww + 8, 2.2);
        x.fillStyle = 'rgba(20,25,22,.13)'; x.fillRect(wx - 4, wy - 2.8, ww + 8, 1.6);
        // 外框
        x.fillStyle = st.frame; x.fillRect(wx - 2, wy - 2, ww + 4, wh + 4);
        x.strokeStyle = 'rgba(20,25,22,.34)'; x.lineWidth = 1.2; x.strokeRect(wx + 0.6, wy + 0.6, ww - 1.2, wh - 1.2);
      } else {
        // 幕墙：层间窗槛墙带
        x.fillStyle = 'rgba(12,20,26,.45)'; x.fillRect(bx, rowTop, bayW, floorH * 0.08);
        x.fillStyle = st.frame; x.globalAlpha = 0.5; x.fillRect(bx, rowTop + floorH * 0.08, bayW, 1.6); x.globalAlpha = 1;
      }

      /* ---- 玻璃：渐变 + 天空反射 + 室内阴影 ---- */
      const glassTop = new THREE.Color(st.glassA), glassBot = new THREE.Color(st.glassB);
      const tone = (rnd() - 0.5) * 0.1;
      glassTop.offsetHSL(tone * 0.35, 0, (rnd() - 0.5) * 0.06);
      glassBot.offsetHSL(0, 0, (rnd() - 0.5) * 0.04);
      const gg = x.createLinearGradient(0, wy, 0, wy + wh);
      gg.addColorStop(0, '#' + glassTop.getHexString());
      gg.addColorStop(0.55, '#44718e');
      gg.addColorStop(1, '#' + glassBot.getHexString());
      x.fillStyle = gg; x.fillRect(wx, wy, ww, wh);
      x.save(); x.beginPath(); x.rect(wx, wy, ww, wh); x.clip();
      // 天空斜向反光
      x.fillStyle = 'rgba(255,255,255,.14)';
      x.beginPath();
      x.moveTo(wx - wh * 0.2, wy + wh); x.lineTo(wx + ww * 0.34, wy);
      x.lineTo(wx + ww * 0.58, wy); x.lineTo(wx - wh * 0.2 + ww * 0.24, wy + wh);
      x.closePath(); x.fill();
      // 上部内阴影（楼板投影）
      const innerSh = x.createLinearGradient(0, wy, 0, wy + wh * 0.38);
      innerSh.addColorStop(0, 'rgba(6,14,20,.5)'); innerSh.addColorStop(1, 'rgba(6,14,20,0)');
      x.fillStyle = innerSh; x.fillRect(wx, wy, ww, wh * 0.38);
      x.restore();

      let curtL = 0, curtR = 0, blindH = 0;
      if (isCurtain) {
        /* ---- 幕墙分格：竖梃 + 横梁，高光/阴影 ---- */
        const divs = styleName === 'libraryglass' ? 1 : 2;
        for (let m = 1; m <= divs; m++) {
          const mx = wx + ww * m / (divs + 1);
          x.fillStyle = 'rgba(8,16,22,.5)'; x.fillRect(mx - 2.4, wy, 3.2, wh);
          x.fillStyle = st.frame; x.fillRect(mx - 0.8, wy, 2.2, wh);
          x.fillStyle = 'rgba(255,255,255,.55)'; x.fillRect(mx - 0.8, wy, 0.8, wh);
        }
        const ty = wy + wh * 0.52;
        x.fillStyle = 'rgba(8,16,22,.5)'; x.fillRect(wx, ty - 1.2, ww, 3.2);
        x.fillStyle = st.frame; x.fillRect(wx, ty, ww, 2.2);
        x.fillStyle = 'rgba(255,255,255,.4)'; x.fillRect(wx, ty, ww, 0.8);
        x.strokeStyle = st.frame; x.lineWidth = 2.5; x.strokeRect(wx + 1, wy + 1, ww - 2, wh - 2);
      } else {
        // 窗帘 / 百叶 / 卷帘，让窗格不千篇一律
        const roll = rnd();
        if (!isDoorBay) {
          if (roll < 0.3 && ww > 14) {
            const cwL = ww * (0.16 + rnd() * 0.14), cwR = ww * (0.14 + rnd() * 0.16);
            const col = curtainCols[Math.floor(rnd() * curtainCols.length)];
            x.fillStyle = col; x.fillRect(wx + 1, wy + 1.5, cwL, wh - 3); x.fillRect(wx + ww - cwR - 1, wy + 1.5, cwR, wh - 3);
            x.fillStyle = 'rgba(60,64,66,.22)';
            for (let k = 1; k <= 2; k++) {
              x.fillRect(wx + 1 + cwL * k / 3 - 0.6, wy + 2, 1.2, wh - 4);
              x.fillRect(wx + ww - cwR - 1 + cwR * k / 3 - 0.6, wy + 2, 1.2, wh - 4);
            }
            curtL = cwL; curtR = cwR;
          } else if (roll < 0.5) {
            blindH = wh * (0.3 + rnd() * 0.38);
            x.fillStyle = 'rgba(243,240,230,.8)'; x.fillRect(wx + 1, wy + 1, ww - 2, blindH);
            x.fillStyle = 'rgba(120,116,104,.25)';
            for (let yy = wy + 4; yy < wy + blindH; yy += 5) x.fillRect(wx + 1, yy, ww - 2, 1);
            x.fillStyle = 'rgba(20,25,22,.25)'; x.fillRect(wx + 1, wy + blindH, ww - 2, 1.6);
          }
        }
        // 窗框分格：竖梃 + 横梃，带高光与阴影
        x.fillStyle = st.frame; x.fillRect(wx + ww / 2 - 1.3, wy + 1, 2.6, wh - 2);
        x.fillStyle = 'rgba(20,25,22,.28)'; x.fillRect(wx + ww / 2 + 1.3, wy + 1, 1.2, wh - 2);
        if (styleName === 'dorm') {
          x.fillStyle = st.frame; x.fillRect(wx + 1, wy + wh * 0.3, ww - 2, 2.2);
          x.fillStyle = 'rgba(20,25,22,.24)'; x.fillRect(wx + 1, wy + wh * 0.3 + 2.2, ww - 2, 1.2);
        } else if (!isDoorBay && styleName !== 'canteen' && wh > 26) {
          x.fillStyle = st.frame; x.fillRect(wx + 1, wy + wh * 0.34, ww - 2, 1.8);
          x.fillStyle = 'rgba(20,25,22,.2)'; x.fillRect(wx + 1, wy + wh * 0.34 + 1.8, ww - 2, 1);
        }
        x.strokeStyle = st.frame; x.lineWidth = 2.2; x.strokeRect(wx + 1.1, wy + 1.1, ww - 2.2, wh - 2.2);
      }

      /* ---- 入口门厅（底层中间开间）：玻璃门 + 门套 + 拉手 + 门槛 ---- */
      if (isDoorBay) {
        const mx = wx + ww / 2;
        x.fillStyle = 'rgba(16,22,24,.72)'; x.fillRect(mx - 2, wy + wh * 0.16, 4, wh * 0.82);
        x.fillStyle = st.frame; x.fillRect(mx - 1.2, wy + wh * 0.16, 2.2, wh * 0.82);
        // 拉手
        x.fillStyle = '#d9d4c4'; x.fillRect(mx - 7, wy + wh * 0.5, 1.8, wh * 0.2); x.fillRect(mx + 5.2, wy + wh * 0.5, 1.8, wh * 0.2);
        // 门套
        x.strokeStyle = '#33403b'; x.lineWidth = 4; x.strokeRect(wx - 2.5, wy - 2.5, ww + 5, wh + 5);
        x.strokeStyle = 'rgba(255,255,255,.4)'; x.lineWidth = 1.2; x.strokeRect(wx + 0.5, wy + 0.5, ww - 1, wh - 1);
        // 横披亮窗
        x.fillStyle = 'rgba(20,26,28,.5)'; x.fillRect(wx, wy + wh * 0.15, ww, 2.5);
        // 门槛与踏步
        x.fillStyle = '#b9b4a8'; x.fillRect(wx - 6, wy + wh + 2, ww + 12, 4);
        x.fillStyle = 'rgba(0,0,0,.25)'; x.fillRect(wx - 6, wy + wh + 6, ww + 12, 2);
        // 门头灯带
        x.fillStyle = '#ffe6ae'; x.fillRect(mx - 12, wy - 7, 24, 3);
      }

      /* ---- 空调外机 / 管道（部分开间） ---- */
      if (!isCurtain && !isDoorBay && rnd() < 0.16 && ww < bayW * 0.7) {
        const ax = Math.min(bx + bayW - 22, wx + ww + 5), ay = rowTop + floorH - 23;
        if (ax > wx + ww + 2) {
          x.fillStyle = 'rgba(20,25,22,.2)'; x.fillRect(ax + 1.5, ay + 2, 17, 13);
          x.fillStyle = '#d9dad6'; x.fillRect(ax, ay, 16, 12);
          x.strokeStyle = 'rgba(40,46,44,.55)'; x.lineWidth = 1; x.strokeRect(ax + 0.5, ay + 0.5, 15, 11);
          x.fillStyle = 'rgba(50,58,56,.45)';
          for (let k = 0; k < 4; k++) x.fillRect(ax + 2.5, ay + 2.5 + k * 2.2, 11, 1);
          x.fillStyle = 'rgba(40,46,44,.4)'; x.fillRect(ax + 3, ay + 12, 2, 4); x.fillRect(ax + 11, ay + 12, 2, 4);
        }
      }

      /* ---- 宿舍阳台栏板 / 腰线 ---- */
      if (styleName === 'dorm' && !isDoorBay) {
        x.fillStyle = 'rgba(23,37,30,.15)'; x.fillRect(bx + 2, rowTop + floorH - 13, bayW - 4, 2.4);
        x.fillStyle = accent; x.fillRect(bx + 2, rowTop + floorH - 10.6, bayW - 4, 2);
        x.fillStyle = 'rgba(255,255,255,.35)'; x.fillRect(bx + 2, rowTop + floorH - 13, bayW - 4, 1);
      }
      if (isMasonry && !isDoorBay && !isCurtain) {
        // 教室窗下暖气罩/墙裙线
        x.fillStyle = 'rgba(23,37,30,.07)'; x.fillRect(bx + bayW * 0.12, rowTop + floorH - 9, bayW * 0.76, 4);
        x.fillStyle = 'rgba(255,255,255,.3)'; x.fillRect(bx + bayW * 0.12, rowTop + floorH - 9, bayW * 0.76, 1);
      }
      if ((styleName === 'dorm' || styleName === 'tower' || styleName === 'admin') && (b === 0 || b === bays - 1)) {
        x.fillStyle = accent; x.globalAlpha = 0.82;
        x.fillRect(bx + (b === 0 ? 3 : bayW - 11), rowTop + 5, 8, floorH - 10);
        x.fillStyle = 'rgba(255,255,255,.22)'; x.fillRect(bx + (b === 0 ? 3 : bayW - 11), rowTop + 5, 2.5, floorH - 10);
        x.globalAlpha = 1;
      }

      /* ---- 夜景自发光：只有玻璃内侧亮起，带窗帘/百叶/室内剪影 ---- */
      const p = litRatio * (isGround ? 1.12 : 1) * (isCurtain ? 0.8 : 1);
      if (rnd() < p) {
        const cols = ['#ffd58c', '#ffcf7a', '#ffe1a8', '#ffe8c0', '#d4e8ff', '#ffc66c', '#fff1d6'];
        ex.save();
        ex.globalAlpha = 0.5 + rnd() * 0.45;
        ex.fillStyle = cols[Math.floor(rnd() * cols.length)];
        if (isCurtain) {
          ex.fillRect(wx + 4, wy + 4, ww - 8, wh - 8);
          // 吊顶灯带
          ex.fillStyle = 'rgba(255,255,255,.6)'; ex.fillRect(wx + ww * 0.12, wy + wh * 0.12, ww * 0.6, 2.5);
          // 楼层内隔断暗带
          ex.fillStyle = 'rgba(0,0,0,.45)'; ex.fillRect(wx + 4, wy + wh * 0.5 - 2, ww - 8, 3.5);
        } else {
          ex.fillRect(wx + 3, wy + 3, ww - 6, wh - 6);
          if (blindH > 0) { ex.fillStyle = 'rgba(0,0,0,.5)'; ex.fillRect(wx + 3, wy + 3, ww - 6, blindH); }
          if (curtL > 0) { ex.fillStyle = 'rgba(0,0,0,.55)'; ex.fillRect(wx + 3, wy + 3, curtL - 2, wh - 6); ex.fillRect(wx + ww - curtR, wy + 3, curtR - 2, wh - 6); }
          if (rnd() < 0.35) {
            ex.fillStyle = 'rgba(0,0,0,.4)';
            ex.fillRect(wx + 3, wy + 3, ww - 6, (wh - 6) * (0.2 + rnd() * 0.3));
          }
          if (rnd() < 0.22) {
            // 室内人影/书桌剪影
            ex.fillStyle = 'rgba(0,0,0,.45)';
            const sw = 5 + rnd() * 6;
            ex.fillRect(wx + ww * (0.25 + rnd() * 0.45), wy + wh * 0.52, sw, wh * 0.32);
          }
        }
        ex.restore();
      }
    }
  }

  /* ---------- 底部石材勒脚 + 散水阴影 ---------- */
  const baseH = 9;
  x.fillStyle = st.base; x.fillRect(0, H - baseH, W, baseH);
  x.fillStyle = 'rgba(255,255,255,.3)'; x.fillRect(0, H - baseH, W, 1.5);
  x.fillStyle = 'rgba(0,0,0,.22)'; x.fillRect(0, H - 2, W, 2);
  x.strokeStyle = 'rgba(30,34,32,.22)'; x.lineWidth = 1;
  for (let px = 0; px <= W; px += 30) { x.beginPath(); x.moveTo(px + 0.5, H - baseH + 1.5); x.lineTo(px + 0.5, H - 2); x.stroke(); }

  /* ---------- 整体边角明暗与轻度做旧 ---------- */
  const shade = x.createLinearGradient(0, 0, W, 0);
  shade.addColorStop(0, 'rgba(0,0,0,.16)'); shade.addColorStop(0.06, 'rgba(0,0,0,.02)');
  shade.addColorStop(0.5, 'rgba(0,0,0,0)');
  shade.addColorStop(0.94, 'rgba(0,0,0,.02)'); shade.addColorStop(1, 'rgba(0,0,0,.16)');
  x.fillStyle = shade; x.fillRect(0, 0, W, H);
  const vshade = x.createLinearGradient(0, topBand, 0, H);
  vshade.addColorStop(0, 'rgba(0,0,0,0)'); vshade.addColorStop(0.82, 'rgba(0,0,0,0)'); vshade.addColorStop(1, 'rgba(40,36,30,.12)');
  x.fillStyle = vshade; x.fillRect(0, topBand, W, H - topBand);

  const map = canvasTexture(c, true);
  const emap = canvasTexture(e, true);
  const mat = new THREE.MeshStandardMaterial({
    map, roughness: 0.74, metalness: 0.04, emissiveMap: emap, emissive: 0xffffff, emissiveIntensity: 0
  });
  const em = opt.em || [0, 0.42, 1.35];
  emissives.push({ mat, vals: em });
  return { mat, W, H, bays };
}

/* 材质缓存 */
const roofCache = new Map();
let _roofNoiseTex = null;
function getRoofNoiseTex() {
  if (_roofNoiseTex) return _roofNoiseTex;
  const c = document.createElement('canvas'); c.width = 256; c.height = 256;
  const x = c.getContext('2d');
  x.fillStyle = '#e6e6e6'; x.fillRect(0, 0, 256, 256);
  const rnd = seeded(81237);
  // 混凝土/防水卷材的颗粒与浅色补丁
  for (let i = 0; i < 520; i++) {
    const r = 2 + rnd() * 13;
    x.fillStyle = rnd() < 0.5 ? `rgba(255,255,255,${0.02 + rnd() * 0.07})` : `rgba(0,0,0,${0.015 + rnd() * 0.06})`;
    x.beginPath(); x.ellipse(rnd() * 256, rnd() * 256, r, r * (0.45 + rnd() * 0.8), rnd() * TAU, 0, TAU); x.fill();
  }
  // 分格缝
  x.strokeStyle = 'rgba(0,0,0,.16)'; x.lineWidth = 1.6;
  for (let k = 0; k <= 256; k += 64) {
    x.beginPath(); x.moveTo(k, 0); x.lineTo(k, 256); x.stroke();
    x.beginPath(); x.moveTo(0, k); x.lineTo(256, k); x.stroke();
  }
  x.strokeStyle = 'rgba(255,255,255,.22)'; x.lineWidth = 1;
  for (let k = 2; k <= 256; k += 64) {
    x.beginPath(); x.moveTo(k, 0); x.lineTo(k, 256); x.stroke();
    x.beginPath(); x.moveTo(0, k); x.lineTo(256, k); x.stroke();
  }
  // 排水沟渍
  for (let i = 0; i < 10; i++) {
    const x0 = rnd() * 256, y0 = rnd() * 256, len = 24 + rnd() * 46;
    const g = x.createLinearGradient(0, y0, 0, y0 + len);
    g.addColorStop(0, 'rgba(0,0,0,.14)'); g.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = g; x.fillRect(x0, y0, 2 + rnd() * 4, len);
  }
  _roofNoiseTex = new THREE.CanvasTexture(c);
  _roofNoiseTex.colorSpace = THREE.SRGBColorSpace;
  _roofNoiseTex.anisotropy = Math.max(2, Math.min(4, MAX_ANISO));
  _roofNoiseTex.wrapS = _roofNoiseTex.wrapT = THREE.RepeatWrapping;
  return _roofNoiseTex;
}
function roofMat(color = '#b8bcb8') {
  if (!roofCache.has(color)) roofCache.set(color, new THREE.MeshStandardMaterial({
    color, map: getRoofNoiseTex(), roughness: 0.92, metalness: 0.02
  }));
  return roofCache.get(color);
}

const sharedMats = {
  white: new THREE.MeshStandardMaterial({ color: '#efede7', roughness: 0.82 }),
  stone: new THREE.MeshStandardMaterial({ color: '#d8d4c8', roughness: 0.9 }),
  stoneDark: new THREE.MeshStandardMaterial({ color: '#bcb7aa', roughness: 0.92 }),
  gateStone: new THREE.MeshStandardMaterial({ color: '#d9d4c8', roughness: 0.86 }),
  gateDark: new THREE.MeshStandardMaterial({ color: '#1d372b', roughness: 0.68, metalness: 0.12 }),
  wood: new THREE.MeshStandardMaterial({ color: '#8a4b2e', roughness: 0.86 }),
  woodDark: new THREE.MeshStandardMaterial({ color: '#5c3120', roughness: 0.9 }),
  roofTile: new THREE.MeshStandardMaterial({ color: '#40474a', roughness: 0.8 }),
  copper: new THREE.MeshStandardMaterial({ color: '#b46239', roughness: 0.52, metalness: 0.35, emissive: 0xff4b20, emissiveIntensity: 0 }),
  greenRoof: new THREE.MeshStandardMaterial({ color: '#6d9e57', roughness: 0.95 }),
  glassBlue: new THREE.MeshStandardMaterial({ color: '#3e6e8d', roughness: 0.18, metalness: 0.35 }),
  roadDark: new THREE.MeshStandardMaterial({ color: '#5b6164', roughness: 0.95 })
};
emissives.push({ mat: sharedMats.copper, vals: [0, 0.2, 1.42] });

/* 水面着色器 */
function makeWaterMaterial() {
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uSky: { value: new THREE.Color('#9cc6e2') },
      uDeep: { value: new THREE.Color('#1f6c97') },
      uSunDir: { value: new THREE.Vector3(0.48, 0.72, 0.5).normalize() },
      uSunColor: { value: new THREE.Color('#fff2d8') },
      uSpec: { value: 1.15 },
      uNight: { value: 0 }
    },
    vertexShader: `
      varying vec3 vWorld;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      varying vec3 vWorld;
      uniform float uTime;
      uniform vec3 uSky;
      uniform vec3 uDeep;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform float uSpec;
      uniform float uNight;
      void main() {
        vec3 V = normalize(cameraPosition - vWorld);
        float fres = pow(1.0 - clamp(V.y, 0.0, 1.0), 2.2);
        float n1 = sin(vWorld.x * 0.13 + uTime * 0.7 + sin(vWorld.z * 0.07 + uTime * 0.35) * 1.6);
        float n2 = sin(vWorld.z * 0.19 - uTime * 0.95 + vWorld.x * 0.055);
        float n3 = sin((vWorld.x + vWorld.z) * 0.31 + uTime * 1.4);
        float wave = n1 * 0.5 + n2 * 0.34 + n3 * 0.16;
        vec3 base = mix(uDeep, uSky * 0.9, 0.24 + fres * 0.62 + wave * 0.035);
        float glint = smoothstep(0.72, 0.98, wave * 0.5 + 0.5);
        float fine = smoothstep(0.86, 1.0, sin(vWorld.x * 0.9 + uTime * 2.0) * sin(vWorld.z * 0.74 - uTime * 1.6));
        vec3 col = mix(base, uSky * 1.18, glint * 0.37 + fine * 0.12);
        vec3 H = normalize(normalize(uSunDir) + V);
        float spec = pow(max(sin(vWorld.x * 0.42 + uTime * 1.3) * sin(vWorld.z * 0.36 - uTime * 1.1), 0.0), 42.0);
        col += uSunColor * spec * uSpec * (1.0 - uNight * 0.55);
        col += uDeep * 0.08;
        gl_FragColor = vec4(col, 0.95);
      }
    `
  });
  waterMats.push(mat);
  return mat;
}

/* --------------------------------------------------------------------------
   通用建筑原语
   -------------------------------------------------------------------------- */
const detUnitBox = new THREE.BoxGeometry(1, 1, 1);
const detUnitCyl = new THREE.CylinderGeometry(1, 1, 1, 10);
const slabDetailMats = {
  trim: new THREE.MeshStandardMaterial({ color: '#eceae3', roughness: 0.82, metalness: 0.02 }),
  trimWarm: new THREE.MeshStandardMaterial({ color: '#dcd8ce', roughness: 0.88 }),
  stoneBase: new THREE.MeshStandardMaterial({ color: '#b6b3a8', roughness: 0.94 }),
  metalDark: new THREE.MeshStandardMaterial({ color: '#3a4442', roughness: 0.5, metalness: 0.45 }),
  roofVent: new THREE.MeshStandardMaterial({ color: '#9ba29f', roughness: 0.68, metalness: 0.28 }),
  tank: new THREE.MeshStandardMaterial({ color: '#c6cbce', roughness: 0.42, metalness: 0.55 }),
  solar: new THREE.MeshStandardMaterial({ color: '#1f3850', roughness: 0.22, metalness: 0.55 }),
  doorDark: new THREE.MeshStandardMaterial({ color: '#2f3c38', roughness: 0.58, metalness: 0.15 }),
  canopyGlass: new THREE.MeshStandardMaterial({ color: '#8fbcd2', roughness: 0.14, metalness: 0.35, transparent: true, opacity: 0.58, depthWrite: false }),
  lamp: new THREE.MeshStandardMaterial({ color: '#fff1cf', roughness: 0.4, emissive: '#ffd991', emissiveIntensity: 0.55 })
};
const accentMatCache = new Map();
function accentMat(hex) {
  if (!accentMatCache.has(hex)) accentMatCache.set(hex, new THREE.MeshStandardMaterial({ color: hex, roughness: 0.6, metalness: 0.1 }));
  return accentMatCache.get(hex);
}
function detBox(parent, w, h, d, px, py, pz, mat, id, cast = true) {
  const m = new THREE.Mesh(detUnitBox, mat);
  m.position.set(px, py, pz); m.scale.set(w, h, d);
  m.castShadow = cast; m.receiveShadow = false;
  parent.add(m); if (id) tagPick(m, id);
  return m;
}
function detCyl(parent, r, h, px, py, pz, mat, id, cast = false) {
  const m = new THREE.Mesh(detUnitCyl, mat);
  m.position.set(px, py, pz); m.scale.set(r, h, r);
  m.castShadow = cast; m.receiveShadow = false;
  parent.add(m); if (id) tagPick(m, id);
  return m;
}

/* --------------------------------------------------------------------------
   可进入建筑系统：立面门洞、室内大厅、家具陈设与室内碰撞
   -------------------------------------------------------------------------- */
const ENTERABLE_BUILDINGS = [];
const I_GEO = {
  box: new THREE.BoxGeometry(1, 1, 1),
  cyl: new THREE.CylinderGeometry(0.5, 0.5, 1, 12),
  cylHi: new THREE.CylinderGeometry(0.5, 0.5, 1, 24),
  sph: new THREE.SphereGeometry(0.5, 10, 7),
  plane: new THREE.PlaneGeometry(1, 1),
  cone: new THREE.ConeGeometry(0.5, 1, 12),
  torus: new THREE.TorusGeometry(0.5, 0.08, 6, 16)
};
const I_MAT_CACHE = new Map();
function iMat(color, rough = 0.82, metal = 0.02, emi = 0.1) {
  const key = `${color}|${rough}|${metal}|${emi}`;
  if (!I_MAT_CACHE.has(key)) {
    const m = new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal });
    if (emi > 0) { m.emissive = new THREE.Color(color); m.emissiveIntensity = emi; }
    I_MAT_CACHE.set(key, m);
  }
  return I_MAT_CACHE.get(key);
}
const I_GLOW_CACHE = new Map();
function iGlow(color = '#fff1cf') {
  if (!I_GLOW_CACHE.has(color)) I_GLOW_CACHE.set(color, new THREE.MeshBasicMaterial({ color, toneMapped: false }));
  return I_GLOW_CACHE.get(color);
}
function iPart(parent, geo, mat, x, y, z, sx = 1, sy = sx, sz = sx, ry = 0, rx = 0, rz = 0) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z); m.scale.set(sx, sy, sz); m.rotation.set(rx, ry, rz);
  m.castShadow = false; m.receiveShadow = false;
  parent.add(m);
  return m;
}
function iBox(parent, w, h, d, x, y, z, mat, ry = 0) {
  return iPart(parent, I_GEO.box, mat, x, y, z, w, h, d, ry);
}
function iCyl(parent, dia, height, x, y, z, mat, hi = false, rx = 0, rz = 0) {
  return iPart(parent, hi ? I_GEO.cylHi : I_GEO.cyl, mat, x, y, z, dia, height, dia, 0, rx, rz);
}
function iSph(parent, dx, dy, dz, x, y, z, mat) {
  return iPart(parent, I_GEO.sph, mat, x, y, z, dx, dy, dz);
}
function iPlane(parent, w, h, x, y, z, mat, ry = 0, rx = 0) {
  return iPart(parent, I_GEO.plane, mat, x, y, z, w, h, 1, ry, rx, 0);
}

/* 在立面材质上切出底层门洞（alphaTest 镂空），其余立面保持原样 */
function makeDoorAlphaMap(faceW, faceH, doorW, doorH) {
  const c = document.createElement('canvas'); c.width = 160; c.height = 160;
  const x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, 160, 160);
  const hw = clamp((doorW / faceW) * 0.5, 0.015, 0.42) * 160;
  const hh = clamp(doorH / faceH, 0.05, 0.9) * 160;
  x.fillStyle = '#000'; x.fillRect(80 - hw, 160 - hh, hw * 2, hh + 1);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.NoColorSpace;
  tex.minFilter = THREE.LinearFilter; tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}
function cutFacadeMaterial(baseMat, faceW, faceH, doorW, doorH, em) {
  const cut = baseMat.clone();
  cut.alphaMap = makeDoorAlphaMap(faceW, faceH, doorW, doorH);
  cut.alphaTest = 0.5; cut.transparent = false; cut.needsUpdate = true;
  emissives.push({ mat: cut, vals: em || [0, 0.42, 1.35] });
  return cut;
}

function makeInteriorSignTex(title, sub = '', opt = {}) {
  const W = opt.w || 640, H = opt.h || 200;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d');
  const g = x.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, opt.bg1 || '#224238'); g.addColorStop(1, opt.bg2 || '#152a23');
  x.fillStyle = g; x.fillRect(0, 0, W, H);
  x.strokeStyle = opt.border || 'rgba(212,176,112,.9)'; x.lineWidth = Math.max(3, H * 0.022); x.strokeRect(8, 8, W - 16, H - 16);
  x.strokeStyle = 'rgba(255,255,255,.18)'; x.lineWidth = 1.5; x.strokeRect(15, 15, W - 30, H - 30);
  x.textAlign = 'center'; x.textBaseline = 'middle';
  x.fillStyle = opt.fg || '#f5e5c0';
  const fs = Math.min(H * 0.46, (W * 0.87) / Math.max(2, title.length * 1.03));
  x.font = `700 ${fs}px ${FONT_SERIF}`;
  x.fillText(title, W / 2, sub ? H * 0.42 : H * 0.5);
  if (sub) {
    x.fillStyle = opt.subFg || 'rgba(240,230,208,.82)';
    x.font = `600 ${Math.min(H * 0.155, W * 0.055)}px ${FONT_SANS}`;
    x.fillText(sub, W / 2, H * 0.76);
  }
  if (opt.emblem) {
    x.beginPath(); x.arc(H * 0.22, H * 0.22, H * 0.1, 0, TAU); x.strokeStyle = opt.border || '#d4b070'; x.lineWidth = 3; x.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.max(2, Math.min(4, MAX_ANISO));
  return tex;
}
const I_SIGN_MAT_CACHE = new Map();
function getSignMat(title, sub = '', opt = {}) {
  const key = `${title}|${sub}|${opt.w || 640}|${opt.h || 200}|${opt.bg1 || ''}|${opt.fg || ''}`;
  if (!I_SIGN_MAT_CACHE.has(key)) {
    I_SIGN_MAT_CACHE.set(key, new THREE.MeshBasicMaterial({ map: makeInteriorSignTex(title, sub, opt), toneMapped: false }));
  }
  return I_SIGN_MAT_CACHE.get(key);
}
function iSign(parent, title, sub, w, h, x, y, z, ry = 0, opt = {}) {
  return iPlane(parent, w, h, x, y, z, getSignMat(title, sub, opt), ry);
}

/* 室内地面材质（程序化拼花） */
const I_FLOOR_TEX = new Map();
function drawFloorCanvas(kind) {
  const c = document.createElement('canvas'); c.width = 512; c.height = 512;
  const x = c.getContext('2d');
  const rnd = seeded({ terrazzo: 511, wood: 522, tile: 533, epoxy: 544, stone: 555 }[kind] || 566);
  if (kind === 'wood') {
    x.fillStyle = '#b2824e'; x.fillRect(0, 0, 512, 512);
    for (let r = 0; r < 8; r++) {
      const y = r * 64;
      x.fillStyle = r % 2 ? '#ab7a46' : '#b98a55'; x.fillRect(0, y, 512, 64);
      x.strokeStyle = 'rgba(85,55,30,.5)'; x.lineWidth = 2; x.beginPath(); x.moveTo(0, y + 0.5); x.lineTo(512, y + 0.5); x.stroke();
      for (let k = 0; k < 26; k++) {
        const yy = y + 5 + rnd() * 54;
        x.strokeStyle = rnd() < 0.5 ? 'rgba(110,72,38,.22)' : 'rgba(236,204,156,.18)';
        x.lineWidth = 1 + rnd() * 1.6;
        x.beginPath(); x.moveTo(rnd() * 512, yy); x.bezierCurveTo(rnd() * 512, yy + rnd() * 5 - 2.5, rnd() * 512, yy + rnd() * 5 - 2.5, rnd() * 512, yy + rnd() * 4 - 2); x.stroke();
      }
      for (let j = 0; j < 2; j++) {
        const px = ((j * 2 + r + 1) * 96 + rnd() * 40) % 512;
        x.fillStyle = 'rgba(70,45,24,.5)'; x.fillRect(px, y, 2.5, 64);
      }
    }
  } else if (kind === 'stone') {
    x.fillStyle = '#d9d2c4'; x.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
      const px = i * 128, py = j * 128;
      x.fillStyle = (i + j) % 2 ? '#ddd6c8' : '#d3cbbc'; x.fillRect(px + 2, py + 2, 124, 124);
      for (let k = 0; k < 3; k++) {
        x.strokeStyle = rnd() < 0.5 ? 'rgba(255,255,255,.34)' : 'rgba(128,116,98,.22)';
        x.lineWidth = 1 + rnd() * 2;
        x.beginPath(); x.moveTo(px + rnd() * 128, py + rnd() * 128);
        x.bezierCurveTo(px + rnd() * 128, py + rnd() * 128, px + rnd() * 128, py + rnd() * 128, px + rnd() * 128, py + rnd() * 128); x.stroke();
      }
    }
    x.strokeStyle = 'rgba(140,130,112,.45)'; x.lineWidth = 2;
    for (let k = 0; k <= 512; k += 128) { x.beginPath(); x.moveTo(k, 0); x.lineTo(k, 512); x.stroke(); x.beginPath(); x.moveTo(0, k); x.lineTo(512, k); x.stroke(); }
  } else if (kind === 'tile') {
    x.fillStyle = '#e8dfcf'; x.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
      const px = i * 128, py = j * 128;
      x.fillStyle = (i + j) % 2 ? '#eee6d8' : '#e2d7c4'; x.fillRect(px + 2, py + 2, 124, 124);
      x.fillStyle = 'rgba(255,255,255,.2)'; x.fillRect(px + 4, py + 4, 118, 3);
      x.fillStyle = 'rgba(120,105,85,.1)'; x.fillRect(px + 6, py + 116, 116, 4);
    }
    x.strokeStyle = 'rgba(160,148,128,.6)'; x.lineWidth = 3;
    for (let k = 0; k <= 512; k += 128) { x.beginPath(); x.moveTo(k, 0); x.lineTo(k, 512); x.stroke(); x.beginPath(); x.moveTo(0, k); x.lineTo(512, k); x.stroke(); }
  } else if (kind === 'epoxy') {
    x.fillStyle = '#7f8f89'; x.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 1400; i++) {
      x.fillStyle = rnd() < 0.5 ? 'rgba(255,255,255,.06)' : 'rgba(30,40,38,.08)';
      x.fillRect(rnd() * 512, rnd() * 512, 1 + rnd() * 2.4, 1 + rnd() * 2.4);
    }
    x.strokeStyle = 'rgba(40,52,48,.35)'; x.lineWidth = 2;
    for (let k = 0; k <= 512; k += 256) { x.beginPath(); x.moveTo(k, 0); x.lineTo(k, 512); x.stroke(); x.beginPath(); x.moveTo(0, k); x.lineTo(512, k); x.stroke(); }
  } else {
    x.fillStyle = '#d8d1c2'; x.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
      const px = i * 128, py = j * 128;
      x.fillStyle = (i + j) % 2 ? '#ddd6c8' : '#d2c9b7'; x.fillRect(px + 1, py + 1, 126, 126);
      for (let k = 0; k < 46; k++) {
        const cols = ['rgba(115,110,96,.35)', 'rgba(255,252,240,.42)', 'rgba(156,133,104,.3)', 'rgba(99,116,108,.28)', 'rgba(190,174,146,.4)'];
        x.fillStyle = cols[Math.floor(rnd() * cols.length)];
        x.beginPath(); x.ellipse(px + rnd() * 126, py + rnd() * 126, 0.8 + rnd() * 2.4, 0.7 + rnd() * 1.8, rnd() * 3.14, 0, TAU); x.fill();
      }
    }
    x.strokeStyle = 'rgba(140,128,108,.45)'; x.lineWidth = 2;
    for (let k = 0; k <= 512; k += 128) { x.beginPath(); x.moveTo(k, 0); x.lineTo(k, 512); x.stroke(); x.beginPath(); x.moveTo(0, k); x.lineTo(512, k); x.stroke(); }
  }
  return c;
}
const I_FLOOR_MAT = new Map();
function getInteriorFloorMat(kind, w, d) {
  const key = `${kind}|${Math.round(w * 4)}|${Math.round(d * 4)}`;
  if (I_FLOOR_MAT.has(key)) return I_FLOOR_MAT.get(key);
  if (!I_FLOOR_TEX.has(kind)) {
    const tex = new THREE.CanvasTexture(drawFloorCanvas(kind));
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = Math.max(2, Math.min(4, MAX_ANISO));
    I_FLOOR_TEX.set(kind, tex);
  }
  const tex = I_FLOOR_TEX.get(kind).clone(); tex.needsUpdate = true;
  const scale = kind === 'wood' ? 3.4 : 4.2;
  tex.repeat.set(Math.max(1, w / scale), Math.max(1, d / scale));
  const mat = new THREE.MeshStandardMaterial({
    map: tex, roughness: kind === 'wood' ? 0.58 : kind === 'epoxy' ? 0.5 : 0.42,
    metalness: 0.04, emissive: '#3a352c', emissiveIntensity: 0.12
  });
  I_FLOOR_MAT.set(key, mat);
  return mat;
}

/* 室内"窗景"：白天的天空、树影与窗框 */
let _iWindowMat = null;
function getInteriorWindowMat() {
  if (_iWindowMat) return _iWindowMat;
  const c = document.createElement('canvas'); c.width = 256; c.height = 320;
  const x = c.getContext('2d');
  const sky = x.createLinearGradient(0, 0, 0, 320);
  sky.addColorStop(0, '#7fbde8'); sky.addColorStop(0.55, '#bfe1f4'); sky.addColorStop(1, '#eef8fb');
  x.fillStyle = sky; x.fillRect(0, 0, 256, 320);
  const sun = x.createRadialGradient(190, 64, 4, 190, 64, 90);
  sun.addColorStop(0, 'rgba(255,250,225,.95)'); sun.addColorStop(1, 'rgba(255,250,225,0)');
  x.fillStyle = sun; x.fillRect(0, 0, 256, 240);
  x.fillStyle = 'rgba(255,255,255,.55)';
  for (const [cx, cy, r] of [[62, 82, 34], [92, 74, 26], [130, 104, 22]]) { x.beginPath(); x.ellipse(cx, cy, r, r * 0.55, 0, 0, TAU); x.fill(); }
  x.fillStyle = 'rgba(104,142,104,.72)';
  for (let i = 0; i < 14; i++) { x.beginPath(); x.ellipse(i * 20, 300 + (i % 3) * 6, 22, 34 + (i % 4) * 8, 0, 0, TAU); x.fill(); }
  x.fillStyle = 'rgba(188,204,196,.55)';
  for (let i = 0; i < 5; i++) x.fillRect(18 + i * 46, 232 - (i % 2) * 18, 34, 70);
  x.strokeStyle = '#f2f1eb'; x.lineWidth = 14; x.strokeRect(7, 7, 242, 306);
  x.fillStyle = '#f2f1eb'; x.fillRect(124, 0, 8, 320); x.fillRect(0, 156, 256, 8);
  _iWindowMat = new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), toneMapped: false });
  _iWindowMat.map.colorSpace = THREE.SRGBColorSpace;
  return _iWindowMat;
}

/* 书架、菜单、海报贴图 */
let _iBooksMat = null;
function getBooksMat() {
  if (_iBooksMat) return _iBooksMat;
  const c = document.createElement('canvas'); c.width = 256; c.height = 256;
  const x = c.getContext('2d');
  x.fillStyle = '#5e4229'; x.fillRect(0, 0, 256, 256);
  const rnd = seeded(9127);
  const palette = ['#b84c3c', '#d0a24a', '#3f6c77', '#56845e', '#e6ddc8', '#8f5d88', '#c97b45', '#2f4a6d', '#8b3f3f', '#d8c58f'];
  for (let row = 0; row < 4; row++) {
    const y0 = 10 + row * 61;
    x.fillStyle = '#3d2a1a'; x.fillRect(6, y0 + 52, 244, 7);
    let px = 9;
    while (px < 246) {
      const bw = 5 + Math.floor(rnd() * 9), bh = 32 + Math.floor(rnd() * 16);
      x.fillStyle = palette[Math.floor(rnd() * palette.length)];
      x.fillRect(px, y0 + 52 - bh, bw, bh);
      x.fillStyle = 'rgba(255,255,255,.25)'; x.fillRect(px + 1, y0 + 52 - bh + 4, bw - 2, 2);
      x.fillStyle = 'rgba(0,0,0,.25)'; x.fillRect(px + bw - 1, y0 + 52 - bh, 1.5, bh);
      px += bw + (rnd() < 0.16 ? 5 : 1);
    }
  }
  x.strokeStyle = '#47301c'; x.lineWidth = 6; x.strokeRect(3, 3, 250, 250);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  _iBooksMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.85, emissive: '#3a3226', emissiveIntensity: 0.16 });
  return _iBooksMat;
}
let _iMenuMats = null;
function getMenuMats() {
  if (_iMenuMats) return _iMenuMats;
  const make = (title, rows, accent) => {
    const c = document.createElement('canvas'); c.width = 512; c.height = 220;
    const x = c.getContext('2d');
    x.fillStyle = '#221d18'; x.fillRect(0, 0, 512, 220);
    x.fillStyle = accent; x.fillRect(0, 0, 512, 48);
    x.fillStyle = '#fff7e6'; x.font = `700 30px ${FONT_SANS}`; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.fillText(title, 256, 25);
    rows.forEach(([a, b], i) => {
      x.fillStyle = '#ffe6ad'; x.font = `600 23px ${FONT_SANS}`; x.textAlign = 'left'; x.fillText(a, 28, 72 + i * 34);
      x.fillStyle = '#ffffff'; x.textAlign = 'right'; x.fillText(b, 486, 72 + i * 34);
      x.strokeStyle = 'rgba(255,255,255,.16)'; x.lineWidth = 1; x.beginPath(); x.moveTo(28, 90 + i * 34); x.lineTo(486, 90 + i * 34); x.stroke();
    });
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    return new THREE.MeshBasicMaterial({ map: tex, toneMapped: false });
  };
  _iMenuMats = [
    make('今日套餐 · 自选窗口', [['红烧肉套餐', '¥15'], ['番茄牛腩饭', '¥16'], ['宫保鸡丁饭', '¥13'], ['时蔬素拼', '¥9']], '#b8542f'),
    make('面食 · 风味小吃', [['牛肉拉面', '¥12'], ['酸辣粉', '¥9'], ['手工水饺', '¥11'], ['滕州菜煎饼', '¥8']], '#2f6d58'),
    make('饮品 · 烘焙', [['鲜榨果汁', '¥6'], ['现磨豆浆', '¥3'], ['蛋挞 / 面包', '¥5'], ['冰镇酸梅汤', '¥4']], '#8a5a2c')
  ];
  return _iMenuMats;
}
let _iPosterMats = null;
function getPosterMats() {
  if (_iPosterMats) return _iPosterMats;
  const make = (title, sub, bg, accent) => {
    const c = document.createElement('canvas'); c.width = 320; c.height = 200;
    const x = c.getContext('2d');
    const g = x.createLinearGradient(0, 0, 320, 200); g.addColorStop(0, bg); g.addColorStop(1, '#f7f4ec');
    x.fillStyle = g; x.fillRect(0, 0, 320, 200);
    x.fillStyle = accent; x.fillRect(0, 0, 12, 200);
    x.fillStyle = '#23352f'; x.font = `700 30px ${FONT_SERIF}`; x.textAlign = 'left'; x.textBaseline = 'middle';
    x.fillText(title, 32, 78);
    x.fillStyle = 'rgba(45,64,56,.75)'; x.font = `600 17px ${FONT_SANS}`;
    x.fillText(sub, 32, 122);
    x.fillStyle = accent; x.fillRect(32, 148, 120, 5); x.fillRect(32, 160, 76, 4);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    return new THREE.MeshStandardMaterial({ map: tex, roughness: 0.8, emissive: '#3a352c', emissiveIntensity: 0.14 });
  };
  _iPosterMats = [
    make('教学通知', '2026 秋季学期 · 课程与考试安排', '#e9efe6', '#3f7259'),
    make('校园安全', '消防疏散示意 · 安全出口指引', '#f5ebdf', '#b26a45'),
    make('学术讲座', '人工智能与智慧农业专题报告', '#e6edf3', '#39688a')
  ];
  return _iPosterMats;
}
let _iCourtMat = null;
function getBasketballCourtMat() {
  if (_iCourtMat) return _iCourtMat;
  const c = document.createElement('canvas'); c.width = 768; c.height = 1024;
  const x = c.getContext('2d');
  const rnd = seeded(7113);
  x.fillStyle = '#c89458'; x.fillRect(0, 0, 768, 1024);
  for (let i = 0; i < 24; i++) {
    x.fillStyle = i % 2 ? 'rgba(255,225,170,.06)' : 'rgba(90,55,25,.07)';
    x.fillRect(i * 32, 0, 32, 1024);
    x.strokeStyle = 'rgba(88,55,28,.22)'; x.lineWidth = 1; x.beginPath(); x.moveTo(i * 32, 0); x.lineTo(i * 32, 1024); x.stroke();
  }
  for (let k = 0; k < 180; k++) {
    x.strokeStyle = rnd() < 0.5 ? 'rgba(110,70,34,.14)' : 'rgba(255,230,180,.12)'; x.lineWidth = 1 + rnd() * 2;
    const yy = rnd() * 1024; x.beginPath(); x.moveTo(0, yy); x.bezierCurveTo(256, yy + rnd() * 10 - 5, 512, yy + rnd() * 10 - 5, 768, yy + rnd() * 8 - 4); x.stroke();
  }
  x.strokeStyle = 'rgba(250,248,240,.92)'; x.lineWidth = 6; x.strokeRect(28, 28, 712, 968);
  x.lineWidth = 4; x.beginPath(); x.moveTo(28, 512); x.lineTo(740, 512); x.stroke();
  x.beginPath(); x.arc(384, 512, 108, 0, TAU); x.stroke();
  x.beginPath(); x.arc(384, 512, 56, 0, TAU); x.stroke();
  for (const end of [0, 1]) {
    const sy = end ? -1 : 1, cy = end ? 996 : 28;
    x.strokeRect(262, end ? 902 : 28, 244, 112);
    x.beginPath(); x.arc(384, end ? 902 : 122, 56, 0, TAU); x.stroke();
    x.beginPath(); x.arc(384, end ? 920 : 104, 118, end ? Math.PI : 0, end ? TAU : Math.PI); x.stroke();
    x.strokeStyle = 'rgba(250,248,240,.88)'; x.lineWidth = 3;
    x.beginPath(); x.arc(384, cy + sy * 42, 30, 0, TAU); x.stroke();
    x.strokeStyle = 'rgba(250,248,240,.92)'; x.lineWidth = 4;
  }
  x.fillStyle = 'rgba(250,248,240,.4)'; x.font = `700 68px ${FONT_SANS}`; x.textAlign = 'center'; x.textBaseline = 'middle';
  x.fillText('SDAEU', 384, 330);
  x.font = `700 34px ${FONT_SANS}`; x.fillText('山东农业工程学院', 384, 690);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = Math.max(2, Math.min(4, MAX_ANISO));
  _iCourtMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5, metalness: 0.04, emissive: '#3a3226', emissiveIntensity: 0.13 });
  return _iCourtMat;
}
let _iTrainingCourtMat = null;
function getTrainingCourtMat() {
  if (_iTrainingCourtMat) return _iTrainingCourtMat;
  const c = document.createElement('canvas'); c.width = 512; c.height = 512;
  const x = c.getContext('2d');
  x.fillStyle = '#5f8b7c'; x.fillRect(0, 0, 512, 512);
  x.fillStyle = '#6c9989'; for (let i = 0; i < 8; i++) x.fillRect(0, i * 64, 512, 32);
  x.strokeStyle = 'rgba(250,250,246,.92)'; x.lineWidth = 8; x.strokeRect(40, 64, 432, 384);
  x.lineWidth = 4; x.beginPath(); x.moveTo(40, 256); x.lineTo(472, 256); x.stroke();
  x.beginPath(); x.moveTo(256, 64); x.lineTo(256, 448); x.stroke();
  x.strokeRect(40, 160, 432, 192);
  x.fillStyle = 'rgba(250,250,246,.85)'; x.font = `700 30px ${FONT_SANS}`; x.textAlign = 'center'; x.textBaseline = 'middle';
  x.fillText('综合训练馆', 256, 256);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  _iTrainingCourtMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6, metalness: 0.02, emissive: '#3a352c', emissiveIntensity: 0.13 });
  return _iTrainingCourtMat;
}

/* 把一栋建筑室内的静态网格按材质合并，控制 draw call */
function mergeStaticMeshes(root, id) {
  root.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const buckets = new Map();
  root.traverse(obj => {
    if (!obj.isMesh || obj.isInstancedMesh || Array.isArray(obj.material)) return;
    if (!obj.material || obj.material.visible === false) return;
    if (!obj.geometry || !obj.geometry.attributes || !obj.geometry.attributes.uv) return;
    const key = obj.material.uuid;
    if (!buckets.has(key)) buckets.set(key, { mat: obj.material, list: [], objs: [] });
    const b = buckets.get(key);
    const geo = obj.geometry.clone();
    geo.clearGroups();
    const m = new THREE.Matrix4().multiplyMatrices(invRoot, obj.matrixWorld);
    geo.applyMatrix4(m);
    b.list.push(geo); b.objs.push(obj);
  });
  for (const b of buckets.values()) {
    let merged = null;
    try { merged = mergeGeometries(b.list, false); } catch (err) { merged = null; }
    if (!merged) { b.list.forEach(g => g.dispose()); continue; }
    const mesh = new THREE.Mesh(merged, b.mat);
    mesh.castShadow = false; mesh.receiveShadow = false;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    if (id) tagPick(mesh, id);
    root.add(mesh);
    for (const o of b.objs) if (o.parent) o.parent.remove(o);
    b.list.forEach(g => g.dispose());
  }
}

/* 可进入建筑的碰撞判定：footprint 内仅允许室内/门洞走廊/庭院，另叠加家具障碍 */
function enterableBlocked(x, z, pad, en) {
  const f = en.foot;
  if (!f) return false;
  if (x < f.x0 - pad || x > f.x1 + pad || z < f.z0 - pad || z > f.z1 + pad) return false;
  if (en.hard) {
    for (const r of en.hard) {
      if (x > r.x0 - pad && x < r.x1 + pad && z > r.z0 - pad && z < r.z1 + pad) return true;
    }
  }
  if (en.allowed) {
    for (const r of en.allowed) {
      const okX0 = r.x0 === -Infinity || x >= r.x0 + pad;
      const okX1 = r.x1 === Infinity || x <= r.x1 - pad;
      const okZ0 = r.z0 === -Infinity || z >= r.z0 + pad;
      const okZ1 = r.z1 === Infinity || z <= r.z1 - pad;
      if (okX0 && okX1 && okZ0 && okZ1) return false;
    }
  }
  return true;
}
function attachEnterableSolids() {
  for (const ex of EXCL) {
    if (ex.r || ex.gate) continue;
    for (const en of ENTERABLE_BUILDINGS) {
      if (en.ex) continue;
      if (Math.abs(en.anchor.x - ex.x) < 1.2 && Math.abs(en.anchor.z - ex.z) < 1.2) {
        en.ex = ex;
        en.foot = en.footOverride
          ? { ...en.footOverride }
          : { x0: ex.x - ex.w / 2 - 0.15, x1: ex.x + ex.w / 2 + 0.15, z0: ex.z - ex.d / 2 - 0.15, z1: ex.z + ex.d / 2 + 0.15 };
        ex.enter = en;
        break;
      }
    }
  }
}
function gameFloorZoneY(x, z) {
  let h = 0;
  for (const en of ENTERABLE_BUILDINGS) {
    if (!en.floorAt) continue;
    if (en.solidRef && en.solidRef.destroyed) continue;
    const fy = en.floorAt(x, z);
    if (fy != null && fy > h) h = fy;
  }
  return h;
}

/* ------------------------------ 室内通用家具部件 ------------------------------ */
function iPlant(parent, x, y, z, s = 1) {
  const pot = iMat('#cfc7b8', 0.72);
  iCyl(parent, 0.62 * s, 0.58 * s, x, y + 0.29 * s, z, pot, true);
  iCyl(parent, 0.54 * s, 0.08 * s, x, y + 0.585 * s, z, iMat('#544334', 0.96));
  iCyl(parent, 0.07 * s, 0.85 * s, x, y + 1.0 * s, z, iMat('#4d3d2b', 0.92));
  const g1 = iMat('#3a7748', 0.88), g2 = iMat('#4f9459', 0.85), g3 = iMat('#2d633c', 0.9);
  iSph(parent, 0.92 * s, 0.62 * s, 0.88 * s, x - 0.12 * s, y + 1.42 * s, z, g1);
  iSph(parent, 0.78 * s, 0.56 * s, 0.8 * s, x + 0.22 * s, y + 1.56 * s, z + 0.08 * s, g2);
  iSph(parent, 0.74 * s, 0.52 * s, 0.72 * s, x - 0.05 * s, y + 1.72 * s, z - 0.22 * s, g3);
  iSph(parent, 0.6 * s, 0.46 * s, 0.64 * s, x + 0.05 * s, y + 1.86 * s, z + 0.16 * s, g2);
}
function iBench(parent, x, y, z, len = 2.2, alongX = true, face = 1, woodHex = '#8d603b', metalHex = '#3c4345') {
  const wood = iMat(woodHex, 0.78), metal = iMat(metalHex, 0.45, 0.45);
  if (alongX) {
    iBox(parent, len, 0.09, 0.52, x, y + 0.46, z, wood);
    iBox(parent, len, 0.5, 0.09, x, y + 0.76, z - face * 0.23, wood);
    for (const sx of [-1, 1]) iBox(parent, 0.08, 0.46, 0.46, x + sx * (len / 2 - 0.16), y + 0.23, z, metal);
  } else {
    iBox(parent, 0.52, 0.09, len, x, y + 0.46, z, wood);
    iBox(parent, 0.09, 0.5, len, x - face * 0.23, y + 0.76, z, wood);
    for (const sz of [-1, 1]) iBox(parent, 0.46, 0.46, 0.08, x, y + 0.23, z + sz * (len / 2 - 0.16), metal);
  }
}
function iSofa(parent, x, y, z, len = 2.6, alongX = true, hex = '#466674', face = 1) {
  const body = iMat(hex, 0.92), leg = iMat('#3c3a36', 0.5, 0.3);
  if (alongX) {
    iBox(parent, len, 0.4, 0.82, x, y + 0.34, z, body);
    iBox(parent, len, 0.52, 0.2, x, y + 0.7, z - face * 0.33, body);
    for (const sx of [-1, 1]) iBox(parent, 0.2, 0.52, 0.84, x + sx * (len / 2 - 0.1), y + 0.54, z, body);
    for (const sx of [-1, 1]) iBox(parent, len / 2 - 0.3, 0.12, 0.56, x + sx * (len / 4), y + 0.6, z + face * 0.07, iMat('#57798a', 0.92));
  } else {
    iBox(parent, 0.82, 0.4, len, x, y + 0.34, z, body);
    iBox(parent, 0.2, 0.52, len, x - face * 0.33, y + 0.7, z, body);
    for (const sz of [-1, 1]) iBox(parent, 0.84, 0.52, 0.2, x, y + 0.54, z + sz * (len / 2 - 0.1), body);
    for (const sz of [-1, 1]) iBox(parent, 0.56, 0.12, len / 2 - 0.3, x + face * 0.07, y + 0.6, z + sz * (len / 4), iMat('#57798a', 0.92));
  }
  for (const sx of [-1, 1]) iBox(parent, 0.1, 0.15, 0.1, x + (alongX ? sx * (len / 2 - 0.14) : 0.3), y + 0.075, z + (alongX ? 0.3 : sx * (len / 2 - 0.14)), leg);
}
function iChair(parent, x, y, z, bx, bz, seatHex = '#3f5d55') {
  const seat = iMat(seatHex, 0.86), metal = iMat('#3d4345', 0.5, 0.45);
  iBox(parent, 0.46, 0.07, 0.46, x, y + 0.46, z, seat);
  iBox(parent, 0.44, 0.48, 0.06, x + bx * 0.21, y + 0.72, z + bz * 0.21, seat);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) iBox(parent, 0.045, 0.45, 0.045, x + sx * 0.19, y + 0.225, z + sz * 0.19, metal);
}
function iTable(parent, x, y, z, w, d, topHex = '#a87645', h = 0.76) {
  const top = iMat(topHex, 0.62), leg = iMat('#3c4143', 0.45, 0.4);
  iBox(parent, w, 0.07, d, x, y + h, z, top);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) iBox(parent, 0.07, h, 0.07, x + sx * (w / 2 - 0.1), y + h / 2, z + sz * (d / 2 - 0.1), leg);
}
function iStool(parent, x, y, z, seatHex = '#d4a25e') {
  iCyl(parent, 0.38, 0.07, x, y + 0.46, z, iMat(seatHex, 0.66), true);
  iCyl(parent, 0.08, 0.43, x, y + 0.215, z, iMat('#3f4446', 0.45, 0.45));
  iCyl(parent, 0.34, 0.04, x, y + 0.02, z, iMat('#3f4446', 0.45, 0.45));
}
function iShelf(parent, x, y, z, w, d, h, alongX = true, face = 1) {
  const wood = iMat('#6a4a2f', 0.82, 0.04);
  if (alongX) {
    iBox(parent, w, h, d, x, y + h / 2, z, wood);
    iPlane(parent, w - 0.12, h - 0.12, x, y + h / 2, z + face * (d / 2 + 0.015), getBooksMat(), face > 0 ? 0 : Math.PI);
  } else {
    iBox(parent, d, h, w, x, y + h / 2, z, wood);
    iPlane(parent, w - 0.12, h - 0.12, x + face * (d / 2 + 0.015), y + h / 2, z, getBooksMat(), face > 0 ? Math.PI / 2 : -Math.PI / 2);
  }
}
function iDesk(parent, x, y, z, w, d, accentHex = '#3c6d5b', face = 1) {
  const wood = iMat('#875c39', 0.72), top = iMat('#ded6c5', 0.36), accent = iMat(accentHex, 0.6);
  const bodyH = 1.02;
  iBox(parent, w, bodyH, d, x, y + bodyH / 2, z, wood);
  iBox(parent, w + 0.24, 0.09, d + 0.24, x, y + bodyH + 0.045, z, top);
  iBox(parent, w - 0.3, 0.5, 0.05, x, y + 0.55, z + face * (d / 2 + 0.03), accent);
  iBox(parent, w * 0.52, 0.16, 0.07, x, y + 0.55, z + face * (d / 2 + 0.06), iMat('#f3e7c8', 0.6, 0, 0.5));
  // 台面显示器与台牌
  iBox(parent, 0.62, 0.44, 0.06, x - w * 0.22, y + bodyH + 0.45, z - face * 0.06, iMat('#232a2c', 0.4, 0.35));
  iBox(parent, 0.54, 0.34, 0.02, x - w * 0.22, y + bodyH + 0.45, z - face * 0.02, iGlow('#c7e2ef'));
  iBox(parent, 0.08, 0.22, 0.08, x - w * 0.22, y + bodyH + 0.18, z - face * 0.06, iMat('#232a2c', 0.4, 0.35));
  iBox(parent, 0.5, 0.22, 0.14, x + w * 0.2, y + bodyH + 0.2, z + face * 0.08, iMat('#e9e2d1', 0.6));
}
function iElevator(parent, x, y, z, face, alongX = true, label = '电梯') {
  const frame = iMat('#4d5558', 0.4, 0.55), door = iMat('#aeb5b9', 0.34, 0.65), glow = iGlow('#ffd58a');
  const dw = 1.9, dh = 2.35;
  if (alongX) {
    iBox(parent, dw + 0.36, dh + 0.3, 0.14, x, y + (dh + 0.3) / 2, z + face * 0.05, frame);
    iBox(parent, dw / 2 - 0.03, dh, 0.07, x - dw / 4, y + dh / 2, z + face * 0.13, door);
    iBox(parent, dw / 2 - 0.03, dh, 0.07, x + dw / 4, y + dh / 2, z + face * 0.13, door);
    iBox(parent, 0.85, 0.24, 0.05, x, y + dh + 0.45, z + face * 0.08, iMat('#26302f', 0.4, 0.3));
    iBox(parent, 0.3, 0.11, 0.04, x, y + dh + 0.45, z + face * 0.11, glow);
    iPlane(parent, 1.0, 0.28, x, y + 1.45, z + face * 0.15, getSignMat(label, '', { w: 300, h: 90 }), face > 0 ? 0 : Math.PI);
  } else {
    iBox(parent, 0.14, dh + 0.3, dw + 0.36, x + face * 0.05, y + (dh + 0.3) / 2, z, frame);
    iBox(parent, 0.07, dh, dw / 2 - 0.03, x + face * 0.13, y + dh / 2, z - dw / 4, door);
    iBox(parent, 0.07, dh, dw / 2 - 0.03, x + face * 0.13, y + dh / 2, z + dw / 4, door);
    iBox(parent, 0.05, 0.24, 0.85, x + face * 0.08, y + dh + 0.45, z, iMat('#26302f', 0.4, 0.3));
    iBox(parent, 0.04, 0.11, 0.3, x + face * 0.11, y + dh + 0.45, z, glow);
    iPlane(parent, 1.0, 0.28, x + face * 0.15, y + 1.45, z, getSignMat(label, '', { w: 300, h: 90 }), face > 0 ? Math.PI / 2 : -Math.PI / 2);
  }
}
function iWindow(parent, x, y, z, w, h, axis, faceDir) {
  const mat = getInteriorWindowMat();
  const frame = iMat('#3b4243', 0.5, 0.35);
  if (axis === 'x') {
    iPlane(parent, w, h, x, y, z, mat, faceDir > 0 ? 0 : Math.PI);
    iBox(parent, w + 0.3, 0.12, 0.15, x, y + h / 2 + 0.06, z, frame);
    iBox(parent, w + 0.3, 0.12, 0.15, x, y - h / 2 - 0.06, z, frame);
    iBox(parent, 0.14, h + 0.24, 0.15, x - w / 2 - 0.06, y, z, frame);
    iBox(parent, 0.14, h + 0.24, 0.15, x + w / 2 + 0.06, y, z, frame);
    iBox(parent, w + 0.44, 0.09, 0.28, x, y - h / 2 - 0.15, z, iMat('#ded8c9', 0.5));
  } else {
    iPlane(parent, w, h, x, y, z, mat, faceDir > 0 ? Math.PI / 2 : -Math.PI / 2);
    iBox(parent, 0.15, 0.12, w + 0.3, x, y + h / 2 + 0.06, z, frame);
    iBox(parent, 0.15, 0.12, w + 0.3, x, y - h / 2 - 0.06, z, frame);
    iBox(parent, 0.15, h + 0.24, 0.14, x, y, z - w / 2 - 0.06, frame);
    iBox(parent, 0.15, h + 0.24, 0.14, x, y, z + w / 2 + 0.06, frame);
    iBox(parent, 0.28, 0.09, w + 0.44, x, y - h / 2 - 0.15, z, iMat('#ded8c9', 0.5));
  }
}
function iVending(parent, x, y, z, face, colorHex = '#b63f32') {
  const body = iMat(colorHex, 0.55, 0.25), dark = iMat('#242b2d', 0.4, 0.3);
  iBox(parent, 1.0, 2.05, 0.8, x, y + 1.025, z, body);
  const fx = x + (face === 1 ? 0.41 : face === -1 ? -0.41 : 0), fz = z + (face === 2 ? 0.41 : face === -2 ? -0.41 : 0);
  if (face === 1 || face === -1) {
    iBox(parent, 0.04, 1.0, 0.66, fx, y + 1.35, z, iGlow('#e9f6ff'));
    for (let r = 0; r < 3; r++) iBox(parent, 0.05, 0.06, 0.6, fx, y + 1.02 + r * 0.3, z, dark);
    iBox(parent, 0.05, 0.28, 0.56, fx, y + 0.36, z, dark);
  } else {
    iBox(parent, 0.66, 1.0, 0.04, x, y + 1.35, fz, iGlow('#e9f6ff'));
    for (let r = 0; r < 3; r++) iBox(parent, 0.6, 0.06, 0.05, x, y + 1.02 + r * 0.3, fz, dark);
    iBox(parent, 0.56, 0.28, 0.05, x, y + 0.36, fz, dark);
  }
}
function iBoard(parent, x, y, z, w, h, face, variant = 0, axis = null) {
  const frame = iMat('#5b4a38', 0.75);
  const mat = getPosterMats()[variant % 3];
  if (axis === 'z') {
    iBox(parent, 0.08, h + 0.16, w + 0.16, x, y, z, frame);
    iPlane(parent, w, h, x + face * 0.05, y, z, mat, face > 0 ? Math.PI / 2 : -Math.PI / 2);
  } else {
    iBox(parent, w + 0.16, h + 0.16, 0.08, x, y, z, frame);
    iPlane(parent, w, h, x, y, z + face * 0.05, mat, face > 0 ? 0 : Math.PI);
  }
}
function iFeatureWall(parent, x, y, z, w, h, axis, face, accentHex = '#3c6d5b') {
  const wood = iMat('#7c5437', 0.76), dark = iMat('#4a3323', 0.8);
  if (axis === 'z') {
    iBox(parent, 0.16, h, w, x, y + h / 2, z, wood);
    for (let i = 0; i < Math.max(3, Math.round(w / 0.55)); i++) {
      iBox(parent, 0.08, h - 0.2, 0.1, x + face * 0.1, y + h / 2, z - w / 2 + 0.28 + i * ((w - 0.56) / (Math.max(3, Math.round(w / 0.55)) - 1)), dark);
    }
    iBox(parent, 0.2, 0.16, w + 0.2, x + face * 0.06, y + h + 0.06, z, iMat(accentHex, 0.6));
  } else {
    iBox(parent, w, h, 0.16, x, y + h / 2, z, wood);
    for (let i = 0; i < Math.max(3, Math.round(w / 0.55)); i++) {
      iBox(parent, 0.1, h - 0.2, 0.08, x - w / 2 + 0.28 + i * ((w - 0.56) / (Math.max(3, Math.round(w / 0.55)) - 1)), y + h / 2, z + face * 0.1, dark);
    }
    iBox(parent, w + 0.2, 0.16, 0.2, x, y + h + 0.06, z + face * 0.06, iMat(accentHex, 0.6));
  }
}
function iClassroomDoor(parent, x, y, z, face, label, accentHex = '#3c6d5b') {
  const wood = iMat('#7b5233', 0.7), frame = iMat('#3c3c38', 0.5, 0.3), metal = iMat('#c5b382', 0.4, 0.5);
  iBox(parent, 1.15, 2.3, 0.1, x, y + 1.15, z + face * 0.04, frame);
  iBox(parent, 0.98, 2.16, 0.08, x, y + 1.08, z + face * 0.1, wood);
  iBox(parent, 0.68, 0.5, 0.03, x, y + 1.62, z + face * 0.15, iGlow('#f2dfb4'));
  iCyl(parent, 0.06, 0.26, x + 0.34, y + 1.02, z + face * 0.16, metal);
  iPlane(parent, 0.82, 0.24, x, y + 2.58, z + face * 0.08, getSignMat(label, '', { w: 280, h: 86, bg1: accentHex, bg2: '#20322b' }), face > 0 ? 0 : Math.PI);
}

/* 房间外壳：地面、天花、内墙、门洞与门套；glassWalls=true 时外墙改为通透玻璃幕墙 */
function buildRoomShell(room, o) {
  const { x, z, w, d } = o;
  const t = 0.55;
  const baseY = o.baseY || 0;
  const fy = baseY + 0.12;
  const doorSide = o.doorSide || 'south';
  const doorW = o.doorW || 4.4;
  const doorH = o.doorH || 3.35;
  const styleCeil = o.ceilH || clamp(((o.h || 16) / (o.floors || 4)) - 0.35, 3.5, 5.2);
  const ceilH = Math.max(styleCeil, doorH + 0.75);
  const cy = baseY + ceilH;
  const x0 = o.x - o.w / 2 + t, x1 = o.x + o.w / 2 - t;
  const z0 = o.z - o.d / 2 + t, z1 = o.z + o.d / 2 - t;
  const dx = o.doorX != null ? o.doorX : o.x;
  const dz = o.doorZ != null ? o.doorZ : o.z;
  const seed = o.seed || 1;
  const floorKind = o.floorKind || (o.style === 'canteen' ? 'tile' : o.style === 'admin' ? 'stone' : o.theme === 'engtrain' ? 'epoxy' : 'terrazzo');
  const floorMat = getInteriorFloorMat(floorKind, o.w, o.d);
  const wallMat = iMat(o.wallColor || '#ede8dc', 0.92, 0.01, 0.2);
  const ceilMat = iMat('#f4f1e8', 0.9, 0.01, 0.22);
  const trimMat = iMat(o.trimColor || '#8a6a48', 0.75, 0.05, 0.08);
  const accentHex = o.accent || '#3c6d5b';
  const accentMatI = iMat(accentHex, 0.62, 0.05, 0.1);
  const glassWalls = !!o.glassWalls;
  const glassMat = glassWalls ? new THREE.MeshStandardMaterial({
    color: '#5b93b1', roughness: 0.12, metalness: 0.36, transparent: true, opacity: 0.34,
    side: THREE.DoubleSide, depthWrite: false, emissive: '#34536a', emissiveIntensity: 0.22
  }) : null;
  const wallBaseY = fy - 0.04;
  const wallMidY = (fy + cy) / 2;
  const wallH = cy - fy + 0.16;

  // 地面与天花
  iBox(room, o.w - 0.5, 0.12, o.d - 0.5, o.x, fy - 0.06, o.z, floorMat);
  iBox(room, o.w - 0.4, 0.16, o.d - 0.4, o.x, cy + 0.08, o.z, ceilMat);

  // 墙体：back / left / right / front（留门洞）
  const addWallX = (len, cx, cz, h, yc, mat, th = 0.14) => iBox(room, len, h, th, cx, yc, cz, mat);
  const addWallZ = (len, cx, cz, h, yc, mat, th = 0.14) => iBox(room, th, h, len, cx, yc, cz, mat);
  const wm = glassWalls ? glassMat : wallMat;
  if (doorSide === 'south' || doorSide === 'north') {
    const frontZ = doorSide === 'south' ? z + o.d / 2 - t : z - o.d / 2 + t;
    const backZ = doorSide === 'south' ? z - o.d / 2 + t : z + o.d / 2 - t;
    const frontOuter = frontZ + (doorSide === 'south' ? 0.07 : -0.07);
    const backOuter = backZ + (doorSide === 'south' ? -0.07 : 0.07);
    addWallX(x1 - x0 + 0.3, (x0 + x1) / 2, backOuter, wallH, wallMidY, wm);
    addWallZ(z1 - z0 + 0.3, x0 - 0.07, (z0 + z1) / 2, wallH, wallMidY, wm);
    addWallZ(z1 - z0 + 0.3, x1 + 0.07, (z0 + z1) / 2, wallH, wallMidY, wm);
    const dl = dx - doorW / 2, dr = dx + doorW / 2;
    if (dl - x0 > 0.05) addWallX(dl - x0, (x0 + dl) / 2, frontOuter, wallH, wallMidY, wm);
    if (x1 - dr > 0.05) addWallX(x1 - dr, (dr + x1) / 2, frontOuter, wallH, wallMidY, wm);
    const lintelH = Math.max(0.12, cy - (fy + doorH));
    addWallX(doorW, dx, frontOuter, lintelH, fy + doorH + lintelH / 2, wm);
    // 踢脚线与腰线（实体墙）
    if (!glassWalls) {
      iBox(room, x1 - x0, 0.28, 0.06, (x0 + x1) / 2, fy + 0.14, backZ + (doorSide === 'south' ? 0.04 : -0.04), trimMat);
      iBox(room, 0.06, 0.28, z1 - z0, x0 + 0.04, fy + 0.14, (z0 + z1) / 2, trimMat);
      iBox(room, 0.06, 0.28, z1 - z0, x1 - 0.04, fy + 0.14, (z0 + z1) / 2, trimMat);
      iBox(room, x1 - x0, 0.09, 0.09, (x0 + x1) / 2, cy - 0.12, backZ + (doorSide === 'south' ? 0.07 : -0.07), trimMat);
    }
    // 门套
    const zP = (frontZ + (z + (doorSide === 'south' ? 1 : -1) * o.d / 2)) / 2;
    const portalMat = iMat('#393d3c', 0.48, 0.35, 0.05);
    for (const sx of [-1, 1]) iBox(room, 0.26, doorH, 0.78, dx + sx * (doorW / 2 - 0.13), fy + doorH / 2, zP, portalMat);
    iBox(room, doorW, 0.26, 0.78, dx, fy + doorH - 0.13, zP, portalMat);
    iBox(room, doorW, 0.08, 0.86, dx, fy + doorH - 0.30, zP, accentMatI);
    // 入口地垫
    const matZ = doorSide === 'south' ? z1 - 1.15 : z0 + 1.15;
    iBox(room, doorW - 0.5, 0.03, 1.7, dx, fy + 0.015, matZ, iMat('#5a6260', 0.96, 0, 0.05));
  } else {
    const frontX = doorSide === 'east' ? x + o.w / 2 - t : x - o.w / 2 + t;
    const backX = doorSide === 'east' ? x - o.w / 2 + t : x + o.w / 2 - t;
    const frontOuter = frontX + (doorSide === 'east' ? 0.07 : -0.07);
    const backOuter = backX + (doorSide === 'east' ? -0.07 : 0.07);
    addWallZ(z1 - z0 + 0.3, backOuter, (z0 + z1) / 2, wallH, wallMidY, wm);
    addWallX(x1 - x0 + 0.3, (x0 + x1) / 2, z0 - 0.07, wallH, wallMidY, wm);
    addWallX(x1 - x0 + 0.3, (x0 + x1) / 2, z1 + 0.07, wallH, wallMidY, wm);
    const dl = dz - doorW / 2, dr = dz + doorW / 2;
    if (dl - z0 > 0.05) addWallZ(dl - z0, frontOuter, (z0 + dl) / 2, wallH, wallMidY, wm);
    if (z1 - dr > 0.05) addWallZ(z1 - dr, frontOuter, (dr + z1) / 2, wallH, wallMidY, wm);
    const lintelH = Math.max(0.12, cy - (fy + doorH));
    addWallZ(doorW, frontOuter, dz, lintelH, fy + doorH + lintelH / 2, wm);
    if (!glassWalls) {
      iBox(room, 0.06, 0.28, z1 - z0, backX + (doorSide === 'east' ? 0.04 : -0.04), fy + 0.14, (z0 + z1) / 2, trimMat);
      iBox(room, x1 - x0, 0.28, 0.06, (x0 + x1) / 2, fy + 0.14, z0 + 0.04, trimMat);
      iBox(room, x1 - x0, 0.28, 0.06, (x0 + x1) / 2, fy + 0.14, z1 - 0.04, trimMat);
      iBox(room, 0.09, 0.09, z1 - z0, backX + (doorSide === 'east' ? 0.07 : -0.07), cy - 0.12, (z0 + z1) / 2, trimMat);
    }
    const xP = (frontX + (x + (doorSide === 'east' ? 1 : -1) * o.w / 2)) / 2;
    const portalMat = iMat('#393d3c', 0.48, 0.35, 0.05);
    for (const sz of [-1, 1]) iBox(room, 0.78, doorH, 0.26, xP, fy + doorH / 2, dz + sz * (doorW / 2 - 0.13), portalMat);
    iBox(room, 0.78, 0.26, doorW, xP, fy + doorH - 0.13, dz, portalMat);
    iBox(room, 0.86, 0.08, doorW, xP, fy + doorH - 0.30, dz, accentMatI);
    const matX = doorSide === 'east' ? x1 - 1.15 : x0 + 1.15;
    iBox(room, 1.7, 0.03, doorW - 0.5, matX, fy + 0.015, dz, iMat('#5a6260', 0.96, 0, 0.05));
  }
  if (glassWalls) {
    // 玻璃幕墙的白色竖梃与横梁
    const white = iMat('#e9e7e1', 0.6, 0.05, 0.14), dark = iMat('#3d4547', 0.45, 0.45);
    const gx0 = x0, gx1 = x1, gz0 = z0, gz1 = z1;
    const mull = 0.2;
    if (doorSide === 'south' || doorSide === 'north') {
      const fz = doorSide === 'south' ? (z + o.d / 2 - t + 0.07) : (z - o.d / 2 + t - 0.07);
      const bz = doorSide === 'south' ? (z - o.d / 2 + t - 0.07) : (z + o.d / 2 - t + 0.07);
      const nz = Math.max(3, Math.round((gz1 - gz0) / 4.2));
      for (let i = 0; i <= nz; i++) {
        const zz = gz0 + (gz1 - gz0) * i / nz;
        for (const xx of [gx0, gx1]) iBox(room, mull, wallH, mull, xx, wallMidY, zz, white);
      }
      for (let i = 0; i <= nz; i++) {
        const zz = fz;
        const xx = gx0 + (gx1 - gx0) * i / nz;
        if (Math.abs(xx - dx) > doorW / 2 - 0.4) iBox(room, mull, wallH, mull, xx, wallMidY, zz, white);
      }
      for (let i = 0; i <= nz; i++) {
        const xx = gx0 + (gx1 - gx0) * i / nz;
        iBox(room, mull, wallH, mull, xx, wallMidY, bz, white);
      }
      for (const yy of [fy, fy + doorH + 0.25, cy - 0.15]) {
        iBox(room, gx1 - gx0 + 0.3, 0.26, 0.25, (gx0 + gx1) / 2, yy, fz, white);
        iBox(room, gx1 - gx0 + 0.3, 0.26, 0.25, (gx0 + gx1) / 2, yy, bz, white);
      }
      for (const sx of [gx0, gx1]) iBox(room, 0.34, wallH, 0.34, sx, wallMidY, gz0, white), iBox(room, 0.34, wallH, 0.34, sx, wallMidY, gz1, white);
      // 门两侧的玻璃门扇框
      for (const sx of [-1, 1]) iBox(room, 0.11, doorH, 0.16, dx + sx * (doorW / 2 - 0.12), fy + doorH / 2, fz, dark);
      iBox(room, doorW, 0.12, 0.16, dx, fy + doorH, fz, dark);
    } else {
      const fx = doorSide === 'east' ? (x + o.w / 2 - t + 0.07) : (x - o.w / 2 + t - 0.07);
      const bx = doorSide === 'east' ? (x - o.w / 2 + t - 0.07) : (x + o.w / 2 - t + 0.07);
      const nz = Math.max(3, Math.round((gz1 - gz0) / 4.2));
      for (let i = 0; i <= nz; i++) {
        const zz = gz0 + (gz1 - gz0) * i / nz;
        for (const xx of [fx, bx]) if (Math.abs(zz - dz) > doorW / 2 - 0.4 || xx === bx) iBox(room, mull, wallH, mull, xx, wallMidY, zz, white);
      }
      const nxm = Math.max(3, Math.round((gx1 - gx0) / 4.2));
      for (const zz of [gz0, gz1]) {
        for (let i = 0; i <= nxm; i++) {
          const xx = gx0 + (gx1 - gx0) * i / nxm;
          iBox(room, mull, wallH, mull, xx, wallMidY, zz, white);
        }
      }
      for (const yy of [fy, fy + doorH + 0.25, cy - 0.15]) {
        iBox(room, 0.25, 0.26, gz1 - gz0 + 0.3, fx, yy, (gz0 + gz1) / 2, white);
        iBox(room, 0.25, 0.26, gz1 - gz0 + 0.3, bx, yy, (gz0 + gz1) / 2, white);
      }
      for (const sz of [gz0, gz1]) iBox(room, 0.34, wallH, 0.34, gx0, wallMidY, sz, white), iBox(room, 0.34, wallH, 0.34, gx1, wallMidY, sz, white);
      for (const sz of [-1, 1]) iBox(room, 0.16, doorH, 0.11, fx, fy + doorH / 2, dz + sz * (doorW / 2 - 0.12), dark);
      iBox(room, 0.16, 0.12, doorW, fx, fy + doorH, dz, dark);
    }
  }
  return { o, t, baseY, fy, cy, ceilH, x0, x1, z0, z1, dx, dz, doorSide, doorW, doorH, accentHex, accentMatI, wallMat, ceilMat, trimMat, seed, glassWalls };
}

/* 天花板灯带 */
function addCeilingLights(room, c, opt = {}) {
  const spanX = c.x1 - c.x0, spanZ = c.z1 - c.z0;
  const cols = clamp(Math.round(spanX / 6.4), 2, 7);
  const rows = clamp(Math.round(spanZ / 6.4), 1, 7);
  const housing = iMat('#d5d2c8', 0.6, 0.1, 0.18);
  const lamp = iGlow(opt.color || '#fff2d2');
  const alongX = spanX >= spanZ;
  for (let r = 0; r < rows; r++) for (let k = 0; k < cols; k++) {
    const px = c.x0 + spanX * (k + 0.5) / cols;
    const pz = c.z0 + spanZ * (r + 0.5) / rows;
    if (alongX) {
      iBox(room, 1.7, 0.07, 0.46, px, c.cy - 0.05, pz, housing);
      iBox(room, 1.5, 0.04, 0.3, px, c.cy - 0.095, pz, lamp);
    } else {
      iBox(room, 0.46, 0.07, 1.7, px, c.cy - 0.05, pz, housing);
      iBox(room, 0.3, 0.04, 1.5, px, c.cy - 0.095, pz, lamp);
    }
  }
  // 四周暗藏灯带
  const cove = iGlow('#ffe9bd');
  const m = 0.45;
  iBox(room, spanX - 1.4, 0.035, 0.1, (c.x0 + c.x1) / 2, c.cy - 0.11, c.z0 + m, cove);
  iBox(room, spanX - 1.4, 0.035, 0.1, (c.x0 + c.x1) / 2, c.cy - 0.11, c.z1 - m, cove);
  iBox(room, 0.1, 0.035, spanZ - 1.4, c.x0 + m, c.cy - 0.11, (c.z0 + c.z1) / 2, cove);
  iBox(room, 0.1, 0.035, spanZ - 1.4, c.x1 - m, c.cy - 0.11, (c.z0 + c.z1) / 2, cove);
}

/* 展台与模型（实验室 / 工程训练中心 / 图书馆） */
function iPedestal(room, x, z, fy, kind, accentHex = '#3a6f85') {
  const base = iMat('#d9d4c8', 0.55, 0.05, 0.12), top = iMat('#5d5f5d', 0.5, 0.2, 0.08);
  iBox(room, 1.25, 0.92, 1.25, x, fy + 0.46, z, base);
  iBox(room, 1.4, 0.09, 1.4, x, fy + 0.965, z, top);
  iBox(room, 0.9, 0.18, 0.04, x, fy + 0.64, z + 0.64, iMat(accentHex, 0.55, 0.05, 0.1));
  const y0 = fy + 1.01;
  if (kind === 'rover') {
    const body = iMat('#d6d2c7', 0.5, 0.35, 0.08), dark = iMat('#2c3234', 0.45, 0.4), orange = iMat('#d07a3a', 0.55, 0.2, 0.08);
    iBox(room, 0.78, 0.18, 0.52, x, y0 + 0.34, z, body);
    iBox(room, 0.5, 0.12, 0.4, x - 0.05, y0 + 0.49, z, orange);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) iCyl(room, 0.24, 0.13, x + sx * 0.33, y0 + 0.17, z + sz * 0.25, dark, true, Math.PI / 2, 0);
    iCyl(room, 0.05, 0.5, x + 0.18, y0 + 0.78, z, dark);
    iBox(room, 0.2, 0.12, 0.16, x + 0.18, y0 + 1.06, z, iMat('#e6e0d2', 0.5));
    iCyl(room, 0.08, 0.05, x + 0.18, y0 + 1.15, z, iMat('#2a6f91', 0.4, 0.3));
  } else if (kind === 'printer') {
    const frame = iMat('#3b4143', 0.45, 0.55), plate = iMat('#c9a24f', 0.5, 0.3), white = iMat('#eeeae0', 0.6);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) iBox(room, 0.06, 0.72, 0.06, x + sx * 0.33, y0 + 0.36, z + sz * 0.28, frame);
    for (const sz of [-1, 1]) iBox(room, 0.7, 0.06, 0.06, x, y0 + 0.72, z + sz * 0.28, frame);
    for (const sx of [-1, 1]) iBox(room, 0.06, 0.06, 0.6, x + sx * 0.33, y0 + 0.72, z, frame);
    iBox(room, 0.52, 0.05, 0.46, x, y0 + 0.14, z, plate);
    iBox(room, 0.16, 0.14, 0.16, x, y0 + 0.54, z, white);
    iCyl(room, 0.06, 0.1, x, y0 + 0.44, z, iMat('#c34a2c', 0.5, 0.2));
    iBox(room, 0.2, 0.18, 0.32, x, y0 + 0.18, z, white);
  } else if (kind === 'arm') {
    const orange = iMat('#d17c35', 0.52, 0.25, 0.08), dark = iMat('#33393b', 0.45, 0.45);
    iCyl(room, 0.36, 0.2, x, y0 + 0.1, z, dark, true);
    iCyl(room, 0.22, 0.22, x, y0 + 0.3, z, orange, true);
    iBox(room, 0.16, 0.5, 0.18, x + 0.13, y0 + 0.62, z, orange, 0);
    iBox(room, 0.15, 0.46, 0.16, x - 0.02, y0 + 0.94, z + 0.13, orange);
    iCyl(room, 0.09, 0.18, x + 0.13, y0 + 0.5, z, dark, true, Math.PI / 2, 0);
    iBox(room, 0.12, 0.12, 0.2, x - 0.1, y0 + 1.12, z + 0.28, dark);
  } else if (kind === 'drone') {
    const white = iMat('#ece9e1', 0.5, 0.2, 0.08), dark = iMat('#2e3436', 0.45, 0.4), red = iMat('#b84933', 0.5, 0.2);
    iBox(room, 0.36, 0.14, 0.5, x, y0 + 0.26, z, white);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      iBox(room, 0.5, 0.035, 0.05, x + sx * 0.25, y0 + 0.27, z + sz * 0.24, dark, sx * sz * 0.5);
      iCyl(room, 0.3, 0.025, x + sx * 0.45, y0 + 0.33, z + sz * 0.42, iMat('#7f8b90', 0.35, 0.3));
    }
    iCyl(room, 0.12, 0.12, x, y0 + 0.14, z, red, true);
    iBox(room, 0.16, 0.1, 0.16, x, y0 + 0.4, z - 0.14, dark);
  } else if (kind === 'cnc') {
    const body = iMat('#dfe2e0', 0.5, 0.3, 0.08), dark = iMat('#30383c', 0.45, 0.45), glass = iMat('#4e87a4', 0.2, 0.35, 0.1);
    iBox(room, 1.05, 0.95, 0.78, x, y0 + 0.48, z, body);
    iBox(room, 0.58, 0.52, 0.03, x - 0.15, y0 + 0.56, z + 0.4, glass);
    iBox(room, 0.15, 0.68, 0.05, x + 0.43, y0 + 0.56, z + 0.41, dark);
    iBox(room, 0.22, 0.3, 0.22, x + 0.05, y0 + 0.82, z + 0.1, dark);
    iBox(room, 0.9, 0.08, 0.9, x, y0 + 0.03, z, dark);
  }
}
function decorateCourtyard(room, o, obstacles) {
  const cy = o.courtyard;
  if (!cy) return;
  const cx = cy.x, cz = cy.z;
  const x0 = cx - cy.w / 2 + cy.wt, x1 = cx + cy.w / 2 - cy.wt;
  const zMainFront = cy.mainZ + cy.wt / 2;
  const zSouth = cz + cy.d / 2;
  const cw = x1 - x0, cd = zSouth - zMainFront;
  // 庭院石材铺装与草坪边带
  iBox(room, cw - 0.4, 0.08, cd - 0.3, cx, 0.04, (zMainFront + zSouth) / 2, getInteriorFloorMat('stone', cw, cd));
  iBox(room, cw - 0.4, 0.1, 1.4, cx, 0.05, zMainFront + 1.1, iMat('#7f9c6c', 0.95, 0, 0.06));
  // 两侧花池与绿植
  for (const sx of [-1, 1]) {
    for (const zz of [zMainFront + cd * 0.32, zMainFront + cd * 0.68]) {
      const px = cx + sx * (cw / 2 - 1.7), pz = zz;
      iBox(room, 1.9, 0.5, 1.9, px, 0.25, pz, iMat('#cfc8ba', 0.82));
      iBox(room, 1.7, 0.1, 1.7, px, 0.53, pz, iMat('#4e4334', 0.95));
      iPlant(room, px, 0.5, pz, 1.05);
      obstacles.push({ x0: px - 1.05, x1: px + 1.05, z0: pz - 1.05, z1: pz + 1.05 });
    }
  }
  // 靠墙长椅
  for (const sx of [-1, 1]) {
    const bx = cx + sx * (cw / 2 - 0.75), bz = zMainFront + cd * 0.5;
    iBench(room, bx, 0, bz, 2.4, false, -sx, '#8c623d');
    obstacles.push({ x0: bx - 0.45, x1: bx + 0.45, z0: bz - 1.3, z1: bz + 1.3 });
  }
  // 靠主楼一侧入口标识
  iSign(room, o.title || '', '庭院入口 · 一层大厅', 3.2, 0.52, cx, 3.78, zMainFront + 0.08, 0, { w: 512, h: 96 });
}

/* ------------------------------ 各类建筑内装 ------------------------------ */
function decorateAcademic(room, c, o, obstacles) {
  const { x0, x1, z0, z1, fy, cy, dx, doorSide, accentHex } = c;
  const s = doorSide === 'south' ? 1 : -1;
  const backZ = doorSide === 'south' ? z0 : z1;
  const frontZ = doorSide === 'south' ? z1 : z0;
  const spanX = x1 - x0, spanZ = z1 - z0;
  const title = o.title || '教学楼';
  const sub = o.subtitle || '共享学习空间 · 教学服务大厅';
  const wallFace = -s; // 背面墙朝向室内的符号（南门时背墙朝 +Z）
  const backFace = s > 0 ? 1 : -1;
  // 木格栅主题墙 + 楼名
  iFeatureWall(room, dx, fy + 0.45, backZ + backFace * 0.08, Math.min(6.6, spanX * 0.22), 2.7, 'x', backFace, accentHex);
  iSign(room, title, sub, Math.min(5.6, spanX * 0.19), Math.min(1.55, spanX * 0.052), dx, fy + 2.12, backZ + backFace * 0.22, backFace > 0 ? 0 : Math.PI, { w: 640, h: 180 });
  // 教室门
  if (spanX > 40) {
    const off = Math.min(spanX * 0.32, 18.2);
    iClassroomDoor(room, dx - off, fy, backZ + backFace * 0.02, backFace, `${o.roomBase || 101} 教室`, accentHex);
    iClassroomDoor(room, dx + off, fy, backZ + backFace * 0.02, backFace, `${(o.roomBase || 101) + 1} 教室`, accentHex);
  }
  // 咨询 / 值班台
  const deskX = dx - Math.min(spanX * 0.24, 9.2);
  const deskZ = frontZ - s * 3.7;
  iDesk(room, deskX, fy, deskZ, 3.9, 1.1, accentHex, s);
  obstacles.push({ x0: deskX - 2.05, x1: deskX + 2.05, z0: deskZ - 0.72, z1: deskZ + 0.72 });
  // 共享学习桌（靠主题墙两侧）
  const rowZ = backZ + s * 3.6;
  const offsets = [7.4, 12.9, 18.4, 23.9, 29.4];
  for (const sx of [-1, 1]) {
    for (const off of offsets) {
      const tx = dx + sx * off;
      if (tx < x0 + 2.1 || tx > x1 - 2.1) continue;
      if (Math.abs(tx - dx) < 5.6) continue;
      iTable(room, tx, fy, rowZ, 2.35, 0.92, '#a97846');
      iChair(room, tx - 0.62, fy, rowZ - s * 0.78, 0, -s, '#3f5d55');
      iChair(room, tx + 0.62, fy, rowZ - s * 0.78, 0, -s, '#3f5d55');
      iBox(room, 0.34, 0.03, 0.24, tx - 0.1, fy + 0.815, rowZ, iMat('#e8e2d2', 0.7));
      iBox(room, 0.3, 0.03, 0.22, tx + 0.36, fy + 0.815, rowZ, iMat('#496878', 0.7));
      obstacles.push({ x0: tx - 1.38, x1: tx + 1.38, z0: rowZ - 0.86, z1: rowZ + 0.86 });
    }
  }
  // 靠侧墙沙发 / 长椅
  let benchX = deskX + 17.0;
  if (benchX > x1 - 2.4) benchX = x1 - 2.6;
  if (benchX > x0 + 2.2) {
    iSofa(room, benchX, fy, frontZ - s * 5.4, 2.7, true, '#486776', s);
    obstacles.push({ x0: benchX - 1.5, x1: benchX + 1.5, z0: frontZ - s * 5.4 - 0.55, z1: frontZ - s * 5.4 + 0.55 });
  }
  // 自动售货机
  const vx = x1 - 0.95, vz = frontZ - s * 8.6;
  if (vz > z0 + 2 && vz < z1 - 2) {
    iVending(room, vx, fy, vz, -1, '#b64535');
    obstacles.push({ x0: vx - 0.55, x1: vx + 0.55, z0: vz - 0.5, z1: vz + 0.5 });
  }
  // 电梯与公告栏
  if (spanX > 44) iElevator(room, x0 + 2.4, fy, backZ + backFace * 0.04, backFace, true, '电梯');
  else iElevator(room, x0 + 2.4, fy, backZ + backFace * 0.04, backFace, true, '电梯');
  iBoard(room, x0 + 0.07, fy + 2.15, frontZ - s * 9.4, 2.2, 1.35, 1, 0, 'z');
  iBoard(room, x0 + 0.07, fy + 2.15, frontZ - s * 12.4, 2.2, 1.35, 1, 2, 'z');
  // 绿植
  for (const [px, pz] of [[x0 + 1.15, backZ + s * 1.25], [x1 - 1.15, backZ + s * 1.25], [x0 + 1.15, frontZ - s * 1.2], [x1 - 1.15, frontZ - s * 1.2]]) {
    iPlant(room, px, fy, pz, 1.0);
    obstacles.push({ x0: px - 0.42, x1: px + 0.42, z0: pz - 0.42, z1: pz + 0.42 });
  }
  // 墙面内窗
  const winY = fy + Math.min(2.35, (cy - fy) * 0.55);
  if (spanZ > 10) {
    iWindow(room, x0 + 0.03, winY, z0 + spanZ * 0.3, 2.0, 1.5, 'z', 1);
    iWindow(room, x0 + 0.03, winY, z0 + spanZ * 0.72, 2.0, 1.5, 'z', 1);
    iWindow(room, x1 - 0.03, winY, z0 + spanZ * 0.3, 2.0, 1.5, 'z', -1);
    iWindow(room, x1 - 0.03, winY, z0 + spanZ * 0.72, 2.0, 1.5, 'z', -1);
  }
}

function decorateAdmin(room, c, o, obstacles) {
  const { x0, x1, z0, z1, fy, cy, dx, accentHex } = c;
  const backZ = z0, frontZ = z1, spanX = x1 - x0, spanZ = z1 - z0;
  iFeatureWall(room, dx, fy + 0.5, backZ + 0.08, Math.min(11.5, spanX * 0.42), 2.95, 'x', 1, accentHex);
  iSign(room, o.title || '行政楼', o.subtitle || '行政服务大厅 · ADMINISTRATION HALL', Math.min(8.6, spanX * 0.32), 1.85, dx, fy + 2.22, backZ + 0.22, 0, { w: 768, h: 190 });
  // 长条服务台
  const cw = Math.min(27, spanX * 0.56), cz = backZ + 5.3;
  const wood = iMat('#7d5637', 0.72), stone = iMat('#e2dccd', 0.36), accent = iMat(accentHex, 0.55, 0.06, 0.08);
  iBox(room, cw, 1.02, 1.45, dx, fy + 0.51, cz, wood);
  iBox(room, cw + 0.35, 0.1, 1.72, dx, fy + 1.07, cz, stone);
  iBox(room, cw - 0.5, 0.36, 0.05, dx, fy + 0.56, cz + 0.74, accent);
  iBox(room, cw * 0.4, 0.12, 0.06, dx, fy + 0.56, cz + 0.77, iGlow('#f6e7c1'));
  const stations = Math.max(3, Math.round(cw / 5));
  for (let i = 0; i < stations; i++) {
    const sx = dx - cw / 2 + cw * (i + 0.5) / stations;
    iBox(room, 0.05, 0.6, 1.05, sx - cw / stations * 0.5, fy + 1.42, cz, iMat('#b8d4dd', 0.2, 0.2));
    iBox(room, 0.56, 0.4, 0.06, sx, fy + 1.42, cz - 0.15, iMat('#252c2e', 0.4, 0.35));
    iBox(room, 0.48, 0.31, 0.02, sx, fy + 1.42, cz - 0.11, iGlow('#cbe7f1'));
    iBox(room, 0.08, 0.18, 0.08, sx, fy + 1.2, cz - 0.15, iMat('#252c2e', 0.4, 0.35));
    iBox(room, 0.62, 0.16, 0.04, sx, fy + 0.76, cz + 0.75, iGlow('#f4e5be'));
  }
  obstacles.push({ x0: dx - cw / 2 - 0.3, x1: dx + cw / 2 + 0.3, z0: cz - 0.95, z1: cz + 0.95 });
  // 等候区沙发
  const seatZ = frontZ - 6.2;
  for (const sx of [-1, 1]) {
    const bx = dx + sx * Math.min(spanX * 0.2, 9.0);
    iSofa(room, bx, fy, seatZ, 3.0, true, '#445f6b', 1);
    obstacles.push({ x0: bx - 1.65, x1: bx + 1.65, z0: seatZ - 0.6, z1: seatZ + 0.6 });
  }
  iTable(room, dx, fy, seatZ - 0.1, 1.4, 0.8, '#9c7248', 0.46);
  obstacles.push({ x0: dx - 0.85, x1: dx + 0.85, z0: seatZ - 0.6, z1: seatZ + 0.4 });
  // 导视牌 / 电梯 / 绿植 / 公告栏
  iElevator(room, dx + Math.min(spanX * 0.36, 17), fy, backZ + 0.05, 1, true, '电梯');
  iClassroomDoor(room, dx - Math.min(spanX * 0.36, 17), fy, backZ + 0.03, 1, '值班室', accentHex);
  iVending(room, x1 - 0.95, fy, frontZ - 6.8, -1, '#2f5f7c');
  obstacles.push({ x0: x1 - 1.55, x1: x1 - 0.35, z0: frontZ - 7.35, z1: frontZ - 6.25 });
  for (const [px, pz] of [[x0 + 1.2, backZ + 1.3], [x1 - 1.2, backZ + 1.3], [x0 + 1.2, frontZ - 1.3], [x1 - 1.2, frontZ - 1.3]]) {
    iPlant(room, px, fy, pz, 1.05);
    obstacles.push({ x0: px - 0.42, x1: px + 0.42, z0: pz - 0.42, z1: pz + 0.42 });
  }
  iBoard(room, x0 + 0.07, fy + 2.2, z0 + spanZ * 0.45, 2.4, 1.4, 1, 0, 'z');
  iBoard(room, x0 + 0.07, fy + 2.2, z0 + spanZ * 0.7, 2.4, 1.4, 1, 2, 'z');
  const winY = fy + 2.45;
  iWindow(room, x0 + 0.03, winY, z0 + spanZ * 0.26, 2.0, 1.55, 'z', 1);
  iWindow(room, x1 - 0.03, winY, z0 + spanZ * 0.3, 2.0, 1.55, 'z', -1);
  iWindow(room, x1 - 0.03, winY, z0 + spanZ * 0.62, 2.0, 1.55, 'z', -1);
}

function decorateLab(room, c, o, obstacles) {
  const { x0, x1, z0, z1, fy, cy, dx, accentHex } = c;
  const spanX = x1 - x0, spanZ = z1 - z0;
  iFeatureWall(room, dx, fy + 0.5, z0 + 0.08, Math.min(6.8, spanX * 0.24), 2.75, 'x', 1, accentHex);
  iSign(room, o.title || '实验楼', o.subtitle || '创新实验大厅 · LAB & INNOVATION', Math.min(5.8, spanX * 0.21), 1.45, dx, fy + 2.08, z0 + 0.22, 0, { w: 640, h: 170, bg1: '#1c3947', bg2: '#12262f' });
  if (spanX > 40) {
    iClassroomDoor(room, dx - Math.min(spanX * 0.32, 17.5), fy, z0 + 0.03, 1, '101 实验室', accentHex);
    iClassroomDoor(room, dx + Math.min(spanX * 0.32, 17.5), fy, z0 + 0.03, 1, '102 实验室', accentHex);
  }
  const deskX = dx - Math.min(spanX * 0.22, 7.6), deskZ = z1 - 3.7;
  iDesk(room, deskX, fy, deskZ, 3.6, 1.1, accentHex, 1);
  obstacles.push({ x0: deskX - 1.9, x1: deskX + 1.9, z0: deskZ - 0.72, z1: deskZ + 0.72 });
  // 科技展台
  const kinds = ['rover', 'printer', 'drone', 'arm'];
  const rowZ = z0 + 3.7;
  const offs = [-11.5, -6.0, 6.0, 11.5, 17.0, -17.0];
  let ki = 0;
  for (const off of offs) {
    const px = dx + off;
    if (px < x0 + 2.1 || px > x1 - 2.1) continue;
    if (Math.abs(px - dx) < 4.8) continue;
    iPedestal(room, px, rowZ, fy, kinds[ki++ % kinds.length], accentHex);
    obstacles.push({ x0: px - 0.82, x1: px + 0.82, z0: rowZ - 0.82, z1: rowZ + 0.82 });
    if (ki >= 4) break;
  }
  const bx = dx + Math.min(spanX * 0.25, 9.5), bz = z1 - 5.4;
  if (bx < x1 - 1.8) {
    iSofa(room, bx, fy, bz, 2.6, true, '#3e6470', 1);
    obstacles.push({ x0: bx - 1.45, x1: bx + 1.45, z0: bz - 0.55, z1: bz + 0.55 });
  }
  iVending(room, x1 - 0.95, fy, z1 - 8.4, -1, '#2e6784');
  obstacles.push({ x0: x1 - 1.55, x1: x1 - 0.35, z0: z1 - 8.95, z1: z1 - 7.85 });
  iElevator(room, x0 + 2.4, fy, z0 + 0.05, 1, true, '电梯');
  iBoard(room, x0 + 0.07, fy + 2.15, z0 + spanZ * 0.42, 2.3, 1.4, 1, 2, 'z');
  iBoard(room, x0 + 0.07, fy + 2.15, z0 + spanZ * 0.68, 2.3, 1.4, 1, 0, 'z');
  for (const [px, pz] of [[x0 + 1.15, z0 + 1.3], [x1 - 1.15, z0 + 1.3], [x0 + 1.15, z1 - 1.25], [x1 - 1.15, z1 - 1.25]]) {
    iPlant(room, px, fy, pz, 0.95);
    obstacles.push({ x0: px - 0.4, x1: px + 0.4, z0: pz - 0.4, z1: pz + 0.4 });
  }
  const winY = fy + 2.25;
  iWindow(room, x0 + 0.03, winY, z0 + spanZ * 0.26, 2.0, 1.45, 'z', 1);
  iWindow(room, x0 + 0.03, winY, z0 + spanZ * 0.8, 2.0, 1.45, 'z', 1);
  iWindow(room, x1 - 0.03, winY, z0 + spanZ * 0.26, 2.0, 1.45, 'z', -1);
  iWindow(room, x1 - 0.03, winY, z0 + spanZ * 0.56, 2.0, 1.45, 'z', -1);
}

function decorateEngtrain(room, c, o, obstacles) {
  const { x0, x1, z0, z1, fy, cy, dx, accentHex } = c;
  const spanX = x1 - x0, spanZ = z1 - z0;
  iFeatureWall(room, dx, fy + 0.45, z0 + 0.08, Math.min(8.4, spanX * 0.24), 2.75, 'x', 1, accentHex);
  iSign(room, o.title || '工程训练中心', o.subtitle || '工程实训大厅 · ENGINEERING TRAINING', Math.min(7.0, spanX * 0.2), 1.5, dx, fy + 2.08, z0 + 0.22, 0, { w: 700, h: 170, bg1: '#1d3642', bg2: '#10232b' });
  const deskX = dx - Math.min(spanX * 0.3, 24), deskZ = z1 - 4.0;
  iDesk(room, deskX, fy, deskZ, 3.6, 1.1, accentHex, 1);
  obstacles.push({ x0: deskX - 1.9, x1: deskX + 1.9, z0: deskZ - 0.72, z1: deskZ + 0.72 });
  // 大型实训模型展台
  const items = [['cnc', dx - 15.5, z0 + 6.4], ['arm', dx - 10.6, z0 + 6.4], ['rover', dx + 10.6, z0 + 6.4], ['printer', dx + 15.5, z0 + 6.4]];
  for (const [kind, px, pz] of items) {
    if (px < x0 + 2.2 || px > x1 - 2.2) continue;
    iPedestal(room, px, pz, fy, kind, accentHex);
    obstacles.push({ x0: px - 0.85, x1: px + 0.85, z0: pz - 0.85, z1: pz + 0.85 });
  }
  // 靠北墙工具柜与工作台
  const cabX = dx + 7.4, cabZ = z0 + 1.0;
  for (let i = 0; i < 4; i++) {
    const px = cabX + i * 1.75;
    iBox(room, 1.55, 2.0, 0.72, px, fy + 1.0, cabZ, iMat(i % 2 ? '#b44c34' : '#3c5e71', 0.5, 0.3, 0.08));
    iBox(room, 1.34, 0.05, 0.05, px, fy + 1.45, cabZ + 0.38, iMat('#d8d5ca', 0.4, 0.5));
    for (let d = 0; d < 3; d++) iBox(room, 1.36, 0.5, 0.03, px, fy + 0.35 + d * 0.55, cabZ + 0.37, iMat('#2f373b', 0.5, 0.35));
  }
  obstacles.push({ x0: cabX - 0.95, x1: cabX + 4 * 1.75 - 0.7, z0: cabZ - 0.5, z1: cabZ + 0.5 });
  // 长条实训工作台
  const wtX = dx, wtZ = z1 - 10.5;
  iTable(room, wtX, fy, wtZ, Math.min(18, spanX * 0.4), 1.35, '#8c6c45', 0.88);
  for (const sx of [-1, 1]) {
    iBox(room, 0.8, 0.42, 0.45, wtX + sx * 4.8, fy + 1.06, wtZ, iMat('#58656b', 0.5, 0.4));
    iBox(room, 0.55, 0.3, 0.05, wtX + sx * 4.8, fy + 1.28, wtZ - 0.2, iMat('#273034', 0.4, 0.35));
  }
  obstacles.push({ x0: wtX - Math.min(9.2, spanX * 0.2) - 0.2, x1: wtX + Math.min(9.2, spanX * 0.2) + 0.2, z0: wtZ - 0.88, z1: wtZ + 0.88 });
  // 安全帽架 / 展板 / 绿植
  iBoard(room, x0 + 0.07, fy + 2.2, z0 + spanZ * 0.5, 2.6, 1.45, 1, 1, 'z');
  iBoard(room, x1 - 0.07, fy + 2.2, z0 + spanZ * 0.4, 2.6, 1.45, -1, 0, 'z');
  for (const [px, pz] of [[x0 + 1.2, z0 + 1.3], [x1 - 1.2, z0 + 1.3], [x0 + 1.2, z1 - 1.3], [x1 - 1.2, z1 - 1.3]]) {
    iPlant(room, px, fy, pz, 1.0);
    obstacles.push({ x0: px - 0.42, x1: px + 0.42, z0: pz - 0.42, z1: pz + 0.42 });
  }
  const winY = fy + 2.3;
  iWindow(room, x0 + 0.03, winY, z0 + spanZ * 0.28, 2.2, 1.5, 'z', 1);
  iWindow(room, x0 + 0.03, winY, z0 + spanZ * 0.74, 2.2, 1.5, 'z', 1);
  iWindow(room, x1 - 0.03, winY, z0 + spanZ * 0.72, 2.2, 1.5, 'z', -1);
}

function decorateLogistics(room, c, o, obstacles) {
  const { x0, x1, z0, z1, fy, cy, dx, accentHex } = c;
  const spanX = x1 - x0, spanZ = z1 - z0;
  iFeatureWall(room, dx, fy + 0.5, z0 + 0.08, Math.min(5.8, spanX * 0.25), 2.65, 'x', 1, accentHex);
  iSign(room, o.title || '后勤楼', o.subtitle || '后勤服务大厅 · LOGISTICS SERVICE', Math.min(4.8, spanX * 0.21), 1.35, dx, fy + 2.05, z0 + 0.22, 0, { w: 620, h: 168 });
  const deskX = dx, deskZ = z0 + 4.9;
  iDesk(room, deskX, fy, deskZ, Math.min(8.4, spanX * 0.42), 1.15, accentHex, 1);
  obstacles.push({ x0: deskX - Math.min(4.4, spanX * 0.22), x1: deskX + Math.min(4.4, spanX * 0.22), z0: deskZ - 0.75, z1: deskZ + 0.75 });
  for (const sx of [-1, 1]) {
    const bx = dx + sx * Math.min(spanX * 0.27, 8.0), bz = z1 - 5.0;
    iSofa(room, bx, fy, bz, 2.6, true, '#4d6470', 1);
    obstacles.push({ x0: bx - 1.45, x1: bx + 1.45, z0: bz - 0.55, z1: bz + 0.55 });
  }
  iBoard(room, x0 + 0.07, fy + 2.1, z0 + spanZ * 0.55, 2.3, 1.4, 1, 0, 'z');
  iBoard(room, x1 - 0.07, fy + 2.1, z0 + spanZ * 0.5, 2.3, 1.4, -1, 2, 'z');
  iVending(room, x1 - 0.95, fy, z1 - 8.2, -1, '#3d6b79');
  obstacles.push({ x0: x1 - 1.55, x1: x1 - 0.35, z0: z1 - 8.75, z1: z1 - 7.65 });
  for (const [px, pz] of [[x0 + 1.15, z0 + 1.3], [x1 - 1.15, z0 + 1.3], [x0 + 1.15, z1 - 1.25], [x1 - 1.15, z1 - 1.25]]) {
    iPlant(room, px, fy, pz, 0.95);
    obstacles.push({ x0: px - 0.4, x1: px + 0.4, z0: pz - 0.4, z1: pz + 0.4 });
  }
  iWindow(room, x0 + 0.03, fy + 2.2, z0 + spanZ * 0.45, 2.0, 1.4, 'z', 1);
  iWindow(room, x1 - 0.03, fy + 2.2, z0 + spanZ * 0.42, 2.0, 1.4, 'z', -1);
}

function decorateColonnade(room, c, o, obstacles) {
  const { x0, x1, z0, z1, fy, cy, dx, doorSide, accentHex } = c;
  const s = doorSide === 'south' ? 1 : -1;
  const backZ = doorSide === 'south' ? z0 : z1;
  const frontZ = doorSide === 'south' ? z1 : z0;
  const spanX = x1 - x0, spanZ = z1 - z0;
  // 通透玻璃大厅中的独立主题景墙
  const fw = Math.min(9.2, spanX * 0.16);
  const fwZ = backZ + s * 1.15;
  iFeatureWall(room, dx, fy + 0.35, fwZ, fw, 3.15, 'x', s, accentHex);
  obstacles.push({ x0: dx - fw / 2, x1: dx + fw / 2, z0: fwZ - 0.18, z1: fwZ + 0.18 });
  iSign(room, o.title || '公共教学楼', o.subtitle || '教学服务大厅 · 共享学习空间', fw - 1.2, 1.5, dx, fy + 2.5, backZ + s * 1.36, s > 0 ? 0 : Math.PI, { w: 700, h: 180 });
  // 背靠景墙的接待台
  const deskZ = backZ + s * 3.7;
  iDesk(room, dx, fy, deskZ, 4.2, 1.15, accentHex, s);
  obstacles.push({ x0: dx - 2.25, x1: dx + 2.25, z0: deskZ - 0.78, z1: deskZ + 0.78 });
  // 两侧共享学习区
  const rowZ = frontZ - s * 5.1;
  for (const sx of [-1, 1]) {
    for (const off of [9.5, 15.0, 20.5, 26.0]) {
      const tx = dx + sx * off;
      if (tx < x0 + 2.2 || tx > x1 - 2.2) continue;
      iTable(room, tx, fy, rowZ, 2.3, 0.95, '#a87948');
      iChair(room, tx - 0.6, fy, rowZ - s * 0.8, 0, -s, '#3e5e54');
      iChair(room, tx + 0.6, fy, rowZ - s * 0.8, 0, -s, '#3e5e54');
      iChair(room, tx - 0.6, fy, rowZ + s * 0.8, 0, s, '#3e5e54');
      iChair(room, tx + 0.6, fy, rowZ + s * 0.8, 0, s, '#3e5e54');
      obstacles.push({ x0: tx - 1.35, x1: tx + 1.35, z0: rowZ - 0.92, z1: rowZ + 0.92 });
    }
  }
  // 靠近背墙两侧：沙发与绿植
  for (const sx of [-1, 1]) {
    const bx = dx + sx * Math.min(spanX * 0.36, 34);
    if (bx > x0 + 2 && bx < x1 - 2) {
      iSofa(room, bx, fy, backZ + s * 3.0, 2.6, true, '#476675', s);
      obstacles.push({ x0: bx - 1.45, x1: bx + 1.45, z0: backZ + s * 3.0 - 0.55, z1: backZ + s * 3.0 + 0.55 });
    }
  }
  for (const [px, pz] of [[x0 + 1.5, z0 + 1.5], [x1 - 1.5, z0 + 1.5], [x0 + 1.5, z1 - 1.5], [x1 - 1.5, z1 - 1.5], [dx - 5.8, backZ + s * 1.6], [dx + 5.8, backZ + s * 1.6]]) {
    iPlant(room, px, fy, pz, 1.1);
    obstacles.push({ x0: px - 0.45, x1: px + 0.45, z0: pz - 0.45, z1: pz + 0.45 });
  }
  // 玻璃大厅内侧的展板与导视
  const bzCenter = (z0 + z1) / 2;
  for (const sx of [-1, 1]) {
    for (const oz of [-6.5, -2.0, 3.5]) {
      const px = sx < 0 ? x0 + 0.35 : x1 - 0.35;
      iBoard(room, px, fy + 2.35, bzCenter + oz * 2.0, 2.2, 1.35, -sx, (oz > 0 ? 0 : 2), 'z');
    }
  }
}

function decorateCanteen(room, c, o, obstacles) {
  const { x0, x1, z0, z1, fy, cy, dx, dz, doorSide, baseY } = c;
  const menus = getMenuMats();
  const wood = iMat('#865d39', 0.72), topM = iMat('#e0d9ca', 0.4), accent = iMat('#b55b39', 0.58, 0.05, 0.1);
  const steel = iMat('#c5ccd0', 0.32, 0.65), dark = iMat('#33393b', 0.45, 0.4);
  const trayCols = ['#bf5f2f', '#d49a3d', '#5f8d4a', '#a6402e', '#e6d6ae', '#8a4d7a'];
  const addFoodTray = (px, pz, alongX, idx, y) => {
    const w = alongX ? 1.15 : 0.62, d = alongX ? 0.62 : 1.15;
    iBox(room, w, 0.12, d, px, y, pz, steel);
    iBox(room, w - 0.14, 0.09, d - 0.14, px, y + 0.05, pz, iMat(trayCols[idx % trayCols.length], 0.7, 0.02, 0.16));
  };
  const addMenu = (px, py, pz, w, h, ry, idx) => {
    iBox(room, w, h, 0.12, px, py, pz, iMat('#262523', 0.5, 0.2), ry);
    const off = 0.075;
    iPlane(room, w - 0.12, h - 0.12, px + Math.sin(ry) * off, py, pz + Math.cos(ry) * off, menus[idx % menus.length], ry);
  };
  const addPendant = (px, pz, yTop, yBottom) => {
    iCyl(room, 0.035, yTop - yBottom, px, (yTop + yBottom) / 2, pz, dark);
    iCyl(room, 0.62, 0.28, px, yBottom, pz, iMat('#caa15e', 0.55, 0.2, 0.2), true);
    iCyl(room, 0.46, 0.06, px, yBottom - 0.16, pz, iGlow('#fff0c8'), true);
  };
  const addTableSet = (tx, tz) => {
    iTable(room, tx, fy, tz, 1.78, 0.78, '#b37e48');
    for (const sx of [-0.46, 0.46]) for (const sz of [-0.73, 0.73]) iStool(room, tx + sx, fy, tz + sz, sz > 0 ? '#cf9b58' : '#c4a26b');
    iBox(room, 0.5, 0.035, 0.34, tx - 0.3, fy + 0.81, tz, iMat('#dfd9cb', 0.6));
    iCyl(room, 0.22, 0.1, tx + 0.34, fy + 0.84, tz, iMat('#ede8dc', 0.5), true);
    obstacles.push({ x0: tx - 1.0, x1: tx + 1.0, z0: tz - 1.0, z1: tz + 1.0 });
  };
  const addDrinkBar = (px, pz, alongX) => {
    const w = alongX ? 3.2 : 1.1, d = alongX ? 1.1 : 3.2;
    iBox(room, w, 0.98, d, px, fy + 0.49, pz, wood);
    iBox(room, w + 0.16, 0.08, d + 0.16, px, fy + 1.02, pz, topM);
    iBox(room, alongX ? 0.9 : 0.62, 0.5, alongX ? 0.62 : 0.9, px, fy + 1.34, pz, steel);
    for (let i = 0; i < 4; i++) iCyl(room, 0.09, 0.26, px + (alongX ? -0.8 + i * 0.22 : 0.3), fy + 1.2, pz + (alongX ? 0.3 : -0.8 + i * 0.22), iMat('#e8e3d8', 0.4), false);
    obstacles.push({ x0: px - (alongX ? w / 2 + 0.15 : 0.68), x1: px + (alongX ? w / 2 + 0.15 : 0.68), z0: pz - (alongX ? 0.68 : w / 2 + 0.15), z1: pz + (alongX ? 0.68 : w / 2 + 0.15) });
  };

  if (doorSide === 'east') {
    // 禾香苑：东侧入口，餐台沿西侧内墙展开
    const counterX = x0 + 2.35, cLen = (z1 - z0) - 5.4, cZ = (z0 + z1) / 2;
    iBox(room, 2.1, 1.05, cLen, counterX, fy + 0.525, cZ, wood);
    iBox(room, 2.35, 0.1, cLen + 0.3, counterX, fy + 1.1, cZ, topM);
    iBox(room, 0.06, 0.55, cLen - 1.2, counterX + 1.08, fy + 0.62, cZ, accent);
    iBox(room, 0.07, 0.18, cLen * 0.45, counterX + 1.11, fy + 0.62, cZ, iGlow('#f7e7c2'));
    // 菜品托盘与防溅玻璃
    const nTray = Math.floor((cLen - 2.4) / 2.3);
    for (let i = 0; i < nTray; i++) {
      const tz = cZ - (cLen - 3.0) / 2 + i * 2.3;
      addFoodTray(counterX + 0.28, tz, false, i, fy + 1.18);
      addFoodTray(counterX - 0.48, tz, false, i + 2, fy + 1.18);
    }
    for (let i = 0; i <= nTray; i++) {
      const tz = cZ - cLen / 2 + 1.0 + i * ((cLen - 2.0) / Math.max(1, nTray));
      iBox(room, 0.05, 1.25, 0.05, counterX + 1.02, fy + 1.82, tz, dark);
    }
    iBox(room, 0.06, 0.04, cLen - 2.0, counterX + 1.02, fy + 2.44, cZ, iMat('#b8d5dc', 0.2, 0.2));
    iBox(room, 0.06, 0.5, cLen - 2.0, counterX + 1.02, fy + 1.78, cZ, iMat('#a9cbd4', 0.15, 0.25, 0.1));
    obstacles.push({ x0: counterX - 1.15, x1: counterX + 1.15, z0: z0 + 2.4, z1: z1 - 2.4 });
    // 西墙菜单与招牌
    addMenu(x0 + 0.08, fy + 2.72, cZ, 4.2, 1.25, Math.PI / 2, 0);
    addMenu(x0 + 0.08, fy + 2.72, cZ - 6.0, 4.2, 1.25, Math.PI / 2, 1);
    addMenu(x0 + 0.08, fy + 2.72, cZ + 6.0, 4.2, 1.25, Math.PI / 2, 2);
    iSign(room, o.title || '禾香苑', o.subtitle || '第一餐厅 · 就餐大厅', 4.4, 0.62, x0 + 0.1, cy - 0.42, cZ, Math.PI / 2, { w: 560, h: 96 });
    for (let i = 0; i < 4; i++) addPendant(counterX + 0.75, cZ - (cLen / 2 - 3.5) + i * ((cLen - 7) / 3), cy - 0.1, fy + 3.25);
    // 餐桌阵列：留出中部入口通道，避开弧形玻璃厅的圆形轮廓
    const rowOffs = [4.9, 9.5];
    const colStart = x0 + 7.3, colStep = 5.6;
    for (let cxi = 0; cxi < 10; cxi++) {
      const tx = colStart + cxi * colStep;
      if (tx > x1 - 4.0) break;
      for (const sz of [-1, 1]) for (const off of rowOffs) {
        const tz = dz + sz * off;
        if (tz < z0 + 2.3 || tz > z1 - 2.3) continue;
        if (Math.hypot(tx + 149, tz + 145.4) < 15.2) continue;
        addTableSet(tx, tz);
      }
    }
    addDrinkBar(x1 - 3.2, z1 - 5.2, false);
    // 东侧入口雨棚与标识
    const ex = x1 + 0.65, ey = c.fy + c.doorH;
    const white = iMat('#eceae3', 0.55, 0.04, 0.15);
    iBox(room, 3.3, 0.16, 6.0, ex + 1.35, ey + 0.55, dz, white);
    iBox(room, 3.45, 0.12, 6.15, ex + 1.35, ey + 0.45, dz, iMat('#b55b39', 0.55, 0.1, 0.1));
    for (const sz of [-1, 1]) iBox(room, 0.26, ey + 0.45, 0.26, ex + 2.8, (ey + 0.45) / 2, dz + sz * 2.7, white);
    iBox(room, 5.6, 0.14, 6.0, ex + 2.8, 0.07, dz, iMat('#cfc8b8', 0.66, 0.04, 0.1));
    iBox(room, 5.2, 0.30, 6.0, ex +2.6, 0.15, dz, iMat('#d9d2c3', 0.64, 0.04, 0.1));
    iSign(room, '禾香苑 · 东入口', '第一餐厅 EAST ENTRANCE', 3.6, 0.66, ex + 3.05, ey + 1.25, dz, Math.PI / 2, { w: 600, h: 110 });
  } else {
    // 丰味园：南向正门，餐台沿北侧内墙展开
    const counterZ = z0 + 2.35, cLen = Math.min((x1 - x0) - 9, 34), cX = dx;
    iBox(room, cLen, 1.05, 2.1, cX, fy + 0.525, counterZ, wood);
    iBox(room, cLen + 0.3, 0.1, 2.35, cX, fy + 1.1, counterZ, topM);
    iBox(room, cLen - 1.2, 0.55, 0.06, cX, fy + 0.62, counterZ + 1.08, accent);
    iBox(room, cLen * 0.45, 0.18, 0.07, cX, fy + 0.62, counterZ + 1.11, iGlow('#f7e7c2'));
    const nTray = Math.floor((cLen - 2.4) / 2.3);
    for (let i = 0; i < nTray; i++) {
      const tx = cX - (cLen - 3.0) / 2 + i * 2.3;
      addFoodTray(tx, counterZ + 0.28, true, i, fy + 1.18);
      addFoodTray(tx, counterZ - 0.48, true, i + 2, fy + 1.18);
    }
    for (let i = 0; i <= nTray; i++) {
      const tx = cX - cLen / 2 + 1.0 + i * ((cLen - 2.0) / Math.max(1, nTray));
      iBox(room, 0.05, 1.25, 0.05, tx, fy + 1.82, counterZ + 1.02, dark);
    }
    iBox(room, cLen - 2.0, 0.04, 0.06, cX, fy + 2.44, counterZ + 1.02, iMat('#b8d5dc', 0.2, 0.2));
    iBox(room, cLen - 2.0, 0.5, 0.06, cX, fy + 1.78, counterZ + 1.02, iMat('#a9cbd4', 0.15, 0.25, 0.1));
    obstacles.push({ x0: cX - cLen / 2 - 1.15, x1: cX + cLen / 2 + 1.15, z0: z0 + 2.4, z1: z0 + 3.5 });
    addMenu(cX, fy + 2.72, z0 + 0.08, 4.2, 1.25, 0, 0);
    addMenu(cX - 6.0, fy + 2.72, z0 + 0.08, 4.2, 1.25, 0, 1);
    addMenu(cX + 6.0, fy + 2.72, z0 + 0.08, 4.2, 1.25, 0, 2);
    iSign(room, o.title || '丰味园', o.subtitle || '学生餐厅 · 风味美食', 4.4, 0.62, cX, cy - 0.42, z0 + 0.1, 0, { w: 560, h: 96 });
    for (let i = 0; i < 4; i++) addPendant(cX - cLen / 2 + 3.5 + i * ((cLen - 7) / 3), counterZ + 0.75, cy - 0.1, fy + 3.25);
    const rowOffs = [1.2, 5.6, 10.0, 14.4, 18.8];
    const colOffs = [6.2, 11.2, 16.2, 21.2, 26.2];
    for (const sz of [-1, 1]) for (const ro of rowOffs) {
      const tz = z0 + 7.2 + ro;
      if (tz > z1 - 3.4) continue;
      for (const sx of [-1, 1]) for (const co of colOffs) {
        const tx = dx + sx * co;
        if (tx < x0 + 2.3 || tx > x1 - 2.3) continue;
        addTableSet(tx, tz);
      }
    }
    addDrinkBar(x0 + 2.2, z1 - 5.0, false);
  }
}

function decorateGym(room, c, o, obstacles) {
  const { x0, x1, z0, z1, fy, cy, dx, accentHex } = c;
  const spanX = x1 - x0, spanZ = z1 - z0;
  const courtW = Math.min(44, spanX - 14), courtL = Math.min(58, spanZ - 17);
  const cX = (x0 + x1) / 2, cZ = z0 + 5.2 + courtL / 2;
  // 球场木地板与缓冲区
  iBox(room, courtW + 0.7, 0.03, courtL + 0.7, cX, fy + 0.015, cZ, iMat('#d8cfbc', 0.6, 0.05, 0.1));
  iBox(room, courtW, 0.06, courtL, cX, fy + 0.045, cZ, getBasketballCourtMat());
  // 东西看台
  const bleacherCol = ['#38596b', '#426779', '#4c7284', '#577d8e'];
  const bleacherZ0 = cZ - Math.min(24, courtL / 2 + 1), bleacherZ1 = cZ + Math.min(24, courtL / 2 + 1);
  const bleacherLen = bleacherZ1 - bleacherZ0;
  for (const side of [-1, 1]) {
    for (let r = 0; r < 4; r++) {
      const depth = 1.65;
      const bx = side < 0 ? x0 + 0.9 + r * 1.55 : x1 - 0.9 - r * 1.55;
      const h = (r + 1) * 0.46;
      iBox(room, depth, h, bleacherLen, bx, fy + h / 2, cZ, iMat('#cfd3d2', 0.7, 0.05, 0.1));
      iBox(room, 0.46, 0.08, bleacherLen - 0.3, bx + (side < 0 ? -0.45 : 0.45), fy + h + 0.05, cZ, iMat(bleacherCol[r], 0.66, 0.05, 0.1));
    }
    obstacles.push({ x0: side < 0 ? x0 : x1 - 6.4, x1: side < 0 ? x0 + 6.4 : x1, z0: bleacherZ0, z1: bleacherZ1 });
  }
  // 两端篮球架
  for (const end of [-1, 1]) {
    const hz = cZ + end * (courtL / 2 - 1.3);
    const hx = cX;
    iBox(room, 0.42, 3.6, 0.42, hx, fy + 1.8, hz + end * 1.2, iMat('#d9dcd9', 0.55, 0.1, 0.14));
    iBox(room, 0.3, 0.3, 1.3, hx, fy + 3.48, hz + end * 0.65, iMat('#d9dcd9', 0.55, 0.1, 0.14));
    iBox(room, 1.82, 1.08, 0.07, hx, fy + 3.25, hz, iMat('#f2f3f0', 0.4, 0.1, 0.2));
    iBox(room, 0.6, 0.44, 0.04, hx, fy + 3.04, hz - end * 0.045, iMat('#c14d2c', 0.5, 0.15));
    iPart(room, I_GEO.torus, iMat('#d1552d', 0.42, 0.4), hx, fy + 3.05, hz - end * 0.34, 0.56, 0.56, 0.56, 0, Math.PI / 2, 0);
    iCyl(room, 0.42, 0.42, hx, fy + 2.83, hz - end * 0.34, iMat('#f2f1ea', 0.8, 0, 0.22), true);
    obstacles.push({ x0: hx - 0.5, x1: hx + 0.5, z0: hz + end * 1.2 - 0.5, z1: hz + end * 1.2 + 0.5 });
  }
  // 南北端墙软包与横幅
  const pad = iMat('#3e6a74', 0.8, 0.02, 0.1);
  iBox(room, courtW, 1.35, 0.12, cX, fy + 0.75, z0 + 0.1, pad);
  iBox(room, courtW, 1.35, 0.12, cX, fy + 0.75, z1 - 0.1, pad);
  iSign(room, o.title || '体育馆', o.subtitle || '篮球主馆 · 赛事与训练', Math.min(11, courtW * 0.34), 2.35, cX, fy + 7.6, z0 + 0.12, 0, { w: 800, h: 180, bg1: '#1d3e49', bg2: '#122830' });
  iSign(room, '体育馆', '室内篮球主馆', Math.min(7.4, spanX * 0.2), 1.9, dx, fy + 4.8, z1 - 0.16, Math.PI, { w: 640, h: 170 });
  // 高侧内窗
  const winY = fy + 7.4;
  for (const off of [-16, 0, 16]) {
    iWindow(room, x1 - 0.03, winY, cZ + off, 5.2, 2.6, 'z', -1);
    iWindow(room, x0 + 0.03, winY, cZ + off, 5.2, 2.6, 'z', 1);
  }
  // 入场大厅：接待台、长椅、绿植
  const deskX = dx + 10.5, deskZ = z1 - 3.9;
  iDesk(room, deskX, fy, deskZ, 3.8, 1.15, accentHex, 1);
  obstacles.push({ x0: deskX - 2.0, x1: deskX + 2.0, z0: deskZ - 0.75, z1: deskZ + 0.75 });
  for (const bx of [dx - 12, dx + 20]) {
    if (bx < x0 + 2.5 || bx > x1 - 2.5) continue;
    iBench(room, bx, fy, z1 - 2.2, 2.8, true, -1, '#8b623e');
    obstacles.push({ x0: bx - 1.5, x1: bx + 1.5, z0: z1 - 2.65, z1: z1 - 1.85 });
  }
  for (const [px, pz] of [[x0 + 1.3, z1 - 1.3], [x1 - 1.3, z1 - 1.3], [x0 + 1.3, z0 + 1.6], [x1 - 1.3, z0 + 1.6]]) {
    iPlant(room, px, fy, pz, 1.15);
    obstacles.push({ x0: px - 0.46, x1: px + 0.46, z0: pz - 0.46, z1: pz + 0.46 });
  }
  // 屋架与灯光
  const truss = iMat('#8b9497', 0.45, 0.45, 0.06);
  const nTruss = 7;
  for (let i = 0; i < nTruss; i++) {
    const tz = z0 + spanZ * (i + 0.5) / nTruss;
    iBox(room, spanX - 0.4, 0.3, 0.26, (x0 + x1) / 2, cy - 0.9, tz, truss);
    iBox(room, spanX - 1.6, 0.18, 0.18, (x0 + x1) / 2, cy - 0.35, tz, truss);
  }
  // 顶部天窗与灯阵
  iBox(room, 7.4, 0.06, courtL - 4, cX, cy - 0.08, cZ, iGlow('#dcf3ff'));
  for (const sx of [-1, 1]) {
    iBox(room, 0.26, 0.24, courtL - 3.6, cX + sx * 3.85, cy - 0.14, cZ, iMat('#c9cdcc', 0.5, 0.2, 0.1));
  }
  const lamp = iGlow('#fff4d8');
  for (const sz of [-1, 0, 1]) for (let i = 0; i < 7; i++) {
    const px = x0 + 8 + (spanX - 16) * i / 6;
    const pz = cZ + sz * (courtL * 0.3);
    iBox(room, 2.1, 0.08, 0.52, px, cy - 1.35, pz, iMat('#c9cdcc', 0.5, 0.2, 0.12));
    iBox(room, 1.9, 0.04, 0.36, px, cy - 1.41, pz, lamp);
  }
}

function decorateTraining(room, c, o, obstacles) {
  const { x0, x1, z0, z1, fy, cy, dx, accentHex } = c;
  const spanX = x1 - x0, spanZ = z1 - z0;
  const cX = (x0 + x1) / 2, cZ = (z0 + z1) / 2 - 1.2;
  const cw = Math.min(25, spanX - 10), cl = Math.min(30, spanZ - 14);
  iBox(room, cw, 0.05, cl, cX, fy + 0.028, cZ, getTrainingCourtMat());
  iBox(room, cw + 0.4, 0.025, cl + 0.4, cX, fy + 0.014, cZ, iMat('#d5cdbc', 0.6, 0.04, 0.08));
  // 球网与网柱
  const netZ = cZ;
  const netW = cw * 0.7;
  for (const sx of [-1, 1]) {
    iCyl(room, 0.1, 1.56, cX + sx * netW / 2, fy + 0.78, netZ, iMat('#42494b', 0.4, 0.45));
    iBox(room, 0.45, 0.05, 0.45, cX + sx * netW / 2, fy + 0.03, netZ, iMat('#42494b', 0.4, 0.45));
    obstacles.push({ x0: cX + sx * netW / 2 - 0.2, x1: cX + sx * netW / 2 + 0.2, z0: netZ - 0.2, z1: netZ + 0.2 });
  }
  iBox(room, netW, 0.04, 0.05, cX, fy + 1.5, netZ, iMat('#eeeae0', 0.8, 0, 0.15));
  iBox(room, netW, 0.76, 0.03, cX, fy + 1.08, netZ, iMat('#e4e8e6', 0.8, 0, 0.16));
  for (let i = 0; i < 13; i++) iBox(room, 0.025, 0.76, 0.045, cX - netW / 2 + i * netW / 12, fy + 1.08, netZ, iMat('#b6bfc1', 0.7));
  // 北侧储物柜
  const lz = z0 + 0.62;
  for (let i = 0; i < 7; i++) {
    const px = dx - 7.2 + i * 1.75;
    iBox(room, 1.6, 2.1, 0.72, px, fy + 1.05, lz, iMat('#586469', 0.5, 0.3, 0.08));
    iBox(room, 0.66, 1.94, 0.04, px - 0.4, fy + 1.05, lz + 0.37, iMat(i % 2 ? '#3f6070' : '#6d7e83', 0.45, 0.25, 0.08));
    iBox(room, 0.66, 1.94, 0.04, px + 0.4, fy + 1.05, lz + 0.37, iMat(i % 2 ? '#3f6070' : '#6d7e83', 0.45, 0.25, 0.08));
    iBox(room, 0.34, 0.14, 0.03, px - 0.4, fy + 1.85, lz + 0.4, iMat('#e5dfd0', 0.6));
    iBox(room, 0.34, 0.14, 0.03, px + 0.4, fy + 1.85, lz + 0.4, iMat('#e5dfd0', 0.6));
  }
  obstacles.push({ x0: dx - 8.15, x1: dx + 4.05, z0: lz - 0.5, z1: lz + 0.55 });
  // 场边长椅与器材架
  for (const sx of [-1, 1]) {
    const bx = sx < 0 ? x0 + 2.0 : x1 - 2.0, bz = cZ;
    iBench(room, bx, fy, bz, 3.4, false, -sx, '#8f6640');
    obstacles.push({ x0: bx - 0.5, x1: bx + 0.5, z0: bz - 1.8, z1: bz + 1.8 });
  }
  const rackX = x1 - 1.15, rackZ = z0 + 7.5;
  iBox(room, 1.15, 1.85, 4.2, rackX, fy + 0.925, rackZ, iMat('#4d5b60', 0.5, 0.35, 0.08));
  for (let r = 0; r < 3; r++) {
    iBox(room, 1.2, 0.07, 3.95, rackX, fy + 0.45 + r * 0.52, rackZ, iMat('#2b3336', 0.5, 0.3));
    for (let k = 0; k < 4; k++) iSph(room, 0.36, 0.36, 0.36, rackX, fy + 0.68 + r * 0.52, rackZ - 1.4 + k * 0.92, iMat(k % 2 ? '#d68b3c' : '#d7d4c8', 0.7, 0.03, 0.14));
  }
  obstacles.push({ x0: rackX - 0.68, x1: rackX + 0.68, z0: rackZ - 2.25, z1: rackZ + 2.25 });
  // 入口接待台与标牌
  const deskX = dx - 11.5, deskZ = z1 - 3.6;
  iDesk(room, deskX, fy, deskZ, 3.6, 1.1, accentHex, 1);
  obstacles.push({ x0: deskX - 1.92, x1: deskX + 1.92, z0: deskZ - 0.74, z1: deskZ + 0.74 });
  iSign(room, o.title || '训练馆', o.subtitle || '综合训练厅 · TRAINING HALL', 6.2, 1.65, dx, fy + 4.7, z1 - 0.16, Math.PI, { w: 680, h: 170 });
  // 西墙镜面与拉伸区
  const mirror = iMat('#bfd8e2', 0.12, 0.82, 0.14);
  for (const oz of [-7, 0, 7]) {
    iBox(room, 0.05, 2.5, 4.6, x0 + 0.06, fy + 2.0, cZ + oz, mirror);
    iBox(room, 0.08, 0.12, 4.8, x0 + 0.08, fy + 3.3, cZ + oz, iMat('#3a4143', 0.5, 0.4));
  }
  // 顶部灯带
  const lamp = iGlow('#fff3d6');
  for (const sz of [-1, 0, 1]) for (let i = 0; i < 4; i++) {
    const px = x0 + 7 + (spanX - 14) * i / 3;
    iBox(room, 3.0, 0.09, 0.42, px, cy - 0.08, cZ + sz * (cl * 0.27), iMat('#d0d1c9', 0.5, 0.2, 0.12));
    iBox(room, 2.7, 0.045, 0.28, px, cy - 0.135, cZ + sz * (cl * 0.27), lamp);
  }
  for (const [px, pz] of [[x0 + 1.3, z1 - 1.3], [x1 - 1.3, z1 - 1.3], [x0 + 1.3, z0 + 1.3]]) {
    iPlant(room, px, fy, pz, 1.0);
    obstacles.push({ x0: px - 0.42, x1: px + 0.42, z0: pz - 0.42, z1: pz + 0.42 });
  }
}

/* 生成室内、合并网格并登记碰撞 */
function buildEnterableInterior(opt) {
  const room = new THREE.Group();
  room.name = `${opt.title || '建筑'} · 室内`;
  const theme = opt.theme || 'academic';
  const baseY0 = opt.baseY || 0;
  // 普通楼栋外立面自带 0.42 m 石材勒脚（整块基座），室内地面需抬到勒脚顶面之上
  const plinth = theme === 'colonnade' ? 0 : 0.42;
  const o = { ...opt, baseY: baseY0 + plinth };
  if (o.doorH) o.doorH = Math.max(2.7, o.doorH - plinth);
  if (theme === 'gym') o.ceilH = opt.ceilH || 12.4;
  if (theme === 'training') o.ceilH = opt.ceilH || 9.0;
  if (theme === 'colonnade') { o.ceilH = opt.ceilH || 4.3; o.glassWalls = true; o.floorKind = 'terrazzo'; }
  if (!o.floorKind) o.floorKind = theme === 'canteen' ? 'tile' : theme === 'admin' ? 'stone' : theme === 'engtrain' ? 'epoxy' : theme === 'gym' ? 'epoxy' : 'terrazzo';
  const c = buildRoomShell(room, o);
  const obstacles = [];
  if (theme === 'gym') decorateGym(room, c, o, obstacles);
  else if (theme === 'training') decorateTraining(room, c, o, obstacles);
  else if (theme === 'canteen') decorateCanteen(room, c, o, obstacles);
  else if (theme === 'admin') decorateAdmin(room, c, o, obstacles);
  else if (theme === 'lab') decorateLab(room, c, o, obstacles);
  else if (theme === 'engtrain') decorateEngtrain(room, c, o, obstacles);
  else if (theme === 'logistics') decorateLogistics(room, c, o, obstacles);
  else if (theme === 'colonnade') decorateColonnade(room, c, o, obstacles);
  else decorateAcademic(room, c, o, obstacles);
  if (opt.courtyard) decorateCourtyard(room, o, obstacles);
  if (theme !== 'gym' && theme !== 'training') addCeilingLights(room, c);
  mergeStaticMeshes(room, opt.id);
  const parent = opt.parent || buildTarget.group;
  parent.add(room);

  // 碰撞区域
  const allowed = [{ x0: c.x0, x1: c.x1, z0: c.z0, z1: c.z1 }];
  if (c.doorSide === 'south') allowed.push({ x0: c.dx - c.doorW / 2, x1: c.dx + c.doorW / 2, z0: c.z1 - 2.3, z1: Infinity });
  else if (c.doorSide === 'north') allowed.push({ x0: c.dx - c.doorW / 2, x1: c.dx + c.doorW / 2, z0: -Infinity, z1: c.z0 + 2.3 });
  else if (c.doorSide === 'east') allowed.push({ x0: c.x1 - 2.3, x1: Infinity, z0: c.dz - c.doorW / 2, z1: c.dz + c.doorW / 2 });
  else allowed.push({ x0: -Infinity, x1: c.x0 + 2.3, z0: c.dz - c.doorW / 2, z1: c.dz + c.doorW / 2 });
  if (opt.courtyard) {
    const cy = opt.courtyard;
    allowed.push({ x0: cy.x - cy.w / 2 + cy.wt, x1: cy.x + cy.w / 2 - cy.wt, z0: cy.mainZ + cy.wt / 2, z1: Infinity });
  }
  if (Array.isArray(opt.extraAllowed)) for (const r of opt.extraAllowed) allowed.push(r);
  const plinthTop = baseY0 + plinth;
  const fyTop = plinthTop + 0.12;
  const slabX0 = opt.x - opt.w / 2, slabX1 = opt.x + opt.w / 2;
  const slabZ0 = opt.z - opt.d / 2, slabZ1 = opt.z + opt.d / 2;
  const innerFloor = opt.floorAt || ((x, z) => {
    if (x >= c.x0 && x <= c.x1 && z >= c.z0 && z <= c.z1) return fyTop;
    if (plinth > 0 && x >= slabX0 - 0.27 && x <= slabX1 + 0.27 && z >= slabZ0 - 0.27 && z <= slabZ1 + 0.27) return plinthTop;
    if (opt.extraFloor) {
      const eh = opt.extraFloor(x, z, { fyTop, plinthTop, c, o });
      if (eh != null) return eh;
    }
    return null;
  });
  ENTERABLE_BUILDINGS.push({
    title: opt.title || '',
    anchor: opt.solidAnchor || { x: opt.x, z: opt.z },
    allowed, hard: obstacles,
    floorAt: innerFloor,
    footOverride: opt.footOverride || null,
    ex: null, foot: null, solidRef: null
  });
}

function addSlab(o) {
  const {
    x, z, w, d, h, floors, name = '', style = 'teach', accent = '#3d6c50', roof = '#b8bcb8',
    baseY = 0, rot = 0, lit = 0.36, stripe = false, units = true, simple = false,
    id = null, seed = 1, textColor = null, em = null, parent = null, entrance = null,
    enterable = null, enterTheme = null
  } = o;
  const g = parent || buildTarget.group;
  let enter = enterable ? { ...enterable } : null;
  if (enter) {
    if (enter.theme == null) enter.theme = enterTheme || 'academic';
    enter.x = enter.x != null ? enter.x : x;
    enter.z = enter.z != null ? enter.z : z;
    enter.w = enter.w != null ? enter.w : w;
    enter.d = enter.d != null ? enter.d : d;
    enter.h = h; enter.floors = floors; enter.baseY = baseY; enter.style = style;
    enter.accent = enter.accent || accent; enter.seed = seed; enter.name = name;
    enter.doorSide = enter.doorSide || 'south';
    enter.doorW = enter.doorW || clamp(w * 0.086, 4.2, 5.0);
    enter.doorH = enter.doorH || clamp((h / floors) * 0.8, 3.2, 3.85);
    enter.doorX = enter.doorX != null ? enter.doorX : enter.x;
    enter.doorZ = enter.doorZ != null ? enter.doorZ : enter.z;
    enter.parent = g;
    enter.solidAnchor = enter.solidAnchor || { x, z };
  }
  const front = makeFacadeMaps(w, h, floors, { name, style, accent, lit, stripe, seed, textColor, em });
  const side = makeFacadeMaps(d, h, floors, { style, accent, lit, seed: seed + 13, em, noName: true });
  const rmat = roofMat(roof);
  const geo = new THREE.BoxGeometry(w, h, d);
  let mats = [side.mat, side.mat, rmat, rmat, front.mat, front.mat];
  if (enter) {
    const holeH = Math.min(h * 0.85, enter.doorH + 0.12);
    if (enter.doorSide === 'east' || enter.doorSide === 'west') {
      const cutSide = cutFacadeMaterial(side.mat, d, h, enter.doorW, holeH, em);
      mats = enter.doorSide === 'east'
        ? [cutSide, side.mat, rmat, rmat, front.mat, front.mat]
        : [side.mat, cutSide, rmat, rmat, front.mat, front.mat];
    } else {
      const cutFront = cutFacadeMaterial(front.mat, w, h, enter.doorW, holeH, em);
      mats = enter.doorSide === 'south'
        ? [side.mat, side.mat, rmat, rmat, cutFront, front.mat]
        : [side.mat, side.mat, rmat, rmat, front.mat, cutFront];
    }
  }
  const mesh = new THREE.Mesh(geo, mats);
  mesh.position.set(x, baseY + h / 2, z);
  mesh.rotation.y = rot;
  mesh.castShadow = true; mesh.receiveShadow = true;
  g.add(mesh);
  if (id) tagPick(mesh, id);

  const rg = new THREE.Group();
  rg.position.set(x, baseY + h, z);
  rg.rotation.y = rot;
  g.add(rg);
  const slab = new THREE.Mesh(new THREE.BoxGeometry(w + 1.0, 0.55, d + 1.0), rmat);
  slab.position.y = 0.28; slab.castShadow = true; slab.receiveShadow = true; rg.add(slab);
  if (id) tagPick(slab, id);

  const ph = 0.72, pt = 0.46;
  const parapets = [
    [w + 1.0, pt, 0, d / 2 + 0.27], [w + 1.0, pt, 0, -d / 2 - 0.27],
    [pt, d + 1.0, -w / 2 - 0.27, 0], [pt, d + 1.0, w / 2 + 0.27, 0]
  ];
  for (const [pw, pd, px, pz] of parapets) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(pw, ph, pd), rmat);
    m.position.set(px, 0.55 + ph / 2, pz);
    rg.add(m); if (id) tagPick(m, id);
  }
  /* 女儿墙压顶石：给屋顶轮廓加一圈亮线 */
  const copingY = 0.55 + ph + 0.05;
  const copings = [
    [w + 1.18, pt + 0.12, 0, d / 2 + 0.27], [w + 1.18, pt + 0.12, 0, -d / 2 - 0.27],
    [pt + 0.12, d + 1.18, -w / 2 - 0.27, 0], [pt + 0.12, d + 1.18, w / 2 + 0.27, 0]
  ];
  for (const [cw2, cd2, cx2, cz2] of copings) detBox(rg, cw2, 0.1, cd2, cx2, copingY, cz2, slabDetailMats.trim, id, false);

  /* ---------- 立面 3D 细节：石材勒脚、挑檐线脚、壁柱、落水管、入口雨棚 ---------- */
  const dg = new THREE.Group();
  dg.position.y = -h;
  rg.add(dg);
  const rndD = seeded((seed + 911) * 31 + Math.round(w * 7 + d * 11 + h * 3));
  const trim = slabDetailMats.trim, trimWarm = slabDetailMats.trimWarm;
  const doorH = Math.min(3.5, (h / floors) * 0.82);
  if (!simple) {
    // 石材勒脚
    detBox(dg, w + 0.5, 0.42, d + 0.5, 0, 0.21, 0, slabDetailMats.stoneBase, id, false);
    // 顶部挑檐线脚（女儿墙下的一道阴影线）
    detBox(dg, w + 1.3, 0.24, d + 1.3, 0, h - 0.62, 0, trim, id, true);
    // 正面两端壁柱（较宽的楼体）
    if (w >= 16) {
      for (const sx of [-1, 1]) detBox(dg, 0.92, h - 0.82, 0.26, sx * (w / 2 - 0.52), (h - 0.82) / 2 + 0.42, d / 2 + 0.12, trimWarm, id, false);
    }
    // 雨水落水管
    if (w >= 14) {
      for (const sx of [-1, 1]) detCyl(dg, 0.085, h - 0.32, sx * (w / 2 + 0.16), (h - 0.32) / 2, d / 2 + 0.1, slabDetailMats.roofVent, id, false);
      detBox(dg, 0.22, 0.22, 0.22, w / 2 + 0.16, 0.16, d / 2 + 0.1, slabDetailMats.roofVent, id, false);
      detBox(dg, 0.22, 0.22, 0.22, -w / 2 - 0.16, 0.16, d / 2 + 0.1, slabDetailMats.roofVent, id, false);
    }
  }
  const wantEntrance = (entrance === true || (entrance !== false && !!name)) && !simple && baseY < 0.5 && w >= 16 && d >= 8;
  if (wantEntrance) {
    const cw = clamp(w * 0.24, 5.4, 9.6), cd = 2.5;
    const cy = Math.min(4.15, Math.max(3.2, doorH + 0.42));
    const zF = d / 2;
    const am = accentMat(accent);
    // 两级入口台阶
    detBox(dg, cw + 1.4, 0.28, 1.05, 0, 0.14, zF + 0.52, slabDetailMats.stoneBase, id, false);
    detBox(dg, cw + 2.3, 0.15, 2.15, 0, 0.075, zF + 1.07, slabDetailMats.stoneBase, id, false);
    // 玻璃雨棚 + 金属边框 + 主题色饰条
    detBox(dg, cw, 0.1, cd, 0, cy, zF + cd / 2 - 0.08, slabDetailMats.canopyGlass, id, true);
    detBox(dg, cw + 0.24, 0.18, 0.16, 0, cy, zF + cd - 0.06, slabDetailMats.metalDark, id, false);
    detBox(dg, cw + 0.3, 0.08, 0.05, 0, cy - 0.02, zF + cd + 0.05, am, id, false);
    for (const sx of [-1, 1]) {
      detBox(dg, 0.14, 0.16, cd, sx * (cw / 2 - 0.05), cy, zF + cd / 2 - 0.08, slabDetailMats.metalDark, id, false);
      detBox(dg, 0.36, cy, 0.36, sx * (cw / 2 - 0.32), cy / 2, zF + cd - 0.32, trim, id, true);
      // 柱脚
      detBox(dg, 0.5, 0.24, 0.5, sx * (cw / 2 - 0.32), 0.12, zF + cd - 0.32, trimWarm, id, false);
    }
    // 门头灯带
    detBox(dg, Math.min(3.6, cw * 0.5), 0.14, 0.08, 0, doorH + 0.16, zF + 0.06, slabDetailMats.lamp, id, false);
  }

  if (units && !simple) {
    const rnd = seeded((seed + Math.round(w * 3) + Math.round(d * 5)) * 17 + 3);
    const n = clamp(Math.round((w * d) / 430), 2, 5);
    for (let i = 0; i < n; i++) {
      const uw = clamp(3 + rnd() * Math.min(8, w * 0.16), 2.5, 9);
      const ud = clamp(2.4 + rnd() * Math.min(6, d * 0.2), 2, 7);
      const uh = 1.0 + rnd() * 1.6;
      const ux = (rnd() - 0.5) * Math.max(2, w - uw - 8);
      const uz = (rnd() - 0.5) * Math.max(2, d - ud - 8);
      const um = new THREE.Mesh(new THREE.BoxGeometry(uw, uh, ud), roofMat('#aeb3b1'));
      um.position.set(ux, 0.55 + uh / 2, uz);
      um.castShadow = true; rg.add(um); if (id) tagPick(um, id);
      // 屋顶设备箱顶部压边，避免纯色方块
      detBox(rg, uw + 0.14, 0.1, ud + 0.14, ux, 0.55 + uh + 0.05, uz, roofMat('#c3c7c4'), id, false);
    }
    const coreW = clamp(w * 0.12, 3.5, 8), coreD = clamp(d * 0.2, 3.5, 6);
    const coreX = -w * 0.27, coreZ = d * 0.14;
    const core = new THREE.Mesh(new THREE.BoxGeometry(coreW, 2.1, coreD), roofMat('#c9ccc8'));
    core.position.set(coreX, 0.55 + 1.05, coreZ);
    core.castShadow = true; rg.add(core); if (id) tagPick(core, id);
    // 楼梯间压顶 + 小门 + 门头
    detBox(rg, coreW + 0.5, 0.16, coreD + 0.5, coreX, 0.55 + 2.1 + 0.08, coreZ, trim, id, false);
    detBox(rg, 0.95, 1.7, 0.08, coreX + (rnd() - 0.5) * coreW * 0.3, 0.55 + 0.85, coreZ + coreD / 2 + 0.04, slabDetailMats.doorDark, id, false);
    detBox(rg, 1.5, 0.09, 0.5, coreX, 0.55 + 1.85, coreZ + coreD / 2 + 0.25, trimWarm, id, false);

    if (style === 'dorm' && w >= 20 && d >= 8) {
      /* 宿舍屋顶太阳能热水器阵列 */
      const rows = 2, perRow = clamp(Math.round(w / 12), 2, 5), cnt = rows * perRow;
      const panelGeo = new THREE.BoxGeometry(1.7, 0.075, 1.12);
      const solar = new THREE.InstancedMesh(panelGeo, slabDetailMats.solar, cnt);
      solar.castShadow = true; solar.frustumCulled = false;
      let si = 0;
      for (let r = 0; r < rows; r++) {
        for (let k = 0; k < perRow; k++) {
          const px = w * 0.02 + (k - (perRow - 1) / 2) * 2.15 + (rnd() - 0.5) * 0.22;
          const pz = -d * 0.24 + r * 1.95 + (rnd() - 0.5) * 0.18;
          tempObj.position.set(px, 0.55 + 0.78, pz);
          tempObj.rotation.set(-0.62, 0, 0);
          tempObj.scale.set(1, 1, 1);
          tempObj.updateMatrix();
          solar.setMatrixAt(si++, tempObj.matrix);
        }
      }
      solar.count = si; solar.instanceMatrix.needsUpdate = true;
      rg.add(solar); if (id) tagPick(solar, id);
      // 横置储水箱 + 支架
      const tank = detCyl(rg, 0.4, Math.min(w * 0.22, 4.6), w * 0.02, 0.55 + 1.34, -d * 0.24 + 3.05, slabDetailMats.tank, id, true);
      tank.rotation.z = Math.PI / 2;
      detBox(rg, Math.min(w * 0.24, 5.0), 0.1, 0.12, w * 0.02, 0.55 + 0.28, -d * 0.24 + 2.75, slabDetailMats.metalDark, id, false);
    } else {
      /* 空调机组 / 新风机：箱体 + 顶部风扇 */
      for (let i = 0; i < 2; i++) {
        const ax = w * 0.08 + (rnd() - 0.5) * Math.max(2, w * 0.42);
        const az = (rnd() - 0.5) * Math.max(2, d * 0.4);
        detBox(rg, 2.1, 1.15, 1.5, ax, 0.55 + 0.58, az, slabDetailMats.roofVent, id, false);
        detCyl(rg, 0.46, 0.08, ax, 0.55 + 1.2, az, slabDetailMats.metalDark, id, false);
      }
    }
    if (style === 'tower') {
      const tx = w * 0.16, tz = -d * 0.1;
      detCyl(rg, 1.12, 2.3, tx, 0.55 + 0.6 + 1.15, tz, slabDetailMats.tank, id, true);
      detBox(rg, 2.5, 0.5, 2.5, tx, 0.55 + 0.28, tz, trimWarm, id, false);
    }
    if (style === 'admin' || style === 'tower' || h >= 26) {
      // 屋顶避雷针 / 通信桅杆
      const ax = w / 2 - 1.2, az = -d / 2 + 1.2;
      detCyl(rg, 0.055, 4.6, ax, 0.55 + 2.3, az, slabDetailMats.metalDark, id, false);
      detBox(rg, 1.2, 0.05, 0.05, ax, 0.55 + 3.55, az, slabDetailMats.metalDark, id, false);
      detBox(rg, 0.7, 0.05, 0.05, ax, 0.55 + 4.0, az, slabDetailMats.metalDark, id, false);
    }
  }
  if (enter) {
    enter.doorX = enter.doorX != null ? enter.doorX : x;
    enter.doorZ = enter.doorZ != null ? enter.doorZ : z;
    buildEnterableInterior(enter);
  }
  return { mesh, rg };
}

function addUBlock(o) {
  const {
    x, z, w, d, h, floors, name = '', style = 'dorm', open = 'south', wt = 14,
    baseY = 0, accent = '#3c6d57', roof = '#b7bbb7', lit = 0.36, id = null,
    seed = 1, units = true, simple = false, enterable = null, enterTheme = null
  } = o;
  const common = { h, floors, style, accent, roof, baseY, lit, id, units, seed, simple };
  if (open === 'south') {
    let mainEnter = null;
    if (enterable) {
      const mainZ = z - d / 2 + wt / 2;
      mainEnter = {
        ...enterable, theme: enterable.theme || enterTheme || 'academic',
        courtyard: enterable.courtyard || { x, z, w, d, wt, mainZ },
        solidAnchor: enterable.solidAnchor || { x, z }
      };
    }
    addSlab({ ...common, x, z: z - d / 2 + wt / 2, w, d: wt, name, seed: seed + 1, enterable: mainEnter, enterTheme });
    addSlab({ ...common, x: x - w / 2 + wt / 2, z: z + wt / 2, w: wt, d: d - wt, seed: seed + 2, entrance: false });
    addSlab({ ...common, x: x + w / 2 - wt / 2, z: z + wt / 2, w: wt, d: d - wt, seed: seed + 3, entrance: false });
  } else if (open === 'north') {
    addSlab({ ...common, x, z: z + d / 2 - wt / 2, w, d: wt, name, seed: seed + 1 });
    addSlab({ ...common, x: x - w / 2 + wt / 2, z: z - wt / 2, w: wt, d: d - wt, seed: seed + 2, entrance: false });
    addSlab({ ...common, x: x + w / 2 - wt / 2, z: z - wt / 2, w: wt, d: d - wt, seed: seed + 3, entrance: false });
  } else if (open === 'west') {
    addSlab({ ...common, x: x + w / 2 - wt / 2, z, w: wt, d, seed: seed + 1, entrance: false });
    addSlab({ ...common, x: x - wt / 2, z: z - d / 2 + wt / 2, w: w - wt, d: wt, seed: seed + 2, entrance: false });
    addSlab({ ...common, x: x - wt / 2, z: z + d / 2 - wt / 2, w: w - wt, d: wt, seed: seed + 3, entrance: false });
  } else {
    addSlab({ ...common, x: x - w / 2 + wt / 2, z, w: wt, d, seed: seed + 1, entrance: false });
    addSlab({ ...common, x: x + wt / 2, z: z - d / 2 + wt / 2, w: w - wt, d: wt, seed: seed + 2, entrance: false });
    addSlab({ ...common, x: x + wt / 2, z: z + d / 2 - wt / 2, w: w - wt, d: wt, seed: seed + 3, entrance: false });
  }
}

function addColonnade(o) {
  const {
    x, z, w, d, h, floors, name = '', side = 1, id = null, floorH = 4.8,
    accent = '#3d6c50', baseY = 0, seed = 11, roof = '#b9bdb8',
    enterable = null, enterTheme = 'colonnade'
  } = o;
  const upperH = h - floorH;
  addSlab({
    x, z, w, d, h: upperH, floors: floors - 1, name, style: 'teach', baseY: baseY + floorH,
    lit: 0.36, id, accent, seed, roof, units: true, simple: false, entrance: false
  });
  const glassMat = new THREE.MeshStandardMaterial({
    color: '#294b61', roughness: 0.22, metalness: 0.38, emissive: '#ffd18a', emissiveIntensity: 0
  });
  emissives.push({ mat: glassMat, vals: [0, 0.28, 1.2] });
  if (!enterable) {
    const gm = new THREE.Mesh(new THREE.BoxGeometry(w - 7, floorH, d - 7), glassMat);
    gm.position.set(x, baseY + floorH / 2, z);
    gm.receiveShadow = true; buildTarget.group.add(gm); tagPick(gm, id);
  } else {
    const ent = {
      ...enterable,
      theme: enterable.theme || enterTheme || 'colonnade',
      title: enterable.title || name || '公共教学楼',
      x, z, w: w - 7, d: d - 7, h: floorH, floors: 1, baseY, style: 'teach',
      accent: enterable.accent || accent, seed,
      doorSide: enterable.doorSide || (side >= 0 ? 'south' : 'north'),
      doorW: enterable.doorW || 4.4,
      doorH: enterable.doorH || 3.4,
      ceilH: enterable.ceilH || 4.3,
      solidAnchor: enterable.solidAnchor || { x, z }
    };
    buildEnterableInterior(ent);
  }

  const cols = Math.max(6, Math.round(w / 8) + 1);
  const frontZ = z + side * (d / 2 - 1.0);
  const colPts = [];
  for (let i = 0; i < cols; i++) {
    const cx = x - w / 2 + 1.6 + (w - 3.2) * i / (cols - 1);
    const col = new THREE.Mesh(new THREE.BoxGeometry(1.35, floorH, 1.35), sharedMats.white);
    col.position.set(cx, baseY + floorH / 2, frontZ);
    col.castShadow = true; buildTarget.group.add(col); tagPick(col, id);
    colPts.push([cx, frontZ]);
  }
  const sideCols = Math.max(2, Math.round(d / 13));
  for (const sx of [-1, 1]) {
    for (let i = 1; i < sideCols; i++) {
      const cz = z - side * (d / 2 - 1.0) + side * (d - 2) * (i / sideCols - 0.5) * 0.65;
      const col = new THREE.Mesh(new THREE.BoxGeometry(1.35, floorH, 1.35), sharedMats.white);
      col.position.set(x + sx * (w / 2 - 1.0), baseY + floorH / 2, cz);
      col.castShadow = true; buildTarget.group.add(col); tagPick(col, id);
      colPts.push([x + sx * (w / 2 - 1.0), cz]);
    }
  }
  // 柱础与柱头（实例化，一次绘制）
  const colBases = new THREE.InstancedMesh(new THREE.BoxGeometry(1.74, 0.34, 1.74), slabDetailMats.trimWarm, colPts.length);
  const colCaps = new THREE.InstancedMesh(new THREE.BoxGeometry(1.66, 0.3, 1.66), sharedMats.white, colPts.length);
  colPts.forEach((p, i) => {
    tempObj.rotation.set(0, 0, 0); tempObj.scale.set(1, 1, 1);
    tempObj.position.set(p[0], baseY + 0.17, p[1]); tempObj.updateMatrix(); colBases.setMatrixAt(i, tempObj.matrix);
    tempObj.position.set(p[0], baseY + floorH - 0.16, p[1]); tempObj.updateMatrix(); colCaps.setMatrixAt(i, tempObj.matrix);
  });
  colBases.instanceMatrix.needsUpdate = true; colCaps.instanceMatrix.needsUpdate = true;
  colBases.frustumCulled = false; colCaps.frustumCulled = false;
  buildTarget.group.add(colBases, colCaps); tagPick(colBases, id); tagPick(colCaps, id);

  const band = new THREE.Mesh(new THREE.BoxGeometry(w + 0.9, 0.72, d + 0.9), roofMat('#e2e1da'));
  band.position.set(x, baseY + floorH, z);
  band.castShadow = true; buildTarget.group.add(band); tagPick(band, id);

  /* 柱廊入口：玻璃雨棚 + 立柱 + 台阶 + 主题色饰条 */
  const sgn = side >= 0 ? 1 : -1;
  const ez = z + sgn * (d / 2 + 0.05);
  const cw = 10.5, cd = 3.0, cy = baseY + 4.15;
  detBox(buildTarget.group, cw, 0.1, cd, x, cy, ez + sgn * cd / 2, slabDetailMats.canopyGlass, id, true);
  detBox(buildTarget.group, cw + 0.26, 0.2, 0.18, x, cy, ez + sgn * (cd - 0.08), slabDetailMats.metalDark, id, false);
  detBox(buildTarget.group, cw + 0.34, 0.08, 0.06, x, cy - 0.02, ez + sgn * (cd + 0.04), accentMat(accent), id, false);
  for (const sx of [-1, 1]) {
    detBox(buildTarget.group, 0.16, 0.18, cd, x + sx * (cw / 2 - 0.06), cy, ez + sgn * cd / 2, slabDetailMats.metalDark, id, false);
    detBox(buildTarget.group, 0.38, cy - baseY, 0.38, x + sx * (cw / 2 - 0.36), baseY + (cy - baseY) / 2, ez + sgn * (cd - 0.34), sharedMats.white, id, true);
  }
  if (baseY < 0.2) {
    detBox(buildTarget.group, cw + 1.6, 0.28, 1.1, x, baseY + 0.14, ez + sgn * 0.55, slabDetailMats.stoneBase, id, false);
    detBox(buildTarget.group, cw + 2.5, 0.15, 2.2, x, baseY + 0.075, ez + sgn * 1.1, slabDetailMats.stoneBase, id, false);
  }
}

function addPicker(x, y, z, w, h, d, id, rot = 0) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshBasicMaterial({ visible: false }));
  m.position.set(x, y, z); m.rotation.y = rot;
  buildTarget.group.add(m); tagPick(m, id);
  return m;
}

function makeGateTexture(title, sub) {
  const c = document.createElement('canvas'); c.width = 1600; c.height = 200;
  const x = c.getContext('2d');
  x.fillStyle = '#1a3528'; x.fillRect(0, 0, 1600, 200);
  x.strokeStyle = '#c7a166'; x.lineWidth = 4; x.strokeRect(8, 8, 1584, 184);
  x.fillStyle = '#f0d39b'; x.textBaseline = 'middle';
  if (title.length <= 2) {
    x.textAlign = 'center'; x.font = `700 132px ${FONT_SERIF}`; x.fillText(title, 340, 104);
    x.textAlign = 'left'; x.font = `600 34px ${FONT_SANS}`; x.fillStyle = 'rgba(240,211,155,.82)';
    x.fillText(sub, 610, 100);
    x.font = `600 20px ${FONT_SANS}`; x.fillStyle = 'rgba(240,211,155,.5)';
    x.fillText('SHANDONG AGRICULTURE AND ENGINEERING UNIVERSITY', 612, 144);
  } else {
    x.textAlign = 'center'; x.font = `700 122px ${FONT_SERIF}`; x.fillText(title, 800, 104);
  }
  return canvasTexture(c, true);
}

function addGate(o) {
  const { x, z, rot = 0, name = '东门', main = '山东农业工程学院', w = 18, h = 9.4, id = 'east_gate' } = o;
  const g = new THREE.Group();
  g.position.set(x, 0, z); g.rotation.y = rot;
  buildTarget.group.add(g);
  const pW = 2.2, pD = 2.8;
  for (const sx of [-1, 1]) {
    const pil = new THREE.Mesh(new THREE.BoxGeometry(pW, h, pD), sharedMats.gateStone);
    pil.position.set(sx * (w / 2 + pW / 2), h / 2, 0); pil.castShadow = true; pil.receiveShadow = true;
    g.add(pil); tagPick(pil, id);
    const cap = new THREE.Mesh(new THREE.BoxGeometry(pW + 0.8, 0.5, pD + 0.8), roofMat('#bdb8ac'));
    cap.position.set(sx * (w / 2 + pW / 2), h + 0.25, 0); cap.castShadow = true; g.add(cap); tagPick(cap, id);
  }
  const beamH = 2.7;
  const beam = new THREE.Mesh(new THREE.BoxGeometry(w + pW * 2 + 1.0, beamH, 1.9), sharedMats.gateDark);
  beam.position.set(0, h - 1.7, 0); beam.castShadow = true; g.add(beam); tagPick(beam, id);
  const top = new THREE.Mesh(new THREE.BoxGeometry(w + pW * 2 + 2.6, 0.42, 2.9), roofMat('#c6c1b6'));
  top.position.set(0, h - 0.25, 0); top.castShadow = true; g.add(top); tagPick(top, id);
  const tex = makeGateTexture(main, '厚德 · 自强 · 求是 · 笃行');
  const mat = new THREE.MeshBasicMaterial({ map: tex, toneMapped: false });
  const planeW = Math.min(w + 0.4, 21), planeH = planeW * 200 / 1600;
  for (const side of [1, -1]) {
    const face = new THREE.Mesh(new THREE.PlaneGeometry(planeW, planeH), mat);
    face.position.set(0, h - 1.7, side * 0.97); face.rotation.y = side === 1 ? 0 : Math.PI;
    g.add(face); tagPick(face, id);
  }
  for (const sx of [-1, 1]) {
    const gx = sx * (w / 2 + pW + 2.4);
    const guard = new THREE.Mesh(new THREE.BoxGeometry(6.2, 2.9, 3.4), roofMat('#d7d3c8'));
    guard.position.set(gx, 1.45, 0); guard.castShadow = true; g.add(guard); tagPick(guard, id);
    const gr = new THREE.Mesh(new THREE.BoxGeometry(6.6, 0.3, 3.8), sharedMats.gateDark);
    gr.position.set(gx, 3.05, 0); g.add(gr); tagPick(gr, id);
  }
  EXCL.push({ x, z, w: w + 12, d: 9 });
  return g;
}

/* --------------------------------------------------------------------------
   植被：乔木、灌木
   -------------------------------------------------------------------------- */
const TREE_PALETTES = {
  green: ['#4c7a3e', '#588746', '#63934e', '#4f8042', '#6f9d58'],
  light: ['#79a45a', '#86b064', '#709a54'],
  blossom: ['#fbf8ef', '#f3edde', '#ffffff', '#efe8d8', '#f7f2e4'],
  ginkgo: ['#d9b44b', '#e4c15b', '#cfa945', '#eccd6c'],
  maple: ['#b95533', '#c9683e', '#a94a2f', '#d27c47'],
  pine: ['#457453', '#4c7b59', '#3f6d4d']
};
const TREE_TRUNK_TINTS = ['#6f5b49', '#655343', '#7a6450', '#5c4c40', '#6a5747'];

let _treeTex = null;
function getTreeTextures() {
  if (_treeTex) return _treeTex;
  // 树皮：高分辨率纵向裂纹 + 节疤 + 苔藓斑
  const bc = document.createElement('canvas'); bc.width = 256; bc.height = 512;
  const bx = bc.getContext('2d');
  const bg = bx.createLinearGradient(0, 0, 256, 0);
  bg.addColorStop(0, '#cdc5b9'); bg.addColorStop(0.5, '#e5dfd4'); bg.addColorStop(1, '#c2b9ad');
  bx.fillStyle = bg; bx.fillRect(0, 0, 256, 512);
  const brnd = seeded(99281);
  // 纵向树皮沟槽
  for (let i = 0; i < 70; i++) {
    const x0 = brnd() * 256, w = 6 + brnd() * 14;
    const g = bx.createLinearGradient(x0, 0, x0 + w, 0);
    g.addColorStop(0, 'rgba(255,246,232,0)'); g.addColorStop(0.5, `rgba(255,246,232,${0.05 + brnd() * 0.09})`); g.addColorStop(1, 'rgba(255,246,232,0)');
    bx.fillStyle = g; bx.fillRect(x0, 0, w, 512);
  }
  for (let i = 0; i < 130; i++) {
    const x0 = brnd() * 256, y0 = brnd() * 512, len = 38 + brnd() * 150;
    bx.strokeStyle = brnd() < 0.58 ? `rgba(42,29,21,${0.2 + brnd() * 0.34})` : `rgba(255,246,230,${0.13 + brnd() * 0.22})`;
    bx.lineWidth = 1.2 + brnd() * 4.2;
    bx.beginPath();
    bx.moveTo(x0, y0);
    bx.bezierCurveTo(x0 + (brnd() - 0.5) * 26, y0 + len * 0.35, x0 + (brnd() - 0.5) * 30, y0 + len * 0.7, x0 + (brnd() - 0.5) * 22, y0 + len);
    bx.stroke();
  }
  for (let i = 0; i < 38; i++) {
    bx.fillStyle = `rgba(38,26,19,${0.14 + brnd() * 0.24})`;
    bx.beginPath(); bx.ellipse(brnd() * 256, brnd() * 512, 2.5 + brnd() * 6, 5 + brnd() * 13, brnd() * TAU, 0, TAU); bx.fill();
  }
  for (let i = 0; i < 24; i++) {
    bx.fillStyle = `rgba(108,128,78,${0.1 + brnd() * 0.16})`;
    bx.beginPath(); bx.ellipse(brnd() * 256, 200 + brnd() * 300, 8 + brnd() * 18, 16 + brnd() * 28, 0, 0, TAU); bx.fill();
  }
  const bark = new THREE.CanvasTexture(bc);
  bark.colorSpace = THREE.SRGBColorSpace; bark.anisotropy = MAX_ANISO;
  bark.wrapS = bark.wrapT = THREE.RepeatWrapping;
  bark.repeat.set(2, 1);

  // 叶面：高对比叶簇明暗（灰度，与实例颜色相乘），让近看的实体叶团也有细碎叶感
  const lc = document.createElement('canvas'); lc.width = 512; lc.height = 512;
  const lx = lc.getContext('2d');
  lx.fillStyle = '#b4b4b4'; lx.fillRect(0, 0, 512, 512);
  const lrnd = seeded(44107);
  // 深色空隙，拉开团簇层次
  for (let i = 0; i < 520; i++) {
    const px = lrnd() * 512, py = lrnd() * 512, r = 6 + lrnd() * 14;
    lx.fillStyle = `rgba(20,22,16,${0.28 + lrnd() * 0.34})`;
    lx.beginPath(); lx.ellipse(px, py, r, r * (0.5 + lrnd() * 0.5), lrnd() * TAU, 0, TAU); lx.fill();
  }
  // 层层叠叠的叶片
  for (let i = 0; i < 3600; i++) {
    const px = lrnd() * 512, py = lrnd() * 512, len = 10 + lrnd() * 16, wid = 4 + lrnd() * 7;
    const v = lrnd();
    const shade = Math.round(86 + lrnd() * 165);
    const al = v < 0.22 ? 0.5 + lrnd() * 0.3 : 0.72 + lrnd() * 0.26;
    lx.save(); lx.translate(px, py); lx.rotate(lrnd() * TAU);
    lx.fillStyle = `rgba(${shade},${shade},${shade},${al})`;
    lx.beginPath(); lx.ellipse(0, 0, len * 0.5, wid * 0.5, 0, 0, TAU); lx.fill();
    if (lrnd() < 0.3) {
      lx.strokeStyle = `rgba(${Math.round(shade * 0.55)},${Math.round(shade * 0.55)},${Math.round(shade * 0.5)},0.55)`;
      lx.lineWidth = 1; lx.beginPath(); lx.moveTo(-len * 0.4, 0); lx.lineTo(len * 0.4, 0); lx.stroke();
    }
    lx.restore();
  }
  // 叶尖受光高光
  for (let i = 0; i < 1100; i++) {
    const px = lrnd() * 512, py = lrnd() * 512, r = 1.4 + lrnd() * 3.6;
    lx.fillStyle = `rgba(255,255,244,${0.28 + lrnd() * 0.42})`;
    lx.save(); lx.translate(px, py); lx.rotate(lrnd() * TAU);
    lx.beginPath(); lx.ellipse(0, 0, r * 1.6, r * 0.75, 0, 0, TAU); lx.fill(); lx.restore();
  }
  const leaf = new THREE.CanvasTexture(lc);
  leaf.colorSpace = THREE.SRGBColorSpace; leaf.anisotropy = MAX_ANISO;
  leaf.wrapS = leaf.wrapT = THREE.RepeatWrapping;
  leaf.repeat.set(2, 2);

  // 叶簇卡片贴图：透明底 + 多层叶片，灰度乘实例颜色，用于树冠外层的“叶团”卡片
  const sc = document.createElement('canvas'); sc.width = 512; sc.height = 512;
  const sx = sc.getContext('2d');
  const srnd = seeded(71533);
  const drawLeaf = (x0, y0, ang, len, wid, shade, alpha) => {
    sx.save(); sx.translate(x0, y0); sx.rotate(ang);
    sx.fillStyle = `rgba(${shade},${shade},${Math.round(shade * 0.94)},${alpha})`;
    sx.beginPath();
    sx.moveTo(-len * 0.5, 0);
    sx.bezierCurveTo(-len * 0.16, -wid, len * 0.24, -wid * 0.78, len * 0.5, 0);
    sx.bezierCurveTo(len * 0.24, wid * 0.78, -len * 0.16, wid, -len * 0.5, 0);
    sx.fill();
    sx.strokeStyle = `rgba(${Math.round(shade * 0.72)},${Math.round(shade * 0.72)},${Math.round(shade * 0.66)},0.42)`;
    sx.lineWidth = 1.6;
    sx.beginPath(); sx.moveTo(-len * 0.4, 0); sx.lineTo(len * 0.4, 0); sx.stroke();
    sx.restore();
  };
  for (let i = 0; i < 240; i++) {
    const r = Math.sqrt(srnd()) * 212, a = srnd() * TAU;
    drawLeaf(256 + Math.cos(a) * r, 256 + Math.sin(a) * r, a + (srnd() - 0.5) * 2.4, 20 + srnd() * 15, 8 + srnd() * 5.5, 86 + srnd() * 46, 0.95);
  }
  for (let i = 0; i < 560; i++) {
    const r = Math.sqrt(srnd()) * 226, a = srnd() * TAU;
    drawLeaf(256 + Math.cos(a) * r, 256 + Math.sin(a) * r, a + (srnd() - 0.5) * 2.6, 18 + srnd() * 14, 7 + srnd() * 5, 164 + srnd() * 74, 1);
  }
  for (let i = 0; i < 180; i++) {
    const r = 50 + srnd() * 150, a = srnd() * TAU;
    drawLeaf(256 + Math.cos(a) * r, 256 + Math.sin(a) * r, srnd() * TAU, 14 + srnd() * 11, 6 + srnd() * 4, 214 + srnd() * 38, 1);
  }
  const spray = new THREE.CanvasTexture(sc);
  spray.colorSpace = THREE.SRGBColorSpace; spray.anisotropy = MAX_ANISO;
  spray.wrapS = spray.wrapT = THREE.ClampToEdgeWrapping;

  _treeTex = { bark, leaf, spray };
  return _treeTex;
}

function makeCrownGeometry() {
  // 较高细分的球体 + 柔和径向噪声 → 饱满、不规则的叶团；顶点色自带“上亮下暗”的体积感
  const geo = new THREE.SphereGeometry(1, 14, 10);
  const pos = geo.attributes.position;
  const col = new Float32Array(pos.count * 3);
  const v = new THREE.Vector3(), n = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    n.copy(v).normalize();
    const d = 1
      + 0.1 * Math.sin(n.x * 3.9 + n.y * 2.7 + 1.3)
      + 0.07 * Math.cos(n.z * 4.6 - n.y * 2.2 + 0.6)
      + 0.04 * Math.sin((n.x + n.z) * 7.4 + 2.2);
    const ys = n.y < 0 ? 1 - 0.08 * (-n.y) : 1 + 0.03 * n.y;
    pos.setXYZ(i, v.x * d, v.y * d * ys, v.z * d);
    // 上亮下暗，阴影不过重，避免叶团发黑
    const up = Math.max(0, Math.min(1, n.y * 0.5 + 0.5));
    const shade = 0.84 + 0.22 * up + 0.035 * Math.sin(n.x * 5.2 + n.z * 3.7 + 0.8);
    col[i * 3] = shade * 1.01; col[i * 3 + 1] = shade * 1.03; col[i * 3 + 2] = shade * 0.97;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.computeVertexNormals();
  return geo;
}

function makeTrunkGeometry() {
  // 单位高度树干：底部对齐 y=0，根部外扩、向上收分并带轻微弯曲（实际高度/粗细由实例缩放控制）
  const geo = new THREE.CylinderGeometry(1, 1, 1, 12, 6, true);
  geo.translate(0, 0.5, 0);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i); // 0..1
    const rx = pos.getX(i), rz = pos.getZ(i);
    let rad = 0.2 + 0.23 * Math.pow(1 - y, 2.6);
    const flare = Math.max(0, 1 - y / 0.13);
    rad += 0.16 * flare * flare;
    const bend = 0.045 * Math.sin(y * 3.3 + 0.5);
    pos.setXYZ(i, rx * rad + bend * y, y, rz * rad + bend * 0.6 * y);
  }
  geo.computeVertexNormals();
  return geo;
}

const TREE_PROFILES = {
  green: { trunkH: 2.9, R: 3.0, cyK: 0.60, shape: 'round', yScale: 0.9 },
  light: { trunkH: 2.8, R: 2.95, cyK: 0.60, shape: 'round', yScale: 0.88 },
  maple: { trunkH: 2.8, R: 2.9, cyK: 0.58, shape: 'round', yScale: 0.86 },
  blossom: { trunkH: 2.3, R: 3.15, cyK: 0.58, shape: 'round', yScale: 0.84 },
  ginkgo: { trunkH: 3.4, R: 2.15, cyK: 1.12, shape: 'tall' },
  pine: { trunkH: 3.1, R: 2.75, cyK: 0.84, shape: 'tier' }
};

function createTreeSystem(group, items) {
  if (!items.length) return;
  const rnd = seeded(7731 + items.length);
  const tex = getTreeTextures();
  const trunkMat = new THREE.MeshStandardMaterial({ color: '#ffffff', map: tex.bark, roughness: 0.96, metalness: 0 });
  const solidMat = new THREE.MeshStandardMaterial({ color: '#ffffff', map: tex.leaf, roughness: 0.95, metalness: 0, vertexColors: true });
  const cardMat = new THREE.MeshStandardMaterial({ color: '#ffffff', map: tex.spray, alphaTest: 0.42, side: THREE.DoubleSide, roughness: 0.93, metalness: 0 });
  const cardDepth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: tex.spray, alphaTest: 0.42 });
  const trunkGeo = makeTrunkGeometry();
  const branchGeo = new THREE.CylinderGeometry(0.34, 1, 1, 7, 1, true);
  branchGeo.translate(0, 0.5, 0);
  const solidGeo = makeCrownGeometry();
  const cardGeo = new THREE.PlaneGeometry(1, 1);
  const SOLIDS = 5, CARDS = 40, BRANCHES = 4;
  const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, items.length);
  const branches = new THREE.InstancedMesh(branchGeo, trunkMat, items.length * BRANCHES);
  const solids = new THREE.InstancedMesh(solidGeo, solidMat, items.length * SOLIDS);
  const cards = new THREE.InstancedMesh(cardGeo, cardMat, items.length * CARDS);
  cards.customDepthMaterial = cardDepth;
  for (const m of [trunks, branches, solids, cards]) { m.castShadow = true; m.receiveShadow = false; m.frustumCulled = false; }
  trunks.receiveShadow = false; solids.receiveShadow = false;

  const euler = new THREE.Euler();
  const tallDefs = [
    [0, 0.02, 0, 0.32, 1.55],
    [0.05, 0.42, 0.02, 0.25, 1.42],
    [-0.03, -0.4, 0.02, 0.26, 1.36],
    [0.15, 0.12, 0.08, 0.2, 1.3],
    [-0.15, 0.04, -0.08, 0.2, 1.3]
  ];
  const tierDefs = [
    [0, -0.34, 0, 0.55, 0.62],
    [0, -0.08, 0, 0.48, 0.68],
    [0, 0.17, 0, 0.4, 0.74],
    [0, 0.4, 0, 0.31, 0.8],
    [0, 0.63, 0, 0.22, 0.88]
  ];
  const tierT = [0.05, 0.26, 0.47, 0.66, 0.83];
  let si = 0, ci = 0, bi = 0;
  items.forEach((t, i) => {
    const kind = t.kind || 'green';
    const pr = TREE_PROFILES[kind] || TREE_PROFILES.green;
    const s = t.s ?? (0.85 + rnd() * 0.35);
    const baseY = t.y || 0;
    const trunkH = pr.trunkH * s * (0.94 + rnd() * 0.12);
    const R = pr.R * s * (0.92 + rnd() * 0.16);
    const cy = baseY + trunkH + R * pr.cyK;

    /* 树干：底部贴地，完整高度接入树冠 */
    tempObj.position.set(t.x, baseY, t.z);
    tempObj.rotation.set(0, rnd() * TAU, 0);
    tempObj.scale.set(s * 1.05, trunkH, s * 1.05);
    tempObj.updateMatrix();
    trunks.setMatrixAt(i, tempObj.matrix);
    trunks.setColorAt(i, new THREE.Color(TREE_TRUNK_TINTS[Math.floor(rnd() * TREE_TRUNK_TINTS.length)]));

    /* 枝条：从树干上部斜向伸入树冠 */
    const by0 = rnd() * TAU;
    for (let j = 0; j < BRANCHES; j++) {
      let tilt, blen, rad;
      if (pr.shape === 'tall') { tilt = 0.32 + rnd() * 0.2; blen = R * (0.9 + rnd() * 0.24); rad = 0.062 * s; }
      else if (pr.shape === 'tier') { tilt = 1.12 + rnd() * 0.24; blen = R * (0.46 + rnd() * 0.16); rad = 0.052 * s; }
      else { tilt = 0.56 + rnd() * 0.3; blen = R * (0.6 + rnd() * 0.22); rad = 0.064 * s; }
      const yaw = by0 + j * (TAU / BRANCHES) + (rnd() - 0.5) * 0.45;
      const startY = baseY + trunkH * Math.min(0.93, 0.66 + j * 0.07 + rnd() * 0.03);
      tempObj.position.set(t.x + Math.sin(yaw) * 0.06 * s, startY, t.z + Math.cos(yaw) * 0.06 * s);
      tempObj.quaternion.setFromEuler(euler.set(tilt, yaw, 0, 'YXZ'));
      tempObj.scale.set(rad, blen, rad);
      tempObj.updateMatrix();
      branches.setMatrixAt(bi, tempObj.matrix);
      branches.setColorAt(bi, new THREE.Color(TREE_TRUNK_TINTS[Math.floor(rnd() * TREE_TRUNK_TINTS.length)]).multiplyScalar(0.9));
      bi++;
    }

    const pal = TREE_PALETTES[kind] || TREE_PALETTES.green;
    const base = new THREE.Color(pal[Math.floor(rnd() * pal.length)]);
    base.offsetHSL((rnd() - 0.5) * 0.02, 0, (rnd() - 0.5) * 0.035);

    /* 树冠内部：5 个相互咬合的实体叶团，形成饱满有机的体量 */
    const ringRot = rnd() * TAU;
    for (let j = 0; j < SOLIDS; j++) {
      let ox, oy, oz, rr, ys;
      if (pr.shape === 'tall') {
        const d = tallDefs[j];
        ox = d[0] + (rnd() - 0.5) * 0.04; oy = d[1] + (rnd() - 0.5) * 0.03; oz = d[2] + (rnd() - 0.5) * 0.04;
        rr = d[3]; ys = d[4];
      } else if (pr.shape === 'tier') {
        const d = tierDefs[j];
        ox = d[0] + (rnd() - 0.5) * 0.06; oy = d[1] + (rnd() - 0.5) * 0.025; oz = d[2] + (rnd() - 0.5) * 0.06;
        rr = d[3]; ys = d[4];
      } else if (j === 0) {
        ox = 0; oy = 0.05; oz = 0; rr = 0.42; ys = 0.9;
      } else {
        const a = ringRot + (j - 1) * TAU / 4 + (rnd() - 0.5) * 0.3;
        const el = ((j - 1) % 2 === 0 ? 1 : -1) * (0.46 + (rnd() - 0.5) * 0.14);
        ox = Math.cos(a) * Math.cos(el) * 0.32;
        oz = Math.sin(a) * Math.cos(el) * 0.32;
        oy = Math.sin(el) * 0.3;
        rr = 0.31 + rnd() * 0.04;
        ys = 0.86 + rnd() * 0.09;
      }
      tempObj.position.set(t.x + ox * R, cy + oy * R, t.z + oz * R);
      tempObj.rotation.set(0, rnd() * TAU, 0);
      const srad = rr * R;
      tempObj.scale.set(srad, srad * ys, srad);
      tempObj.updateMatrix();
      solids.setMatrixAt(si, tempObj.matrix);
      const sc = base.clone();
      if (pr.shape === 'tall') sc.offsetHSL(0, 0.008, -0.02);
      else if (pr.shape === 'tier') sc.offsetHSL(0, 0.012, 0.012 + j * 0.006);
      else sc.offsetHSL(0, 0.012, -0.025 + (j === 0 ? -0.008 : 0.01));
      solids.setColorAt(si, sc); si++;
    }

    /* 树冠外层：40 张叶簇卡片沿树冠外表面朝外包覆，形成蓬松饱满的叶冠 */
    const rot0 = rnd() * TAU;
    for (let j = 0; j < CARDS; j++) {
      let px, py, pz, cs, pitch, yaw, roll, lift;
      if (pr.shape === 'tall') {
        const t01 = (j + 0.5) / CARDS;
        const a = j * 2.399963229728653 + rot0 + (rnd() - 0.5) * 0.35;
        const taper = 0.45 + 0.55 * Math.sin(Math.PI * clamp(t01 * 0.96 + 0.02, 0, 1));
        const rad = R * (0.16 + 0.34 * taper) * (0.9 + rnd() * 0.22);
        px = Math.cos(a) * rad; pz = Math.sin(a) * rad;
        py = (-0.98 + 2.0 * t01 + (rnd() - 0.5) * 0.07) * R;
        cs = R * (0.58 - 0.16 * Math.abs(t01 * 2 - 1)) * (0.88 + rnd() * 0.22);
        pitch = -(t01 - 0.5) * 0.95 + (rnd() - 0.5) * 0.35;
        yaw = a + (rnd() - 0.5) * 0.5; roll = rnd() * TAU;
        lift = t01;
      } else if (pr.shape === 'tier') {
        const tierIdx = Math.floor(j / 8);
        const t01 = clamp(tierT[tierIdx] + (rnd() - 0.5) * 0.055, 0, 1);
        const a = j * 2.399963229728653 + rot0 + (rnd() - 0.5) * 0.32;
        const ringR = R * (0.7 * Math.pow(1 - t01, 0.9) + 0.06) * (0.82 + rnd() * 0.2);
        px = Math.cos(a) * ringR; pz = Math.sin(a) * ringR;
        py = (-0.58 + 1.4 * t01 + (rnd() - 0.5) * 0.06) * R;
        cs = R * (0.5 - 0.2 * t01 + rnd() * 0.08);
        pitch = -0.22 - 0.18 * t01 + (rnd() - 0.5) * 0.35;
        yaw = a + (rnd() - 0.5) * 0.55; roll = rnd() * TAU;
        lift = t01;
      } else {
        const u = 1 - 2 * (j + 0.5) / CARDS;
        const ph = j * 2.399963229728653 + rot0;
        const sq = Math.sqrt(Math.max(0.02, 1 - u * u));
        let dx = sq * Math.cos(ph), dz = sq * Math.sin(ph);
        const dy = u;
        const nl = Math.hypot(dx, dz) || 1; dx /= nl; dz /= nl;
        const sh = 0.7 + rnd() * 0.15;
        px = dx * R * sh; pz = dz * R * sh;
        py = dy * R * (0.5 + rnd() * 0.12);
        cs = R * (0.58 + rnd() * 0.18);
        yaw = Math.atan2(dx, dz) + (rnd() - 0.5) * 0.55;
        pitch = -Math.asin(Math.max(-0.86, Math.min(0.86, dy * 0.8))) + (rnd() - 0.5) * 0.32;
        roll = rnd() * TAU;
        lift = clamp(0.5 + dy * 0.5, 0, 1);
      }
      tempObj.position.set(t.x + px, cy + py, t.z + pz);
      tempObj.rotation.set(pitch, yaw, roll, 'YXZ');
      tempObj.scale.set(cs, cs, cs);
      tempObj.updateMatrix();
      cards.setMatrixAt(ci, tempObj.matrix);
      const cc = base.clone();
      cc.offsetHSL((rnd() - 0.5) * 0.018, 0.015, -0.025 + lift * 0.085 + (rnd() - 0.5) * 0.035);
      if (kind === 'blossom' && rnd() < 0.35) cc.offsetHSL(-0.01, 0.02, -0.01);
      cards.setColorAt(ci, cc); ci++;
    }
  });
  for (const m of [trunks, branches, solids, cards]) {
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }
  group.add(trunks, branches, solids, cards);
}

function createBushes(group, items) {
  if (!items.length) return;
  const rnd = seeded(3391 + items.length);
  const tex = getTreeTextures();
  const geo = makeCrownGeometry();
  const mat = new THREE.MeshStandardMaterial({ color: '#ffffff', map: tex.leaf, roughness: 0.96, vertexColors: true });
  const mesh = new THREE.InstancedMesh(geo, mat, items.length);
  mesh.frustumCulled = false; mesh.castShadow = false; mesh.receiveShadow = false;
  const pal = ['#4f8348', '#5d9150', '#6b9d56', '#427544', '#7aa75c'];
  items.forEach((b, i) => {
    const s = b.s ?? (0.8 + rnd() * 0.6);
    tempObj.position.set(b.x, (b.y || 0) + s * 0.58, b.z);
    tempObj.rotation.set(0, rnd() * TAU, 0);
    tempObj.scale.set(2.05 * s, 0.76 * s, 1.72 * s);
    tempObj.updateMatrix();
    mesh.setMatrixAt(i, tempObj.matrix);
    mesh.setColorAt(i, new THREE.Color(b.c || pal[Math.floor(rnd() * pal.length)]));
  });
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  group.add(mesh);
}

/* --------------------------------------------------------------------------
   路灯、旗帜、云影动画与选中光环
   -------------------------------------------------------------------------- */
const lampGlowMat = new THREE.SpriteMaterial({
  map: makeGlowTexture(), color: 0xffd38a, transparent: true, opacity: 0,
  blending: THREE.AdditiveBlending, depthWrite: false, fog: false
});
function addStreetLamps(group, positions) {
  if (!positions.length) return;
  const poleMat = new THREE.MeshStandardMaterial({ color: '#3d4542', roughness: 0.7, metalness: 0.3 });
  const bulbMat = new THREE.MeshStandardMaterial({ color: '#f5f0de', roughness: 0.4, emissive: '#ffd27d', emissiveIntensity: 0 });
  emissives.push({ mat: bulbMat, vals: [0, 0.7, 3.4] });
  const poleGeo = new THREE.CylinderGeometry(0.11, 0.16, 7.4, 6);
  const armGeo = new THREE.BoxGeometry(1.6, 0.14, 0.16);
  const headGeo = new THREE.BoxGeometry(0.85, 0.2, 0.42);
  const poles = new THREE.InstancedMesh(poleGeo, poleMat, positions.length);
  const arms = new THREE.InstancedMesh(armGeo, poleMat, positions.length);
  const heads = new THREE.InstancedMesh(headGeo, bulbMat, positions.length);
  poles.castShadow = false; arms.castShadow = false; heads.castShadow = false;
  poles.frustumCulled = arms.frustumCulled = heads.frustumCulled = false;
  const glow = new THREE.Sprite(lampGlowMat);
  if (!glowSprites.length) glowSprites.push(glow);
  positions.forEach((p, i) => {
    const [x, z, dx = 1, dz = 0] = p;
    tempObj.position.set(x, 3.7, z); tempObj.rotation.set(0, 0, 0); tempObj.scale.set(1, 1, 1); tempObj.updateMatrix();
    poles.setMatrixAt(i, tempObj.matrix);
    tempObj.position.set(x + dx * 0.8, 7.3, z + dz * 0.8); tempObj.rotation.set(0, Math.atan2(-dz, dx), 0); tempObj.updateMatrix();
    arms.setMatrixAt(i, tempObj.matrix);
    tempObj.position.set(x + dx * 1.55, 7.2, z + dz * 1.55); tempObj.updateMatrix();
    heads.setMatrixAt(i, tempObj.matrix);
    if (dx !== 0 || dz !== 0) {
      const sp = new THREE.Sprite(lampGlowMat);
      sp.position.set(x + dx * 1.55, 7.1, z + dz * 1.55);
      sp.scale.set(8.5, 8.5, 1);
      group.add(sp);
    }
  });
  poles.instanceMatrix.needsUpdate = true; arms.instanceMatrix.needsUpdate = true; heads.instanceMatrix.needsUpdate = true;
  group.add(poles, arms, heads);
}

function makeFlagTexture() {
  const c = document.createElement('canvas'); c.width = 256; c.height = 160;
  const x = c.getContext('2d');
  x.fillStyle = '#d5281f'; x.fillRect(0, 0, 256, 160);
  const star = (cx, cy, r, rot = -Math.PI / 2) => {
    x.beginPath();
    for (let i = 0; i < 10; i++) {
      const rr = i % 2 === 0 ? r : r * 0.382;
      const a = rot + i * Math.PI / 5;
      const px = cx + Math.cos(a) * rr, py = cy + Math.sin(a) * rr;
      i ? x.lineTo(px, py) : x.moveTo(px, py);
    }
    x.closePath(); x.fillStyle = '#ffd83d'; x.fill();
  };
  star(46, 42, 22);
  star(82, 20, 7.5, -1.95); star(98, 36, 7.5, -1.75); star(98, 58, 7.5, -1.55); star(82, 74, 7.5, -1.35);
  return new THREE.CanvasTexture(c);
}
const flagTex = makeFlagTexture();
function addFlagPole(group, x, z, h, y0 = 0, withFlag = true) {
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.18, h, 8), new THREE.MeshStandardMaterial({ color: '#e8e6df', roughness: 0.5, metalness: 0.35 }));
  pole.position.set(x, y0 + h / 2, z); pole.castShadow = true; group.add(pole);
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.85, 0.5, 10), sharedMats.stone);
  base.position.set(x, y0 + 0.25, z); group.add(base);
  if (withFlag) {
    const geo = new THREE.PlaneGeometry(4.8, 3.0, 10, 3);
    geo.translate(2.4, 0, 0);
    const mat = new THREE.MeshStandardMaterial({ map: flagTex, side: THREE.DoubleSide, roughness: 0.85 });
    const flag = new THREE.Mesh(geo, mat);
    flag.position.set(x + 0.12, y0 + h - 2.0, z);
    flag.castShadow = false;
    const pivot = new THREE.Group();
    pivot.position.set(x + 0.12, y0 + h - 2.0, z);
    flag.position.set(0, 0, 0);
    pivot.add(flag);
    pivot.rotation.y = -0.5;
    group.add(pivot);
    flags.push({ mesh: flag, base: Float32Array.from(geo.attributes.position.array), phase: flags.length * 1.7 });
  }
}

const selectionRing = new THREE.Mesh(
  new THREE.RingGeometry(0.94, 1.0, 80),
  new THREE.MeshBasicMaterial({ color: 0xf3a66d, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false, fog: false })
);
selectionRing.rotation.x = -Math.PI / 2;
selectionRing.position.y = 1.1;
selectionRing.visible = false;
scene.add(selectionRing);

function updateSelectionRing(t) {
  const lm = activeCampus && state.selected ? activeCampus.landmarks.find(l => l.id === state.selected) : null;
  const targetOpacity = lm ? 0.88 : 0;
  selectionRing.material.opacity = lerp(selectionRing.material.opacity, targetOpacity, 0.12);
  if (lm) {
    const pulse = 1 + Math.sin(t * 2.6) * 0.035;
    selectionRing.position.set(lm.x, lm.ringY ?? 1.1, lm.z);
    selectionRing.scale.setScalar((lm.r || 40) * pulse);
    selectionRing.visible = true;
  } else if (selectionRing.material.opacity < 0.02) {
    selectionRing.visible = false;
  }
}

function updateFlags(t) {
  for (const f of flags) {
    const pos = f.mesh.geometry.attributes.position;
    const base = f.base;
    for (let i = 0; i < pos.count; i++) {
      const bx = base[i * 3], by = base[i * 3 + 1];
      const k = clamp(bx / 4.8, 0, 1);
      pos.setZ(i, Math.sin(bx * 1.5 - t * 4.2 + f.phase) * 0.42 * k * k);
      pos.setY(i, by - k * k * 0.12 + Math.sin(bx * 1.2 - t * 3.4 + f.phase) * 0.08 * k);
    }
    pos.needsUpdate = true;
    f.mesh.geometry.computeVertexNormals();
  }
}

function updateClouds(t, dt) {
  for (const c of cloudGroup.children) {
    c.position.x += c.userData.speed * dt * 1.6;
    if (c.position.x > 1500) c.position.x = -1500;
    c.position.y += Math.sin(t * 0.12 + c.userData.phase) * 0.012;
  }
}

/* ===== 02a_zibo_ground.js ===== */
/* ==========================================================================
   02A · 淄博校区：总图底图绘制
   ========================================================================== */

// 北侧在校门正对处外扩，纳入鲁泰大道、人行道与绿带，方便小游戏从校外出发
const ZIBO_BOUNDARY = [
  [-452, -318], [-164, -318], [-128, -338], [-104, -368], [164, -368],
  [184, -338], [218, -318], [416, -286], [408, 328], [-288, 324], [-316, 252], [-452, 252]
];

// 颐静湖：以图书馆为“岛”，水面自西、北、南三面环抱，东侧留出至善广场。
const ZIBO_LAKE = [
  [-192, -40], [-168, -82], [-124, -102], [-84, -94], [-54, -76], [-30, -94], [-6, -102],
  [18, -86], [34, -62], [24, -44], [30, -28], [56, -26], [84, -22], [88, -4],
  [88, 24], [88, 62], [90, 94], [98, 112], [88, 130], [56, 138], [22, 130],
  [-12, 122], [-42, 110], [-62, 82], [-74, 42], [-112, 28], [-152, 14], [-186, -6]
];

const ZIBO_LIB_CENTER = [30, 40];
const ZIBO_HILL = { x: -232, z: -38, r: 36, h: 11.5 };

function traceSmooth(ctx, pts, closed = false) {
  const n = pts.length;
  ctx.beginPath();
  if (closed) {
    const m0x = (pts[n - 1][0] + pts[0][0]) / 2, m0z = (pts[n - 1][1] + pts[0][1]) / 2;
    ctx.moveTo(m0x, m0z);
    for (let i = 0; i < n; i++) {
      const p = pts[i], q = pts[(i + 1) % n];
      ctx.quadraticCurveTo(p[0], p[1], (p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
    }
    ctx.closePath();
  } else {
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < n - 1; i++) {
      const p = pts[i], q = pts[i + 1];
      ctx.quadraticCurveTo(p[0], p[1], (p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
    }
    const last = pts[n - 1];
    ctx.lineTo(last[0], last[1]);
  }
}

function shapeFromXZ(pts) {
  const shape = new THREE.Shape();
  const n = pts.length;
  const mx0 = (pts[n - 1][0] + pts[0][0]) / 2, my0 = -(pts[n - 1][1] + pts[0][1]) / 2;
  shape.moveTo(mx0, my0);
  for (let i = 0; i < n; i++) {
    const p = pts[i], q = pts[(i + 1) % n];
    shape.quadraticCurveTo(p[0], -p[1], (p[0] + q[0]) / 2, -(p[1] + q[1]) / 2);
  }
  shape.closePath();
  return shape;
}

function drawGroundPolygon(ctx, pts, fill, stroke, lw = 2) {
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.closePath();
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.lineJoin = 'round'; ctx.stroke(); }
}

function roundRectPath(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawPlaza(ctx, x, z, w, d, opts = {}) {
  const { fill = '#ddd7c9', grid = 6, border = 'rgba(70,80,70,.16)', line = 'rgba(70,80,70,.10)' } = opts;
  ctx.fillStyle = fill;
  ctx.fillRect(x - w / 2, z - d / 2, w, d);
  if (grid) {
    ctx.strokeStyle = line; ctx.lineWidth = 0.35;
    ctx.beginPath();
    for (let gx = x - w / 2 + grid; gx < x + w / 2 - 0.5; gx += grid) {
      ctx.moveTo(gx, z - d / 2 + 1); ctx.lineTo(gx, z + d / 2 - 1);
    }
    for (let gz = z - d / 2 + grid; gz < z + d / 2 - 0.5; gz += grid) {
      ctx.moveTo(x - w / 2 + 1, gz); ctx.lineTo(x + w / 2 - 1, gz);
    }
    ctx.stroke();
  }
  if (border) { ctx.strokeStyle = border; ctx.lineWidth = 0.7; ctx.strokeRect(x - w / 2, z - d / 2, w, d); }
}

function drawLawnBlock(ctx, x, z, w, d, opts = {}) {
  const { fillA = '#9ccd6f', fillB = '#93c566', border = '#d9d2c2', bw = 3 } = opts;
  ctx.fillStyle = border;
  ctx.fillRect(x - w / 2 - bw, z - d / 2 - bw, w + bw * 2, d + bw * 2);
  ctx.fillStyle = fillA;
  ctx.fillRect(x - w / 2, z - d / 2, w, d);
  const horizontal = w >= d;
  const step = 5.5;
  ctx.fillStyle = fillB;
  if (horizontal) {
    for (let sx = x - w / 2; sx < x + w / 2; sx += step * 2) {
      const sw = Math.min(step, x + w / 2 - sx);
      ctx.fillRect(sx, z - d / 2, sw, d);
    }
  } else {
    for (let sz = z - d / 2; sz < z + d / 2; sz += step * 2) {
      const sd = Math.min(step, z + d / 2 - sz);
      ctx.fillRect(x - w / 2, sz, w, sd);
    }
  }
}

function drawPitch(ctx, cx, cz, length, width, horizontal) {
  ctx.save();
  ctx.translate(cx, cz);
  if (!horizontal) ctx.rotate(Math.PI / 2);
  const hl = length / 2, hw = width / 2;
  ctx.strokeStyle = 'rgba(255,255,255,.86)'; ctx.lineWidth = 0.38;
  ctx.strokeRect(-hl, -hw, length, width);
  ctx.beginPath(); ctx.moveTo(0, -hw); ctx.lineTo(0, hw); ctx.stroke();
  ctx.beginPath(); ctx.arc(0, 0, Math.min(7.5, width * 0.16), 0, TAU); ctx.stroke();
  ctx.beginPath(); ctx.arc(0, 0, 0.7, 0, TAU); ctx.fillStyle = 'rgba(255,255,255,.86)'; ctx.fill();
  const boxD = Math.min(15, length * 0.18), boxW = Math.min(26, width * 0.55);
  ctx.strokeRect(-hl, -boxW / 2, boxD, boxW);
  ctx.strokeRect(hl - boxD, -boxW / 2, boxD, boxW);
  const gD = Math.min(6, length * 0.08), gW = Math.min(13, width * 0.28);
  ctx.strokeRect(-hl, -gW / 2, gD, gW);
  ctx.strokeRect(hl - gD, -gW / 2, gD, gW);
  ctx.restore();
}

function drawTrack(ctx, cx, cz, rx, rz) {
  const r = Math.min(rx, rz);
  ctx.save();
  // 外圈塑胶跑道
  roundRectPath(ctx, cx - rx, cz - rz, rx * 2, rz * 2, r);
  ctx.fillStyle = '#bd5d49'; ctx.fill();
  ctx.strokeStyle = 'rgba(90,40,30,.35)'; ctx.lineWidth = 0.8; ctx.stroke();
  // 分道线
  const lanes = 6, laneW = Math.min(10.5, r * 0.28) / lanes;
  ctx.strokeStyle = 'rgba(255,255,255,.62)'; ctx.lineWidth = 0.32;
  for (let k = 1; k <= lanes; k++) {
    const inset = laneW * k;
    roundRectPath(ctx, cx - rx + inset, cz - rz + inset, (rx - inset) * 2, (rz - inset) * 2, Math.max(2, r - inset));
    ctx.stroke();
  }
  const trackW = laneW * lanes;
  roundRectPath(ctx, cx - rx + trackW, cz - rz + trackW, (rx - trackW) * 2, (rz - trackW) * 2, Math.max(2, r - trackW));
  ctx.fillStyle = '#79b15c'; ctx.fill();
  // 草坪条纹
  ctx.save();
  roundRectPath(ctx, cx - rx + trackW, cz - rz + trackW, (rx - trackW) * 2, (rz - trackW) * 2, Math.max(2, r - trackW));
  ctx.clip();
  ctx.fillStyle = 'rgba(255,255,255,.055)';
  if (rx <= rz) {
    for (let xx = cx - rx; xx < cx + rx; xx += 10) ctx.fillRect(xx, cz - rz, 5, rz * 2);
  } else {
    for (let zz = cz - rz; zz < cz + rz; zz += 10) ctx.fillRect(cx - rx, zz, rx * 2, 5);
  }
  ctx.restore();
  // 足球场
  const horizontal = rx > rz;
  const shortHalf = Math.min(rx, rz) - trackW;
  const longHalf = Math.max(rx, rz) - trackW;
  const width = shortHalf * 2 - 3;
  const length = Math.min(longHalf * 2 - 8, width * 1.72);
  drawPitch(ctx, cx, cz, length, width, horizontal);
  ctx.restore();
}

function drawCourt(ctx, cx, cz, w, d, rot, color, type = 'basket') {
  ctx.save();
  ctx.translate(cx, cz);
  ctx.rotate(rot || 0);
  ctx.fillStyle = color;
  ctx.fillRect(-w / 2, -d / 2, w, d);
  ctx.strokeStyle = 'rgba(255,255,255,.82)'; ctx.lineWidth = 0.34;
  ctx.strokeRect(-w / 2 + 0.8, -d / 2 + 0.8, w - 1.6, d - 1.6);
  if (type === 'basket') {
    ctx.beginPath(); ctx.moveTo(0, -d / 2 + 0.8); ctx.lineTo(0, d / 2 - 0.8); ctx.stroke();
    ctx.beginPath(); ctx.arc(0, 0, Math.min(w, d) * 0.17, 0, TAU); ctx.stroke();
    ctx.strokeRect(-w / 2 + 0.8, -d * 0.17, w * 0.22, d * 0.34);
    ctx.strokeRect(w / 2 - 0.8 - w * 0.22, -d * 0.17, w * 0.22, d * 0.34);
    ctx.beginPath(); ctx.arc(-w / 2 + 0.8 + w * 0.22, 0, Math.min(w, d) * 0.11, -Math.PI / 2, Math.PI / 2); ctx.stroke();
    ctx.beginPath(); ctx.arc(w / 2 - 0.8 - w * 0.22, 0, Math.min(w, d) * 0.11, Math.PI / 2, Math.PI * 1.5); ctx.stroke();
  } else {
    ctx.beginPath(); ctx.moveTo(-w / 2 + 0.8, 0); ctx.lineTo(w / 2 - 0.8, 0); ctx.stroke();
    ctx.strokeRect(-w / 2 + 2.2, -d / 2 + 2.2, w - 4.4, d - 4.4);
    ctx.strokeRect(-w / 2 + 0.8, -d * 0.2, w * 0.16, d * 0.4);
    ctx.strokeRect(w / 2 - 0.8 - w * 0.16, -d * 0.2, w * 0.16, d * 0.4);
  }
  ctx.restore();
}

function drawZiboGround(group) {
  const W = 4096, H = 3136, S = 3.2;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.setTransform(S, 0, 0, S, 640 * S, 490 * S);
  const ext = { x: -640, z: -490, w: 1280, h: 980 };
  const rnd = seeded(91207);

  // 外围田野底色与拼布肌理
  ctx.fillStyle = '#7d9b64';
  ctx.fillRect(ext.x, ext.z, ext.w, ext.h);
  const fieldCols = ['#7b9a61', '#84a36b', '#8fa973', '#76935d', '#9aad7a', '#819f68', '#8ca46d'];
  for (let i = 0; i < 90; i++) {
    ctx.fillStyle = fieldCols[Math.floor(rnd() * fieldCols.length)];
    ctx.globalAlpha = 0.45 + rnd() * 0.3;
    const fx = ext.x + rnd() * ext.w - 100, fz = ext.z + rnd() * ext.h - 60;
    ctx.fillRect(fx, fz, 80 + rnd() * 240, 45 + rnd() * 130);
  }
  ctx.globalAlpha = 1;
  ctx.strokeStyle = 'rgba(60,86,52,.18)'; ctx.lineWidth = 1.2;
  for (let i = 0; i < 14; i++) {
    const fx = ext.x + 40 + i * 92 + (rnd() - 0.5) * 24;
    ctx.beginPath(); ctx.moveTo(fx, ext.z); ctx.lineTo(fx + (rnd() - 0.5) * 60, ext.z + ext.h); ctx.stroke();
  }

  // 校园红线内绿地
  ctx.save();
  ctx.shadowColor = 'rgba(24,50,26,.35)'; ctx.shadowBlur = 28; ctx.shadowOffsetY = 6;
  drawGroundPolygon(ctx, ZIBO_BOUNDARY, '#9fc57f', null);
  ctx.restore();
  drawGroundPolygon(ctx, ZIBO_BOUNDARY, null, '#5d7f55', 3.4);
  ctx.save();
  drawGroundPolygon(ctx, ZIBO_BOUNDARY, null);
  ctx.clip();
  // 内部草地明暗斑块
  for (let i = 0; i < 46; i++) {
    ctx.fillStyle = i % 2 ? 'rgba(255,255,255,.045)' : 'rgba(40,86,36,.045)';
    ctx.beginPath();
    ctx.ellipse(-420 + rnd() * 800, -290 + rnd() * 600, 24 + rnd() * 60, 16 + rnd() * 38, rnd() * 3, 0, TAU);
    ctx.fill();
  }

  // 湖水底图（3D 水面之下）
  traceSmooth(ctx, ZIBO_LAKE.map(([x, z]) => [x, z]), true);
  ctx.fillStyle = '#5689a6'; ctx.fill();
  ctx.strokeStyle = '#d6d0c1'; ctx.lineWidth = 2.4; ctx.stroke();

  // 图书馆岛台与沿湖铺装
  drawPlaza(ctx, 30, 40, 134, 114, { fill: '#d2ccbe', grid: 6, border: 'rgba(52,64,54,.28)' });

  // 广场
  drawPlaza(ctx, 118, 42, 48, 86, { fill: '#dfd9ca', grid: 6 });
  drawPlaza(ctx, 324, 48, 104, 76, { fill: '#ded8c9', grid: 8 });
  drawPlaza(ctx, 30, -272, 58, 50, { fill: '#ddd7c8', grid: 6 });
  drawPlaza(ctx, 29, 286, 48, 52, { fill: '#ddd7c8', grid: 6 });
  drawPlaza(ctx, -418, -202, 44, 52, { fill: '#ddd7c8', grid: 6 });
  drawPlaza(ctx, -288, 48, 96, 92, { fill: 'rgba(218,212,198,.55)', grid: 0, border: null });
  ctx.beginPath(); ctx.arc(-288, 48, 46, 0, TAU); ctx.fillStyle = '#d8d2c4'; ctx.fill();
  ctx.strokeStyle = 'rgba(62,74,64,.22)'; ctx.lineWidth = 0.8; ctx.stroke();
  // 明德广场中心圆形纹样
  ctx.beginPath(); ctx.arc(322, 48, 21, 0, TAU); ctx.strokeStyle = 'rgba(92,100,88,.3)'; ctx.lineWidth = 1; ctx.stroke();
  ctx.beginPath(); ctx.arc(322, 48, 13, 0, TAU); ctx.stroke();

  // 中央礼仪草坪：先铺浅色步道底，再布置三块草坪
  ctx.fillStyle = '#dcd5c5';
  ctx.fillRect(140, 2, 126, 72);
  ctx.strokeStyle = 'rgba(70,80,70,.14)'; ctx.lineWidth = 0.5;
  for (let gx = 140; gx <= 266; gx += 7) { ctx.beginPath(); ctx.moveTo(gx, 2); ctx.lineTo(gx, 74); ctx.stroke(); }
  for (let gz = 2; gz <= 74; gz += 7) { ctx.beginPath(); ctx.moveTo(140, gz); ctx.lineTo(266, gz); ctx.stroke(); }
  drawLawnBlock(ctx, 160.5, 38, 32, 58, { bw: 0 });
  drawLawnBlock(ctx, 202, 38, 34, 58, { bw: 0 });
  drawLawnBlock(ctx, 243.5, 38, 32, 58, { bw: 0 });

  // 北轴线草坪
  ctx.fillStyle = '#d7d0bf';
  ctx.fillRect(8, -244, 44, 132);
  drawLawnBlock(ctx, 30, -219, 36, 34, { bw: 0 });
  drawLawnBlock(ctx, 30, -175, 36, 34, { bw: 0 });
  drawLawnBlock(ctx, 30, -133, 36, 34, { bw: 0 });

  // 道路网络
  roads = [
    { w: 11, center: true, pts: [[-427, -294], [-260, -296], [-80, -292], [120, -283], [388, -270], [385, -90], [384, 90], [383, 296], [220, 302], [29, 308], [-150, 303], [-280, 298], [-318, 246], [-426, 238], [-436, 60], [-435, -120], [-427, -294]] },
    { w: 11, center: true, pts: [[-432, -208], [-390, -196], [-340, -168], [-290, -138], [-232, -121], [-150, -114], [-62, -114], [-20, -112], [8, -101], [36, -84], [80, -82], [140, -80], [240, -80], [384, -80]] },
    { w: 10, center: true, pts: [[-435, 154], [-330, 154], [-220, 154], [-80, 154], [40, 154], [140, 154], [250, 154], [383, 154]] },
    { w: 10, center: true, pts: [[-264, -286], [-264, -150], [-265, -40], [-264, 66], [-264, 160], [-264, 300]] },
    { w: 9, center: false, pts: [[-192, 154], [-192, 228], [-192, 300]] },
    { w: 9, center: false, pts: [[-92, 154], [-92, 228], [-92, 300]] },
    { w: 9, center: false, pts: [[29, 154], [29, 230], [29, 306]] },
    { w: 10, center: false, pts: [[150, -286], [150, -200], [150, -110], [146, -82]] },
    { w: 9, center: true, pts: [[284, -80], [284, -10], [284, 70], [284, 154]] },
    { w: 10, center: false, pts: [[30, -312], [30, -290]] },
    { w: 10, center: false, pts: [[420, 52], [384, 52]] },
    { w: 10, center: false, pts: [[-458, -208], [-432, -208]] }
  ];
  // 支路：东区行政/实验楼前、西区生活区
  roads.push({ w: 8, center: false, pts: [[284, -30], [336, -30]] });
  roads.push({ w: 8, center: false, pts: [[284, 97], [336, 97]] });
  roads.push({ w: 8, center: false, pts: [[-426, 238], [-360, 238]] });
  roads.push({ w: 8, center: false, pts: [[-232, -264], [-232, -244]] });
  roads.push({ w: 8, center: false, pts: [[150, 154], [150, 295]] });
  // 北门外城市干道（鲁泰大道）：纳入路网数据，用于避树与小地图显示
  roads.push({ w: 46, center: false, avenue: true, pts: [[-480, -338], [440, -338]] });

  for (const rd of roads) {
    ctx.save();
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    traceSmooth(ctx, rd.pts, false);
    ctx.strokeStyle = '#d3ccbd'; ctx.lineWidth = rd.w + 4.4; ctx.stroke();
    traceSmooth(ctx, rd.pts, false);
    ctx.strokeStyle = '#5e6467'; ctx.lineWidth = rd.w; ctx.stroke();
    traceSmooth(ctx, rd.pts, false);
    ctx.strokeStyle = 'rgba(255,255,255,.075)'; ctx.lineWidth = rd.w * 0.28; ctx.stroke();
    if (rd.center) {
      traceSmooth(ctx, rd.pts, false);
      ctx.strokeStyle = 'rgba(238,231,210,.72)'; ctx.lineWidth = 0.5; ctx.setLineDash([4.2, 6.5]); ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  // 环湖慢跑道（砖红）
  const jogPaths = [
    [[-184, 12], [-174, 62], [-142, 100], [-98, 126], [-46, 143], [18, 150], [72, 151], [108, 139]],
    [[-186, -36], [-160, -84], [-116, -114], [-64, -121], [-18, -120], [14, -102]]
  ];
  for (const jp of jogPaths) {
    ctx.save(); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    traceSmooth(ctx, jp, false); ctx.strokeStyle = 'rgba(80,40,34,.25)'; ctx.lineWidth = 4.8; ctx.stroke();
    traceSmooth(ctx, jp, false); ctx.strokeStyle = '#b66454'; ctx.lineWidth = 3.7; ctx.stroke();
    traceSmooth(ctx, jp, false); ctx.strokeStyle = 'rgba(255,255,255,.22)'; ctx.lineWidth = 0.35; ctx.stroke();
    ctx.restore();
  }

  // 步行小径
  const paths = [
    [[-230, -98], [-194, -116], [-152, -108], [-102, -122], [-56, -124], [-12, -117], [20, -96]],
    [[-198, 4], [-201, -28], [-220, -54], [-244, -60], [-263, -40], [-268, -12], [-252, 12]],
    [[-244, 54], [-222, 54], [-202, 52]],
    [[-200, 72], [-186, 98], [-160, 118], [-132, 136]],
    [[-272, 102], [-252, 113], [-232, 122], [-210, 128], [-190, 136]],
    [[-252, 12], [-244, -10], [-226, -28]],
    [[94, 120], [102, 138], [112, 150]],
    [[54, -246], [30, -246]],
    [[8, -246], [30, -246]]
  ];
  for (const p of paths) {
    ctx.save(); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    traceSmooth(ctx, p, false); ctx.strokeStyle = 'rgba(80,88,74,.22)'; ctx.lineWidth = 3.2; ctx.stroke();
    traceSmooth(ctx, p, false); ctx.strokeStyle = '#d8cfbc'; ctx.lineWidth = 2.5; ctx.stroke();
    ctx.restore();
  }
  // 流溪花径的卵石与景石底色
  const pebbles = [[-268, 100], [-258, 107], [-247, 111], [-236, 118], [-225, 124], [-214, 127], [-202, 132], [-192, 138]];
  for (let i = 0; i < pebbles.length; i++) {
    const [px, pz] = pebbles[i];
    ctx.fillStyle = i % 2 ? '#c9c3b6' : '#b8b3a8';
    ctx.beginPath(); ctx.ellipse(px, pz, 5.5 + (i % 3), 3.4 + (i % 2), i * 0.7, 0, TAU); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.22)';
    ctx.beginPath(); ctx.ellipse(px - 1.6, pz - 1.0, 1.6, 0.9, 0, 0, TAU); ctx.fill();
  }

  // 运动场地
  drawTrack(ctx, 360, -188, 38, 60);
  drawTrack(ctx, -424, -60, 28, 48);
  // 第三运动场东侧球类区
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 2; col++) {
      drawCourt(ctx, -386 + col * 21, -96 + row * 24, 14, 20, 0, col === 0 ? '#4f8b8a' : '#b0614e', row % 2 ? 'basket' : 'volley');
    }
  }
  // 西南球类区
  for (let i = 0; i < 4; i++) drawCourt(ctx, -336, 102 + i * 23.5, 16, 21, 0, i % 2 ? '#b05f4d' : '#4f8b8a', 'basket');
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 2; col++) {
      drawCourt(ctx, -352 + col * 24, 200 + row * 23, 17, 20.5, 0, col === 0 ? '#558c6c' : '#4f8a89', 'basket');
    }
  }
  // 第一运动场西侧看台底色
  ctx.fillStyle = '#cfc9bc';
  ctx.fillRect(312, -230, 8, 84);

  ctx.restore(); // end clip

  // 校外环路与校门连接
  ctx.save();
  ctx.lineCap = 'butt';
  ctx.strokeStyle = '#cdc6b8'; ctx.lineWidth = 15; traceSmooth(ctx, [[-500, 354], [-300, 354], [0, 354], [300, 354], [480, 348]], false); ctx.stroke();
  ctx.strokeStyle = '#5c6265'; ctx.lineWidth = 11; traceSmooth(ctx, [[-500, 354], [-300, 354], [0, 354], [300, 354], [480, 348]], false); ctx.stroke();
  ctx.strokeStyle = '#5c6265'; ctx.lineWidth = 12;
  ctx.beginPath(); ctx.moveTo(420, 52); ctx.lineTo(470, 52); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(29, 308); ctx.lineTo(29, 354); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(-458, -208); ctx.lineTo(-505, -208); ctx.stroke();
  ctx.restore();

  // 北侧城市干道 · 鲁泰大道（横贯北门外：人行道 + 双向六车道 + 中央绿化带 + 斑马线）
  ctx.save();
  ctx.fillStyle = '#c9c3b5'; ctx.fillRect(-640, -361, 1280, 7);      // 北侧人行道
  ctx.fillRect(-640, -322, 1280, 6);                               // 南侧人行道
  ctx.fillStyle = '#5b6164'; ctx.fillRect(-640, -354, 1280, 32);    // 车行道
  ctx.fillStyle = '#8fb375'; ctx.fillRect(-640, -342, 1280, 8);     // 中央绿化带
  ctx.fillStyle = 'rgba(255,255,255,.08)'; ctx.fillRect(-640, -342, 1280, 1.1);
  // 路缘石与车道线
  ctx.fillStyle = '#d9d3c6';
  ctx.fillRect(-640, -354.5, 1280, 0.7); ctx.fillRect(-640, -322.4, 1280, 0.7);
  ctx.fillStyle = 'rgba(240,235,220,.72)';
  for (let x = -640; x < 640; x += 10) {
    for (const zz of [-325.9, -330.1, -345.9, -350.1]) {
      if (Math.abs(x + 3.5 - 30) < 6.5) continue;
      ctx.fillRect(x, zz - 0.18, 5.4, 0.36);
    }
  }
  ctx.fillRect(-640, -333.4, 1280, 0.32); ctx.fillRect(-640, -342.6, 1280, 0.32);
  ctx.fillRect(-640, -353.2, 1280, 0.32); ctx.fillRect(-640, -322.9, 1280, 0.32);
  // 校门正对处斑马线
  ctx.fillStyle = 'rgba(246,242,230,.92)';
  for (let zz = -332.9; zz < -322.9; zz += 1.15) ctx.fillRect(26.2, zz, 7.6, 0.56);
  for (let zz = -352.9; zz < -342.9; zz += 1.15) ctx.fillRect(26.2, zz, 7.6, 0.56);
  ctx.restore();

  // 总图边缘的淡淡草地压边
  ctx.strokeStyle = 'rgba(60,90,55,.16)'; ctx.lineWidth = 5;
  ctx.strokeRect(ext.x + 3, ext.z + 3, ext.w - 6, ext.h - 6);

  const tex = canvasTexture(c, true);
  tex.anisotropy = MAX_ANISO;
  const geo = new THREE.PlaneGeometry(1280, 980);
  const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 1, metalness: 0 });
  applyGroundDetailShader(mat, makeGroundDetailTexture());
  const mesh = new THREE.Mesh(geo, mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(0, 0, 0);
  mesh.receiveShadow = true;
  group.add(mesh);

  // 远处大地（共用高清草地纹理，消除大面积纯色）
  const hGeo = new THREE.PlaneGeometry(5200, 5200);
  const hUv = hGeo.attributes.uv;
  for (let i = 0; i < hUv.count; i++) hUv.setXY(i, hUv.getX(i) * 460, hUv.getY(i) * 460);
  const horizon = new THREE.Mesh(hGeo, new THREE.MeshStandardMaterial({ map: getZiboGroundTiles().grass, color: '#e2e8d4', roughness: 1 }));
  horizon.rotation.x = -Math.PI / 2;
  horizon.position.set(0, -0.55, 0);
  group.add(horizon);

  // 高清铺装、路网、草坪与运动场地
  buildZiboGroundDetail(group);
}

/* ==========================================================================
   02A-2 · 地面高清细节：可平铺草地 / 铺装 / 沥青 + 实体路网与场地
   ========================================================================== */

function applyGroundDetailShader(mat, detailTex) {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uGroundDetail = { value: detailTex };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGroundWPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGroundWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGroundWPos;\nuniform sampler2D uGroundDetail;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        float gdFine = texture2D(uGroundDetail, vGroundWPos.xz / 6.0).r;
        float gdMicro = texture2D(uGroundDetail, vGroundWPos.xz / 1.65 + vec2(0.13, 0.71)).g;
        float gdMacro = texture2D(uGroundDetail, vGroundWPos.xz / 26.0 + vec2(0.37, 0.61)).b;
        float gMix = gdFine * 0.46 + gdMicro * 0.34 + gdMacro * 0.20;
        float gDetail = 0.72 + gMix * 0.56;
        float gGreen = smoothstep(0.015, 0.095, diffuseColor.g - diffuseColor.r);
        vec3 gTint = mix(vec3(1.0), vec3(1.0 + (gdFine - 0.5) * 0.18, 1.0 + (gdFine - 0.5) * 0.05, 1.0 - (gdFine - 0.5) * 0.14), gGreen);
        diffuseColor.rgb *= mix(vec3(1.0), vec3(gDetail) * gTint, mix(0.3, 1.0, gGreen));
      `);
  };
  mat.customProgramCacheKey = () => 'zibo-ground-detail-v2';
}

function makeGroundDetailTexture() {
  const N = 512;
  const c = document.createElement('canvas'); c.width = c.height = N;
  const x = c.getContext('2d');
  const img = x.createImageData(N, N);
  const data = img.data;
  const lat = (ix, iy, per, seed) => {
    const px = ((ix % per) + per) % per, py = ((iy % per) + per) % per;
    let n = Math.imul(px + 1, 374761393) ^ Math.imul(py + 1, 668265263) ^ Math.imul(seed + 31, 1274126177);
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  };
  const vn = (u, v, per, seed) => {
    const gx = u * per, gy = v * per;
    const x0 = Math.floor(gx), y0 = Math.floor(gy);
    const fx = gx - x0, fy = gy - y0;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const a = lat(x0, y0, per, seed), b = lat(x0 + 1, y0, per, seed);
    const c2 = lat(x0, y0 + 1, per, seed), d2 = lat(x0 + 1, y0 + 1, per, seed);
    return a + (b - a) * sx + (c2 - a) * sy + (a - b - c2 + d2) * sx * sy;
  };
  for (let py = 0; py < N; py++) {
    const v = py / N;
    for (let px = 0; px < N; px++) {
      const u = px / N;
      const n1 = vn(u, v, 10, 1), n2 = vn(u, v, 28, 2), n3 = vn(u, v, 64, 3), n4 = vn(u, v, 160, 4);
      const fine = lat(px, py, N, 9) - 0.5;
      let val = 0.5 + (n1 - 0.5) * 0.36 + (n2 - 0.5) * 0.28 + (n3 - 0.5) * 0.22 + (n4 - 0.5) * 0.16 + fine * 0.12;
      val = clamp(0.5 + (val - 0.5) * 3.6, 0.03, 0.97);
      const warm = (vn(u, v, 18, 11) - 0.5) * 0.06;
      const i = (py * N + px) * 4;
      data[i] = clamp(val + warm, 0, 1) * 255;
      data[i + 1] = clamp(val, 0, 1) * 255;
      data[i + 2] = clamp(val - warm * 0.8, 0, 1) * 255;
      data[i + 3] = 255;
    }
  }
  x.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.NoColorSpace;
  t.anisotropy = MAX_ANISO;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  return t;
}

function makeZiboGrassTileTexture() {
  const N = 512;
  const c = document.createElement('canvas'); c.width = c.height = N;
  const x = c.getContext('2d');
  const rnd = seeded(73019);
  x.fillStyle = '#87ad66'; x.fillRect(0, 0, N, N);
  // 大尺度色斑（四方连续）
  const blots = [[166, 196, 118], [62, 108, 50], [148, 182, 98], [201, 214, 142], [74, 122, 60]];
  for (let i = 0; i < 74; i++) {
    const bx = rnd() * N, by = rnd() * N, br = 24 + rnd() * 58;
    const col = blots[(rnd() * blots.length) | 0];
    const g = x.createRadialGradient(bx, by, 0, bx, by, br);
    g.addColorStop(0, `rgba(${col[0]},${col[1]},${col[2]},${0.05 + rnd() * 0.065})`);
    g.addColorStop(1, `rgba(${col[0]},${col[1]},${col[2]},0)`);
    for (const ox of [-N, 0, N]) for (const oy of [-N, 0, N]) {
      if (bx + ox + br < 0 || bx + ox - br > N || by + oy + br < 0 || by + oy - br > N) continue;
      x.fillStyle = g; x.beginPath(); x.arc(bx + ox, by + oy, br, 0, TAU); x.fill();
    }
  }
  // 草叶细纹
  const blades = ['#759b58', '#9ec77c', '#acd189', '#6b9151', '#b9d797', '#83a963', '#92ba70'];
  x.lineCap = 'round';
  for (let i = 0; i < 3000; i++) {
    const bx = rnd() * N, by = rnd() * N, len = 2.5 + rnd() * 6.5;
    const ang = -Math.PI / 2 + (rnd() - 0.5) * 1.45;
    x.strokeStyle = blades[(rnd() * blades.length) | 0];
    x.globalAlpha = 0.14 + rnd() * 0.3;
    x.lineWidth = 0.7 + rnd() * 1.6;
    const dx = Math.cos(ang) * len, dy = Math.sin(ang) * len;
    const put = (ox, oy) => { x.beginPath(); x.moveTo(bx + ox, by + oy); x.lineTo(bx + ox + dx, by + oy + dy); x.stroke(); };
    put(0, 0);
    if (bx < 16) put(N, 0); else if (bx > N - 16) put(-N, 0);
    if (by < 16) put(0, N); else if (by > N - 16) put(0, -N);
    if (bx < 16 && by < 16) put(N, N); else if (bx < 16 && by > N - 16) put(N, -N);
    else if (bx > N - 16 && by < 16) put(-N, N); else if (bx > N - 16 && by > N - 16) put(-N, -N);
  }
  x.globalAlpha = 1;
  // 细碎亮点 / 枯草点
  for (let i = 0; i < 1600; i++) {
    const bright = rnd() < 0.62;
    x.fillStyle = bright ? 'rgba(206,224,158,.55)' : 'rgba(66,94,48,.5)';
    x.globalAlpha = 0.1 + rnd() * 0.16;
    x.fillRect(rnd() * N, rnd() * N, 1 + rnd() * 1.4, 1 + rnd() * 1.4);
  }
  x.globalAlpha = 1;
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = MAX_ANISO;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  return t;
}

function makeZiboPavingTileTexture() {
  const N = 512, cells = 4, cs = N / cells;
  const c = document.createElement('canvas'); c.width = c.height = N;
  const x = c.getContext('2d');
  const rnd = seeded(88423);
  x.fillStyle = '#ded8c9'; x.fillRect(0, 0, N, N);
  for (let r = 0; r < cells; r++) {
    for (let k = 0; k < cells; k++) {
      const tone = Math.round((rnd() - 0.5) * 15);
      x.fillStyle = `rgb(${222 + tone}, ${216 + tone}, ${202 + Math.round(tone * 0.88)})`;
      x.fillRect(k * cs + 1.2, r * cs + 1.2, cs - 2.4, cs - 2.4);
      // 石板内部轻微水磨石颗粒
      for (let s = 0; s < 34; s++) {
        const sx = k * cs + 4 + rnd() * (cs - 8), sy = r * cs + 4 + rnd() * (cs - 8);
        x.fillStyle = rnd() < 0.5 ? 'rgba(98,94,84,.12)' : 'rgba(255,253,247,.2)';
        x.fillRect(sx, sy, 1 + rnd() * 1.6, 1 + rnd() * 1.4);
      }
    }
  }
  // 板缝 + 高光倒角
  x.strokeStyle = 'rgba(92, 88, 78, 0.34)'; x.lineWidth = 2.4;
  for (let k = 0; k <= cells; k++) {
    const p = k * cs;
    x.beginPath(); x.moveTo(p, 0); x.lineTo(p, N); x.stroke();
    x.beginPath(); x.moveTo(0, p); x.lineTo(N, p); x.stroke();
  }
  x.strokeStyle = 'rgba(255, 255, 250, 0.28)'; x.lineWidth = 1.1;
  for (let k = 0; k <= cells; k++) {
    const p = k * cs + 1.9;
    x.beginPath(); x.moveTo(p, 0); x.lineTo(p, N); x.stroke();
    x.beginPath(); x.moveTo(0, p); x.lineTo(N, p); x.stroke();
  }
  // 整体细砂
  for (let i = 0; i < 1300; i++) {
    x.fillStyle = rnd() < 0.5 ? 'rgba(90,86,76,.1)' : 'rgba(255,255,248,.14)';
    x.fillRect(rnd() * N, rnd() * N, 1.2, 1.2);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = MAX_ANISO;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  return t;
}

function makeZiboAsphaltTileTexture() {
  const N = 512;
  const c = document.createElement('canvas'); c.width = c.height = N;
  const x = c.getContext('2d');
  const rnd = seeded(43117);
  x.fillStyle = '#5d6366'; x.fillRect(0, 0, N, N);
  // 大块深浅磨痕
  for (let i = 0; i < 26; i++) {
    const bx = rnd() * N, by = rnd() * N, br = 36 + rnd() * 90;
    const light = rnd() > 0.5;
    const g = x.createRadialGradient(bx, by, 0, bx, by, br);
    g.addColorStop(0, light ? 'rgba(160,168,170,.07)' : 'rgba(18,22,24,.09)');
    g.addColorStop(1, light ? 'rgba(160,168,170,0)' : 'rgba(18,22,24,0)');
    x.fillStyle = g; x.beginPath(); x.arc(bx, by, br, 0, TAU); x.fill();
  }
  // 轮迹纵向淡痕
  for (const xx of [76, 170, 322, 426]) {
    const g = x.createLinearGradient(xx - 34, 0, xx + 34, 0);
    g.addColorStop(0, 'rgba(24,28,30,0)'); g.addColorStop(0.5, 'rgba(24,28,30,.08)'); g.addColorStop(1, 'rgba(24,28,30,0)');
    x.fillStyle = g; x.fillRect(xx - 34, 0, 68, N);
  }
  // 骨料颗粒
  for (let i = 0; i < 5200; i++) {
    const bx = rnd() * N, by = rnd() * N, s = 0.7 + rnd() * 1.7;
    const v = 86 + Math.round(rnd() * 76);
    x.fillStyle = `rgba(${v},${v + 4},${v + 5},${0.12 + rnd() * 0.16})`;
    x.fillRect(bx, by, s, s);
    if (bx < 2) x.fillRect(bx + N, by, s, s);
    if (by < 2) x.fillRect(bx, by + N, s, s);
  }
  // 细小裂纹与砂砾
  x.strokeStyle = 'rgba(28,32,34,.22)'; x.lineWidth = 0.8;
  for (let i = 0; i < 4; i++) {
    let px = 40 + rnd() * 420, py = rnd() * N;
    x.beginPath(); x.moveTo(px, py);
    for (let k = 0; k < 5; k++) { px += (rnd() - 0.5) * 26; py += 16 + rnd() * 24; x.lineTo(px, py); }
    x.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = MAX_ANISO;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  return t;
}

function makeLawnStripeTexture() {
  const c = document.createElement('canvas'); c.width = 128; c.height = 256;
  const x = c.getContext('2d');
  x.clearRect(0, 0, 128, 256);
  x.fillStyle = 'rgba(255,255,255,0.085)'; x.fillRect(0, 0, 128, 128);
  x.fillStyle = 'rgba(22,52,20,0.08)'; x.fillRect(0, 128, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = MAX_ANISO;
  return t;
}

let _ziboTiles = null;
function getZiboGroundTiles() {
  if (_ziboTiles) return _ziboTiles;
  _ziboTiles = {
    grass: makeZiboGrassTileTexture(),
    paving: makeZiboPavingTileTexture(),
    asphalt: makeZiboAsphaltTileTexture(),
    stripes: makeLawnStripeTexture()
  };
  return _ziboTiles;
}

function addGroundPlane(group, w, d, mat, x, z, y, tileX = 4, tileY = null, rotY = 0) {
  const geo = new THREE.PlaneGeometry(w, d);
  const ty = tileY == null ? tileX : tileY;
  const uv = geo.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * w / tileX, uv.getY(i) * d / ty);
  geo.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, y, z);
  mesh.rotation.y = rotY;
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  group.add(mesh);
  return mesh;
}

function addGroundCircle(group, r, mat, x, z, y, tile = 4, seg = 64) {
  const geo = new THREE.CircleGeometry(r, seg);
  const uv = geo.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * r * 2 / tile, uv.getY(i) * r * 2 / tile);
  geo.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, y, z);
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  group.add(mesh);
  return mesh;
}

// 按与总图一致的二次曲线采样折线（控制点与中点规则同 traceSmooth）
function sampleSmoothPath(pts, closed = false, spacing = 2.3) {
  const out = [];
  const pushQuad = (x0, z0, cx, cz, x1, z1) => {
    const len = Math.hypot(cx - x0, cz - z0) + Math.hypot(x1 - cx, z1 - cz);
    const n = Math.max(2, Math.ceil(len / spacing));
    for (let k = out.length ? 1 : 0; k <= n; k++) {
      const t = k / n, mt = 1 - t;
      out.push([mt * mt * x0 + 2 * mt * t * cx + t * t * x1, mt * mt * z0 + 2 * mt * t * cz + t * t * z1]);
    }
  };
  const pushLine = (x0, z0, x1, z1) => {
    const len = Math.hypot(x1 - x0, z1 - z0);
    const n = Math.max(1, Math.ceil(len / spacing));
    for (let k = out.length ? 1 : 0; k <= n; k++) {
      const t = k / n;
      out.push([x0 + (x1 - x0) * t, z0 + (z1 - z0) * t]);
    }
  };
  const n = pts.length;
  if (closed) {
    const s0 = [(pts[n - 1][0] + pts[0][0]) / 2, (pts[n - 1][1] + pts[0][1]) / 2];
    out.push(s0);
    for (let i = 0; i < n; i++) {
      const p = pts[i], q = pts[(i + 1) % n];
      const s = out[out.length - 1];
      pushQuad(s[0], s[1], p[0], p[1], (p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
    }
  } else {
    out.push([pts[0][0], pts[0][1]]);
    for (let i = 1; i < n - 1; i++) {
      const p = pts[i], q = pts[i + 1];
      const s = out[out.length - 1];
      pushQuad(s[0], s[1], p[0], p[1], (p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
    }
    const s = out[out.length - 1], last = pts[n - 1];
    pushLine(s[0], s[1], last[0], last[1]);
  }
  return out;
}

function makeRibbonGeometry(samples, width, y, tile) {
  const pos = [], uv = [], norm = [], idx = [];
  let dist = 0;
  const hw = width / 2;
  for (let i = 0; i < samples.length; i++) {
    const p = samples[i];
    const prev = samples[Math.max(0, i - 1)], next = samples[Math.min(samples.length - 1, i + 1)];
    let tx = next[0] - prev[0], tz = next[1] - prev[1];
    const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
    const nx = -tz, nz = tx;
    if (i > 0) dist += Math.hypot(p[0] - samples[i - 1][0], p[1] - samples[i - 1][1]);
    pos.push(p[0] + nx * hw, y, p[1] + nz * hw, p[0] - nx * hw, y, p[1] - nz * hw);
    norm.push(0, 1, 0, 0, 1, 0);
    uv.push(0, dist / tile, width / tile, dist / tile);
    if (i < samples.length - 1) {
      const a = i * 2;
      idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  return geo;
}

function makeDashedLineGeometry(samples, dash, gap, width, y, phase = 2.2) {
  const cum = [0];
  for (let i = 1; i < samples.length; i++) cum.push(cum[i - 1] + Math.hypot(samples[i][0] - samples[i - 1][0], samples[i][1] - samples[i - 1][1]));
  const total = cum[cum.length - 1];
  if (total < dash + 2) return null;
  const at = (s) => {
    s = clamp(s, 0, total);
    let i = 0;
    while (i < cum.length - 2 && cum[i + 1] < s) i++;
    const seg = cum[i + 1] - cum[i] || 1;
    const t = clamp((s - cum[i]) / seg, 0, 1);
    const p0 = samples[i], p1 = samples[i + 1];
    let tx = p1[0] - p0[0], tz = p1[1] - p0[1];
    const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
    return { x: p0[0] + (p1[0] - p0[0]) * t, z: p0[1] + (p1[1] - p0[1]) * t, tx, tz };
  };
  const pos = [], norm = [], idx = [];
  let v = 0;
  const hw = width / 2;
  for (let s = phase; s + dash < total - 1.5; s += dash + gap) {
    const a = at(s), b = at(s + dash);
    const anx = -a.tz, anz = a.tx, bnx = -b.tz, bnz = b.tx;
    pos.push(
      a.x + anx * hw, y, a.z + anz * hw, a.x - anx * hw, y, a.z - anz * hw,
      b.x + bnx * hw, y, b.z + bnz * hw, b.x - bnx * hw, y, b.z - bnz * hw
    );
    for (let k = 0; k < 4; k++) norm.push(0, 1, 0);
    idx.push(v, v + 2, v + 1, v + 1, v + 2, v + 3);
    v += 4;
  }
  if (!v) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.setIndex(idx);
  return geo;
}

function buildZiboGroundDetail(group) {
  const tiles = getZiboGroundTiles();
  const decal = { side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 };

  /* ---------- 广场铺装：高清石材质感 ---------- */
  const pavingMat = new THREE.MeshStandardMaterial({ map: tiles.paving, roughness: 0.9, metalness: 0, ...decal });
  const pavingDark = new THREE.MeshStandardMaterial({ map: tiles.paving, color: '#e7e2d6', roughness: 0.9, metalness: 0, ...decal });
  const plazas = [
    [30, 40, 134, 114],     // 图书馆岛台
    [118, 42, 48, 86],      // 至善广场
    [324, 48, 104, 76],     // 明德广场
    [30, -272, 58, 50],     // 北门内广场
    [29, 286, 48, 52],      // 南门内广场
    [-418, -202, 44, 52],   // 西北入口广场
    [203, 38, 126, 72],     // 中央礼仪轴铺装
    [30, -178, 44, 132],    // 北轴线步道
    [191, -135.9, 74, 5.0], // 训练馆与工程训练中心之间巷道铺装
    [-288, 48, 96, 92]      // 大学生活动中心前场
  ];
  for (const [px, pz, pw, pd] of plazas) addGroundPlane(group, pw, pd, pavingMat, px, pz, 0.016, 4);
  // 活动中心圆形铺装
  addGroundCircle(group, 46, pavingDark, -288, 48, 0.019, 4, 72);
  // 明德广场中心同心圆纹样
  const ringMat = new THREE.MeshStandardMaterial({ color: '#73796e', roughness: 0.9, transparent: true, opacity: 0.34, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  for (const [ri, ro] of [[20.55, 21.1], [12.6, 13.15]]) {
    const rg = new THREE.RingGeometry(ri, ro, 72); rg.rotateX(-Math.PI / 2);
    const rm = new THREE.Mesh(rg, ringMat); rm.position.set(322, 0.023, 48); rm.renderOrder = 1; group.add(rm);
  }

  /* ---------- 中央礼仪草坪与北轴草坪：带修剪条纹的高清草皮 ---------- */
  const borderMat = new THREE.MeshStandardMaterial({ color: '#d6cfc0', roughness: 0.88, metalness: 0, ...decal });
  const lawnMat = new THREE.MeshStandardMaterial({ map: tiles.grass, roughness: 0.96, metalness: 0, ...decal });
  const stripeMat = new THREE.MeshStandardMaterial({ map: tiles.stripes, transparent: true, roughness: 0.96, metalness: 0, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
  const lawns = [
    [160.5, 38, 32, 58], [202, 38, 34, 58], [243.5, 38, 32, 58],
    [30, -219, 36, 34], [30, -175, 36, 34], [30, -133, 36, 34]
  ];
  for (const [lx, lz, lw, ld] of lawns) {
    addGroundPlane(group, lw + 0.9, ld + 0.9, borderMat, lx, lz, 0.024, 2.5);
    addGroundPlane(group, lw, ld, lawnMat, lx, lz, 0.029, 6.0);
    const strip = addGroundPlane(group, lw, ld, stripeMat, lx, lz, 0.0315, 8, 11.0);
    strip.renderOrder = 1;
  }

  /* ---------- 校园路网：实体沥青带 + 中心虚线 ---------- */
  const roadMat = new THREE.MeshStandardMaterial({ map: tiles.asphalt, roughness: 0.96, metalness: 0, ...decal });
  const paintMat = new THREE.MeshStandardMaterial({ color: '#e8e0cc', roughness: 0.84, metalness: 0, ...decal });
  let ri = 0;
  for (const rd of roads) {
    if (rd.avenue) continue;
    const samples = sampleSmoothPath(rd.pts, false, 2.2);
    const y = 0.034 + ri * 0.0006;
    const ribbon = new THREE.Mesh(makeRibbonGeometry(samples, rd.w + 0.18, y, 5.5), roadMat);
    ribbon.receiveShadow = true; ribbon.castShadow = false; ribbon.frustumCulled = false;
    group.add(ribbon);
    if (rd.center) {
      const dashGeo = makeDashedLineGeometry(samples, 4.2, 6.5, 0.17, y + 0.004);
      if (dashGeo) {
        const dm = new THREE.Mesh(dashGeo, paintMat);
        dm.receiveShadow = false; dm.frustumCulled = false;
        group.add(dm);
      }
    }
    ri++;
  }

  /* ---------- 运动场地：高分辨率局部贴图（跑道 / 球场） ---------- */
  buildZiboSportsOverlays(group);
}

function buildZiboSportsOverlays(group) {
  const addOverlay = (cx, cz, w, d, ppm, drawFn) => {
    const c = document.createElement('canvas');
    c.width = Math.round(w * ppm); c.height = Math.round(d * ppm);
    const x = c.getContext('2d');
    x.setTransform(ppm, 0, 0, ppm, (w / 2 - cx) * ppm, (d / 2 - cz) * ppm);
    drawFn(x);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = MAX_ANISO; tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter;
    const mat = new THREE.MeshStandardMaterial({
      map: tex, transparent: true, roughness: 0.93, metalness: 0, depthWrite: false,
      side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2
    });
    const geo = new THREE.PlaneGeometry(w, d); geo.rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(cx, 0.016, cz);
    mesh.receiveShadow = true; mesh.castShadow = false; mesh.renderOrder = 1;
    group.add(mesh);
  };
  // 第一运动场（东）
  addOverlay(360, -188, 84, 128, 14, x => drawTrack(x, 360, -188, 38, 60));
  // 第二运动场（西北）
  addOverlay(-424, -60, 64, 104, 14, x => drawTrack(x, -424, -60, 28, 48));
  // 第三运动场东侧球类区
  addOverlay(-375.5, -60, 43, 100, 16, x => {
    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 2; col++) {
        drawCourt(x, -386 + col * 21, -96 + row * 24, 14, 20, 0, col === 0 ? '#4f8b8a' : '#b0614e', row % 2 ? 'basket' : 'volley');
      }
    }
  });
  // 西南球类区（两片）
  addOverlay(-336, 137.25, 24, 100, 16, x => {
    for (let i = 0; i < 4; i++) drawCourt(x, -336, 102 + i * 23.5, 16, 21, 0, i % 2 ? '#b05f4d' : '#4f8b8a', 'basket');
  });
  addOverlay(-340, 234.5, 50, 98, 16, x => {
    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 2; col++) drawCourt(x, -352 + col * 24, 200 + row * 23, 17, 20.5, 0, col === 0 ? '#558c6c' : '#4f8a89', 'basket');
    }
  });
}

/* ===== 02b_zibo_buildings.js ===== */
/* ==========================================================================
   02B · 淄博校区：建筑单体与校门
   ========================================================================== */

function makeGoldTextTexture(text) {
  const c = document.createElement('canvas'); c.width = 1024; c.height = 160;
  const x = c.getContext('2d');
  x.clearRect(0, 0, 1024, 160);
  x.textAlign = 'center'; x.textBaseline = 'middle';
  x.font = `900 112px ${FONT_SERIF}`;
  const g = x.createLinearGradient(0, 26, 0, 132);
  g.addColorStop(0, '#ffe8ae'); g.addColorStop(0.45, '#e8bb62'); g.addColorStop(1, '#b67e2d');
  x.shadowColor = 'rgba(255, 196, 106, .85)'; x.shadowBlur = 16;
  x.fillStyle = g;
  x.fillText(text, 512, 86);
  return canvasTexture(c, true);
}

function makeVerticalTextTexture(text, color = '#283c33') {
  const c = document.createElement('canvas'); c.width = 144; c.height = 1024;
  const x = c.getContext('2d');
  x.clearRect(0, 0, 144, 1024);
  x.fillStyle = color; x.textAlign = 'center'; x.textBaseline = 'middle';
  const n = text.length;
  const fs = Math.min(104, Math.floor(900 / n));
  x.font = `700 ${fs}px ${FONT_SERIF}`;
  const start = (1024 - fs * n) / 2 + fs / 2;
  for (let i = 0; i < n; i++) x.fillText(text[i], 72, start + i * fs * 1.04);
  return canvasTexture(c, true);
}

function buildZiboLibrary(group) {
  const id = 'library';
  const g = new THREE.Group();
  g.position.set(ZIBO_LIB_CENTER[0], 0, ZIBO_LIB_CENTER[1]);
  group.add(g);
  const baseY = 1.4;
  const podiumH = 18.2;

  // 岛台基座
  const terrace = new THREE.Mesh(new THREE.BoxGeometry(132, 1.4, 114), sharedMats.stone);
  terrace.position.set(-1, 0.7, 0);
  terrace.castShadow = true; terrace.receiveShadow = true;
  g.add(terrace); tagPick(terrace, id);

  // 基座低栏与东侧大台阶
  const railMat = sharedMats.stoneDark;
  for (const [w, d, x, z] of [[131, 0.55, -1, -56.6], [131, 0.55, -1, 56.6], [0.55, 112, -66.2, 0]]) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, 0.85, d), railMat);
    m.position.set(x, 1.82, z); castShadow(m); g.add(m); tagPick(m, id);
  }
  for (let i = 0; i < 4; i++) {
    const h = 1.4 - i * 0.35;
    const st = new THREE.Mesh(new THREE.BoxGeometry(3.2, h, 38), sharedMats.stone);
    st.position.set(66 + i * 3.1, h / 2, 0);
    st.receiveShadow = true; st.castShadow = true; g.add(st); tagPick(st, id);
  }

  // 下部“方城”：后侧与南北两翼围合玻璃中庭
  const podiumOpts = { style: 'library', roof: '#d1d4cf', baseY, lit: 0.48, em: [0, 0.38, 1.22], parent: g, id };
  addSlab({ ...podiumOpts, x: -22, z: 0, w: 68, d: 96, h: podiumH, floors: 4, seed: 301 });
  addSlab({ ...podiumOpts, x: 36, z: -30, w: 48, d: 36, h: podiumH, floors: 4, units: false, seed: 302 });
  addSlab({ ...podiumOpts, x: 36, z: 30, w: 48, d: 36, h: podiumH, floors: 4, units: false, seed: 303 });

  // 中央玻璃中庭（朝东，东立面开主入口门洞）
  const atriumW = 42, atriumD = 24, atriumH = 20.6;
  const atFront = makeFacadeMaps(atriumW, atriumH, 5, { style: 'curtain', noName: true, lit: 0.5, seed: 311, em: [0, 0.35, 1.3] });
  const atSide = makeFacadeMaps(atriumD, atriumH, 5, { style: 'curtain', noName: true, lit: 0.5, seed: 312, em: [0, 0.35, 1.3] });
  for (const m of [atFront.mat, atSide.mat]) { m.roughness = 0.22; m.metalness = 0.42; }
  const atSideCut = cutFacadeMaterial(atSide.mat, atriumD, atriumH, 4.6, 0.12 + 3.85, [0, 0.35, 1.3]);
  const atRoof = roofMat('#cfd3d0');
  const atrium = new THREE.Mesh(new THREE.BoxGeometry(atriumW, atriumH, atriumD), [atSideCut, atSide.mat, atRoof, atRoof, atFront.mat, atFront.mat]);
  atrium.position.set(33, baseY + atriumH / 2, 0);
  atrium.castShadow = true; g.add(atrium); tagPick(atrium, id);

  // 中庭白色竖梃与横带（中央留出门洞）
  for (let i = 0; i < 7; i++) {
    const z = -10.2 + i * 3.4;
    if (Math.abs(z) < 0.2) continue;
    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.62, atriumH - 0.6, 0.72), sharedMats.white);
    fin.position.set(54.15, baseY + 10.6, z); fin.castShadow = true; g.add(fin); tagPick(fin, id);
  }
  for (const yy of [6.3, 12.6, 19.2]) {
    const band = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.5, atriumD + 0.4), sharedMats.white);
    band.position.set(54.15, baseY + yy, 0); g.add(band); tagPick(band, id);
  }
  // 中庭东侧主入口门套、门槛与雨棚下灯带
  {
    const portalMat = new THREE.MeshStandardMaterial({ color: '#343a3b', roughness: 0.46, metalness: 0.35 });
    const frameY = baseY + 0.12 + 3.85;
    for (const sz of [-1, 1]) {
      const jamb = new THREE.Mesh(new THREE.BoxGeometry(0.95, 3.95, 0.28), portalMat);
      jamb.position.set(54.22, baseY + 0.12 + 1.96, sz * 2.46); jamb.castShadow = true; g.add(jamb); tagPick(jamb, id);
    }
    const lintel = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.34, 5.36), portalMat);
    lintel.position.set(54.22, frameY + 0.16, 0); lintel.castShadow = true; g.add(lintel); tagPick(lintel, id);
    const trim = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.09, 5.6), accentMat('#9c7a4a'));
    trim.position.set(54.28, frameY + 0.38, 0); g.add(trim); tagPick(trim, id);
    const sill = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.12, 4.9), sharedMats.stoneDark);
    sill.position.set(54.15, baseY + 0.06, 0); g.add(sill); tagPick(sill, id);
    const glow = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.1, 4.4), new THREE.MeshBasicMaterial({ color: '#ffe7b0', toneMapped: false }));
    glow.position.set(54.7, frameY + 0.02, 0); g.add(glow);
  }
  buildLibraryLobbyInterior(group, baseY);
  // 入口雨棚与立柱
  const canopy = new THREE.Mesh(new THREE.BoxGeometry(12.5, 0.62, 31), sharedMats.white);
  canopy.position.set(60.0, baseY + 6.9, 0); canopy.castShadow = true; g.add(canopy); tagPick(canopy, id);
  for (const zz of [-11.5, 11.5]) {
    const col = new THREE.Mesh(new THREE.BoxGeometry(1.0, baseY + 6.7, 1.0), sharedMats.white);
    col.position.set(64.3, (baseY + 6.7) / 2, zz); col.castShadow = true; g.add(col); tagPick(col, id);
  }
  const libSign = makeVerticalTextTexture('图书馆', '#56665f');
  const signMat = new THREE.MeshBasicMaterial({ map: libSign, transparent: true, depthWrite: false });
  for (const zz of [-9.4, 9.4]) {
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(1.25, 4.8), signMat);
    sign.position.set(56.3, baseY + 11.6, zz); sign.rotation.y = Math.PI / 2;
    g.add(sign); tagPick(sign, id);
  }

  // 上部“圆筒”：玻璃幕墙 + 150 榀铜色竹简格栅
  const drumBase = baseY + podiumH; // 19.6
  const glassTop = 42.0;
  const drumH = glassTop - drumBase;
  const drumMaps = makeFacadeMaps(260, drumH, 5, { style: 'curtain', noName: true, lit: 0.52, seed: 321, em: [0, 0.35, 1.28] });
  drumMaps.mat.roughness = 0.22; drumMaps.mat.metalness = 0.46;
  const drumGlass = new THREE.Mesh(new THREE.CylinderGeometry(41.0, 41.0, drumH, 72, 1, true), drumMaps.mat);
  drumGlass.position.set(0, drumBase + drumH / 2, 0);
  drumGlass.castShadow = true; g.add(drumGlass); tagPick(drumGlass, id);

  for (let k = 0; k <= 5; k++) {
    const ring = new THREE.Mesh(new THREE.CylinderGeometry(41.25, 41.25, 0.36, 72, 1, true), sharedMats.white);
    ring.position.set(0, drumBase + k * drumH / 5, 0); g.add(ring); tagPick(ring, id);
  }
  const lowerRing = new THREE.Mesh(new THREE.CylinderGeometry(43.2, 43.2, 0.8, 72), sharedMats.white);
  lowerRing.position.set(0, drumBase + 0.3, 0); lowerRing.castShadow = true; g.add(lowerRing); tagPick(lowerRing, id);

  const roofY = glassTop + 0.35;
  // 屋面改为环形（中间留出圆形中庭天井，呼应实景“内圆外方”的圆形采光院）
  const roofBand = new THREE.Mesh(new THREE.CylinderGeometry(43.6, 43.6, 1.0, 72, 1, true), roofMat('#56635f'));
  roofBand.position.set(0, roofY, 0); roofBand.castShadow = true; g.add(roofBand); tagPick(roofBand, id);
  const roofRingMat = roofMat('#6a7571');
  const roofRing = new THREE.Mesh(new THREE.RingGeometry(21.5, 43.62, 72, 1), roofRingMat);
  roofRing.rotation.x = -Math.PI / 2; roofRing.position.set(0, roofY + 0.5, 0); roofRing.receiveShadow = true;
  g.add(roofRing); tagPick(roofRing, id);
  // 天井内壁：从屋面一直落到四层屋面（环形玻璃幕墙，BackSide 朝向院内）
  const wellH = roofY + 0.5 - (baseY + podiumH);
  const wellMaps = makeFacadeMaps(150, wellH, 4, { style: 'curtain', noName: true, lit: 0.5, seed: 322, em: [0, 0.35, 1.26] });
  wellMaps.mat.roughness = 0.24; wellMaps.mat.metalness = 0.4; wellMaps.mat.side = THREE.BackSide;
  const wellWall = new THREE.Mesh(new THREE.CylinderGeometry(21.5, 21.5, wellH, 64, 1, true), wellMaps.mat);
  wellWall.position.set(0, baseY + podiumH + wellH / 2, 0); g.add(wellWall); tagPick(wellWall, id);
  const wellFloorMat = new THREE.MeshStandardMaterial({ color: '#cfc8b8', roughness: 0.9 });
  const wellFloor = new THREE.Mesh(new THREE.CircleGeometry(21.5, 56), wellFloorMat);
  wellFloor.rotation.x = -Math.PI / 2; wellFloor.position.set(0, baseY + podiumH + 0.06, 0); wellFloor.receiveShadow = true;
  g.add(wellFloor); tagPick(wellFloor, id);
  const wellGarden = new THREE.Mesh(new THREE.CylinderGeometry(7.6, 7.8, 0.5, 36), new THREE.MeshStandardMaterial({ color: '#5f8a55', roughness: 0.95 }));
  wellGarden.position.set(0, baseY + podiumH + 0.3, 0); g.add(wellGarden); tagPick(wellGarden, id);
  const wellBench = new THREE.Mesh(new THREE.TorusGeometry(12.8, 0.5, 6, 48), sharedMats.white);
  wellBench.rotation.x = Math.PI / 2; wellBench.position.set(0, baseY + podiumH + 0.62, 0); g.add(wellBench); tagPick(wellBench, id);
  // 天井口白色压顶与玻璃栏板
  const wellParapet = new THREE.Mesh(new THREE.TorusGeometry(21.5, 0.34, 8, 72), sharedMats.white);
  wellParapet.rotation.x = Math.PI / 2; wellParapet.position.set(0, roofY + 0.88, 0); g.add(wellParapet); tagPick(wellParapet, id);
  const glassRailMat = new THREE.MeshStandardMaterial({ color: '#a9d4e6', transparent: true, opacity: 0.32, roughness: 0.15, metalness: 0.3, side: THREE.DoubleSide, depthWrite: false });
  const wellRail = new THREE.Mesh(new THREE.CylinderGeometry(21.5, 21.5, 1.05, 72, 1, true), glassRailMat);
  wellRail.position.set(0, roofY + 1.42, 0); g.add(wellRail); tagPick(wellRail, id);

  // 两翼东立面白色竖向遮阳格栅（对应实景照片里标志性的白色竖向百叶）
  const finCount = 15;
  const finGeo = new THREE.BoxGeometry(0.55, podiumH - 2.6, 0.9);
  const fins = new THREE.InstancedMesh(finGeo, sharedMats.white, finCount * 2);
  fins.castShadow = true; fins.frustumCulled = false;
  let finIdx = 0;
  for (const zc of [-30, 30]) {
    for (let i = 0; i < finCount; i++) {
      const zf = zc - 15.6 + i * (31.2 / (finCount - 1));
      tempObj.position.set(60.28, baseY + podiumH / 2, zf);
      tempObj.rotation.set(0, 0, 0); tempObj.scale.set(1, 1, 1); tempObj.updateMatrix();
      fins.setMatrixAt(finIdx++, tempObj.matrix);
    }
    const sill = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.75, 35.4), sharedMats.white);
    sill.position.set(60.2, baseY + 0.38, zc); sill.castShadow = true; g.add(sill); tagPick(sill, id);
    const lintel = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.8, 35.4), sharedMats.white);
    lintel.position.set(60.2, baseY + podiumH - 0.42, zc); lintel.castShadow = true; g.add(lintel); tagPick(lintel, id);
  }
  fins.instanceMatrix.needsUpdate = true;
  g.add(fins); tagPick(fins, id);

  // 150 榀竹简格栅
  const louverTop = 46.8;
  const louverBase = drumBase + 0.2;
  const louverH = louverTop - louverBase;
  const louverGeo = new THREE.BoxGeometry(1.5, louverH, 0.84);
  const louvers = new THREE.InstancedMesh(louverGeo, sharedMats.copper, 150);
  louvers.castShadow = true; louvers.receiveShadow = false; louvers.frustumCulled = false;
  for (let i = 0; i < 150; i++) {
    const a = i / 150 * TAU;
    tempObj.position.set(Math.cos(a) * 44.3, louverBase + louverH / 2, Math.sin(a) * 44.3);
    tempObj.rotation.set(0, -a, 0);
    tempObj.scale.set(1, 1, 1);
    tempObj.updateMatrix();
    louvers.setMatrixAt(i, tempObj.matrix);
  }
  louvers.instanceMatrix.needsUpdate = true;
  g.add(louvers); tagPick(louvers, id);
  const crownRail = new THREE.Mesh(new THREE.TorusGeometry(44.3, 0.35, 8, 72), sharedMats.copper);
  crownRail.rotation.x = Math.PI / 2; crownRail.position.y = louverTop - 0.15; g.add(crownRail); tagPick(crownRail, id);

  // 夜景金色校名（东立面、南立面）
  const goldTex = makeGoldTextTexture('山东农业工程学院');
  for (const face of ['east', 'south']) {
    const mat = new THREE.MeshBasicMaterial({ map: goldTex, transparent: true, depthWrite: false, toneMapped: false, fog: false });
    mat.userData = { day: 0.28, dusk: 0.55, night: 0.98 };
    signMats.push(mat);
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(29, 4.5), mat);
    if (face === 'east') { sign.position.set(46.15, drumBase + 17.2, 0); sign.rotation.y = Math.PI / 2; }
    else { sign.position.set(0, drumBase + 17.2, 46.15); }
    g.add(sign); tagPick(sign, id);
  }

  // 至善广场旗杆
  addFlagPole(group, 115, 27, 21, 0.05, false);
  addFlagPole(group, 115, 40, 22.5, 0.05, true);
  addFlagPole(group, 115, 53, 21, 0.05, false);

  EXCL.push({ x: 30, z: 40, w: 144, d: 122 });
}

/* 图书馆一层中庭大厅：通高玻璃中庭内可步行进入，含主题墙、木质阶梯交流区、书架墙、借阅台与休闲阅览区 */
function buildLibraryLobbyInterior(parent, baseY) {
  const room = new THREE.Group();
  room.name = '图书馆 · 一层大厅';
  const fy = baseY + 0.12; // 1.52
  const cx = 63, cz = 40;
  const obstacles = [];
  const wood = iMat('#a5784a', 0.72);
  // 地面：石材拼花 + 中央木地板阅读岛 + 入口地毯
  iBox(room, 41.2, 0.12, 23.2, cx, fy - 0.06, cz, getInteriorFloorMat('terrazzo', 41, 23));
  iBox(room, 11.6, 0.05, 8.6, 71.0, fy + 0.025, 40, getInteriorFloorMat('wood', 12, 9));
  iBox(room, 6.6, 0.04, 2.9, 80.0, fy + 0.035, 40, iMat('#2e4d47', 0.9, 0.02, 0.1));
  // 天花与天窗采光带
  iBox(room, 41.2, 0.16, 23.2, cx, 21.86, cz, iMat('#eef0ea', 0.9, 0.01, 0.22));
  const skylight = iGlow('#e6f5ff');
  for (const sx of [-9.5, 0, 9.5]) {
    iBox(room, 6.0, 0.06, 17.5, cx + sx, 21.74, 40, skylight);
    iBox(room, 0.22, 0.16, 18.4, cx + sx - 3.2, 21.72, 40, iMat('#ccd1cf', 0.5, 0.25, 0.1));
    iBox(room, 0.22, 0.16, 18.4, cx + sx + 3.2, 21.72, 40, iMat('#ccd1cf', 0.5, 0.25, 0.1));
  }
  const beam = iMat('#9aa3a5', 0.45, 0.45, 0.06);
  for (const sx of [48.5, 57.5, 66.5, 75.5, 84 - 1.5]) iBox(room, 0.32, 0.42, 23.0, sx, 21.35, 40, beam);
  // 高空中庭吊灯
  for (const px of [55, 63, 71]) for (const pz of [34.5, 45.5]) {
    iCyl(room, 0.045, 6.6, px, 18.2, pz, iMat('#454c4e', 0.4, 0.45));
    iCyl(room, 1.35, 0.2, px, 14.86, pz, iMat('#c7a870', 0.5, 0.25, 0.15), true);
    iCyl(room, 1.05, 0.06, px, 14.72, pz, iGlow('#fff1cf'), true);
  }
  // ---------- 中庭围护：西/北/南实墙 + 东侧室内玻璃幕墙 ----------
  {
    const wallMat = iMat('#e8e2d5', 0.92, 0.01, 0.2);
    const woodTrim = iMat('#8d6b46', 0.72, 0.04, 0.08);
    const wallTop = 21.86, wallH = wallTop - fy, wallYc = (fy + wallTop) / 2;
    iBox(room, 0.24, wallH, 23.3, 42.28, wallYc, 40, wallMat);
    iBox(room, 41.4, wallH, 0.24, 63, wallYc, 28.50, wallMat);
    iBox(room, 41.4, wallH, 0.24, 63, wallYc, 51.72, wallMat);
    // 木护墙与腰线
    iBox(room, 0.08, 1.35, 23.0, 42.43, fy + 0.675, 40, woodTrim);
    iBox(room, 41.1, 1.35, 0.08, 63, fy + 0.675, 28.665, woodTrim);
    iBox(room, 41.1, 1.35, 0.08, 63, fy + 0.675, 51.555, woodTrim);
    iBox(room, 0.12, 0.34, 22.9, 42.45, fy + 12.6, 40, woodTrim);
    iBox(room, 41.0, 0.34, 0.12, 63, fy + 12.6, 28.675, woodTrim);
    iBox(room, 41.0, 0.34, 0.12, 63, fy + 12.6, 51.545, woodTrim);
    // 顶部檐口线
    for (const yy of [wallTop - 0.22, wallTop - 0.5]) {
      iBox(room, 0.1, 0.14, 23.0, 42.39, yy, 40, woodTrim);
      iBox(room, 41.1, 0.14, 0.1, 63, yy, 28.63, woodTrim);
      iBox(room, 41.1, 0.14, 0.1, 63, yy, 51.59, woodTrim);
    }
    // 高侧采光内窗
    iWindow(room, 42.50, fy + 16.45, 40, 8.6, 3.2, 'z', 1);
    iWindow(room, 42.50, fy + 7.9, 31.3, 3.6, 6.8, 'z', 1);
    iWindow(room, 42.50, fy + 7.9, 48.7, 3.6, 6.8, 'z', 1);
    iWindow(room, 51.0, fy + 16.45, 28.665, 9.0, 3.2, 'x', 1);
    iWindow(room, 68.0, fy + 16.45, 28.665, 10.4, 3.2, 'x', 1);
    iWindow(room, 78.9, fy + 16.45, 28.665, 7.0, 3.2, 'x', 1);
    for (const wx of [48.2, 58.0, 67.8, 77.6]) iWindow(room, wx, fy + 16.45, 51.55, 7.4, 3.2, 'x', -1);
    // 东侧室内玻璃幕墙（通高，中央留门洞）
    const libGlass = new THREE.MeshStandardMaterial({
      color: '#9ec4d4', roughness: 0.1, metalness: 0.28, transparent: true, opacity: 0.22,
      side: THREE.DoubleSide, depthWrite: false, emissive: '#5a808e', emissiveIntensity: 0.16
    });
    const gx = 83.58, doorTop = fy + 3.85;
    iBox(room, 0.07, wallH, 9.08, gx, wallYc, 33.16, libGlass);
    iBox(room, 0.07, wallH, 9.30, gx, wallYc, 46.95, libGlass);
    iBox(room, 0.07, wallTop - doorTop, 4.6, gx, (doorTop + wallTop) / 2, 40, libGlass);
    const mullW = iMat('#eceae3', 0.55, 0.05, 0.14), portalM = iMat('#343a3b', 0.46, 0.35);
    for (const mz of [29.2, 31.8, 34.5, 37.45, 42.55, 45.5, 48.2, 51.0]) iBox(room, 0.2, wallH, 0.18, 83.46, wallYc, mz, mullW);
    for (const my of [6.7, 12.6, 18.8]) iBox(room, 0.22, 0.18, 22.9, 83.46, my, 40.1, mullW);
    iBox(room, 0.22, 0.14, 9.08, 83.46, fy + 0.07, 33.16, portalM);
    iBox(room, 0.22, 0.14, 9.30, 83.46, fy + 0.07, 46.95, portalM);
    // 室内门套
    for (const sz of [-1, 1]) iBox(room, 0.46, doorTop - fy, 0.28, 83.42, (fy + doorTop) / 2, 40 + sz * 2.17, portalM);
    iBox(room, 0.46, 0.28, 4.62, 83.42, doorTop - 0.14, 40, portalM);
    iBox(room, 0.5, 0.09, 4.86, 83.42, doorTop + 0.05, 40, iMat('#9c7a4a', 0.6));
  }
  // 西侧主题景墙 + 图书馆标识
  iFeatureWall(room, 42.48, fy, 40, 12.4, 12.2, 'z', 1, '#9c7a4a');
  iSign(room, '图书馆', '山东农业工程学院 · 图书借阅与学习中心', 8.2, 2.1, 42.88, fy + 6.1, 40, Math.PI / 2, { w: 800, h: 200 });
  iSign(room, 'LIBRARY', '', 3.0, 0.5, 42.88, fy + 4.8, 40, Math.PI / 2, { w: 360, h: 74, bg1: '#8c6a3e', bg2: '#6f5230' });
  // 借阅服务台
  const deskX = 49.0, deskZ = 44.6;
  iDesk(room, deskX, fy, deskZ, 4.6, 1.15, '#2f5b52', 1);
  obstacles.push({ x0: deskX - 2.4, x1: deskX + 2.4, z0: deskZ - 0.78, z1: deskZ + 0.78 });
  // 北侧木质阶梯交流区（拾级而上）
  const tierW = 15.0, tierX = 68.0;
  for (let i = 0; i < 4; i++) {
    const tz = 33.95 - i * 1.08;
    const th = 0.42 * (i + 1);
    iBox(room, tierW, th, 1.1, tierX, fy + th / 2, tz, wood);
    iBox(room, tierW + 0.08, 0.1, 1.16, tierX, fy + th + 0.04, tz, iMat('#c79a63', 0.7, 0.03, 0.08));
    for (let k = 0; k < 5; k++) {
      const col = ['#355f5a', '#b25a3c', '#d0a148', '#4b6f7e', '#8d6b4d'][(k + i) % 5];
      iBox(room, 1.65, 0.16, 0.72, tierX - 5.6 + k * 2.8, fy + th + 0.17, tz, iMat(col, 0.86, 0.02, 0.08));
    }
  }
  obstacles.push({ x0: tierX - tierW / 2 - 0.1, x1: tierX + tierW / 2 + 0.1, z0: 29.7, z1: 34.6 });
  iFeatureWall(room, tierX, fy + 0.2, 28.82, 16.6, 11.2, 'x', 1, '#9c7a4a');
  iSign(room, '阶梯交流区', 'READING STEPS · 阅读与分享', 5.4, 1.05, tierX, fy + 6.25, 29.05, 0, { w: 600, h: 130 });
  // 南墙书架带
  for (let i = 0; i < 6; i++) {
    const bx = 46.2 + i * 2.72;
    iShelf(room, bx, fy, 50.92, 2.55, 0.5, 3.0, true, -1);
    iBox(room, 2.55, 0.1, 0.56, bx, fy + 3.05, 50.92, iMat('#c79a63', 0.72));
  }
  obstacles.push({ x0: 44.8, x1: 60.1, z0: 50.35, z1: 51.3 });
  iSign(room, '图书阅览区', '', 3.6, 0.62, 52.4, fy + 3.68, 50.6, Math.PI, { w: 480, h: 90, bg1: '#8c6a3e', bg2: '#6f5230' });
  // 东南角休闲阅览桌椅
  const readZ = 46.6;
  for (const rx of [66.5, 73.2]) {
    iTable(room, rx, fy, readZ, 2.2, 1.05, '#9b6f45');
    iChair(room, rx - 0.6, fy, readZ - 0.82, 0, -1, '#3e5f58');
    iChair(room, rx + 0.6, fy, readZ - 0.82, 0, -1, '#3e5f58');
    iChair(room, rx - 0.6, fy, readZ + 0.82, 0, 1, '#3e5f58');
    iChair(room, rx + 0.6, fy, readZ + 0.82, 0, 1, '#3e5f58');
    iBox(room, 0.5, 0.04, 0.34, rx - 0.4, fy + 0.81, readZ, iMat('#e9e3d4', 0.7));
    iBox(room, 0.34, 0.05, 0.26, rx + 0.45, fy + 0.81, readZ, iMat('#395a6b', 0.7));
    obstacles.push({ x0: rx - 1.32, x1: rx + 1.32, z0: readZ - 0.95, z1: readZ + 0.95 });
  }
  // 入口两侧自助借还与导览屏
  for (const kz of [31.8, 48.2]) {
    const kx = 79.6;
    iBox(room, 0.9, 1.25, 0.62, kx, fy + 0.625, kz, iMat('#3b4749', 0.45, 0.35));
    iBox(room, 0.72, 0.52, 0.05, kx - 0.3, fy + 1.45, kz, iMat('#252c2e', 0.4, 0.35));
    iBox(room, 0.64, 0.42, 0.02, kx - 0.33, fy + 1.45, kz, iGlow('#cbe6f2'));
    iSign(room, kz < 40 ? '自助借还' : '电子阅览', '', 1.4, 0.34, kx - 0.32, fy + 1.06, kz, -Math.PI / 2, { w: 260, h: 70, bg1: '#2f5b52', bg2: '#213f38' });
    obstacles.push({ x0: kx - 0.58, x1: kx + 0.58, z0: kz - 0.5, z1: kz + 0.5 });
  }
  // 绿植点缀
  for (const [px, pz, ps] of [[44.2, 30.2, 1.15], [44.2, 49.8, 1.15], [82.4, 30.4, 1.05], [82.4, 49.6, 1.05], [57.0, 38.2, 0.95], [57.0, 41.8, 0.95]]) {
    iPlant(room, px, fy, pz, ps);
    obstacles.push({ x0: px - 0.45, x1: px + 0.45, z0: pz - 0.45, z1: pz + 0.45 });
  }
  mergeStaticMeshes(room, 'library_hall');
  parent.add(room);

  // 进入范围：中庭大厅 + 东侧台阶与入口平台
  const allowed = [
    { x0: 42.55, x1: 83.45, z0: 28.55, z1: 51.45 },
    { x0: 82.0, x1: Infinity, z0: 37.7, z1: 42.3 },
    { x0: 90.55, x1: 107.0, z0: 21.2, z1: 58.8 }
  ];
  const floorAt = (x, z) => {
    // 大厅室内地面
    if (x >= 42.5 && x <= 84.1 && z >= 28.5 && z <= 51.5) return baseY + 0.12;
    // 东侧入口平台与外墙前平台（台阶前）
    if (x > 84.1 && x < 94.4 && z >= 21 && z <= 59) return baseY;
    // 东侧大台阶（自东向西升高）
    if (z >= 21 && z <= 59) {
      if (x >= 94.4 && x < 97.6) return baseY;          // 1.40
      if (x >= 97.6 && x < 100.7) return baseY - 0.35;  // 1.05
      if (x >= 100.7 && x < 103.8) return baseY - 0.70; // 0.70
      if (x >= 103.8 && x <= 107.0) return baseY - 1.05; // 0.35
    }
    return null;
  };
  ENTERABLE_BUILDINGS.push({
    title: '图书馆',
    anchor: { x: 30, z: 40 },
    allowed, hard: obstacles, floorAt,
    footOverride: { x0: -42.2, x1: 107.3, z0: -21.2, z1: 101.2 },
    ex: null, foot: null, solidRef: null
  });
}

function addActivityWedge(parent, o) {
  const { x, z, rot, len, wid, hl, hh, glass = true, seed = 1, id = 'activity' } = o;
  const roofMaterial = o.roofMat || roofMat('#c7ccc9');
  const shape = new THREE.Shape();
  shape.moveTo(0, 0); shape.lineTo(len, 0); shape.lineTo(len, hh); shape.lineTo(0, hl); shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: wid, bevelEnabled: false, steps: 1, curveSegments: 1 });
  geo.translate(0, 0, -wid / 2);
  const mesh = new THREE.Mesh(geo, sharedMats.white);
  mesh.position.set(x, 0.32, z); mesh.rotation.y = rot;
  mesh.castShadow = true; mesh.receiveShadow = true;
  parent.add(mesh); tagPick(mesh, id);

  // 金属折面坡屋顶（银灰直立锁边板）
  const hw = wid / 2 - 0.25, yl = hl + 0.08, yh = hh + 0.08;
  const verts = new Float32Array([
    0, yl, -hw, 0, yl, hw, len, yh, hw,
    0, yl, -hw, len, yh, hw, len, yh, -hw
  ]);
  const rg = new THREE.BufferGeometry();
  rg.setAttribute('position', new THREE.BufferAttribute(verts, 3));
  rg.computeVertexNormals();
  const roof = new THREE.Mesh(rg, roofMaterial);
  roof.position.copy(mesh.position); roof.rotation.copy(mesh.rotation);
  parent.add(roof); tagPick(roof, id);
  // 直立锁边板缝（沿屋脊方向的细金属肋）
  const slopeAng = Math.atan2(hh - hl, len);
  const slopeLen = Math.hypot(len, hh - hl);
  for (let k = 1; k <= 4; k++) {
    const dz = -hw + (hw * 2) * k / 5;
    const rib = new THREE.Mesh(new THREE.BoxGeometry(slopeLen + 0.1, 0.14, 0.24), sharedMats.white);
    rib.position.set(x + Math.cos(rot) * len / 2 + Math.sin(rot) * dz, 0.32 + (yl + yh) / 2 + 0.2, z - Math.sin(rot) * len / 2 + Math.cos(rot) * dz);
    rib.rotation.y = rot; rib.rotation.z = slopeAng;
    parent.add(rib); tagPick(rib, id);
  }

  // 高端的玻璃幕墙
  if (glass) {
    const gm = makeFacadeMaps(wid, hh, Math.max(2, Math.round(hh / 4)), { style: 'libraryglass', noName: true, lit: 0.34, seed, em: [0, 0.3, 1.3] }).mat;
    gm.roughness = 0.24; gm.metalness = 0.38;
    const gp = new THREE.Mesh(new THREE.PlaneGeometry(wid - 1.3, hh - 1.0), gm);
    const pivot = new THREE.Group();
    pivot.position.set(x, 0.32, z); pivot.rotation.y = rot;
    gp.position.set(len + 0.06, hh / 2, 0); gp.rotation.y = Math.PI / 2;
    pivot.add(gp); parent.add(pivot); tagPick(gp, id);
  }
  // 屋顶草沟与金属压条
  const cap = new THREE.Mesh(new THREE.BoxGeometry(len * 0.98, 0.35, 0.65), sharedMats.white);
  cap.position.set(x + Math.cos(rot) * len * 0.5, 0.32 + (hl + hh) / 2 + 0.55, z - Math.sin(rot) * len * 0.5);
  cap.rotation.y = rot; cap.rotation.z = Math.atan2(hh - hl, len);
  parent.add(cap); tagPick(cap, id);
}

function buildZiboActivityCenter(group) {
  const id = 'activity';
  const cx = -288, cz = 48;
  const terrace = new THREE.Mesh(new THREE.CylinderGeometry(47, 48, 0.32, 48), sharedMats.stone);
  terrace.position.set(cx, 0.16, cz); terrace.receiveShadow = true; terrace.castShadow = true;
  group.add(terrace); tagPick(terrace, id);

  addActivityWedge(group, { x: -290, z: 44, rot: 0.05, len: 62, wid: 31, hl: 5.4, hh: 17.2, glass: true, seed: 4011, id });
  addActivityWedge(group, { x: -298, z: 52, rot: 0.95, len: 47, wid: 26, hl: 4.6, hh: 12.6, glass: true, seed: 4012, id });
  addActivityWedge(group, { x: -298, z: 48, rot: -0.52, len: 42, wid: 23, hl: 4.6, hh: 12.8, glass: true, seed: 4013, id });
  addActivityWedge(group, { x: -296, z: 48, rot: 2.5, len: 36, wid: 21, hl: 3.8, hh: 8.8, glass: false, seed: 4014, id });

  // 入口处白色竖向导视牌
  const monolith = new THREE.Mesh(new THREE.BoxGeometry(0.45, 6.8, 1.25), sharedMats.white);
  monolith.position.set(-220.5, 3.72, 56); monolith.castShadow = true; group.add(monolith); tagPick(monolith, id);
  const vt = makeVerticalTextTexture('大学生活动中心', '#2d3c35');
  const sm = new THREE.MeshBasicMaterial({ map: vt, transparent: true, depthWrite: false });
  for (const side of [1, -1]) {
    const p = new THREE.Mesh(new THREE.PlaneGeometry(1.05, 6.5), sm);
    p.position.set(-220.5 + side * 0.24, 3.75, 56);
    p.rotation.y = side === 1 ? Math.PI / 2 : -Math.PI / 2;
    group.add(p); tagPick(p, id);
  }
  EXCL.push({ x: cx, z: cz, w: 102, d: 98 });
}

function buildZiboGym(group) {
  const id = 'gym';
  addSlab({
    x: 242, z: -212, w: 72, d: 78, h: 16, floors: 4, style: 'gym', name: '体育馆',
    accent: '#3f6a66', roof: '#b9bdb9', id, seed: 411, lit: 0.34, units: false,
    enterable: {
      theme: 'gym', title: '体育馆', subtitle: '篮球主馆 · 赛事与训练',
      accent: '#3f6a66', solidAnchor: { x: 242, z: -212 },
      footOverride: { x0: 205.75, x1: 278.25, z0: -251.25, z1: -172.75 }
    }
  });
  const cx = 242, cz = -212;
  const eaveY = 16.0, ridgeY = 25.4, halfW = 37.2, len = 80.4;
  const roofWhite = new THREE.MeshStandardMaterial({ color: '#e8ebe8', roughness: 0.44, metalness: 0.3 });
  const roofTrim = new THREE.MeshStandardMaterial({ color: '#cfd4d1', roughness: 0.5, metalness: 0.28 });
  const ang = Math.atan2(ridgeY - eaveY, halfW);
  const slopeLen = Math.hypot(halfW, ridgeY - eaveY);
  // 东西双坡大跨度折板金属屋面
  for (const sgn of [-1, 1]) {
    const slab = new THREE.Mesh(new THREE.BoxGeometry(slopeLen, 0.58, len), roofWhite);
    slab.position.set(cx + sgn * halfW / 2, (ridgeY + eaveY) / 2 + 0.18, cz);
    slab.rotation.z = -sgn * ang;
    slab.castShadow = true; slab.receiveShadow = true;
    group.add(slab); tagPick(slab, id);
    const nx = -Math.sin(-sgn * ang), ny = Math.cos(-sgn * ang);
    // 屋面直立锁边金属肋（8 道）+ 两道横向加强缝
    for (let k = 1; k <= 8; k++) {
      const zz = cz - len / 2 + k * len / 9;
      const rib = new THREE.Mesh(new THREE.BoxGeometry(slopeLen - 0.3, 0.16, 0.32), roofTrim);
      rib.position.set(slab.position.x + nx * 0.38, slab.position.y + ny * 0.38, zz);
      rib.rotation.z = -sgn * ang;
      group.add(rib); tagPick(rib, id);
    }
    for (const f of [0.3, 0.65]) {
      const seam = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.14, len - 0.4), roofTrim);
      seam.position.set(cx + sgn * halfW * f + nx * 0.38, eaveY + (ridgeY - eaveY) * (1 - f) + 0.18 + ny * 0.38, cz);
      seam.rotation.z = -sgn * ang;
      group.add(seam); tagPick(seam, id);
    }
    // 檐口白色封边与落水槽
    const fascia = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1.7, len + 0.8), sharedMats.white);
    fascia.position.set(cx + sgn * (halfW + 0.18), eaveY - 0.55, cz);
    fascia.castShadow = true; group.add(fascia); tagPick(fascia, id);
    const gutter = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.35, len + 0.8), roofTrim);
    gutter.position.set(cx + sgn * (halfW + 0.55), eaveY - 1.5, cz);
    group.add(gutter); tagPick(gutter, id);
  }
  // 南北山墙三角形
  const gableShape = new THREE.Shape();
  gableShape.moveTo(-halfW, eaveY - 0.2); gableShape.lineTo(halfW, eaveY - 0.2); gableShape.lineTo(0, ridgeY - 0.25); gableShape.closePath();
  const gableGeo = new THREE.ExtrudeGeometry(gableShape, { depth: 0.55, bevelEnabled: false, steps: 1 });
  for (const zz of [cz - len / 2 - 0.1, cz + len / 2 - 0.45]) {
    const gable = new THREE.Mesh(gableGeo, new THREE.MeshStandardMaterial({ color: '#e2e6e3', roughness: 0.55, metalness: 0.2 }));
    gable.position.set(cx, 0, zz); gable.castShadow = true; group.add(gable); tagPick(gable, id);
  }
  // 屋脊采光天窗（高侧窗玻璃带）
  const clMaps = makeFacadeMaps(62, 3.0, 1, { style: 'curtain', noName: true, lit: 0.48, seed: 413, em: [0, 0.35, 1.25] });
  clMaps.mat.roughness = 0.2; clMaps.mat.metalness = 0.46;
  const cler = new THREE.Mesh(new THREE.BoxGeometry(7.4, 3.0, 62), [clMaps.mat, clMaps.mat, roofTrim, roofTrim, roofWhite, roofWhite]);
  cler.position.set(cx, ridgeY + 1.25, cz); cler.castShadow = true; group.add(cler); tagPick(cler, id);
  const ridgeCap = new THREE.Mesh(new THREE.BoxGeometry(9.0, 0.4, 65), roofWhite);
  ridgeCap.position.set(cx, ridgeY + 2.9, cz); ridgeCap.castShadow = true; group.add(ridgeCap); tagPick(ridgeCap, id);
  for (let k = 0; k <= 6; k++) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.34, 3.3, 0.34), sharedMats.white);
    post.position.set(cx - 3.85, ridgeY + 1.25, cz - 31 + k * (62 / 6)); group.add(post); tagPick(post, id);
    const post2 = post.clone(); post2.position.x = cx + 3.85; group.add(post2); tagPick(post2, id);
  }
  // 南立面（朝向第一运动场）通高玻璃幕墙 + 悬挑雨棚
  const southZ = cz + 39;
  const gwMaps = makeFacadeMaps(48, 8.8, 2, { style: 'curtain', noName: true, lit: 0.46, seed: 414, em: [0, 0.35, 1.28] });
  gwMaps.mat.roughness = 0.2; gwMaps.mat.metalness = 0.46;
  const glassWall = new THREE.Mesh(new THREE.PlaneGeometry(48, 8.8), gwMaps.mat);
  glassWall.position.set(cx, 10.7, southZ + 0.14); glassWall.castShadow = false; group.add(glassWall); tagPick(glassWall, id);
  for (let k = 0; k <= 6; k++) {
    const mull = new THREE.Mesh(new THREE.BoxGeometry(0.42, 9.1, 0.5), sharedMats.white);
    mull.position.set(cx - 24 + k * 8, 10.7, southZ + 0.3); group.add(mull); tagPick(mull, id);
  }
  for (const yy of [6.4, 15.0]) {
    const band = new THREE.Mesh(new THREE.BoxGeometry(48.8, 0.6, 0.65), sharedMats.white);
    band.position.set(cx, yy, southZ + 0.3); band.castShadow = true; group.add(band); tagPick(band, id);
  }
  const canopy = new THREE.Mesh(new THREE.BoxGeometry(52, 0.65, 6.2), sharedMats.white);
  canopy.position.set(cx, 15.6, southZ + 3.0); canopy.castShadow = true; group.add(canopy); tagPick(canopy, id);
  for (const sx of [-23, -8, 8, 23]) {
    const col = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.4, 15.2, 12), sharedMats.white);
    col.position.set(cx + sx, 7.6, southZ + 5.2); col.castShadow = true; group.add(col); tagPick(col, id);
  }
  // 西立面 + 东立面竖向遮阳百叶
  const louverGeo = new THREE.BoxGeometry(0.5, 12.4, 0.95);
  const louverMat = new THREE.MeshStandardMaterial({ color: '#dfe4e0', roughness: 0.5, metalness: 0.22 });
  const louvN = 24;
  const louvers = new THREE.InstancedMesh(louverGeo, louverMat, louvN * 2);
  louvers.castShadow = true; louvers.frustumCulled = false;
  let li = 0;
  for (const sideX of [cx - 36.35, cx + 36.35]) {
    for (let i = 0; i < louvN; i++) {
      const zl = cz - 35 + i * (70 / (louvN - 1));
      tempObj.position.set(sideX, 9.6, zl); tempObj.rotation.set(0, 0, 0); tempObj.scale.set(1, 1, 1); tempObj.updateMatrix();
      louvers.setMatrixAt(li++, tempObj.matrix);
    }
  }
  louvers.instanceMatrix.needsUpdate = true;
  group.add(louvers); tagPick(louvers, id);
  // 训练馆（与西侧体育馆留出间距，避免两馆实体互相穿插）
  addSlab({
    x: 181, z: -166, w: 48, d: 54, h: 13, floors: 3, style: 'gym', name: '训练馆',
    accent: '#3f6a66', roof: '#c2c5c2', id, seed: 412, lit: 0.3, units: true,
    enterable: {
      theme: 'training', title: '训练馆', subtitle: '综合训练厅 · TRAINING HALL',
      accent: '#3f6a66', solidAnchor: { x: 181, z: -166 },
      footOverride: { x0: 156.75, x1: 205.25, z0: -193.25, z1: -138.75 },
      extraAllowed: [{ x0: 152, x1: 232, z0: -138.8, z1: -132.6 }]
    }
  });
  EXCL.push({ x: 242, z: -212, w: 84, d: 90 });
  EXCL.push({ x: 181, z: -166, w: 58, d: 62 });
}

function buildZiboCanteenHexiang(group) {
  const id = 'hexiang';
  // 整体北移 42 m：主楼 z=-164，弧形玻璃厅 z=-145.4，前场护栏 z=-127.8，
  // 让整座餐厅完全退出流苏大道（道路中心 z≈-114，北缘 z≈-119.5）。
  addSlab({
    x: -139, z: -164, w: 60, d: 34, h: 15, floors: 3, style: 'canteen', name: '禾香苑',
    accent: '#3f6d6a', roof: '#c2c4c0', id, seed: 500, lit: 0.44, entrance: false,
    enterable: {
      theme: 'canteen', title: '禾香苑', subtitle: '第一餐厅 · 就餐大厅',
      accent: '#3f6d6a', doorSide: 'east', doorZ: -164,
      solidAnchor: { x: -141, z: -156 },
      extraFloor: (x, z) => {
        if (Math.abs(z + 164) > 3.1) return null;
        if (x > -108.75 && x <= -103.7) return 0.30;
        if (x > -103.7 && x <= -103.3) return 0.14;
        return null;
      }
    }
  });
  // 临街前场石材平台
  const terraceMat = new THREE.MeshStandardMaterial({ color: '#d9d3c5', roughness: 0.92, metalness: 0 });
  const terrace = new THREE.Mesh(new THREE.BoxGeometry(42, 0.12, 5.4), terraceMat);
  terrace.position.set(-149, 0.06, -130.5); terrace.receiveShadow = true; group.add(terrace); tagPick(terrace, id);
  // 弧形通高玻璃厅（朝向流苏大道与颐静湖）
  const cylMaps = makeFacadeMaps(76, 14.6, 3, { style: 'canteen', noName: true, lit: 0.46, seed: 505, em: [0, 0.42, 1.34] });
  cylMaps.mat.roughness = 0.26; cylMaps.mat.metalness = 0.34;
  const drum = new THREE.Mesh(new THREE.CylinderGeometry(13.2, 13.2, 14.6, 40, 1, true), cylMaps.mat);
  drum.position.set(-149, 7.3, -145.4); drum.castShadow = true; group.add(drum); tagPick(drum, id);
  for (const yy of [4.9, 9.9, 14.55]) {
    const ring = new THREE.Mesh(new THREE.CylinderGeometry(13.45, 13.45, 0.42, 40, 1, true), sharedMats.white);
    ring.position.set(-149, yy, -145.4); group.add(ring); tagPick(ring, id);
  }
  const cap = new THREE.Mesh(new THREE.CylinderGeometry(13.7, 13.7, 0.35, 40), roofMat('#c6c8c4'));
  cap.position.set(-149, 14.85, -145.4); cap.castShadow = true; group.add(cap); tagPick(cap, id);
  // 临街护栏
  for (let i = 0; i < 5; i++) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.35, 1.25, 0.35), sharedMats.white);
    post.position.set(-167 + i * 9, 0.63, -127.8); group.add(post); tagPick(post, id);
  }
  const rail = new THREE.Mesh(new THREE.BoxGeometry(38, 0.22, 0.3), sharedMats.white);
  rail.position.set(-149, 1.2, -127.8); group.add(rail); tagPick(rail, id);
  EXCL.push({ x: -141, z: -156, w: 74, d: 66 });
}

function buildZiboBuildings(group) {
  /* ---------- 图书馆与大学生活动中心 ---------- */
  buildZiboLibrary(group);
  buildZiboActivityCenter(group);
  buildZiboGym(group);

  /* ---------- 公共教学组团 ---------- */
  addColonnade({
    x: 201, z: -32, w: 118, d: 36, h: 21, floors: 5, name: '公共教学北楼', side: 1, id: 'teaching_n', seed: 701, accent: '#3f7259',
    enterable: { title: '公共教学北楼', subtitle: '教学服务大厅 · 共享学习空间', accent: '#3f7259', solidAnchor: { x: 201, z: -32 } }
  });
  addColonnade({
    x: 201, z: 92, w: 120, d: 36, h: 21, floors: 5, name: '公共教学南楼', side: -1, id: 'teaching_s', seed: 702, accent: '#3f7259',
    enterable: { title: '公共教学南楼', subtitle: '教学服务大厅 · 共享学习空间', accent: '#3f7259', solidAnchor: { x: 201, z: 92 } }
  });
  EXCL.push({ x: 201, z: -32, w: 126, d: 44 }, { x: 201, z: 92, w: 128, d: 44 });

  addSlab({
    x: 336, z: -29, w: 58, d: 36, h: 23, floors: 5, style: 'admin', name: '行政楼', accent: '#a56a4f', roof: '#c6c2b8', id: 'admin', seed: 703, stripe: true, lit: 0.42,
    enterable: { theme: 'admin', title: '行政楼', subtitle: '行政服务大厅 · ADMINISTRATION HALL', accent: '#a56a4f', solidAnchor: { x: 336, z: -29 } }
  });
  EXCL.push({ x: 336, z: -29, w: 62, d: 40 });
  addUBlock({
    x: 336, z: 97, w: 58, d: 40, h: 22, floors: 5, style: 'lab', open: 'south', wt: 11, accent: '#3b6b64', roof: '#bdc1bf', id: 'lab', seed: 704, lit: 0.42,
    enterable: { theme: 'lab', title: '实验楼', subtitle: '创新实验大厅 · LAB & INNOVATION', accent: '#3b6b64' }
  });
  EXCL.push({ x: 336, z: 97, w: 62, d: 44 });

  /* ---------- 理工 / 文法组团 ---------- */
  addUBlock({
    x: -28, z: -200, w: 60, d: 64, h: 21, floors: 5, style: 'teach', open: 'south', wt: 14, accent: '#3c6d5b', roof: '#bcc0bc', id: 'mingde', seed: 711,
    enterable: { title: '明德楼', subtitle: '理工西楼 · 教学与公共空间', accent: '#3c6d5b', roomBase: 101 }
  });
  EXCL.push({ x: -28, z: -200, w: 64, d: 68 });
  addUBlock({
    x: 88, z: -195, w: 60, d: 64, h: 21, floors: 5, style: 'teach', open: 'south', wt: 14, accent: '#3c6d5b', roof: '#bcc0bc', id: 'duxing', seed: 712,
    enterable: { title: '笃行楼', subtitle: '理工东楼 · 教学与公共空间', accent: '#3c6d5b', roomBase: 101 }
  });
  EXCL.push({ x: 88, z: -195, w: 64, d: 68 });
  addUBlock({
    x: -22, z: 225, w: 58, d: 64, h: 21, floors: 5, style: 'teach', open: 'south', wt: 14, accent: '#3c6d5b', roof: '#bcc0bc', id: 'boxue', seed: 713,
    enterable: { title: '博学楼', subtitle: '文法院系西楼 · 教学与公共空间', accent: '#3c6d5b', roomBase: 101 }
  });
  EXCL.push({ x: -22, z: 225, w: 62, d: 68 });
  addUBlock({
    x: 81, z: 228, w: 60, d: 62, h: 21, floors: 5, style: 'teach', open: 'south', wt: 14, accent: '#3c6d5b', roof: '#bcc0bc', id: 'bowen', seed: 714,
    enterable: { title: '博文楼', subtitle: '文法院系东楼 · 教学与公共空间', accent: '#3c6d5b', roomBase: 101 }
  });
  EXCL.push({ x: 81, z: 228, w: 64, d: 66 });

  /* ---------- 工程训练中心 ---------- */
  addSlab({
    x: 216, z: -113, w: 80, d: 40, h: 18, floors: 4, style: 'lab', name: '工程训练中心', accent: '#3d6f8b', roof: '#bdc1bf', id: 'engtrain', seed: 721, lit: 0.4, stripe: true,
    enterable: { theme: 'engtrain', title: '工程训练中心', subtitle: '工程实训大厅 · ENGINEERING TRAINING', accent: '#3d6f8b', solidAnchor: { x: 216, z: -113 }, extraAllowed: [{ x0: 166, x1: 266, z0: -141.9, z1: -133.0 }] }
  });
  EXCL.push({ x: 216, z: -113, w: 86, d: 46 });

  /* ---------- 餐厅 ---------- */
  buildZiboCanteenHexiang(group);
  addSlab({
    x: -139, z: 113, w: 58, d: 36, h: 18, floors: 4, style: 'canteen', name: '丰味园', accent: '#3f6d6a', roof: '#c2c4c0', id: 'fengwei', seed: 510, lit: 0.44,
    enterable: { theme: 'canteen', title: '丰味园', subtitle: '学生餐厅 · 风味美食', accent: '#3f6d6a', solidAnchor: { x: -139, z: 113 } }
  });
  EXCL.push({ x: -139, z: 113, w: 64, d: 42 });

  /* ---------- 学生公寓：北区 1—5 号 ---------- */
  const northDorms = [
    [-305, -260, 58, 42, 601], [-305, -176, 58, 42, 602], [-225, -255, 56, 40, 603],
    [-228, -172, 56, 42, 604], [-149, -255, 56, 40, 605]
  ];
  for (const [x, z, w, d, seed] of northDorms) {
    addUBlock({ x, z, w, d, h: 21, floors: 6, style: 'dorm', open: 'south', wt: 12, accent: '#3c6d59', roof: '#b6bab6', id: 'dorm_north', seed, lit: 0.4 });
    EXCL.push({ x, z, w: w + 5, d: d + 5 });
  }
  /* ---------- 学生公寓：南区 6—8 号 ---------- */
  const southDorms = [
    [-232, 170, 54, 44, 611, 'dorm_south'], [-232, 246, 54, 46, 612, 'dorm_south'], [-151, 168, 58, 42, 613, 'dorm_south'],
    [235, 214, 60, 68, 621, 'dorm9'], [338, 214, 60, 68, 622, 'dorm10']
  ];
  for (const [x, z, w, d, seed, id] of southDorms) {
    addUBlock({ x, z, w, d, h: id === 'dorm9' || id === 'dorm10' ? 22 : 21, floors: 6, style: 'dorm', open: 'west', wt: id === 'dorm9' || id === 'dorm10' ? 14 : 12, accent: id === 'dorm9' || id === 'dorm10' ? '#3d6b79' : '#3c6d59', roof: '#b6bab6', id, seed, lit: 0.4 });
    EXCL.push({ x, z, w: w + 6, d: d + 5 });
  }

  /* ---------- 国际交流中心、教师公寓、后勤楼 ---------- */
  const intlPodium = new THREE.Mesh(new THREE.BoxGeometry(54, 8.5, 68), roofMat('#cfc9bd'));
  intlPodium.position.set(-406, 4.25, -262); intlPodium.castShadow = true; intlPodium.receiveShadow = true;
  group.add(intlPodium); tagPick(intlPodium, 'intl');
  addSlab({ x: -407, z: -264, w: 42, d: 60, h: 34, floors: 9, style: 'tower', name: '国际交流中心', accent: '#8f6a50', roof: '#b9b7ae', id: 'intl', baseY: 8.5, seed: 731, lit: 0.42 });
  EXCL.push({ x: -406, z: -262, w: 58, d: 72 });
  addSlab({ x: -392, z: -214, w: 48, d: 30, h: 27, floors: 8, style: 'tower', name: '教师公寓', accent: '#8b6a55', roof: '#b9b7ae', id: 'dorm_north', seed: 732, lit: 0.38 });
  EXCL.push({ x: -392, z: -214, w: 52, d: 34 });
  addSlab({
    x: -409, z: -165, w: 48, d: 32, h: 15, floors: 4, style: 'teach', name: '后勤楼', accent: '#587c69', roof: '#bcc0bd', id: 'logistics', seed: 733, lit: 0.38,
    enterable: { theme: 'logistics', title: '后勤楼', subtitle: '后勤服务大厅 · LOGISTICS SERVICE', accent: '#587c69', solidAnchor: { x: -409, z: -165 } }
  });
  EXCL.push({ x: -409, z: -165, w: 52, d: 36 });

  /* ---------- 四座校门 ---------- */
  addGate({ x: 401, z: 52, rot: Math.PI / 2, name: '东门', main: '山东农业工程学院', w: 22, h: 10.8, id: 'east_gate' });
  buildZiboNorthGate(group);
  addGate({ x: 29, z: 317, rot: 0, name: '南门', main: '南门', w: 12, h: 7.9, id: 'south_gate' });
  addGate({ x: -450, z: -208, rot: Math.PI / 2, name: '西门', main: '西门', w: 12, h: 7.6, id: 'west_gate' });

  /* ---------- 非建筑类点选代理 ---------- */
  addPicker(360, 2, -188, 78, 5, 122, 'track1');
  addPicker(-424, 2, -60, 58, 5, 98, 'track3');
  addPicker(-323, 2, 200, 82, 5, 190, 'sports2');
  addPicker(360, 2, -188, 70, 5, 110, 'track1');
}

function castShadow(mesh) {
  mesh.castShadow = true;
  return mesh;
}

/* ==========================================================================
   北门：横向舒展的现代门区
   参考公开航拍与实景照片：东西两座低矮平顶门房 + 中央白色校名景墙 +
   墙前立体花坛 + 两级跌落式翼墙 + 两侧车行道，整体低伏、水平延展。
   ========================================================================== */
const ZIBO_NORTH_GATE = { x: 30, z: -302.0 };

function makeNorthGateSignTexture() {
  // 对照实景照片：白麻石景墙上八枚红色亚克力行楷立体字，横向舒展，不设校徽
  const c = document.createElement('canvas'); c.width = 2048; c.height = 280;
  const x = c.getContext('2d');
  x.clearRect(0, 0, 2048, 280);

  const chars = '山东农业工程学院';
  const n = chars.length;
  const firstX = 190, lastX = 1862, baseY = 122, fs = 136;
  // 五遍绘制：后四层为亚克力字厚度（逐层向右下偏移的深红侧壁），最上层为亮红渐变字面
  for (let pass = 0; pass < 5; pass++) {
    for (let i = 0; i < n; i++) {
      x.save();
      const px = firstX + (lastX - firstX) * i / (n - 1);
      const py = baseY + Math.sin(i * 1.9 + 0.3) * 4.2;
      x.translate(px, py);
      x.rotate((i % 3 - 1) * 0.026 + Math.sin(i * 0.7) * 0.016);
      x.textAlign = 'center'; x.textBaseline = 'middle';
      x.font = `700 ${fs}px ${FONT_CALLI}`;
      x.lineJoin = 'round';
      if (pass < 4) {
        const off = (4 - pass) * 3.0;
        x.fillStyle = pass < 2 ? 'rgba(62, 10, 8, 0.7)' : '#7d0f0c';
        x.strokeStyle = pass < 2 ? 'rgba(62, 10, 8, 0.7)' : '#7d0f0c';
        x.lineWidth = 5.2;
        x.fillText(chars[i], off + 1.2, off + 2.6);
        x.strokeText(chars[i], off + 1.2, off + 2.6);
      } else {
        const g = x.createLinearGradient(0, -fs * 0.54, 0, fs * 0.54);
        g.addColorStop(0, '#f03b2f'); g.addColorStop(0.38, '#d5241c');
        g.addColorStop(0.76, '#ac1613'); g.addColorStop(1, '#86100e');
        x.fillStyle = g; x.strokeStyle = g; x.lineWidth = 5.6;
        x.shadowColor = 'rgba(58, 8, 6, 0.45)'; x.shadowBlur = 5; x.shadowOffsetY = 2;
        x.fillText(chars[i], 0, 0);
        x.strokeText(chars[i], 0, 0);
        x.shadowColor = 'transparent';
        // 左上受光高光，表现亚克力字的圆润倒角
        x.strokeStyle = 'rgba(255, 190, 164, 0.42)'; x.lineWidth = 1.7;
        x.strokeText(chars[i], -0.9, -1.9);
        x.fillStyle = 'rgba(255, 255, 255, 0.10)';
        x.fillText(chars[i], -0.6, -1.2);
      }
      x.restore();
    }
  }
  return canvasTexture(c, true);
}

function makeNorthGateStoneTexture() {
  // 门房与翼墙用白麻石大板：4 列 × 4 排，细缝、云纹与颗粒
  const c = document.createElement('canvas'); c.width = 512; c.height = 512;
  const x = c.getContext('2d'); const rnd = seeded(77319);
  x.fillStyle = '#e9e5db'; x.fillRect(0, 0, 512, 512);
  const cols = 4, rows = 4, cw = 512 / cols, ch = 512 / rows;
  for (let r = 0; r < rows; r++) {
    for (let k = 0; k < cols; k++) {
      const v = (rnd() - 0.5) * 10;
      x.fillStyle = `rgb(${Math.round(233 + v)}, ${Math.round(229 + v)}, ${Math.round(219 + v * 0.8)})`;
      x.fillRect(k * cw, r * ch, cw, ch);
    }
  }
  x.strokeStyle = 'rgba(150, 145, 132, 0.11)';
  for (let i = 0; i < 70; i++) {
    x.lineWidth = 0.6 + rnd() * 1.4;
    x.beginPath();
    let px = rnd() * 512, py = rnd() * 512;
    x.moveTo(px, py);
    for (let s = 0; s < 4; s++) { px += (rnd() - 0.5) * 90; py += (rnd() - 0.5) * 46; x.lineTo(px, py); }
    x.stroke();
  }
  for (let i = 0; i < 1500; i++) {
    const a = rnd() * 0.12;
    x.fillStyle = rnd() < 0.5 ? `rgba(255,255,255,${a})` : `rgba(80,76,66,${a * 0.7})`;
    x.fillRect(rnd() * 512, rnd() * 512, 1 + rnd() * 2, 1 + rnd() * 2);
  }
  x.strokeStyle = 'rgba(112, 106, 94, 0.42)'; x.lineWidth = 2;
  for (let k = 0; k <= cols; k++) { x.beginPath(); x.moveTo(k * cw, 0); x.lineTo(k * cw, 512); x.stroke(); }
  for (let r = 0; r <= rows; r++) { x.beginPath(); x.moveTo(0, r * ch); x.lineTo(512, r * ch); x.stroke(); }
  x.strokeStyle = 'rgba(255, 255, 255, 0.36)'; x.lineWidth = 1;
  for (let k = 0; k <= cols; k++) { x.beginPath(); x.moveTo(k * cw + 2, 0); x.lineTo(k * cw + 2, 512); x.stroke(); }
  for (let r = 0; r <= rows; r++) { x.beginPath(); x.moveTo(0, r * ch + 2); x.lineTo(512, r * ch + 2); x.stroke(); }
  const t = canvasTexture(c, true);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

function makeNorthGateWallTexture() {
  // 校名景墙正立面：大板白麻石（4 列 × 2 排）+ 淡雅大理石纹 + 底部雨渍
  const c = document.createElement('canvas'); c.width = 1024; c.height = 256;
  const x = c.getContext('2d'); const rnd = seeded(44109);
  x.fillStyle = '#e8e5dd'; x.fillRect(0, 0, 1024, 256);
  const cols = 4, rows = 2, cw = 1024 / cols, ch = 256 / rows;
  for (let r = 0; r < rows; r++) {
    for (let k = 0; k < cols; k++) {
      const v = (rnd() - 0.5) * 9;
      x.fillStyle = `rgb(${Math.round(231 + v)}, ${Math.round(228 + v)}, ${Math.round(220 + v * 0.8)})`;
      x.fillRect(k * cw, r * ch, cw, ch);
    }
  }
  for (let i = 0; i < 48; i++) {
    x.strokeStyle = `rgba(${Math.round(138 + rnd() * 30)},${Math.round(132 + rnd() * 28)},${Math.round(120 + rnd() * 26)},${0.08 + rnd() * 0.10})`;
    x.lineWidth = 0.7 + rnd() * 1.6;
    x.beginPath();
    let px = rnd() * 1024, py = rnd() * 256;
    x.moveTo(px, py);
    for (let s = 0; s < 3; s++) { px += 40 + rnd() * 90; py += (rnd() - 0.5) * 38; x.lineTo(px, py); }
    x.stroke();
  }
  for (let i = 0; i < 900; i++) {
    x.fillStyle = rnd() < 0.5 ? `rgba(255,255,255,${0.05 + rnd() * 0.1})` : `rgba(90,84,72,${0.04 + rnd() * 0.07})`;
    x.fillRect(rnd() * 1024, rnd() * 256, 1 + rnd() * 2, 1 + rnd() * 2);
  }
  const gr = x.createLinearGradient(0, 176, 0, 256);
  gr.addColorStop(0, 'rgba(90, 86, 76, 0)'); gr.addColorStop(1, 'rgba(90, 86, 76, 0.16)');
  x.fillStyle = gr; x.fillRect(0, 176, 1024, 80);
  x.strokeStyle = 'rgba(105, 99, 88, 0.46)'; x.lineWidth = 2.2;
  for (let k = 0; k <= cols; k++) { x.beginPath(); x.moveTo(k * cw, 0); x.lineTo(k * cw, 256); x.stroke(); }
  x.beginPath(); x.moveTo(0, ch); x.lineTo(1024, ch); x.stroke();
  x.strokeStyle = 'rgba(255, 255, 255, 0.38)'; x.lineWidth = 1.1;
  for (let k = 0; k <= cols; k++) { x.beginPath(); x.moveTo(k * cw + 2.5, 0); x.lineTo(k * cw + 2.5, 256); x.stroke(); }
  x.beginPath(); x.moveTo(0, ch + 2.5); x.lineTo(1024, ch + 2.5); x.stroke();
  return canvasTexture(c, true);
}

function makeNorthGateGuardTexture() {
  const c = document.createElement('canvas'); c.width = 512; c.height = 128;
  const x = c.getContext('2d');
  x.fillStyle = '#3a3b38'; x.fillRect(0, 0, 512, 128);
  x.strokeStyle = '#b99a63'; x.lineWidth = 4; x.strokeRect(8, 8, 496, 112);
  x.fillStyle = '#f0e7d2'; x.textAlign = 'center'; x.textBaseline = 'middle';
  x.font = `700 44px ${FONT_SANS}`; x.fillText('门卫值班室 · 便民服务站', 256, 52);
  x.fillStyle = 'rgba(240, 231, 210, 0.66)'; x.font = `600 19px ${FONT_SANS}`;
  x.fillText('GUARD & CAMPUS SERVICE', 256, 96);
  return canvasTexture(c, true);
}

function makeNorthGateLedTexture() {
  const c = document.createElement('canvas'); c.width = 256; c.height = 96;
  const x = c.getContext('2d');
  x.fillStyle = '#080808'; x.fillRect(0, 0, 256, 96);
  x.fillStyle = '#ff3a2c'; x.textAlign = 'center'; x.textBaseline = 'middle';
  x.shadowColor = '#ff3a2c'; x.shadowBlur = 10;
  x.font = `700 42px ${FONT_SANS}`; x.fillText('减速慢行', 128, 38);
  x.shadowBlur = 5; x.font = `600 20px ${FONT_SANS}`; x.fillStyle = '#ffb3a6';
  x.fillText('一车一杆 · 礼让行人', 128, 74);
  x.shadowBlur = 0; x.fillStyle = 'rgba(0, 0, 0, 0.24)';
  for (let y = 0; y < 96; y += 3) x.fillRect(0, y, 256, 1);
  return canvasTexture(c, true);
}

function makeNorthPavingTexture() {
  const c = document.createElement('canvas'); c.width = 1024; c.height = 160;
  const x = c.getContext('2d');
  const rnd = seeded(44117);
  x.fillStyle = '#d8d2c4'; x.fillRect(0, 0, 1024, 160);
  const cols = 16, rows = 5;
  const cw = 1024 / cols, ch = 160 / rows;
  for (let r = 0; r < rows; r++) {
    for (let k = 0; k < cols; k++) {
      const v = (rnd() - 0.5) * 14;
      x.fillStyle = `rgb(${Math.round(216 + v)}, ${Math.round(210 + v)}, ${Math.round(196 + v * 0.9)})`;
      x.fillRect(k * cw + ((r % 2) ? cw * 0.5 : 0) - (r % 2 ? cw : 0), r * ch, cw, ch);
    }
  }
  x.strokeStyle = 'rgba(86, 82, 72, 0.20)'; x.lineWidth = 1.2;
  for (let r = 0; r <= rows; r++) { x.beginPath(); x.moveTo(0, r * ch); x.lineTo(1024, r * ch); x.stroke(); }
  for (let r = 0; r < rows; r++) {
    for (let k = 0; k <= cols; k++) {
      const ox = (r % 2) ? cw * 0.5 : 0;
      x.beginPath(); x.moveTo(k * cw + ox, r * ch); x.lineTo(k * cw + ox, (r + 1) * ch); x.stroke();
      if (r % 2) { x.beginPath(); x.moveTo(k * cw - cw * 0.5, r * ch); x.lineTo(k * cw - cw * 0.5, (r + 1) * ch); x.stroke(); }
    }
  }
  // 中央步道暖色引导带（对应中间校名墙与入口轴线）
  x.fillStyle = 'rgba(214, 194, 160, 0.28)'; x.fillRect(424, 0, 176, 160);
  x.strokeStyle = 'rgba(120, 98, 70, 0.30)'; x.lineWidth = 2;
  x.beginPath(); x.moveTo(424, 0); x.lineTo(424, 160); x.moveTo(600, 0); x.lineTo(600, 160); x.stroke();
  return canvasTexture(c, true);
}

function makeNorthAsphaltTexture() {
  const c = document.createElement('canvas'); c.width = 512; c.height = 256;
  const x = c.getContext('2d');
  const rnd = seeded(9521);
  x.fillStyle = '#5c6264'; x.fillRect(0, 0, 512, 256);
  for (let i = 0; i < 900; i++) {
    const v = rnd();
    x.fillStyle = v > 0.5 ? `rgba(255,255,255,${0.02 + rnd() * 0.05})` : `rgba(0,0,0,${0.03 + rnd() * 0.06})`;
    const s = 1 + rnd() * 3;
    x.fillRect(rnd() * 512, rnd() * 256, s, s);
  }
  // 车轮长期碾压的淡淡深色轨迹
  x.fillStyle = 'rgba(20, 24, 26, 0.10)';
  for (const zz of [88, 168]) x.fillRect(0, zz - 10, 512, 20);
  return canvasTexture(c, true);
}

function makeNorthGateAddressTexture() {
  const c = document.createElement('canvas'); c.width = 512; c.height = 160;
  const x = c.getContext('2d');
  x.fillStyle = '#2f3c36'; x.fillRect(0, 0, 512, 160);
  x.strokeStyle = '#c9a769'; x.lineWidth = 6; x.strokeRect(9, 9, 494, 142);
  x.fillStyle = '#f2e9d3'; x.textAlign = 'center'; x.textBaseline = 'middle';
  x.font = `700 60px ${FONT_SANS}`;
  x.fillText('鲁泰大道6666号', 256, 68);
  x.font = `600 24px ${FONT_SANS}`; x.fillStyle = 'rgba(242,233,211,.82)';
  x.fillText('NO. 6666 LUTAI AVENUE', 256, 122);
  return canvasTexture(c, true);
}

function buildZiboNorthGate(group) {
  const id = 'north_gate';
  const GX = ZIBO_NORTH_GATE.x, GZ = ZIBO_NORTH_GATE.z;
  const g = new THREE.Group();
  g.position.set(GX, 0, GZ);
  group.add(g);

  /* 材质：白麻石大板 + 暖白石材 + 深古铜金属 + 玻璃（对照鲁泰大道实景照片） */
  const stoneTex = makeNorthGateStoneTexture();
  const stone = new THREE.MeshStandardMaterial({ map: stoneTex, color: '#ffffff', roughness: 0.8, metalness: 0.02 });
  const stoneWarm = new THREE.MeshStandardMaterial({ color: '#f4efe5', roughness: 0.8, metalness: 0 });
  const trim = new THREE.MeshStandardMaterial({ color: '#c7c0b2', roughness: 0.86, metalness: 0.02 });
  const plinthMat = new THREE.MeshStandardMaterial({ color: '#8f8c84', roughness: 0.92, metalness: 0.02 });
  const roofDeckMat = new THREE.MeshStandardMaterial({ color: '#8b918e', roughness: 0.92, metalness: 0 });
  const bronze = new THREE.MeshStandardMaterial({ color: '#6b5b48', roughness: 0.42, metalness: 0.5 });
  const steel = new THREE.MeshStandardMaterial({ color: '#c9ced0', roughness: 0.28, metalness: 0.85 });
  const glassMat = new THREE.MeshStandardMaterial({ color: '#86aebb', roughness: 0.16, metalness: 0.14, emissive: '#ffe0b0', emissiveIntensity: 0.2 });
  emissives.push({ mat: glassMat, vals: [0.2, 0.44, 1.7] });
  const stripMat = new THREE.MeshStandardMaterial({ color: '#f6ead2', roughness: 0.5, emissive: '#ffcf8e', emissiveIntensity: 0 });
  emissives.push({ mat: stripMat, vals: [0, 0.55, 2.8] });
  const skyMat = new THREE.MeshStandardMaterial({ color: '#3f5a66', roughness: 0.22, metalness: 0.42, emissive: '#ffe1a8', emissiveIntensity: 0 });
  emissives.push({ mat: skyMat, vals: [0, 0.3, 1.25] });
  const blindMat = new THREE.MeshStandardMaterial({ color: '#d8d0c0', roughness: 0.9 });
  const hedgeSolidMat = new THREE.MeshStandardMaterial({ color: '#4b7d46', roughness: 0.95 });
  const flowerRedMat = new THREE.MeshStandardMaterial({ color: '#cf2c26', roughness: 0.72 });
  const soilMat2 = new THREE.MeshStandardMaterial({ color: '#584636', roughness: 1 });
  const guardPlaqueMat = new THREE.MeshBasicMaterial({ map: makeNorthGateGuardTexture(), toneMapped: false });
  const ledMat = new THREE.MeshBasicMaterial({ map: makeNorthGateLedTexture(), toneMapped: false });

  const addBox = (w, h, d, x, y, z, mat, opt = {}) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    m.castShadow = opt.cast !== false;
    m.receiveShadow = !!opt.receive;
    g.add(m);
    if (opt.pick !== false) tagPick(m, id);
    return m;
  };
  const addCyl = (rt, rb, h, seg, x, y, z, mat, opt = {}) => {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat);
    m.position.set(x, y, z);
    m.castShadow = opt.cast !== false;
    m.receiveShadow = !!opt.receive;
    g.add(m);
    if (opt.pick !== false) tagPick(m, id);
    return m;
  };

  /* ---------- 门前铺装：外侧沥青车场 + 内侧浅色石材礼宾前场 ---------- */
  const asphaltMat = new THREE.MeshStandardMaterial({ map: makeNorthAsphaltTexture(), roughness: 0.96, metalness: 0 });
  addBox(100, 0.12, 6.9, 0, 0.06, -8.05, asphaltMat, { cast: false, receive: true, pick: false });
  const pavingMat = new THREE.MeshStandardMaterial({ map: makeNorthPavingTexture(), roughness: 0.9, metalness: 0 });
  addBox(100, 0.12, 10.4, 0, 0.06, 0.55, pavingMat, { cast: false, receive: true, pick: false });
  // 路缘分界石
  addBox(100, 0.18, 0.28, 0, 0.11, -4.62, trim, { cast: false, pick: false });
  // 广场中轴深色花岗岩嵌条
  const inlayMat = new THREE.MeshStandardMaterial({ color: '#8e8a80', roughness: 0.86 });
  for (const sx of [-1, 1]) addBox(0.26, 0.022, 4.4, sx * 8.9, 0.14, 3.05, inlayMat, { cast: false, pick: false });
  addBox(6.6, 0.022, 0.26, 0, 0.14, 5.05, inlayMat, { cast: false, pick: false });

  // 两侧车行道引导线（新布局：景墙端头伸缩门与门房之间 3.5m 净宽车道）
  const lineMat = new THREE.MeshStandardMaterial({ color: '#e6e0d3', roughness: 0.9 });
  const yellowMat = new THREE.MeshStandardMaterial({ color: '#d8b458', roughness: 0.8 });
  const laneX = 15.52;
  for (const sx of [-1, 1]) {
    const lx = sx * laneX;
    addBox(0.13, 0.02, 5.9, lx - 1.67, 0.132, -8.05, yellowMat, { cast: false, pick: false });
    addBox(0.13, 0.02, 5.9, lx + 1.67, 0.132, -8.05, yellowMat, { cast: false, pick: false });
    // 人行横道（跨越两侧车道）
    for (let k = 0; k < 5; k++) addBox(3.1, 0.02, 0.34, lx, 0.132, -5.6 - k * 0.74, lineMat, { cast: false, pick: false });
    // 门前停车位标线（每侧 8 个位，位于门房外侧的前场）
    for (let i = 0; i <= 8; i++) addBox(0.12, 0.02, 4.25, sx * (26.2 + i * 2.65), 0.132, -8.45, lineMat, { cast: false, pick: false });
    addBox(21.4, 0.02, 0.12, sx * 36.8, 0.132, -6.33, lineMat, { cast: false, pick: false });
    addBox(21.4, 0.02, 0.12, sx * 36.8, 0.132, -10.57, lineMat, { cast: false, pick: false });
  }

  /* ---------- 东西两座平顶门房 ---------- */
  const GATE_PX = 24.8;
  const winY = 2.62;
  const downPos = [];
  for (const sx of [-1, 1]) {
    const px = sx * GATE_PX;
    // 基座、主体（白麻石大板）
    addBox(15.9, 0.52, 7.5, px, 0.26, 0, plinthMat, { receive: true });
    addBox(15.0, 4.2, 6.8, px, 2.62, 0, stone, { receive: true });
    // 四角壁柱：浅色石材凸出，丰富立面阴影
    for (const cxs of [-1, 1]) for (const czs of [-1, 1]) {
      addBox(0.62, 4.2, 0.56, px + cxs * 7.25, 2.62, czs * 3.18, stoneWarm);
    }
    // 主体上部古铜色压条与檐下阴影缝
    addBox(15.16, 0.16, 6.96, px, 4.62, 0, bronze, { cast: false, pick: false });
    addBox(15.86, 0.14, 7.46, px, 4.79, 0, bronze, { cast: false, pick: false });
    // 出挑平屋顶
    const roofTop = 5.26;
    addBox(17.4, 0.42, 8.9, px, roofTop - 0.21, 0, stoneWarm);
    // 屋檐古铜收边
    addBox(17.56, 0.1, 0.12, px, roofTop - 0.23, 4.47, bronze, { cast: false, pick: false });
    addBox(17.56, 0.1, 0.12, px, roofTop - 0.23, -4.47, bronze, { cast: false, pick: false });
    addBox(0.12, 0.1, 8.98, px - 8.74, roofTop - 0.23, 0, bronze, { cast: false, pick: false });
    addBox(0.12, 0.1, 8.98, px + 8.74, roofTop - 0.23, 0, bronze, { cast: false, pick: false });
    // 屋顶女儿墙与压顶
    const RW = 17.4, RD = 8.9, parH = 0.56, pt = 0.34, parY = roofTop + parH / 2;
    addBox(RW, parH, pt, px, parY, RD / 2 - pt / 2, stone);
    addBox(RW, parH, pt, px, parY, -RD / 2 + pt / 2, stone);
    addBox(pt, parH, RD - pt * 2, px - RW / 2 + pt / 2, parY, 0, stone);
    addBox(pt, parH, RD - pt * 2, px + RW / 2 - pt / 2, parY, 0, stone);
    addBox(RW + 0.26, 0.12, pt + 0.26, px, roofTop + parH + 0.06, RD / 2 - pt / 2, trim, { cast: false });
    addBox(RW + 0.26, 0.12, pt + 0.26, px, roofTop + parH + 0.06, -RD / 2 + pt / 2, trim, { cast: false });
    addBox(pt + 0.26, 0.12, RD - pt * 2, px - RW / 2 + pt / 2, roofTop + parH + 0.06, 0, trim, { cast: false });
    addBox(pt + 0.26, 0.12, RD - pt * 2, px + RW / 2 - pt / 2, roofTop + parH + 0.06, 0, trim, { cast: false });
    // 屋顶设备平台、天窗与空调机组
    addBox(RW - 0.72, 0.08, RD - 0.72, px, roofTop + 0.04, 0, roofDeckMat, { cast: false, pick: false });
    addBox(8.4, 0.16, 3.7, px, roofTop + 0.14, 0, skyMat, { pick: false });
    addBox(9.0, 0.09, 0.28, px, roofTop + 0.24, -1.98, trim, { cast: false, pick: false });
    addBox(9.0, 0.09, 0.28, px, roofTop + 0.24, 1.98, trim, { cast: false, pick: false });
    addBox(9.0, 0.09, 0.22, px, roofTop + 0.24, 0, trim, { cast: false, pick: false });
    addBox(0.28, 0.09, 3.96, px - 4.36, roofTop + 0.24, 0, trim, { cast: false, pick: false });
    addBox(0.28, 0.09, 3.96, px + 4.36, roofTop + 0.24, 0, trim, { cast: false, pick: false });
    addBox(1.7, 0.82, 1.15, px + sx * 5.1, roofTop + 0.45, 1.85, trim);
    addBox(1.8, 0.08, 1.25, px + sx * 5.1, roofTop + 0.9, 1.85, bronze, { cast: false, pick: false });

    // 南北立面：大面落地窗（古铜窗套 + 百叶帘 + 窗台花池）+ 竖向窄窗
    for (const zs of [-1, 1]) {
      const zF = zs * 3.4;
      const wx = px - sx * 3.1;
      addBox(5.5, 2.7, 0.16, wx, winY, zF + zs * 0.03, bronze, { cast: false, pick: false });
      addBox(5.12, 2.38, 0.1, wx, winY, zF + zs * 0.08, glassMat, { cast: false, pick: false });
      // 窗内上部百叶帘
      addBox(5.0, 0.42, 0.04, wx, winY + 0.92, zF + zs * 0.14, blindMat, { cast: false, pick: false });
      for (let b = 0; b < 5; b++) addBox(5.0, 0.025, 0.05, wx, winY + 0.76 + b * 0.085, zF + zs * 0.155, bronze, { cast: false, pick: false });
      // 竖梃与横档
      for (const dx of [-1.28, 1.28]) addBox(0.09, 2.38, 0.1, wx + dx, winY, zF + zs * 0.145, bronze, { cast: false, pick: false });
      addBox(5.12, 0.09, 0.1, wx, winY + 0.42, zF + zs * 0.145, bronze, { cast: false, pick: false });
      // 石材窗台
      addBox(5.64, 0.16, 0.36, wx, winY - 1.36, zF + zs * 0.12, stoneWarm, { cast: false });
      // 窗下石材花池 + 常绿绿篱 + 零星红花
      addBox(4.6, 0.42, 0.56, wx, 0.45, zF + zs * 0.42, stoneWarm);
      addBox(4.3, 0.34, 0.42, wx, 0.78, zF + zs * 0.42, hedgeSolidMat, { cast: false });
      for (let f = 0; f < 6; f++) addBox(0.2, 0.16, 0.2, wx - 1.9 + f * 0.76 + (f % 2 ? 0.12 : -0.1), 1.0, zF + zs * (0.42 + (f % 2 ? 0.08 : -0.06)), flowerRedMat, { cast: false, pick: false });
      // 侧竖向窄窗
      const sxw = px + sx * 5.0;
      addBox(0.98, 2.86, 0.14, sxw, 2.65, zF + zs * 0.03, bronze, { cast: false, pick: false });
      addBox(0.78, 2.66, 0.08, sxw, 2.65, zF + zs * 0.08, glassMat, { cast: false, pick: false });
      for (const dyy of [-0.68, 0, 0.68]) addBox(0.78, 0.08, 0.1, sxw, 2.65 + dyy, zF + zs * 0.13, bronze, { cast: false, pick: false });
      // 檐下暖色灯带 + 墙脚洗墙灯带
      addBox(16.3, 0.055, 0.08, px, 4.74, zs * 4.22, stripMat, { cast: false, pick: false });
      addBox(13.6, 0.07, 0.1, px, 0.28, zs * 3.66, stripMat, { cast: false, pick: false });
      // 檐底筒灯
      for (let dl = -3; dl <= 3; dl++) downPos.push([px + dl * 2.25, roofTop - 0.46, zs * 4.12]);
    }

    // 外侧山墙：横向长窗 + 竖向古铜格栅
    const ox = px + sx * 7.52;
    addBox(0.16, 2.74, 5.34, ox, winY, 0, bronze, { cast: false, pick: false });
    addBox(0.08, 2.42, 4.94, ox + sx * 0.07, winY, 0, glassMat, { cast: false, pick: false });
    for (const dz of [-1.24, 0, 1.24]) addBox(0.1, 2.42, 0.09, ox + sx * 0.12, winY, dz, bronze, { cast: false, pick: false });
    addBox(0.1, 0.09, 4.94, ox + sx * 0.12, winY + 0.42, 0, bronze, { cast: false, pick: false });
    for (const dz of [-1.7, 1.7]) addBox(0.26, 2.78, 0.22, ox + sx * 0.03, winY, dz, stoneWarm, { cast: false });

    // 内侧车道立面：值班室观察窗 + 入口玻璃门 + 雨棚 + 铜牌
    const ix = px - sx * 7.52;
    addBox(0.15, 1.95, 2.5, ix, 2.55, 1.35, bronze, { cast: false, pick: false });
    addBox(0.07, 1.68, 2.24, ix - sx * 0.065, 2.55, 1.35, glassMat, { cast: false, pick: false });
    addBox(0.09, 1.68, 0.09, ix - sx * 0.11, 2.55, 1.35, bronze, { cast: false, pick: false });
    addBox(0.09, 0.08, 2.24, ix - sx * 0.11, 2.55 + 0.42, 1.35, bronze, { cast: false, pick: false });
    addBox(0.18, 2.55, 1.42, ix, 1.56, -1.55, bronze, { cast: false, pick: false });
    addBox(0.08, 2.28, 1.16, ix - sx * 0.07, 1.52, -1.55, glassMat, { cast: false, pick: false });
    addBox(0.11, 2.3, 0.06, ix - sx * 0.11, 1.54, -1.55, bronze, { cast: false, pick: false });
    addBox(0.1, 0.28, 0.06, ix - sx * 0.14, 1.32, -1.22, steel, { cast: false, pick: false });
    addBox(2.05, 0.12, 2.05, ix - sx * 0.95, 3.12, -1.55, stoneWarm);
    addBox(2.05, 0.08, 0.08, ix - sx * 0.95, 3.07, -2.55, bronze, { cast: false, pick: false });
    addBox(1.85, 0.045, 0.08, ix - sx * 0.95, 3.0, -1.55, stripMat, { cast: false, pick: false });
    const plaqueMesh = new THREE.Mesh(new THREE.PlaneGeometry(2.46, 0.62), guardPlaqueMat);
    plaqueMesh.position.set(ix - sx * 0.085, 3.92, 1.3);
    plaqueMesh.rotation.y = -sx * Math.PI / 2;
    g.add(plaqueMesh); tagPick(plaqueMesh, id);
  }
  // 檐底筒灯（实例化）
  if (downPos.length) {
    const dlMesh = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.09, 0.11, 0.05, 8), stripMat, downPos.length);
    downPos.forEach((p, i) => {
      tempObj.position.set(p[0], p[1], p[2]); tempObj.rotation.set(0, 0, 0); tempObj.scale.set(1, 1, 1); tempObj.updateMatrix();
      dlMesh.setMatrixAt(i, tempObj.matrix);
    });
    dlMesh.instanceMatrix.needsUpdate = true; dlMesh.frustumCulled = false; g.add(dlMesh);
  }

  /* ---------- 中央校名景墙：白麻石大板 + 左端斜切高翼 + 八枚红色立体字 ---------- */
  const SW = 24.0, SD = 1.12;
  const wallShape = new THREE.Shape();
  wallShape.moveTo(-SW / 2, 0.24);
  wallShape.lineTo(SW / 2, 0.24);
  wallShape.lineTo(SW / 2, 2.68);
  wallShape.lineTo(-SW / 2 + 1.55, 2.84);
  wallShape.lineTo(-SW / 2, 3.18);
  wallShape.closePath();
  const wallGeo = new THREE.ExtrudeGeometry(wallShape, { depth: SD, bevelEnabled: false, steps: 1 });
  wallGeo.translate(0, 0, -SD / 2);
  const wallMat = new THREE.MeshStandardMaterial({ color: '#f2eee4', roughness: 0.8, metalness: 0, emissive: '#cfc8ba', emissiveIntensity: 0.08 });
  const wallMesh = new THREE.Mesh(wallGeo, wallMat);
  wallMesh.castShadow = true; wallMesh.receiveShadow = true;
  g.add(wallMesh); tagPick(wallMesh, id);
  // 基座
  addBox(22.6, 0.26, SD + 0.42, 0.3, 0.13, 0, plinthMat, { receive: true });
  // 正反两面石材大板贴面（带拼缝与大理石淡纹）
  const wallFaceMat = new THREE.MeshStandardMaterial({ map: makeNorthGateWallTexture(), roughness: 0.74, metalness: 0.02, emissive: '#d6cfc0', emissiveIntensity: 0.1 });
  for (const side of [1, -1]) {
    const f = new THREE.Mesh(new THREE.PlaneGeometry(23.3, 2.28), wallFaceMat);
    f.position.set(0, 1.4, side * (SD / 2 + 0.012));
    f.rotation.y = side === 1 ? 0 : Math.PI;
    f.receiveShadow = true; g.add(f); tagPick(f, id);
  }
  // 斜向石材压顶 + 左端斜翼压顶（与墙面坡度一致）
  const capAng = Math.atan2(0.16, 22.5);
  const revMain = addBox(22.9, 0.035, SD + 0.04, 0.72, 2.745, 0, bronze, { cast: false, pick: false });
  revMain.rotation.z = -capAng;
  const capMain = addBox(22.9, 0.13, SD + 0.2, 0.72, 2.825, 0, trim);
  capMain.rotation.z = -capAng;
  const finAng = Math.atan2(0.34, 1.55);
  const revFin = addBox(1.72, 0.035, SD + 0.04, -11.22, 3.0, 0, bronze, { cast: false, pick: false });
  revFin.rotation.z = -finAng;
  const capFin = addBox(1.72, 0.13, SD + 0.2, -11.22, 3.08, 0, trim);
  capFin.rotation.z = -finAng;
  // 校名（正反两面，双向可读）
  const signTex = makeNorthGateSignTexture();
  const signMat = new THREE.MeshBasicMaterial({ map: signTex, transparent: true, depthWrite: false, toneMapped: false });
  const signW = 25.2, signH = signW * 280 / 2048;
  for (const side of [1, -1]) {
    const face = new THREE.Mesh(new THREE.PlaneGeometry(signW, signH), signMat);
    face.position.set(0, 1.55, side * (SD / 2 + 0.04));
    face.rotation.y = side === 1 ? 0 : Math.PI;
    g.add(face); tagPick(face, id);
  }
  // 景墙底部小型洗墙灯
  for (let i = -4; i <= 4; i++) {
    addBox(0.42, 0.1, 0.22, i * 2.7, 0.19, -SD / 2 - 0.22, bronze, { cast: false, pick: false });
    addBox(0.3, 0.04, 0.18, i * 2.7, 0.26, -SD / 2 - 0.22, stripMat, { cast: false, pick: false });
  }
  // 东门房临街墙面的门牌（鲁泰大道6666号）
  const addrMat = new THREE.MeshBasicMaterial({ map: makeNorthGateAddressTexture(), toneMapped: false });
  const addr = new THREE.Mesh(new THREE.PlaneGeometry(1.34, 0.42), addrMat);
  addr.position.set(18.05, 3.28, -3.435); addr.rotation.y = Math.PI;
  g.add(addr); tagPick(addr, id);

  /* ---------- 景墙端头：电动伸缩门机头（LED 屏）+ 收拢的不锈钢折叠门栅 ---------- */
  for (const sx of [-1, 1]) {
    const gx = sx * 12.55;
    addBox(0.58, 1.32, 0.74, gx, 0.66, -1.38, stoneWarm);
    addBox(0.62, 0.12, 0.78, gx, 1.34, -1.38, bronze);
    addBox(0.5, 0.14, 0.78, gx, 0.12, -1.38, bronze, { cast: false, pick: false });
    // 面向来客的 LED 屏（朝北 -z）
    const led = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.24), ledMat);
    led.position.set(gx, 1.02, -1.758); led.rotation.y = Math.PI; g.add(led); tagPick(led, id);
    addBox(0.54, 0.04, 0.08, gx, 1.24, -1.762, stripMat, { cast: false, pick: false });
    // 折叠收拢的伸缩门栅：竖向栅条 + 上下横梁 + 斜拉杆 + 小轮
    for (let k = 0; k < 5; k++) {
      addBox(0.05, 1.36, 0.08, sx * (12.95 + k * 0.16), 0.78, -1.38, steel, { cast: false, pick: false });
    }
    addBox(0.86, 0.07, 0.08, sx * 13.25, 1.42, -1.38, steel, { cast: false, pick: false });
    addBox(0.86, 0.07, 0.08, sx * 13.25, 0.16, -1.38, steel, { cast: false, pick: false });
    for (let k = 0; k < 3; k++) {
      const br = addBox(0.035, 1.3, 0.05, sx * (13.04 + k * 0.24), 0.79, -1.38, steel, { cast: false, pick: false });
      br.rotation.z = (k % 2 ? 0.34 : -0.34) * sx;
    }
    for (const wx of [12.98, 13.56]) {
      const wh = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.07, 10), bronze);
      wh.rotation.x = Math.PI / 2; wh.position.set(sx * wx, 0.12, -1.38); wh.castShadow = true; g.add(wh);
    }
  }

  /* ---------- 景墙前立体花坛（白色矮栅栏 + 高低错落的红黄花海，压在字脚以下不遮校名） ---------- */
  const bedW = 22.8, bedD = 2.05, bedZ = -2.0;
  const borderMat = new THREE.MeshStandardMaterial({ color: '#f1efe9', roughness: 0.72 });
  const soilMat = new THREE.MeshStandardMaterial({ color: '#5c4a3a', roughness: 1 });
  addBox(bedW, 0.36, bedD, 0, 0.20, bedZ, soilMat, { cast: false, receive: true, pick: false });
  // 白色花池围边
  for (const bx of [-bedW / 2, bedW / 2]) addBox(0.18, 0.46, bedD + 0.34, bx, 0.25, bedZ, borderMat);
  for (const bz of [bedZ - bedD / 2 - 0.08, bedZ + bedD / 2 + 0.08]) addBox(bedW + 0.36, 0.46, 0.18, 0, 0.25, bz, borderMat);
  // 外侧白色小栅栏（一排竖向栅条 + 上下横档）
  const picketN = 58;
  const picketGeo = new THREE.BoxGeometry(0.075, 0.62, 0.07);
  const picketMesh = new THREE.InstancedMesh(picketGeo, borderMat, picketN);
  picketMesh.castShadow = false; picketMesh.frustumCulled = false;
  const pz = bedZ - bedD / 2 - 0.26;
  for (let i = 0; i < picketN; i++) {
    tempObj.position.set(-bedW / 2 - 0.1 + (bedW + 0.2) * i / (picketN - 1), 0.55, pz);
    tempObj.rotation.set(0, 0, 0); tempObj.scale.set(1, 1, 1); tempObj.updateMatrix();
    picketMesh.setMatrixAt(i, tempObj.matrix);
  }
  picketMesh.instanceMatrix.needsUpdate = true;
  g.add(picketMesh); tagPick(picketMesh, id);
  addBox(bedW + 0.26, 0.075, 0.075, 0, 0.84, pz, borderMat, { cast: false, pick: false });
  addBox(bedW + 0.26, 0.075, 0.075, 0, 0.42, pz, borderMat, { cast: false, pick: false });
  // 花坛两侧白色栅栏（与正面围合）
  for (const sx of [-1, 1]) {
    const sxp = sx * (bedW / 2 + 0.1);
    for (let i = 0; i < 7; i++) {
      const pz2 = pz + 0.16 + (bedZ + bedD / 2 - 0.28 - pz - 0.16) * i / 6;
      addBox(0.07, 0.62, 0.075, sxp, 0.55, pz2, borderMat, { cast: false, pick: false });
    }
    addBox(0.075, 0.075, bedD + 0.28, sxp, 0.84, bedZ, borderMat, { cast: false, pick: false });
    addBox(0.075, 0.075, bedD + 0.28, sxp, 0.42, bedZ, borderMat, { cast: false, pick: false });
  }

  // 花坛内部：低矮常绿叶丛 + 密密匝匝的红黄小花团
  const rnd = seeded(91377);
  const foliageMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.92 });
  const foliageCount = 185;
  const foliage = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.36, 1), foliageMat, foliageCount);
  foliage.castShadow = false; foliage.frustumCulled = false;
  const greenPal = ['#3f7741', '#4c8447', '#568e4f', '#376a3c', '#669b58', '#71a15f'];
  for (let i = 0; i < foliageCount; i++) {
    const fx = (rnd() - 0.5) * (bedW - 0.7);
    const fz = bedZ + (rnd() - 0.5) * (bedD - 0.64);
    const s = 0.72 + rnd() * 0.5;
    tempObj.position.set(fx, 0.47 + rnd() * 0.07, fz);
    tempObj.rotation.set(rnd(), rnd() * TAU, rnd());
    tempObj.scale.set(s * 1.15, s * 0.62, s);
    tempObj.updateMatrix();
    foliage.setMatrixAt(i, tempObj.matrix);
    foliage.setColorAt(i, new THREE.Color(greenPal[Math.floor(rnd() * greenPal.length)]));
  }
  foliage.instanceMatrix.needsUpdate = true; if (foliage.instanceColor) foliage.instanceColor.needsUpdate = true;
  g.add(foliage); tagPick(foliage, id);

  const flowerMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.78 });
  const flowerCount = 540;
  const flowerGeo = new THREE.SphereGeometry(0.155, 6, 4);
  const flowers = new THREE.InstancedMesh(flowerGeo, flowerMat, flowerCount);
  flowers.castShadow = false; flowers.frustumCulled = false;
  const flowerPal = ['#d02b25', '#c4221e', '#db372e', '#e2473b', '#e85a4f', '#e77d92', '#ee9eb0', '#e8b23f', '#f1c45a', '#f4ead6'];
  for (let i = 0; i < flowerCount; i++) {
    const fx = (rnd() - 0.5) * (bedW - 0.72);
    const fz = bedZ - bedD / 2 + 0.32 + Math.pow(rnd(), 0.85) * (bedD - 0.58);
    const s = 0.72 + rnd() * 0.74;
    tempObj.position.set(fx, 0.68 + rnd() * 0.14, fz);
    tempObj.rotation.set(rnd() * 0.5, rnd() * TAU, rnd() * 0.5);
    tempObj.scale.set(s, s * 0.72, s);
    tempObj.updateMatrix();
    flowers.setMatrixAt(i, tempObj.matrix);
    const roll = rnd();
    const col = roll < 0.62 ? flowerPal[Math.floor(rnd() * 5)] : roll < 0.74 ? flowerPal[5 + Math.floor(rnd() * 2)] : roll < 0.95 ? flowerPal[7 + Math.floor(rnd() * 2)] : flowerPal[9];
    flowers.setColorAt(i, new THREE.Color(col));
  }
  flowers.instanceMatrix.needsUpdate = true; if (flowers.instanceColor) flowers.instanceColor.needsUpdate = true;
  g.add(flowers); tagPick(flowers, id);

  /* ---------- 花坛中心抬高半级：白石围边台地 + 更高的红黄花团 ---------- */
  const topW = 14.2, topD = 1.05, topZ = bedZ + 0.32;
  addBox(topW + 0.3, 0.62, topD + 0.3, 0, 0.29, topZ, borderMat);
  addBox(topW, 0.24, topD, 0, 0.54, topZ, soilMat, { cast: false, receive: true, pick: false });
  const foliage2 = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.34, 1), foliageMat, 60);
  foliage2.castShadow = false; foliage2.frustumCulled = false;
  for (let i = 0; i < 60; i++) {
    const fx = (rnd() - 0.5) * (topW - 0.5);
    const fz = topZ + (rnd() - 0.5) * (topD - 0.32);
    const s = 0.72 + rnd() * 0.42;
    tempObj.position.set(fx, 0.66 + rnd() * 0.06, fz);
    tempObj.rotation.set(rnd(), rnd() * TAU, rnd());
    tempObj.scale.set(s * 1.12, s * 0.6, s);
    tempObj.updateMatrix();
    foliage2.setMatrixAt(i, tempObj.matrix);
    foliage2.setColorAt(i, new THREE.Color(greenPal[Math.floor(rnd() * greenPal.length)]));
  }
  foliage2.instanceMatrix.needsUpdate = true; if (foliage2.instanceColor) foliage2.instanceColor.needsUpdate = true;
  g.add(foliage2); tagPick(foliage2, id);

  const flowers2 = new THREE.InstancedMesh(flowerGeo, flowerMat, 200);
  flowers2.castShadow = false; flowers2.frustumCulled = false;
  for (let i = 0; i < 200; i++) {
    const fx = (rnd() - 0.5) * (topW - 0.52);
    const fz = topZ + (rnd() - 0.5) * (topD - 0.28);
    const s = 0.72 + rnd() * 0.74;
    tempObj.position.set(fx, 0.82 + rnd() * 0.12, fz);
    tempObj.rotation.set(rnd() * 0.5, rnd() * TAU, rnd() * 0.5);
    tempObj.scale.set(s, s * 0.72, s);
    tempObj.updateMatrix();
    flowers2.setMatrixAt(i, tempObj.matrix);
    const roll = rnd();
    const col = roll < 0.6 ? flowerPal[Math.floor(rnd() * 5)] : roll < 0.74 ? flowerPal[5 + Math.floor(rnd() * 2)] : flowerPal[7 + Math.floor(rnd() * 2)];
    flowers2.setColorAt(i, new THREE.Color(col));
  }
  flowers2.instanceMatrix.needsUpdate = true; if (flowers2.instanceColor) flowers2.instanceColor.needsUpdate = true;
  g.add(flowers2); tagPick(flowers2, id);

  // 一品红苞片星簇：五角星形红/粉/金花头，让花海更接近实景“一品红”花坛
  const bractGeo = new THREE.ConeGeometry(0.24, 0.09, 5);
  const bractMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.72 });
  const bracts = new THREE.InstancedMesh(bractGeo, bractMat, 190);
  bracts.castShadow = false; bracts.frustumCulled = false;
  const bractPal = ['#d42a24', '#e0382e', '#c61f1c', '#ef4a3e', '#e2687f', '#e9b13d'];
  for (let i = 0; i < 190; i++) {
    const onTop = i < 78;
    const fx = (rnd() - 0.5) * ((onTop ? topW : bedW) - 0.8);
    const fz = onTop ? topZ + (rnd() - 0.5) * (topD - 0.26) : bedZ + (rnd() - 0.5) * (bedD - 0.62);
    const s = 0.75 + rnd() * 0.6;
    tempObj.position.set(fx, onTop ? 0.99 + rnd() * 0.09 : 0.92 + rnd() * 0.08, fz);
    tempObj.rotation.set(0, rnd() * TAU, 0);
    tempObj.scale.set(s, 0.8 + rnd() * 0.4, s);
    tempObj.updateMatrix(); bracts.setMatrixAt(i, tempObj.matrix);
    bracts.setColorAt(i, new THREE.Color(bractPal[Math.floor(rnd() * bractPal.length)]));
  }
  bracts.instanceMatrix.needsUpdate = true; if (bracts.instanceColor) bracts.instanceColor.needsUpdate = true;
  g.add(bracts); tagPick(bracts, id);

  /* ---------- 两侧跌落式翼墙（白麻石贴面 + 古铜压顶 + 顶部暖色灯带 + 前侧绿篱花带） ---------- */
  const wingSegs = [[7.0, 2.55], [5.8, 1.85], [4.6, 1.22]];
  const wingStart = GATE_PX + 7.6;
  for (const sx of [-1, 1]) {
    let ex = wingStart;
    wingSegs.forEach(([sw, sh], k) => {
      const cx = sx * (ex + sw / 2);
      addBox(sw, 0.36, 1.5, cx, 0.18, 0, plinthMat, { receive: true });
      addBox(sw, sh - 0.36, 1.12, cx, 0.36 + (sh - 0.36) / 2, 0, stone, { receive: true });
      addBox(sw + 0.22, 0.05, 1.2, cx, sh - 0.06, 0, bronze, { cast: false, pick: false });
      addBox(sw + 0.22, 0.15, 1.4, cx, sh + 0.075, 0, trim);
      const n = Math.max(2, Math.round(sw / 2.2));
      for (let i = 1; i < n; i++) {
        const rx = sx * (ex + sw * i / n);
        addBox(0.06, sh - 0.62, 0.04, rx, 0.36 + (sh - 0.36) / 2, -0.58, plinthMat, { cast: false, pick: false });
        addBox(0.06, sh - 0.62, 0.04, rx, 0.36 + (sh - 0.36) / 2, 0.58, plinthMat, { cast: false, pick: false });
      }
      addBox(sw - 0.3, 0.045, 0.06, cx, sh - 0.03, -0.6, stripMat, { cast: false, pick: false });
      addBox(sw - 0.3, 0.045, 0.06, cx, sh - 0.03, 0.6, stripMat, { cast: false, pick: false });
      ex += sw;
    });
    // 翼墙前的长条石材花池 + 绿篱
    const hx = sx * (wingStart + 8.5);
    addBox(16.8, 0.32, 1.86, hx, 0.17, -1.85, stoneWarm, { cast: false, receive: true, pick: false });
    addBox(16.3, 0.1, 1.46, hx, 0.36, -1.85, soilMat2, { cast: false, pick: false });
    addBox(16.0, 0.42, 1.16, hx, 0.62, -1.85, hedgeSolidMat, { receive: true, pick: false });
    for (let f = 0; f < 11; f++) addBox(0.24, 0.16, 0.22, hx - 7.2 + f * 1.44, 0.88, -1.85 + (f % 2 ? 0.14 : -0.1), flowerRedMat, { cast: false, pick: false });
  }

  /* ---------- 车行匝道：岗亭道闸（抬起状态） ---------- */
  const cabMat = new THREE.MeshStandardMaterial({ color: '#e8e6df', roughness: 0.48, metalness: 0.22 });
  const redMat = new THREE.MeshStandardMaterial({ color: '#d2342b', roughness: 0.55 });
  const whiteMat = new THREE.MeshStandardMaterial({ color: '#f3f0e8', roughness: 0.55 });
  for (const sx of [-1, 1]) {
    const lx = sx * laneX, bz = -4.95;
    const cabX = sx * (laneX + 1.86);
    addBox(0.44, 1.18, 0.44, cabX, 0.59, bz, cabMat);
    addBox(0.54, 0.08, 0.54, cabX, 1.22, bz, trim);
    addBox(0.2, 0.16, 0.08, cabX - sx * 0.1, 1.0, bz - 0.24, stripMat, { cast: false, pick: false });
    // 抬起的长臂
    for (let k = 0; k < 4; k++) {
      addBox(0.1, 0.93, 0.13, cabX - sx * (0.12 + k * 0.025), 1.72 + k * 0.95, bz, k % 2 ? whiteMat : redMat, { cast: false, pick: false });
    }
    // 道闸前的地面减速带
    addBox(3.1, 0.05, 0.34, lx, 0.145, bz - 0.8, redMat, { cast: false, pick: false });
  }

  /* ---------- 暖色庭院矮灯柱 ---------- */
  const bollardMat = new THREE.MeshStandardMaterial({ color: '#4a5350', roughness: 0.6, metalness: 0.35 });
  for (const sx of [-1, 1]) {
    for (const bx of [6.8, 20.6, 28.2]) {
      const bz = 4.45;
      addCyl(0.11, 0.13, 0.95, 8, sx * bx, 0.6, bz, bollardMat);
      addCyl(0.15, 0.15, 0.16, 8, sx * bx, 1.14, bz, stripMat);
    }
  }

  /* ---------- 门内两侧景观松与景石，框住水平延展的门区 ---------- */
  createTreeSystem(g, [
    { x: -19.6, z: 6.1, kind: 'pine', s: 0.72 },
    { x: 19.6, z: 6.1, kind: 'pine', s: 0.72 },
    { x: -51.2, z: 3.4, kind: 'pine', s: 0.78 },
    { x: 51.2, z: 3.4, kind: 'pine', s: 0.78 }
  ]);

  // 避让区：整座门区、前场与花坛（gate 标记用于小游戏按实体分块碰撞、留出两侧车行道）
  EXCL.push({ x: GX, z: GZ - 2.0, w: 106, d: 27, gate: true });
  return g;
}

/* ==========================================================================
   北门外 · 鲁泰大道（城市主干道街景）
   双向六车道 + 中央绿化带 + 两侧人行道、行道树、路灯、公交站、校门斑马线
   ========================================================================== */
function makeAvenueAsphaltTexture() {
  const c = document.createElement('canvas'); c.width = 1024; c.height = 512;
  const x = c.getContext('2d');
  const rnd = seeded(43117);
  x.fillStyle = '#565c60'; x.fillRect(0, 0, 1024, 512);
  // 大块磨损明暗
  for (let i = 0; i < 36; i++) {
    const bx = rnd() * 1024, by = rnd() * 512, br = 40 + rnd() * 110;
    const g = x.createRadialGradient(bx, by, 0, bx, by, br);
    g.addColorStop(0, rnd() > 0.5 ? 'rgba(190,198,200,.045)' : 'rgba(16,20,22,.07)');
    g.addColorStop(1, 'rgba(20,24,26,0)');
    x.fillStyle = g; x.beginPath(); x.arc(bx, by, br, 0, TAU); x.fill();
  }
  // 骨料颗粒
  for (let i = 0; i < 5200; i++) {
    const v = 70 + Math.round(rnd() * 86);
    x.fillStyle = `rgba(${v},${v + 4},${v + 6},${0.08 + rnd() * 0.13})`;
    const s = 0.9 + rnd() * 2.4;
    x.fillRect(rnd() * 1024, rnd() * 512, s, s);
  }
  // 车轮磨耗的纵向淡痕
  for (const zz of [116, 192, 328, 400]) {
    const g = x.createLinearGradient(0, zz - 34, 0, zz + 34);
    g.addColorStop(0, 'rgba(20,24,26,0)'); g.addColorStop(0.5, 'rgba(20,24,26,.12)'); g.addColorStop(1, 'rgba(20,24,26,0)');
    x.fillStyle = g; x.fillRect(0, zz - 34, 1024, 68);
  }
  const t = canvasTexture(c, true);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(24, 1);
  return t;
}

function makeAvenueSidewalkTexture(rx = 150, ry = 1.6) {
  const c = document.createElement('canvas'); c.width = 512; c.height = 512;
  const x = c.getContext('2d');
  const rnd = seeded(88423);
  x.fillStyle = '#d6d1c4'; x.fillRect(0, 0, 512, 512);
  const cols = 4, rows = 4, sw = 512 / cols, sh = 512 / rows;
  for (let r = 0; r < rows; r++) {
    for (let k = 0; k < cols; k++) {
      const v = Math.round((rnd() - 0.5) * 13);
      x.fillStyle = `rgb(${214 + v}, ${209 + v}, ${196 + Math.round(v * 0.85)})`;
      x.fillRect(k * sw + ((r % 2) ? sw * 0.5 : 0), r * sh, sw, sh);
      if (r % 2) { x.fillRect(k * sw - sw * 0.5, r * sh, sw * 0.5, sh); }
      // 石板细颗粒
      for (let s = 0; s < 44; s++) {
        x.fillStyle = rnd() < 0.5 ? 'rgba(96,90,80,.1)' : 'rgba(255,252,244,.18)';
        x.fillRect(k * sw + rnd() * sw, r * sh + rnd() * sh, 1.4, 1.4);
      }
    }
  }
  x.strokeStyle = 'rgba(84, 80, 70, 0.28)'; x.lineWidth = 2.2;
  for (let r = 0; r <= rows; r++) { x.beginPath(); x.moveTo(0, r * sh); x.lineTo(512, r * sh); x.stroke(); }
  for (let r = 0; r < rows; r++) {
    const off = (r % 2) ? sw * 0.5 : 0;
    for (let k = 0; k <= cols; k++) {
      x.beginPath(); x.moveTo(k * sw + off, r * sh); x.lineTo(k * sw + off, (r + 1) * sh); x.stroke();
    }
  }
  const t = canvasTexture(c, true);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rx, ry);
  return t;
}

function makeAvenueArrowTexture() {
  const c = document.createElement('canvas'); c.width = 128; c.height = 256;
  const x = c.getContext('2d');
  x.clearRect(0, 0, 128, 256);
  x.fillStyle = 'rgba(240, 235, 222, 0.94)';
  x.fillRect(52, 92, 24, 148);
  x.beginPath(); x.moveTo(64, 14); x.lineTo(112, 106); x.lineTo(16, 106); x.closePath(); x.fill();
  return canvasTexture(c, true);
}

function makeAvenueStreetSignTexture() {
  const c = document.createElement('canvas'); c.width = 768; c.height = 192;
  const x = c.getContext('2d');
  x.fillStyle = '#1f6845'; x.fillRect(0, 0, 768, 192);
  x.strokeStyle = '#f2f3ed'; x.lineWidth = 7; x.strokeRect(9, 9, 750, 174);
  x.fillStyle = '#ffffff'; x.textAlign = 'left'; x.textBaseline = 'middle';
  x.font = `700 86px ${FONT_SANS}`; x.fillText('鲁泰大道', 42, 80);
  x.font = `600 30px ${FONT_SANS}`; x.fillStyle = 'rgba(242,243,237,.9)'; x.fillText('LUTAI AVENUE', 46, 150);
  // 右侧黄底“北门”角标（不画方向箭头，避免双面观看时方向相反）
  x.fillStyle = '#f4d27a'; x.beginPath(); x.roundRect(566, 44, 160, 104, 12); x.fill();
  x.fillStyle = '#1f6845'; x.textAlign = 'center'; x.font = `700 60px ${FONT_SANS}`; x.fillText('北门', 646, 98);
  return canvasTexture(c, true);
}

function makeAvenueGateSignTexture() {
  const c = document.createElement('canvas'); c.width = 640; c.height = 360;
  const x = c.getContext('2d');
  x.fillStyle = '#1f5ea8'; x.fillRect(0, 0, 640, 360);
  x.strokeStyle = '#f4f6f2'; x.lineWidth = 8; x.strokeRect(12, 12, 616, 336);
  x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillStyle = '#ffffff';
  x.font = `700 68px ${FONT_SANS}`; x.fillText('山东农业工程学院', 320, 92);
  x.font = `600 22px ${FONT_SANS}`; x.fillStyle = 'rgba(244,246,242,.86)';
  x.fillText('SHANDONG AGRICULTURE ENGINEERING UNIVERSITY', 320, 144);
  x.fillStyle = '#f4d27a'; x.fillRect(52, 178, 536, 3);
  x.fillStyle = '#ffffff'; x.font = `700 78px ${FONT_SANS}`; x.fillText('淄博校区 · 北门', 320, 248);
  x.fillStyle = '#f4d27a'; x.font = `600 28px ${FONT_SANS}`; x.fillText('鲁泰大道 6666 号  ·  进校车辆请减速慢行', 320, 314);
  return canvasTexture(c, true);
}

function makeAvenueBusStopTexture() {
  const c = document.createElement('canvas'); c.width = 768; c.height = 256;
  const x = c.getContext('2d');
  x.fillStyle = '#f1f2ed'; x.fillRect(0, 0, 768, 256);
  x.fillStyle = '#1f5ea8'; x.fillRect(0, 0, 768, 72);
  x.fillStyle = '#ffffff'; x.textAlign = 'left'; x.textBaseline = 'middle';
  x.font = `700 40px ${FONT_SANS}`; x.fillText('公交站 · 山东农业工程学院', 28, 38);
  x.fillStyle = '#1e3a52'; x.font = `700 38px ${FONT_SANS}`; x.fillText('鲁泰大道（北门）站', 28, 112);
  x.fillStyle = 'rgba(30,58,82,.72)'; x.font = `600 22px ${FONT_SANS}`;
  x.fillText('BUS STOP · LUTAI AVENUE · NORTH GATE', 30, 154);
  x.fillStyle = '#dfe7ee'; x.fillRect(28, 182, 712, 2);
  x.fillStyle = '#2f6fa8'; x.font = `600 23px ${FONT_SANS}`; x.fillText('城市公交 · 校园接驳    有序排队 · 文明乘车', 30, 218);
  return canvasTexture(c, true);
}

function makeAvenueBusPoleTexture() {
  const c = document.createElement('canvas'); c.width = 256; c.height = 512;
  const x = c.getContext('2d');
  x.fillStyle = '#1f5ea8'; x.fillRect(0, 0, 256, 512);
  x.strokeStyle = '#f4f6f2'; x.lineWidth = 7; x.strokeRect(10, 10, 236, 492);
  // 极简公交车图标
  x.fillStyle = '#ffffff'; x.beginPath(); x.roundRect(54, 76, 148, 126, 16); x.fill();
  x.fillStyle = '#1f5ea8'; x.fillRect(68, 94, 50, 44); x.fillRect(138, 94, 50, 44);
  x.fillStyle = '#ffffff'; x.beginPath(); x.arc(86, 212, 20, 0, TAU); x.fill(); x.beginPath(); x.arc(170, 212, 20, 0, TAU); x.fill();
  x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillStyle = '#ffffff';
  x.font = `700 62px ${FONT_SANS}`; x.fillText('公交站', 128, 318);
  x.font = `600 28px ${FONT_SANS}`; x.fillStyle = 'rgba(244,246,242,.86)'; x.fillText('BUS STOP', 128, 382);
  x.font = `600 25px ${FONT_SANS}`; x.fillText('鲁泰大道', 128, 446);
  return canvasTexture(c, true);
}

function makeAvenueBusDestTexture() {
  const c = document.createElement('canvas'); c.width = 512; c.height = 128;
  const x = c.getContext('2d');
  x.fillStyle = '#141b1e'; x.fillRect(0, 0, 512, 128);
  x.strokeStyle = '#3c494d'; x.lineWidth = 4; x.strokeRect(4, 4, 504, 120);
  x.fillStyle = '#ffc653'; x.textAlign = 'center'; x.textBaseline = 'middle';
  x.font = `700 56px ${FONT_SANS}`; x.fillText('山东农业工程学院', 256, 66);
  return canvasTexture(c, true);
}

function addNorthAvenueBus(group, bx, bz, brot) {
  const bus = new THREE.Group();
  bus.position.set(bx, 0.06, bz); bus.rotation.y = brot;
  group.add(bus);
  const mBody = new THREE.MeshStandardMaterial({ color: '#edf0ec', roughness: 0.44, metalness: 0.16 });
  const mBlue = new THREE.MeshStandardMaterial({ color: '#2f6fa8', roughness: 0.48, metalness: 0.18 });
  const mGlass = new THREE.MeshStandardMaterial({ color: '#22343d', roughness: 0.16, metalness: 0.5 });
  const mDark = new THREE.MeshStandardMaterial({ color: '#1e2224', roughness: 0.9 });
  const mHead = new THREE.MeshStandardMaterial({ color: '#fff4d8', roughness: 0.35, emissive: '#ffe7b0', emissiveIntensity: 0.25 });
  const mTail = new THREE.MeshStandardMaterial({ color: '#b32722', roughness: 0.5, emissive: '#ff3b2e', emissiveIntensity: 0.18 });
  const add = (w, h, d, x, y, z, mat, cast = true) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z); m.castShadow = cast; m.receiveShadow = false; bus.add(m); return m;
  };
  // 车身：下半蓝色涂装 + 白色车体
  add(2.5, 2.72, 11.4, 0, 1.82, 0, mBody);
  add(2.54, 0.82, 11.42, 0, 0.97, 0, mBlue);
  // 侧窗与前后风挡
  add(2.54, 0.95, 8.9, 0, 2.36, 0.25, mGlass, false);
  add(2.18, 1.08, 0.1, 0, 2.32, 5.71, mGlass, false);
  add(2.18, 0.86, 0.1, 0, 2.4, -5.71, mGlass, false);
  // 侧窗白色立柱
  for (let k = 0; k < 8; k++) {
    const zz = -4.1 + k * 1.25;
    add(2.58, 0.97, 0.14, 0, 2.36, zz, mBody, false);
  }
  // 车顶空调与顶沿
  add(2.3, 0.16, 10.8, 0, 3.24, 0, mBlue, false);
  add(1.7, 0.24, 3.0, 0, 3.43, -0.6, mBody, false);
  // 车轮
  for (const wx of [-1.23, 1.23]) {
    for (const wz of [-3.55, 3.55]) {
      const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.52, 0.52, 0.3, 14), mDark);
      wheel.rotation.z = Math.PI / 2; wheel.position.set(wx, 0.52, wz); bus.add(wheel);
    }
  }
  // 车灯
  for (const sx of [-1, 1]) {
    add(0.42, 0.18, 0.06, sx * 0.78, 1.12, 5.72, mHead, false);
    add(0.42, 0.16, 0.06, sx * 0.8, 1.2, -5.72, mTail, false);
  }
  // 前后线路显示屏
  const destMat = new THREE.MeshBasicMaterial({ map: makeAvenueBusDestTexture(), toneMapped: false });
  const front = new THREE.Mesh(new THREE.PlaneGeometry(1.95, 0.48), destMat);
  front.position.set(0, 2.92, 5.76); bus.add(front);
  const rear = front.clone(); rear.position.set(0, 2.92, -5.76); rear.rotation.y = Math.PI; bus.add(rear);
}

function buildZiboNorthAvenue(group) {
  const rnd = seeded(60271);
  const addFlat = (w, h, d, x, y, z, mat, receive = true) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z); m.castShadow = false; m.receiveShadow = receive;
    group.add(m); return m;
  };
  const asphaltMat = new THREE.MeshStandardMaterial({ map: makeAvenueAsphaltTexture(), roughness: 0.95, metalness: 0 });
  const sidewalkMat = new THREE.MeshStandardMaterial({ map: makeAvenueSidewalkTexture(150, 1.6), color: '#b6b0a3', roughness: 0.92, metalness: 0 });
  const apronMat = new THREE.MeshStandardMaterial({ map: makeAvenueSidewalkTexture(7, 1.5), color: '#b3ada0', roughness: 0.9, metalness: 0 });
  const curbMat = new THREE.MeshStandardMaterial({ color: '#d3cec1', roughness: 0.88 });
  const medianCurbMat = new THREE.MeshStandardMaterial({ color: '#c8c3b6', roughness: 0.9 });
  const whiteMat = new THREE.MeshStandardMaterial({ color: '#e9e4d6', roughness: 0.8 });
  const yellowLineMat = new THREE.MeshStandardMaterial({ color: '#d6ae4d', roughness: 0.8 });
  const grassMat = new THREE.MeshStandardMaterial({ color: '#79a963', roughness: 0.96 });
  const hedgeMat = new THREE.MeshStandardMaterial({ color: '#4f8349', roughness: 0.95 });
  const simpleAsphalt = new THREE.MeshStandardMaterial({ color: '#565c5f', roughness: 0.96 });
  const borderLight = new THREE.MeshStandardMaterial({ color: '#ece8dd', roughness: 0.82 });
  const soilMat = new THREE.MeshStandardMaterial({ color: '#5d4a39', roughness: 1 });

  const X0 = -640, X1 = 640, W = X1 - X0;
  const Z_MID = -338, Z_ROAD_S = -322, Z_ROAD_N = -354;
  const GAP_L = 20.5, GAP_R = 39.5, CROSS_X = 30;

  /* ---------- 车行道、人行道、路缘石 ---------- */
  addFlat(W, 0.06, 32, 0, 0.03, Z_MID, asphaltMat);
  addFlat(W, 0.12, 6.4, 0, 0.06, -357.2, sidewalkMat);
  addFlat(W, 0.12, 6.4, 0, 0.06, -318.8, sidewalkMat);
  addFlat(W, 0.18, 0.26, 0, 0.09, Z_ROAD_N - 0.05, curbMat);
  addFlat(W, 0.18, 0.26, 0, 0.09, Z_ROAD_S + 0.05, curbMat);

  /* ---------- 中央绿化带（斑马线处留出安全岛开口） ---------- */
  const medSegs = [[X0, GAP_L], [GAP_R, X1]];
  for (const [xa, xb] of medSegs) {
    const sw = xb - xa, cx = (xa + xb) / 2;
    addFlat(sw, 0.26, 8.0, cx, 0.13, Z_MID, medianCurbMat);
    addFlat(sw - 0.5, 0.08, 7.4, cx, 0.3, Z_MID, grassMat);
  }
  // 斑马线中央安全岛（中灰花岗岩铺装，避免强光下泛白）
  const islandMat = new THREE.MeshStandardMaterial({ color: '#5e5b55', roughness: 0.95 });
  addFlat(8.8, 0.1, 8.4, CROSS_X, 0.1, Z_MID, islandMat);
  // 修剪绿篱（实例化，两列）
  const hedgePos = [];
  for (const [xa, xb] of medSegs) {
    for (let x = xa + 3.2; x + 10.6 < xb - 1; x += 12.6) {
      hedgePos.push([x + 5.3, -341.15]); hedgePos.push([x + 5.3, -334.85]);
    }
  }
  const hedgeMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(10.6, 0.64, 1.08), hedgeMat, hedgePos.length);
  hedgePos.forEach((p, i) => {
    tempObj.position.set(p[0], 0.66, p[1]); tempObj.rotation.set(0, 0, 0); tempObj.scale.set(1, 1, 1); tempObj.updateMatrix();
    hedgeMesh.setMatrixAt(i, tempObj.matrix);
  });
  hedgeMesh.instanceMatrix.needsUpdate = true; hedgeMesh.receiveShadow = true; hedgeMesh.frustumCulled = false;
  group.add(hedgeMesh);
  // 中央绿化带里的花境灌木（绿 + 红粉黄交替）
  const avBushes = [];
  const avGreens = ['#4f8348', '#5d9150', '#6b9d56', '#457a45'];
  const avBlooms = ['#cf3a32', '#df4d43', '#e9826b', '#f0a53d', '#f2c85e'];
  for (const [xa, xb] of medSegs) {
    for (let x = xa + 2.4; x < xb - 3; x += 4.4) {
      avBushes.push({
        x, z: -339.65 + (rnd() - 0.5) * 0.7, s: 0.34 + rnd() * 0.12, y: 0.3,
        c: rnd() < 0.6 ? avGreens[Math.floor(rnd() * avGreens.length)] : avBlooms[Math.floor(rnd() * avBlooms.length)]
      });
      avBushes.push({
        x: x + 2.1, z: -336.35 + (rnd() - 0.5) * 0.7, s: 0.32 + rnd() * 0.12, y: 0.3,
        c: rnd() < 0.56 ? avGreens[Math.floor(rnd() * avGreens.length)] : avBlooms[Math.floor(rnd() * avBlooms.length)]
      });
    }
  }
  createBushes(group, avBushes);

  /* ---------- 车道标线：边缘实线、车道虚线、停止线、导向箭头 ---------- */
  const markH = 0.012, markY = 0.06 + markH / 2;
  for (const zz of [-322.9, -333.1, -342.9, -353.1]) addFlat(W, markH, 0.16, 0, markY, zz, whiteMat, false);
  const dashPts = [];
  for (let x = -636; x < 636; x += 10) {
    const cxd = x + 2.2;
    if (Math.abs(cxd - CROSS_X) < 9.2) continue;
    for (const zz of [-326.0, -330.0, -346.0, -350.0]) dashPts.push([cxd, zz]);
  }
  const dashMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(4.4, markH, 0.14), whiteMat, dashPts.length);
  dashPts.forEach((p, i) => {
    tempObj.position.set(p[0], markY, p[1]); tempObj.rotation.set(0, 0, 0); tempObj.scale.set(1, 1, 1); tempObj.updateMatrix();
    dashMesh.setMatrixAt(i, tempObj.matrix);
  });
  dashMesh.instanceMatrix.needsUpdate = true; dashMesh.frustumCulled = false; group.add(dashMesh);
  // 停止线
  addFlat(0.42, markH, 11.2, 22.7, markY, -328, whiteMat, false);
  addFlat(0.42, markH, 11.2, 37.3, markY, -348, whiteMat, false);
  // 校门正对处的斑马线（南北两幅 + 安全岛）
  const zebraPts = [], islandZebraPts = [];
  for (let zz = -333.1; zz < -322.8; zz += 1.15) { zebraPts.push([zz + 0.26, markY]); }
  for (let zz = -353.1; zz < -342.8; zz += 1.15) { zebraPts.push([zz + 0.26, markY]); }
  for (let zz = -342.1; zz < -333.9; zz += 1.15) { islandZebraPts.push([zz + 0.26, 0.15 + markH / 2]); }
  const zebraGeo = new THREE.BoxGeometry(7.4, markH, 0.54);
  const zebraMesh = new THREE.InstancedMesh(zebraGeo, whiteMat, zebraPts.length + islandZebraPts.length);
  [...zebraPts, ...islandZebraPts].forEach(([zz, yy], i) => {
    tempObj.position.set(CROSS_X, yy, zz); tempObj.rotation.set(0, 0, 0); tempObj.scale.set(1, 1, 1); tempObj.updateMatrix();
    zebraMesh.setMatrixAt(i, tempObj.matrix);
  });
  zebraMesh.instanceMatrix.needsUpdate = true; zebraMesh.frustumCulled = false; group.add(zebraMesh);
  // 车道导向箭头
  const arrowMat = new THREE.MeshBasicMaterial({ map: makeAvenueArrowTexture(), transparent: true, depthWrite: false, toneMapped: false });
  const arrowGeo = new THREE.PlaneGeometry(1.25, 3.5); arrowGeo.rotateX(-Math.PI / 2);
  const addArrow = (x, z, dir) => {
    const m = new THREE.Mesh(arrowGeo, arrowMat);
    m.position.set(x, 0.076, z); m.rotation.y = dir > 0 ? -Math.PI / 2 : Math.PI / 2; m.renderOrder = 2; group.add(m);
  };
  for (const zz of [-324.0, -328.0, -332.0]) { addArrow(6, zz, 1); addArrow(64, zz, 1); }
  for (const zz of [-344.0, -348.0, -352.0]) { addArrow(52, zz, -1); addArrow(-8, zz, -1); }

  /* ---------- 校门外接驳区：斑马线落脚铺装、车行坡道、两侧花池 ---------- */
  addFlat(40, 0.13, 8.8, 30, 0.065, -317.6, apronMat);
  for (const dx of [17, 43]) {
    addFlat(7.2, 0.06, 8.8, dx, 0.1, -317.6, simpleAsphalt, false);
    for (const off of [-1.85, 1.85]) addFlat(0.12, 0.012, 8.4, dx + off, 0.136, -317.6, yellowLineMat, false);
    // 坡道口让行标线
    for (let k = 0; k < 8; k++) addFlat(0.55, 0.012, 0.16, dx - 2.4 + k * 0.68, 0.136, -321.35, whiteMat, false);
  }
  for (const bx of [-5, 65]) {
    addFlat(30.2, 0.32, 2.2, bx, 0.16, -314.6, borderLight);
    addFlat(29.4, 0.1, 1.56, bx, 0.37, -314.6, soilMat, false);
    const bedItems = [];
    for (let x = bx - 13.7; x <= bx + 13.7; x += 2.15) {
      const roll = rnd();
      bedItems.push({
        x, z: -314.6 + (rnd() - 0.5) * 0.42, s: 0.34 + rnd() * 0.12, y: 0.42,
        c: roll < 0.58 ? avGreens[Math.floor(rnd() * avGreens.length)] : avBlooms[Math.floor(rnd() * avBlooms.length)]
      });
    }
    createBushes(group, bedItems);
  }

  /* ---------- 中央绿化带乔木 + 双臂路灯 ---------- */
  const medianTrees = [];
  const treeKinds = ['maple', 'green', 'ginkgo', 'green', 'blossom'];
  let ti = 0;
  for (let x = -490; x <= 490; x += 15.5) {
    if (Math.abs(x - CROSS_X) < 15) continue;
    medianTrees.push({ x: x + (rnd() - 0.5) * 1.2, z: Z_MID + (rnd() - 0.5) * 0.5, kind: treeKinds[ti++ % treeKinds.length], s: 0.72 + rnd() * 0.12, y: 0.32 });
  }
  createTreeSystem(group, medianTrees);
  const lampPos = [];
  for (let x = -482.25; x <= 490; x += 46.5) {
    if (Math.abs(x - CROSS_X) < 17) continue;
    lampPos.push([x, Z_MID, 0, -1]);
    lampPos.push([x, Z_MID, 0, 1]);
  }
  addStreetLamps(group, lampPos);

  /* ---------- 两侧人行道行道树 + 北侧绿带背景树 ---------- */
  const walkTrees = [];
  let wi = 0;
  for (let x = -480; x <= 480; x += 17) {
    const kind = treeKinds[(wi++) % treeKinds.length];
    if (x < 8 || x > 92) {
      walkTrees.push({ x: x + (rnd() - 0.5) * 1.8, z: -357.2, kind, s: 0.82 + rnd() * 0.12, y: 0.12 });
    }
    if (x < -34 || x > 96) {
      walkTrees.push({ x: x + 8.5 + (rnd() - 0.5) * 1.8, z: -318.8, kind: treeKinds[(wi + 2) % treeKinds.length], s: 0.82 + rnd() * 0.12, y: 0.12 });
    }
  }
  for (let x = -98; x <= 160; x += 12.5) {
    if (x > 2 && x < 58) continue; // 保留出生点与镜头后方的通透视野
    walkTrees.push({ x: x + (rnd() - 0.5) * 1.6, z: -364.5 + (rnd() - 0.5) * 1.2, kind: x % 25 < 12 ? 'green' : 'ginkgo', s: 0.86 + rnd() * 0.14, y: 0 });
  }
  createTreeSystem(group, walkTrees);

  /* ---------- 路名牌、入口导示牌 ---------- */
  const steelMat = new THREE.MeshStandardMaterial({ color: '#414b48', roughness: 0.56, metalness: 0.38 });
  {
    // 校门路口路名牌（双面独立贴图，两面文字均为正向）
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.095, 3.75, 10), steelMat);
    pole.position.set(54.2, 1.875, -320.35); pole.castShadow = true; group.add(pole);
    const bladeMat = new THREE.MeshBasicMaterial({ map: makeAvenueStreetSignTexture(), toneMapped: false });
    const bladeGroup = new THREE.Group(); bladeGroup.position.set(54.2, 3.38, -320.35); group.add(bladeGroup);
    const bladeCore = new THREE.Mesh(new THREE.BoxGeometry(2.45, 0.61, 0.06), new THREE.MeshStandardMaterial({ color: '#1f6845', roughness: 0.6 }));
    bladeGroup.add(bladeCore);
    const bladeN = new THREE.Mesh(new THREE.PlaneGeometry(2.45, 0.61), bladeMat);
    bladeN.position.z = -0.033; bladeN.rotation.y = Math.PI; bladeGroup.add(bladeN);
    const bladeS = new THREE.Mesh(new THREE.PlaneGeometry(2.45, 0.61), bladeMat);
    bladeS.position.z = 0.033; bladeGroup.add(bladeS);
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.11, 10, 8), steelMat);
    cap.position.set(54.2, 3.78, -320.35); group.add(cap);
  }
  {
    // 校门入口导示牌（面向北门外来客）
    const guide = new THREE.Group();
    guide.position.set(43.6, 0.12, -320.2); group.add(guide);
    const frameMat = new THREE.MeshStandardMaterial({ color: '#273c36', roughness: 0.56, metalness: 0.3 });
    for (const px of [-1.03, 1.03]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.11, 3.15, 0.11), frameMat);
      post.position.set(px, 1.575, 0.03); post.castShadow = true; guide.add(post);
      const foot = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.08, 0.3), frameMat);
      foot.position.set(px, 0.04, 0.03); guide.add(foot);
    }
    const box = new THREE.Mesh(new THREE.BoxGeometry(2.72, 1.56, 0.12), frameMat);
    box.position.set(0, 2.55, 0.02); box.castShadow = true; guide.add(box);
    const faceMat = new THREE.MeshBasicMaterial({ map: makeAvenueGateSignTexture(), toneMapped: false });
    const face = new THREE.Mesh(new THREE.PlaneGeometry(2.58, 1.45), faceMat);
    face.position.set(0, 2.55, -0.045); face.rotation.y = Math.PI; guide.add(face);
    const back = new THREE.Mesh(new THREE.PlaneGeometry(2.58, 1.45), new THREE.MeshBasicMaterial({ color: '#80918b' }));
    back.position.set(0, 2.55, 0.085); guide.add(back);
  }

  /* ---------- 公交站台（北侧人行道） + 进站公交车 ---------- */
  {
    const busGroup = new THREE.Group();
    busGroup.position.set(0, 0, 0); group.add(busGroup);
    const steel = new THREE.MeshStandardMaterial({ color: '#3c4643', roughness: 0.55, metalness: 0.42 });
    const roofMatBus = new THREE.MeshStandardMaterial({ color: '#58615f', roughness: 0.6, metalness: 0.28 });
    const glassBus = new THREE.MeshStandardMaterial({ color: '#8bb9c9', roughness: 0.12, metalness: 0.25, transparent: true, opacity: 0.36 });
    const blueBand = new THREE.MeshStandardMaterial({ color: '#2f6fa8', roughness: 0.5 });
    const woodMat = new THREE.MeshStandardMaterial({ color: '#a57442', roughness: 0.72 });
    const bAdd = (w, h, d, x, y, z, mat, cast = true) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      m.position.set(x, y, z); m.castShadow = cast; m.receiveShadow = false; busGroup.add(m); return m;
    };
    for (const px of [68.4, 74.0, 79.6]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.075, 2.62, 10), steel);
      post.position.set(px, 0.12 + 1.31, -359.15); post.castShadow = true; busGroup.add(post);
    }
    bAdd(12.6, 0.14, 2.6, 74.0, 2.86, -358.15, roofMatBus);
    bAdd(12.6, 0.22, 0.08, 74.0, 2.68, -356.86, blueBand, false);
    bAdd(11.7, 1.54, 0.055, 74.0, 1.74, -359.3, glassBus, false);
    // 侧面挡风玻璃
    bAdd(0.055, 1.54, 1.7, 68.35, 1.74, -358.4, glassBus, false);
    bAdd(0.055, 1.54, 1.7, 79.65, 1.74, -358.4, glassBus, false);
    // 站牌灯箱
    const boardMat = new THREE.MeshBasicMaterial({ map: makeAvenueBusStopTexture(), toneMapped: false });
    const board = new THREE.Mesh(new THREE.PlaneGeometry(4.7, 1.57), boardMat);
    board.position.set(75.5, 1.78, -359.255); busGroup.add(board);
    // 木条长椅
    bAdd(3.9, 0.1, 0.48, 73.2, 0.65, -358.55, woodMat);
    for (const bx of [71.7, 74.7]) bAdd(0.1, 0.54, 0.4, bx, 0.35, -358.55, steel, false);
    // 站牌立杆（靠近路缘）
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.07, 3.35, 10), steel);
    pole.position.set(83.3, 0.12 + 1.675, -355.0); pole.castShadow = true; busGroup.add(pole);
    const poleMat = new THREE.MeshBasicMaterial({ map: makeAvenueBusPoleTexture(), toneMapped: false });
    const plateGroup = new THREE.Group(); plateGroup.position.set(83.3, 3.1, -355.0); busGroup.add(plateGroup);
    const plateCore = new THREE.Mesh(new THREE.BoxGeometry(0.06, 1.3, 0.74), new THREE.MeshStandardMaterial({ color: '#1f5ea8', roughness: 0.55 }));
    plateGroup.add(plateCore);
    // 东西两面分别贴正向贴图：面向人行道（西）与面向车行道（东）都能正常阅读
    const plateW = new THREE.Mesh(new THREE.PlaneGeometry(0.74, 1.3), poleMat);
    plateW.position.x = -0.033; plateW.rotation.y = -Math.PI / 2; plateGroup.add(plateW);
    const plateE = new THREE.Mesh(new THREE.PlaneGeometry(0.74, 1.3), poleMat);
    plateE.position.x = 0.033; plateE.rotation.y = Math.PI / 2; plateGroup.add(plateE);
  }
  addNorthAvenueBus(group, 77, -352.1, -Math.PI / 2);

  /* ---------- 路面上行驶/等灯的社会车辆 ---------- */
  createCarSystem(group, [
    { x: 18, z: -324.0, y: 0.06, rot: Math.PI / 2, color: '#e9e8e3' },
    { x: 48, z: -344.0, y: 0.06, rot: -Math.PI / 2, color: '#334f6d' },
    { x: 112, z: -351.9, y: 0.06, rot: -Math.PI / 2, color: '#e4e5e6' },
    { x: -70, z: -328.0, y: 0.06, rot: Math.PI / 2, color: '#a5352c' }
  ]);
}

/* ===== 02c_zibo_landscape.js ===== */
/* ==========================================================================
   02C · 淄博校区：山水景观、亭廊桥台、植被与照明
   ========================================================================== */

function isFreeSpot(x, z, pad = 1) {
  const isZibo = !buildTarget || buildTarget.id === 'zibo';
  const boundary = isZibo ? ZIBO_BOUNDARY : JINAN_BOUNDARY;
  if (!pointInPoly(x, z, boundary)) return false;
  if (distToPolygonEdge(x, z, boundary) < 3 + pad) return false;
  if (isZibo) {
    if (pointInPoly(x, z, ZIBO_LAKE)) return false;
    if (distToPolygonEdge(x, z, ZIBO_LAKE) < 1.3 + pad * 0.5) return false;
    if (Math.hypot(x - ZIBO_HILL.x, z - ZIBO_HILL.z) < ZIBO_HILL.r + 1.5 + pad) return false;
  }
  for (const rd of roads) {
    if (distToPolyline(x, z, rd.pts) < rd.w / 2 + 2.4 + pad) return false;
  }
  for (const e of EXCL) {
    if (e.r) {
      if (Math.hypot(x - e.x, z - e.z) < e.r + pad) return false;
    } else if (Math.abs(x - e.x) < e.w / 2 + pad && Math.abs(z - e.z) < e.d / 2 + pad) {
      return false;
    }
  }
  return true;
}

function hillHeightAt(x, z) {
  const d = Math.hypot(x - ZIBO_HILL.x, z - ZIBO_HILL.z);
  return ZIBO_HILL.h * Math.sqrt(Math.max(0, 1 - (d / ZIBO_HILL.r) ** 2));
}

/* ------------------------------ 水面与荷塘 ------------------------------ */
function buildZiboWater(group) {
  const shape = shapeFromXZ(ZIBO_LAKE);
  const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.28, bevelEnabled: false, curveSegments: 10, steps: 1 });
  geo.rotateX(-Math.PI / 2);
  const mat = makeWaterMaterial();
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = 0.12;
  mesh.userData.noExport = true;
  mesh.renderOrder = 1;
  group.add(mesh);

  // 荷叶（实例化）
  const rnd = seeded(52012);
  const pads = [];
  const clusters = [[-156, -44], [-124, -68], [-64, -52], [-22, -74], [66, -70], [72, 108], [-18, 92], [-150, 44], [-160, -12], [-48, 44]];
  let guard = 0;
  while (pads.length < 52 && guard++ < 600) {
    const cl = clusters[Math.floor(rnd() * clusters.length)];
    const x = cl[0] + (rnd() - 0.5) * 22, z = cl[1] + (rnd() - 0.5) * 18;
    if (!pointInPoly(x, z, ZIBO_LAKE)) continue;
    if (x > -36 && x < 94 && z > -16 && z < 96) continue; // 图书馆岛台
    if (distToSegment(x, z, -188, -66, -130, -106) < 5) continue; // 观澜桥
    pads.push([x, z, 1.0 + rnd() * 1.15]);
  }
  const padGeo = new THREE.CircleGeometry(1, 12);
  padGeo.rotateX(-Math.PI / 2);
  const padMat = new THREE.MeshStandardMaterial({ color: '#4b8a5d', roughness: 0.75 });
  const padMesh = new THREE.InstancedMesh(padGeo, padMat, pads.length);
  pads.forEach((p, i) => {
    tempObj.position.set(p[0], 0.46, p[1]);
    tempObj.rotation.set(0, rnd() * TAU, 0);
    tempObj.scale.set(p[2], 1, p[2]);
    tempObj.updateMatrix();
    padMesh.setMatrixAt(i, tempObj.matrix);
  });
  padMesh.instanceMatrix.needsUpdate = true;
  padMesh.frustumCulled = false;
  group.add(padMesh);

  // 少量荷花
  const flGeo = new THREE.ConeGeometry(0.5, 0.85, 7);
  const flMat = new THREE.MeshStandardMaterial({ color: '#f2a3b8', roughness: 0.6, emissive: '#7d4250', emissiveIntensity: 0.06 });
  const flCount = Math.min(14, pads.length);
  const flowers = new THREE.InstancedMesh(flGeo, flMat, flCount);
  for (let i = 0; i < flCount; i++) {
    const p = pads[Math.floor(rnd() * pads.length)];
    tempObj.position.set(p[0] + (rnd() - 0.5) * 1.2, 0.85, p[1] + (rnd() - 0.5) * 1.2);
    tempObj.rotation.set(0, rnd() * TAU, 0);
    tempObj.scale.setScalar(0.8 + rnd() * 0.7);
    tempObj.updateMatrix();
    flowers.setMatrixAt(i, tempObj.matrix);
  }
  flowers.instanceMatrix.needsUpdate = true;
  group.add(flowers);

  // 湖岸景石
  const rockSpots = [
    [-162, -72], [-138, -93], [-96, -88], [-66, -73], [-44, -85], [-18, -97], [11, -91], [28, -68],
    [36, -40], [-24, 133], [-59, 120], [-84, 105], [-134, 18], [-170, -2], [-182, -22], [-100, 132],
    [68, 140], [-126, -6], [-62, -99], [-6, -101], [80, 127], [-112, -99], [-152, 88], [14, 132]
  ];
  const rockGeo = new THREE.DodecahedronGeometry(1, 0);
  const rockMat = new THREE.MeshStandardMaterial({ color: '#9d9b94', roughness: 0.95 });
  const rocks = new THREE.InstancedMesh(rockGeo, rockMat, rockSpots.length);
  rockSpots.forEach((r, i) => {
    const s = 0.9 + rnd() * 1.3;
    tempObj.position.set(r[0], 0.12 + s * 0.15, r[1]);
    tempObj.rotation.set(rnd() * 2, rnd() * TAU, rnd() * 2);
    tempObj.scale.set(s, s * (0.5 + rnd() * 0.35), s * (0.75 + rnd() * 0.4));
    tempObj.updateMatrix();
    rocks.setMatrixAt(i, tempObj.matrix);
  });
  rocks.instanceMatrix.needsUpdate = true; rocks.castShadow = false;
  group.add(rocks);

  addPicker(-40, 0.45, 18, 300, 0.8, 250, 'lake');
}

/* ------------------------------ 励耕山 · 行知亭 ------------------------------ */
function buildZiboHill(group) {
  const { x: hx, z: hz, r, h } = ZIBO_HILL;
  const domeGeo = new THREE.SphereGeometry(r, 48, 20, 0, TAU, 0, Math.PI / 2);
  const domeUv = domeGeo.attributes.uv;
  for (let i = 0; i < domeUv.count; i++) domeUv.setXY(i, domeUv.getX(i) * 22, domeUv.getY(i) * 5);
  const dome = new THREE.Mesh(domeGeo, new THREE.MeshStandardMaterial({ map: getZiboGroundTiles().grass, roughness: 1 }));
  dome.scale.set(1, h / r, 1);
  dome.position.set(hx, 0, hz);
  dome.castShadow = true; dome.receiveShadow = true;
  group.add(dome); tagPick(dome, 'hill');

  // 山顶台地与行知亭
  const topY = h;
  const pav = new THREE.Group();
  pav.position.set(hx, topY - 0.05, hz);
  group.add(pav);
  const id = 'hill';
  const base = new THREE.Mesh(new THREE.CylinderGeometry(6.8, 7.3, 0.55, 16), sharedMats.stone);
  base.position.y = 0.27; base.receiveShadow = true; base.castShadow = true; pav.add(base); tagPick(base, id);

  const colMat = new THREE.MeshStandardMaterial({ color: '#e9e3d4', roughness: 0.6 });
  const redMat = new THREE.MeshStandardMaterial({ color: '#9e3b32', roughness: 0.65 });
  const darkRed = new THREE.MeshStandardMaterial({ color: '#7c2c27', roughness: 0.7 });
  const colR = 4.25;
  for (let i = 0; i < 8; i++) {
    const a = i * TAU / 8;
    const col = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.25, 4.0, 8), colMat);
    col.position.set(Math.cos(a) * colR, 0.55 + 2.0, Math.sin(a) * colR);
    col.castShadow = true; pav.add(col); tagPick(col, id);
  }
  for (let i = 0; i < 8; i++) {
    const a = (i + 0.5) * TAU / 8;
    const beam = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.34, 0.3), redMat);
    beam.position.set(Math.cos(a) * colR * Math.cos(Math.PI / 8), 4.5, Math.sin(a) * colR * Math.cos(Math.PI / 8));
    beam.rotation.y = -(a + Math.PI / 2);
    pav.add(beam); tagPick(beam, id);
  }
  const eave = new THREE.Mesh(new THREE.CylinderGeometry(6.9, 6.9, 0.28, 8), darkRed);
  eave.position.y = 4.72; eave.rotation.y = Math.PI / 8; eave.castShadow = true; pav.add(eave); tagPick(eave, id);
  const roof = new THREE.Mesh(new THREE.ConeGeometry(7.0, 3.6, 8), new THREE.MeshStandardMaterial({ color: '#a84236', roughness: 0.58, side: THREE.DoubleSide }));
  roof.position.y = 4.86 + 1.8; roof.rotation.y = Math.PI / 8; roof.castShadow = true; pav.add(roof); tagPick(roof, id);
  const finial = new THREE.Mesh(new THREE.SphereGeometry(0.42, 10, 8), new THREE.MeshStandardMaterial({ color: '#d8b15a', roughness: 0.35, metalness: 0.5 }));
  finial.position.y = 4.86 + 3.6 + 0.32; pav.add(finial); tagPick(finial, id);
  const finCap = new THREE.Mesh(new THREE.ConeGeometry(0.2, 0.85, 8), finial.material);
  finCap.position.y = 4.86 + 3.6 + 0.95; pav.add(finCap); tagPick(finCap, id);

  // 东侧上山石阶
  const stepMat = sharedMats.stone;
  for (let i = 0; i < 15; i++) {
    const px = hx + 34.5 - i * 1.62;
    const top = hillHeightAt(px, hz) + 0.22;
    const st = new THREE.Mesh(new THREE.BoxGeometry(2.2, Math.max(0.4, top), 5.2), stepMat);
    st.position.set(px, Math.max(0.4, top) / 2, hz);
    st.receiveShadow = true; st.castShadow = true; group.add(st); tagPick(st, id);
  }
  // 山脚点景石与标牌
  const plaque = new THREE.Mesh(new THREE.BoxGeometry(0.7, 2.6, 4.4), roofMat('#b8b2a5'));
  plaque.position.set(hx + 37.8, 1.3, hz + 7.5); plaque.rotation.y = 0.25; plaque.castShadow = true; group.add(plaque); tagPick(plaque, id);
  addPicker(hx, 7, hz, 74, 14, 74, 'hill');
}

/* ------------------------------ 环翠廊 ------------------------------ */
function buildZiboCorridor(group) {
  const id = 'corridor';
  const pts = [[-195, 10], [-199, 32], [-199, 54], [-193, 76], [-183, 94]];
  for (let i = 0; i < pts.length - 1; i++) {
    const A = pts[i], B = pts[i + 1];
    const dx = B[0] - A[0], dz = B[1] - A[1];
    const L = Math.hypot(dx, dz);
    const rot = Math.atan2(-dz, dx);
    const mx = (A[0] + B[0]) / 2, mz = (A[1] + B[1]) / 2;
    const deck = new THREE.Mesh(new THREE.BoxGeometry(L + 1.2, 0.42, 3.7), sharedMats.stone);
    deck.position.set(mx, 0.22, mz); deck.rotation.y = rot; deck.receiveShadow = true; deck.castShadow = true;
    group.add(deck); tagPick(deck, id);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(L + 1.6, 0.36, 4.6), sharedMats.white);
    roof.position.set(mx, 3.88, mz); roof.rotation.y = rot; roof.castShadow = true;
    group.add(roof); tagPick(roof, id);
    const ridge = new THREE.Mesh(new THREE.BoxGeometry(L + 1.7, 0.16, 0.7), roofMat('#7d8d7c'));
    ridge.position.set(mx, 4.12, mz); ridge.rotation.y = rot; group.add(ridge); tagPick(ridge, id);
    const nCols = Math.max(2, Math.round(L / 7.2) + 1);
    for (let k = 0; k < nCols; k++) {
      const t = (k + 0.5) / nCols;
      const bx = A[0] + dx * t, bz = A[1] + dz * t;
      for (const side of [-1, 1]) {
        const ox = Math.sin(rot) * side * 1.55, oz = Math.cos(rot) * side * 1.55;
        const col = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.2, 3.5, 8), sharedMats.white);
        col.position.set(bx + ox, 2.16, bz + oz); col.castShadow = true; group.add(col); tagPick(col, id);
      }
    }
    // 美人靠
    const bench = new THREE.Mesh(new THREE.BoxGeometry(L * 0.82, 0.16, 0.55), roofMat('#a9805d'));
    bench.position.set(mx, 0.82, mz); bench.rotation.y = rot; group.add(bench); tagPick(bench, id);
    EXCL.push({ x: mx, z: mz, r: L / 2 + 2.6 });
  }
}

/* ------------------------------ 观澜桥（三孔） ------------------------------ */
function buildZiboBridge(group, ax, az, bx, bz) {
  const id = 'bridge';
  const dx = bx - ax, dz = bz - az;
  const L = Math.hypot(dx, dz);
  const rot = Math.atan2(-dz, dx);
  const g = new THREE.Group();
  g.position.set((ax + bx) / 2, 0, (az + bz) / 2);
  g.rotation.y = rot;
  group.add(g);

  const deckMat = new THREE.MeshStandardMaterial({ color: '#e2ddd0', roughness: 0.82 });
  const deck = new THREE.Mesh(new THREE.BoxGeometry(L, 0.5, 5.4), deckMat);
  deck.position.y = 1.08; deck.castShadow = true; deck.receiveShadow = true;
  g.add(deck); tagPick(deck, id);
  const deckStripe = new THREE.Mesh(new THREE.BoxGeometry(L, 0.06, 3.6), new THREE.MeshStandardMaterial({ color: '#bfb7a6', roughness: 0.9 }));
  deckStripe.position.y = 1.35; g.add(deckStripe); tagPick(deckStripe, id);

  // 桥墩（三段两墩）
  for (const lx of [-L / 6, L / 6]) {
    const pier = new THREE.Mesh(new THREE.BoxGeometry(2.6, 1.4, 6.2), sharedMats.stone);
    pier.position.set(lx, -0.05, 0); pier.castShadow = true; g.add(pier); tagPick(pier, id);
    const cut = new THREE.Mesh(new THREE.BoxGeometry(2.8, 0.26, 6.4), roofMat('#a8a59c'));
    cut.position.set(lx, 0.64, 0); g.add(cut); tagPick(cut, id);
  }
  // 栏杆：望柱 + 栏板
  const postGeo = new THREE.BoxGeometry(0.3, 1.35, 0.3);
  const railMat = new THREE.MeshStandardMaterial({ color: '#f0ece1', roughness: 0.7 });
  const nPost = 18;
  for (let side = -1; side <= 1; side += 2) {
    for (let i = 0; i <= nPost; i++) {
      const px = -L / 2 + L * i / nPost;
      const post = new THREE.Mesh(postGeo, railMat);
      post.position.set(px, 2.0, side * 2.5); post.castShadow = true; g.add(post); tagPick(post, id);
    }
    const rail = new THREE.Mesh(new THREE.BoxGeometry(L, 0.24, 0.3), railMat);
    rail.position.set(0, 2.42, side * 2.5); rail.castShadow = true; g.add(rail); tagPick(rail, id);
    const mid = new THREE.Mesh(new THREE.BoxGeometry(L, 0.16, 0.18), railMat);
    mid.position.set(0, 1.78, side * 2.5); g.add(mid); tagPick(mid, id);
  }
  // 桥头踏步
  for (const dir of [-1, 1]) {
    for (let i = 0; i < 3; i++) {
      const h = 0.32 + (2 - i) * 0.34; // 远处低、近桥高
      const step = new THREE.Mesh(new THREE.BoxGeometry(1.3, h, 5.0), deckMat);
      step.position.set(dir * (L / 2 + 0.65 + i * 1.25), h / 2, 0);
      step.castShadow = true; step.receiveShadow = true; g.add(step); tagPick(step, id);
    }
  }
}

/* ------------------------------ 望月台 ------------------------------ */
function buildZiboPlatform(group) {
  const id = 'platform';
  const cx = 40, cz = 140;
  const g = new THREE.Group(); g.position.set(cx, 0, cz); group.add(g);
  const t1 = new THREE.Mesh(new THREE.CylinderGeometry(10.6, 11.1, 0.5, 40), sharedMats.stone);
  t1.position.y = 0.25; t1.receiveShadow = true; t1.castShadow = true; g.add(t1); tagPick(t1, id);
  const t2 = new THREE.Mesh(new THREE.CylinderGeometry(7.8, 8.2, 0.42, 36), roofMat('#e3ded1'));
  t2.position.y = 0.71; t2.receiveShadow = true; g.add(t2); tagPick(t2, id);
  const pool = new THREE.Mesh(new THREE.CylinderGeometry(3.7, 3.7, 0.1, 32), new THREE.MeshStandardMaterial({ color: '#3f82aa', roughness: 0.12, metalness: 0.45 }));
  pool.position.y = 0.96; g.add(pool); tagPick(pool, id);
  // 临湖弧形栏杆
  const posts = [];
  for (let i = 0; i <= 8; i++) {
    const a = -1.05 + 2.1 * i / 8;
    posts.push([Math.sin(a) * 9.7, -Math.cos(a) * 9.7]);
  }
  const postMat = new THREE.MeshStandardMaterial({ color: '#f1ede3', roughness: 0.7 });
  for (const [px, pz] of posts) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.28, 1.05, 0.28), postMat);
    post.position.set(px, 1.02, pz); post.castShadow = true; g.add(post); tagPick(post, id);
  }
  for (let i = 0; i < posts.length - 1; i++) {
    const a = posts[i], b = posts[i + 1];
    const dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz);
    const rail = new THREE.Mesh(new THREE.BoxGeometry(len + 0.12, 0.18, 0.2), postMat);
    rail.position.set((a[0] + b[0]) / 2, 1.52, (a[1] + b[1]) / 2);
    rail.rotation.y = Math.atan2(-dz, dx); g.add(rail); tagPick(rail, id);
  }
  // 台上石凳
  for (const a of [1.9, 2.9, 4.0, 5.0]) {
    const bench = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.45, 0.6), sharedMats.stone);
    bench.position.set(Math.cos(a) * 6.3, 1.12, Math.sin(a) * 6.3);
    bench.rotation.y = -(a + Math.PI / 2); g.add(bench); tagPick(bench, id);
  }
  EXCL.push({ x: cx, z: cz, r: 11.2 });
  addPicker(cx, 1.2, cz, 23, 2.6, 23, id);
}

/* ------------------------------ 流溪花径 · 花毯与灌木 ------------------------------ */
function buildZiboFlowersAndBushes(group) {
  const rnd = seeded(88421);
  const flowerGeo = new THREE.SphereGeometry(0.32, 6, 5);
  const flowerMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.8 });
  const positions = [];
  const stream = [[-274, 100], [-252, 113], [-232, 122], [-210, 129], [-190, 136]];
  let guard = 0;
  while (positions.length < 170 && guard++ < 1400) {
    const seg = Math.floor(rnd() * (stream.length - 1));
    const t = rnd();
    const ax = stream[seg][0], az = stream[seg][1], bx = stream[seg + 1][0], bz = stream[seg + 1][1];
    const dx = bx - ax, dz = bz - az, len = Math.hypot(dx, dz);
    const lat = (rnd() - 0.5) * 11;
    const x = ax + dx * t - dz / len * lat, z = az + dz * t + dx / len * lat;
    if (!isFreeSpot(x, z, 0.2)) continue;
    positions.push([x, z]);
  }
  guard = 0;
  while (positions.length < 205 && guard++ < 500) {
    // 望月台周边
    const a = rnd() * TAU, rr = 13 + rnd() * 7;
    const x = 40 + Math.cos(a) * rr, z = 140 + Math.sin(a) * rr;
    if (!isFreeSpot(x, z, 0.1)) continue;
    positions.push([x, z]);
  }
  guard = 0;
  while (positions.length < 260 && guard++ < 500) {
    // 中央礼仪草坪南缘花带
    const x = 142 + rnd() * 122, z = 78.8 + rnd() * 3.2;
    if (Math.abs(x - 202) < 4) continue;
    positions.push([x, z]);
  }
  const flowers = new THREE.InstancedMesh(flowerGeo, flowerMat, positions.length);
  const palette = ['#f5a7bc', '#f7c9d5', '#f6dc7a', '#f4f1e5', '#dba4d8', '#f08e86', '#ffd08a'];
  positions.forEach((p, i) => {
    const s = 0.75 + rnd() * 0.85;
    tempObj.position.set(p[0], 0.42 + rnd() * 0.25, p[1]);
    tempObj.rotation.set(rnd() * 0.6, rnd() * TAU, rnd() * 0.6);
    tempObj.scale.set(s, s * 0.8, s);
    tempObj.updateMatrix();
    flowers.setMatrixAt(i, tempObj.matrix);
    flowers.setColorAt(i, new THREE.Color(palette[Math.floor(rnd() * palette.length)]));
  });
  flowers.instanceMatrix.needsUpdate = true;
  if (flowers.instanceColor) flowers.instanceColor.needsUpdate = true;
  flowers.frustumCulled = false;
  group.add(flowers);

  // 绿篱与湖岸灌木
  const bushes = [];
  for (let x = 144; x <= 262; x += 1.95) {
    bushes.push({ x, z: -2.8, s: 0.36 + rnd() * 0.07 });
    bushes.push({ x, z: 78.8, s: 0.36 + rnd() * 0.07 });
  }
  for (let z = 3; z <= 73; z += 2.0) {
    bushes.push({ x: 137.6, z, s: 0.34 + rnd() * 0.06 });
    bushes.push({ x: 268.6, z, s: 0.34 + rnd() * 0.06 });
  }
  for (let z = -238; z <= -115; z += 2.0) {
    bushes.push({ x: 7.0, z, s: 0.34 + rnd() * 0.06 });
    bushes.push({ x: 53.4, z, s: 0.34 + rnd() * 0.06 });
  }
  guard = 0;
  while (bushes.length < 470 && guard++ < 1500) {
    const seg = Math.floor(rnd() * (stream.length - 1));
    const t = rnd();
    const ax = stream[seg][0], az = stream[seg][1], bx = stream[seg + 1][0], bz = stream[seg + 1][1];
    const dx = bx - ax, dz = bz - az, len = Math.hypot(dx, dz);
    const lat = (rnd() - 0.5) * 12;
    const x = ax + dx * t - dz / len * lat, z = az + dz * t + dx / len * lat;
    if (!isFreeSpot(x, z, 0.6)) continue;
    bushes.push({ x, z, s: 0.5 + rnd() * 0.55 });
  }
  createBushes(group, bushes);
}

/* ------------------------------ 路灯 ------------------------------ */
function buildZiboLamps(group) {
  const lamps = [];
  for (let x = -330; x <= 370; x += 50) lamps.push([x, 162.2, 0, -1]);
  for (let x = 108; x <= 380; x += 46) lamps.push([x, -71.6, 0, -1]);
  for (let x = -390; x <= -20; x += 54) lamps.push([x + 12, -101.5, 0, -1]); // 北侧道路（西段）
  for (const z of [178, 224, 266]) lamps.push([37.5, z, -1, 0]);
  for (const [x, z, dx, dz] of [[137, 12, 1, 0], [137, 66, 1, 0], [270, 12, -1, 0], [270, 66, -1, 0]]) lamps.push([x, z, dx, dz]);
  for (const [x, z, dx, dz] of [[374, -250, -1, 0], [374, -152, -1, 0], [374, 118, -1, 0], [374, 206, -1, 0], [374, 286, -1, 0]]) lamps.push([x, z, dx, dz]);
  addStreetLamps(group, lamps);
}

/* ------------------------------ 植被总装 ------------------------------ */
function buildZiboVegetation(group) {
  const rnd = seeded(66231);
  // 补充校门（东西向门洞）与运动场地的避让区
  EXCL.push(
    { x: 401, z: 52, w: 16, d: 46 },
    { x: -450, z: -208, w: 16, d: 46 },
    { x: 203, z: 38, w: 134, d: 80 },
    { x: 31, z: -178, w: 54, d: 142 },
    { x: 118, z: 43, w: 54, d: 94 },
    { x: 322, z: 48, w: 112, d: 84 },
    { x: 30, z: -271, w: 62, d: 54 },
    { x: 29, z: 287, w: 54, d: 58 },
    { x: -418, z: -202, w: 46, d: 56 },
    { x: 360, z: -188, w: 84, d: 128 },
    { x: -424, z: -60, w: 64, d: 104 },
    { x: -320, z: 202, w: 94, d: 200 },
    { x: -336, z: 137, w: 24, d: 98 },
    { x: -380, z: -60, w: 74, d: 112 }
  );

  const trees = [];
  const pushTree = (x, z, kind, s, y = 0) => trees.push({ x, z, kind, s, y });

  /* 院落天井树 */
  const courtyard = [
    [-28, -184, 'green', 0.9], [-33, -201, 'ginkgo', 0.85], [-21, -196, 'green', 0.95],
    [88, -181, 'green', 0.9], [82, -195, 'ginkgo', 0.85], [95, -192, 'green', 0.9],
    [-24, 218, 'green', 0.85], [-29, 238, 'maple', 0.8], [-15, 240, 'green', 0.9],
    [80, 220, 'green', 0.9], [75, 243, 'ginkgo', 0.82], [89, 240, 'green', 0.88],
    [336, 99, 'green', 0.78], [327, 110, 'green', 0.75], [345, 110, 'ginkgo', 0.75]
  ];
  for (const [x, z, k, s] of courtyard) pushTree(x, z, k, s);

  /* 公寓 U 形院落 */
  const dorms = [
    { x: -305, z: -260, w: 58, d: 42, wt: 12, open: 'south' },
    { x: -305, z: -176, w: 58, d: 42, wt: 12, open: 'south' },
    { x: -225, z: -255, w: 56, d: 40, wt: 12, open: 'south' },
    { x: -228, z: -172, w: 56, d: 42, wt: 12, open: 'south' },
    { x: -149, z: -255, w: 56, d: 40, wt: 12, open: 'south' },
    { x: -232, z: 170, w: 54, d: 44, wt: 12, open: 'south' },
    { x: -232, z: 246, w: 54, d: 46, wt: 12, open: 'south' },
    { x: -151, z: 168, w: 58, d: 42, wt: 12, open: 'south' },
    { x: 235, z: 214, w: 60, d: 68, wt: 14, open: 'west' },
    { x: 338, z: 214, w: 60, d: 68, wt: 14, open: 'west' }
  ];
  for (const b of dorms) {
    if (b.open === 'south') {
      const off = (b.w / 2 - b.wt) / 2 - 1.5;
      const zc = b.z + b.wt / 2;
      pushTree(b.x - off, zc - 1.5, 'green', 0.82);
      pushTree(b.x + off, zc + 2.5, rnd() > 0.5 ? 'green' : 'ginkgo', 0.8);
    } else {
      const off = (b.d / 2 - b.wt) / 2 - 2;
      const xc = b.x + b.wt / 2;
      pushTree(xc + 2, b.z - off, 'green', 0.82);
      pushTree(xc - 1, b.z + off, rnd() > 0.5 ? 'green' : 'ginkgo', 0.8);
    }
  }

  /* 广场角部银杏 */
  const plazaTrees = [
    [283, 20, 'ginkgo', 1.0], [283, 76, 'ginkgo', 0.96], [366, 20, 'ginkgo', 1.0], [366, 76, 'maple', 0.9],
    [138, 14, 'ginkgo', 0.95], [138, 72, 'ginkgo', 0.95],
    [9, -284, 'ginkgo', 0.9], [51, -284, 'green', 0.9], [9, -258, 'maple', 0.82], [51, -258, 'green', 0.88],
    [9, 272, 'green', 0.85], [49, 272, 'ginkgo', 0.9], [9, 300, 'maple', 0.8], [49, 300, 'green', 0.85],
    [-432, -224, 'ginkgo', 0.9], [-405, -224, 'green', 0.86], [-432, -184, 'maple', 0.82], [-405, -184, 'ginkgo', 0.88]
  ];
  for (const [x, z, k, s] of plazaTrees) pushTree(x, z, k, s);

  /* 励耕山上的混交林 */
  const hillAngles = [0.62, 1.05, 1.55, 2.05, 2.55, 3.05, 3.55, 4.08, 4.6, 5.1, 5.62, 6.02];
  const hillR = [15, 23, 29, 13, 21, 30, 17, 26, 14, 22, 31, 18];
  const hillKinds = ['pine', 'maple', 'green', 'ginkgo', 'pine', 'green', 'maple', 'pine', 'ginkgo', 'green', 'pine', 'maple'];
  for (let i = 0; i < hillAngles.length; i++) {
    const a = hillAngles[i], r = hillR[i];
    const x = ZIBO_HILL.x + Math.cos(a) * r, z = ZIBO_HILL.z + Math.sin(a) * r;
    pushTree(x, z, hillKinds[i], 0.8 + rnd() * 0.2, Math.max(0, hillHeightAt(x, z) - 0.35));
  }

  /* 流苏大道：北侧东西路、南侧东西路 */
  for (let x = -238; x <= -54; x += 9.4) {
    for (const z of [-124.2, -103.8]) {
      if (isFreeSpot(x + (rnd() - 0.5) * 1.6, z, 0.7)) pushTree(x + (rnd() - 0.5) * 1.6, z, 'light', 0.9 + rnd() * 0.18);
    }
  }
  for (let x = 104; x <= 376; x += 15) {
    const z = -69.8;
    if (isFreeSpot(x, z, 0.7)) pushTree(x, z + (rnd() - 0.5) * 0.8, 'light', 0.88 + rnd() * 0.2);
  }
  for (let x = -334; x <= 374; x += 15.5) {
    for (const z of [143.6, 164.6]) {
      const jx = x + (rnd() - 0.5) * 2.2;
      if (isFreeSpot(jx, z, 0.75)) pushTree(jx, z, 'light', 0.88 + rnd() * 0.2);
    }
  }

  /* 环路银杏列植 */
  for (let z = -256; z <= 296; z += 25) {
    const x = 372.5 + (rnd() - 0.5) * 2;
    if (z > 6 && z < 92) continue;
    if (isFreeSpot(x, z, 0.9)) pushTree(x, z, 'ginkgo', 0.92 + rnd() * 0.16);
  }
  for (let z = -252; z <= 226; z += 27) {
    const x = -419 + (rnd() - 0.5) * 2;
    if (isFreeSpot(x, z, 0.9)) pushTree(x, z, 'ginkgo', 0.9 + rnd() * 0.16);
  }

  /* 校园随机林地 */
  let tries = 0;
  const scatter = [];
  while (scatter.length < 205 && tries++ < 3400) {
    const x = -446 + rnd() * 850, z = -312 + rnd() * 636;
    if (!isFreeSpot(x, z, 2.0)) continue;
    if (scatter.some(t => Math.hypot(t.x - x, t.z - z) < 5.5)) continue;
    const roll = rnd();
    const kind = roll < 0.52 ? 'green' : roll < 0.68 ? 'ginkgo' : roll < 0.8 ? 'maple' : roll < 0.9 ? 'blossom' : 'pine';
    scatter.push({ x, z, kind, s: 0.86 + rnd() * 0.46 });
  }
  for (const t of scatter) pushTree(t.x, t.z, t.kind, t.s);

  /* 红线外环状林带 */
  const B = ZIBO_BOUNDARY;
  for (let i = 0; i < B.length; i++) {
    const A = B[i], C = B[(i + 1) % B.length];
    const dx = C[0] - A[0], dz = C[1] - A[1], len = Math.hypot(dx, dz);
    const ux = dx / len, uz = dz / len;
    const nx = uz, nz = -ux; // 屏幕坐标下的外法线（多边形为顺时针）
    const steps = Math.floor(len / 13);
    for (let k = 0; k < steps; k++) {
      const t = (k + 0.5) / steps;
      const off = 6 + rnd() * 4;
      const x = A[0] + dx * t + nx * off, z = A[1] + dz * t + nz * off;
      // 北门门区与门前广场留白，避免环带树与门房、翼墙相撞
      if (x > -28 && x < 92 && z < -296) continue;
      // 北门外鲁泰大道及其人行道走廊留白，改由行道树与中央绿化带统一布置
      if (z < -314 && z > -362) continue;
      const roll = rnd();
      const kind = roll < 0.55 ? 'green' : roll < 0.8 ? 'ginkgo' : roll < 0.9 ? 'pine' : 'maple';
      pushTree(x, z, kind, 0.95 + rnd() * 0.34);
      if (rnd() < 0.4) {
        const x2 = x + nx * (5 + rnd() * 5), z2 = z + nz * (5 + rnd() * 5);
        pushTree(x2, z2, rnd() < 0.5 ? 'green' : 'ginkgo', 1.0 + rnd() * 0.35);
      }
    }
  }

  createTreeSystem(group, trees);
  buildZiboFlowersAndBushes(group);
}

function buildZiboLandscape(group) {
  buildZiboWater(group);
  buildZiboHill(group);
  buildZiboCorridor(group);
  buildZiboBridge(group, -188, -66, -130, -106);
  buildZiboPlatform(group);
  if (typeof buildZiboNorthAvenue === 'function') buildZiboNorthAvenue(group);
  if (typeof buildZiboDetails === 'function') buildZiboDetails(group);
  buildZiboLamps(group);
  buildZiboVegetation(group);
}

/* ===== 02d_zibo_data.js ===== */
/* ==========================================================================
   02D · 淄博校区：地标数据、视角与自动巡游路线
   ========================================================================== */

const PHOTO = {
  library: 'https://media.doubao.com/space/api/box/stream/download/all_by_mount_point/UWFebY1Bho8mJKx0RRucssNOnJh',
  fringe: 'https://media.doubao.com/space/api/box/stream/download/all_by_mount_point/FcpFbES1yo7Nq0xaOPjcFIyQnHc',
  nightLibrary: 'https://media.doubao.com/space/api/box/stream/download/all_by_mount_point/FSfdbwKrdolM0lxN6CDcLgjKndj',
  stadium: 'https://media.doubao.com/space/api/box/stream/download/all_by_mount_point/BUgUbHb67oyyfXx5uLqcXb8dnvf',
  canteen: 'https://media.doubao.com/space/api/box/stream/download/all_by_mount_point/GjKUbeQvOowysBx1buSckH6fnge',
  lake: 'https://media.doubao.com/space/api/box/stream/download/all_by_mount_point/PbBzb772noBxSoxd9b3cKF15nnd',
  libraryFront: 'https://media.doubao.com/space/api/box/stream/download/all_by_mount_point/DqB8bmO5zo1KCIxXljicUeUVnfg',
  activity: 'https://media.doubao.com/space/api/box/stream/download/all_by_mount_point/YzvvbmVWVozF5fxhSiPcr1xynCf',
  aerial: 'https://media.doubao.com/space/api/box/stream/download/all_by_mount_point/BLE5bRsmfoYjsExMo5xcRDlKnhh',
  dorm: 'https://media.doubao.com/space/api/box/stream/download/all_by_mount_point/XJVgbC4AsoNcImxityDcMDosnSb',
  northGate: 'https://media.doubao.com/space/api/box/stream/download/all_by_mount_point/HNXTbPGRNoViJuxFZ76cGneOnvb'
};

const ZIBO_HOME = { cam: [612, 326, 356], target: [24, 4, 26] };

const ZIBO_PRESETS = [
  { id: 'overview', label: '全景鸟瞰', cam: [612, 326, 356], target: [24, 4, 26] },
  { id: 'axis', label: '礼仪轴线', cam: [486, 112, 140], target: [122, 8, 42] },
  { id: 'library', label: '图书馆', cam: [148, 78, 124], target: [54, 20, 40] },
  { id: 'lake', label: '颐静湖', cam: [-126, 54, 134], target: [18, 8, 34] },
  { id: 'hill', label: '励耕山', cam: [-112, 62, 42], target: [-232, 11, -38] },
  { id: 'activity', label: '活动中心', cam: [-146, 54, 104], target: [-272, 7, 48] },
  { id: 'north_life', label: '北区生活', cam: [56, 140, -392], target: [-176, 4, -190] },
  { id: 'north_gate', label: '北门', cam: [58, 24, -388], target: [30, 4.4, -304] },
  { id: 'south_life', label: '南生活区', cam: [472, 128, 376], target: [242, 6, 218] },
  { id: 'sports', label: '体育组团', cam: [462, 102, -292], target: [298, 8, -196] }
];

const ZIBO_LANDMARKS = [
  {
    id: 'library', name: '图书馆', en: 'LIBRARY', cat: '地标景观',
    x: 30, z: 40, r: 47, ringY: 1.6, pinY: 47.5,
    cam: [148, 78, 124], target: [54, 20, 40],
    photo: PHOTO.library, photoNight: PHOTO.nightLibrary,
    desc: '淄博校区的地标与“一核”所在。建筑取意“上圆下方、内圆外方”：下部方城围合玻璃中庭，上部圆筒外覆 150 榀铜色“竹简书卷”格栅；总建筑面积约 4.8 万㎡，地上 8 层、高约 45 米，获 2022—2023 年度中国建设工程鲁班奖。',
    facts: [['建筑面积', '约 4.8 万㎡'], ['形制', '上圆下方 · 150 榀格栅'], ['高度 / 层数', '约 45 m / 地上 8 层'], ['荣誉', '2022—2023 年度鲁班奖']]
  },
  {
    id: 'lake', name: '颐静湖', en: 'YIJING LAKE', cat: '地标景观',
    x: -12, z: 26, r: 120, ringY: 0.62, pinY: 4,
    cam: [-126, 54, 134], target: [18, 8, 34],
    photo: PHOTO.lake,
    desc: '约 2.1 万㎡ 的中心湖面，以图书馆为“岛”，自西、北、南三面环抱。环湖布置慢跑道、亲水步道与荷塘：西南有望月台，西北岸有观澜桥，西岸有环翠廊，与励耕山共同构成校园最舒展的滨水公共空间。',
    facts: [['水域面积', '约 2.1 万㎡'], ['环湖景点', '望月台 · 环翠廊 · 观澜桥'], ['位置', '图书馆西、北、南三侧'], ['功能', '生态调蓄 · 滨水休憩']]
  },
  {
    id: 'hill', name: '励耕山 · 行知亭', en: 'LIGENG HILL', cat: '地标景观',
    x: -232, z: -38, r: 13, ringY: 12.0, pinY: 20.8,
    cam: [-112, 62, 42], target: [-232, 11, -38],
    desc: '校园西北部的自然山体，与颐静湖一山一水相映。山体高约十余米，环坡松、枫、银杏混植；沿东侧石阶登顶，可在八角重檐的“行知亭”凭栏远眺，是校园的制高点和“行知”文化的载体。',
    facts: [['山体高度', '约 11.5 m（艺术化示意）'], ['山顶建筑', '行知亭 · 八角重檐'], ['游赏', '石阶登山 · 亭中观景'], ['位置', '颐静湖西北侧']]
  },
  {
    id: 'fringe', name: '流苏大道', en: 'FRINGE TREE AVENUE', cat: '地标景观',
    x: -150, z: -114, r: 52, ringY: 0.9, pinY: 7.5,
    cam: [-254, 38, -146], target: [-92, 8, -108],
    photo: PHOTO.fringe,
    desc: '以“四月雪”闻名的流苏景观带，沿校园东西向道路种植 1200 余株流苏树。每年暮春，细碎白花如云似雪缀满枝头，与银杏列植、环湖慢跑道一起，构成校园最具季节感的风景线。',
    facts: [['流苏规模', '1200 余株'], ['最佳花期', '4 月下旬—5 月'], ['分布', '北侧东西路 / 南侧东西路'], ['别称', '四月雪']]
  },
  {
    id: 'activity', name: '大学生活动中心', en: 'STUDENT ACTIVITY CENTER', cat: '地标景观',
    x: -288, z: 48, r: 48, ringY: 0.95, pinY: 18,
    cam: [-146, 54, 104], target: [-272, 7, 48],
    photo: PHOTO.activity,
    desc: '位于励耕山东南、颐静湖西岸。建筑以数片坡向不同的白色楔形体环抱交错，空中俯瞰宛如一朵舒展的花朵；屋面覆以绿色草坪，高端为通高玻璃幕墙。2025 年入选山东省首批高校放映厅试点。',
    facts: [['造型', '花形组合 · 绿色坡屋顶'], ['位置', '励耕山与颐静湖之间'], ['功能', '社团 · 演艺 · 校园影院'], ['荣誉', '2025 年首批省高校放映厅试点']]
  },
  {
    id: 'lawn', name: '中央礼仪草坪', en: 'CENTRAL GREEN AXIS', cat: '地标景观',
    x: 202, z: 38, r: 60, ringY: 1.1, pinY: 3,
    cam: [312, 48, 88], target: [198, 5, 38],
    photo: PHOTO.aerial,
    desc: '东西向公共轴的核心段：三块南北向展开的礼仪草坪夹于公共教学北楼与南楼之间，东西一线串联东门、明德广场、至善广场与图书馆。大尺度的通透绿轴让教学、行政与滨水空间在此交融。',
    facts: [['结构', '三块条状草坪'], ['轴线', '东西向公共轴 · 礼仪轴'], ['周边', '公共教学北楼 / 南楼'], ['尺度', '约 126 × 72 m']]
  },
  {
    id: 'teaching_n', name: '公共教学北楼', en: 'TEACHING BUILDING NORTH', cat: '教学科研',
    x: 201, z: -32, r: 64, ringY: 1.4, pinY: 22.8,
    cam: [266, 64, -90], target: [196, 9, -28],
    desc: '公共教学组团北翼，5 层通长教学楼，南侧底层架空柱廊面向中央礼仪草坪。长约 118 米，以连续竖向遮阳与通透柱廊形成整洁的学院立面；与南楼共同可同时容纳 5500 余人上课。',
    facts: [['层数', '5 层'], ['面宽', '约 118 m'], ['工位容量', '南北两楼合计 5500 余人'], ['特征', '底层架空柱廊']]
  },
  {
    id: 'teaching_s', name: '公共教学南楼', en: 'TEACHING BUILDING SOUTH', cat: '教学科研',
    x: 201, z: 92, r: 64, ringY: 1.4, pinY: 22.8,
    cam: [268, 62, 152], target: [196, 9, 96],
    desc: '公共教学组团南翼，与北楼隔礼仪草坪相望。北侧底层柱廊朝向草坪展开，南侧临校园东西向干道；两楼以标准教室、阶梯教室与公共交流空间为主，是全校公共基础课的主要承载地。',
    facts: [['层数', '5 层'], ['面宽', '约 120 m'], ['工位容量', '南北两楼合计 5500 余人'], ['特征', '北向柱廊 · 南向林荫道']]
  },
  {
    id: 'lab', name: '实验楼', en: 'LAB BUILDING', cat: '教学科研',
    x: 336, z: 97, r: 35, ringY: 1.4, pinY: 23.5,
    cam: [408, 54, 152], target: [332, 9, 96],
    desc: '“回”字形公共实验楼，围合安静的内部庭院。楼内设基础实验中心与各类专业实验室，与北侧行政楼、西侧公共教学组团共同围合东区教学科研空间；浅色墙面配竖向遮阳，理性而克制。',
    facts: [['层数', '5 层'], ['平面', '回字形围合庭院'], ['功能', '公共实验中心 / 专业实验室'], ['位置', '东区 · 行政楼南侧']]
  },
  {
    id: 'mingde', name: '明德楼（理工西楼）', en: 'MINGDE BUILDING', cat: '教学科研',
    x: -28, z: -200, r: 36, ringY: 1.4, pinY: 22.8,
    cam: [46, 62, -240], target: [-26, 9, -196],
    desc: '理工组团西楼，又名明德楼，5 层 U 形院落式教学楼。与东侧笃行楼隔北向学术轴相望，北接北门与立德广场，南望图书馆圆筒；院落内植银杏与常绿乔木，教学环境安静内聚。',
    facts: [['别称', '理工西楼'], ['层数', '5 层'], ['形制', 'U 形围合庭院'], ['位置', '北学术轴西侧']]
  },
  {
    id: 'duxing', name: '笃行楼（理工东楼）', en: 'DUXING BUILDING', cat: '教学科研',
    x: 88, z: -195, r: 36, ringY: 1.4, pinY: 22.8,
    cam: [158, 60, -234], target: [86, 9, -192],
    desc: '理工组团东楼，又名笃行楼，与明德楼形制对称、隔轴相望。5 层 U 形院落式布局，南侧开敞庭院面向图书馆；西侧紧邻中央花池与北学术轴步行系统，主要承担理工类实验、实训与教学。',
    facts: [['别称', '理工东楼'], ['层数', '5 层'], ['形制', 'U 形围合庭院'], ['位置', '北学术轴东侧']]
  },
  {
    id: 'boxue', name: '博学楼（文法西楼）', en: 'BOXUE BUILDING', cat: '教学科研',
    x: -22, z: 225, r: 35, ringY: 1.4, pinY: 22.8,
    cam: [38, 56, 294], target: [-22, 9, 222],
    desc: '文法组团西楼，又称博学楼，5 层 U 形院落式教学楼。北临南侧东西向林荫大道，南接躬艺广场与南门，与东侧博文楼以中央步道相隔；庭院里红枫与银杏相间，是人文社科课程的主要教学空间。',
    facts: [['别称', '文法西楼'], ['层数', '5 层'], ['形制', 'U 形围合庭院'], ['位置', '南学术轴西侧']]
  },
  {
    id: 'bowen', name: '博文楼（文法东楼）', en: 'BOWEN BUILDING', cat: '教学科研',
    x: 81, z: 228, r: 36, ringY: 1.4, pinY: 22.8,
    cam: [148, 56, 294], target: [81, 9, 226],
    desc: '文法组团东楼，又称博文楼，与博学楼隔中央步道相望。楼体 5 层、U 形围合，向北面向流苏大道，向南临近南区生活组团；底层设置通廊与公共休息空间，强调开放的交流氛围。',
    facts: [['别称', '文法东楼'], ['层数', '5 层'], ['形制', 'U 形围合庭院'], ['位置', '南学术轴东侧']]
  },
  {
    id: 'engtrain', name: '工程训练中心', en: 'ENGINEERING TRAINING CENTER', cat: '教学科研',
    x: 216, z: -113, r: 46, ringY: 1.4, pinY: 19.8,
    cam: [298, 54, -152], target: [214, 8, -114],
    desc: '4 层大跨度工程实训建筑，位于北区东侧、体育馆与笃行楼之间。内部布置金工、电工电子、智能制造等实训车间与创新工坊；立面以水平长窗与蓝灰色遮阳带强调实训空间的秩序感。',
    facts: [['层数', '4 层'], ['尺寸', '约 80 × 40 m'], ['功能', '工程实训 / 创新工坊'], ['位置', '北区东侧 · 体育馆南']]
  },
  {
    id: 'admin', name: '行政楼', en: 'ADMINISTRATION BUILDING', cat: '行政门户',
    x: 336, z: -29, r: 34, ringY: 1.4, pinY: 24.6,
    cam: [412, 58, 16], target: [334, 10, -28],
    desc: '位于东门北侧、公共教学北楼以东，5 层行政办公建筑。立面以浅色石材配赭红色竖向标识带，庄重简洁；与南侧回字形实验楼、西侧公共教学组团共同围合东入口片区。',
    facts: [['层数', '5 层'], ['高度', '约 23 m'], ['功能', '党政办公 / 综合服务'], ['位置', '东入口北侧']]
  },
  {
    id: 'intl', name: '国际交流中心', en: 'INTERNATIONAL EXCHANGE CENTER', cat: '行政门户',
    x: -407, z: -264, r: 33, ringY: 1.4, pinY: 44,
    cam: [-318, 82, -196], target: [-405, 17, -263],
    desc: '校园西北角的 9 层高层建筑，灰白塔身配暖褐色竖向线条，底部设两层裙房。主要承担国际交流、学术会议与来访接待；与教师公寓、后勤楼共同围合西北生活服务院落。',
    facts: [['层数', '9 层（含裙房）'], ['高度', '约 42.5 m'], ['功能', '国际交流 / 会议接待'], ['位置', '西北角 · 1 号公寓西侧']]
  },
  {
    id: 'logistics', name: '后勤楼', en: 'LOGISTICS BUILDING', cat: '生活运动',
    x: -409, z: -165, r: 28, ringY: 1.4, pinY: 16.8,
    cam: [-344, 40, -138], target: [-408, 7, -164],
    desc: '西北生活区的 4 层后勤服务建筑，靠近西校门。集中布置物业、维修、仓储与后勤办公等功能，为北区公寓、餐厅及全校水电暖运行提供保障；浅灰立面与周边公寓保持一致。',
    facts: [['层数', '4 层'], ['功能', '物业 · 维修 · 仓储'], ['位置', '西校门内侧'], ['服务范围', '全校后勤保障']]
  },
  {
    id: 'east_gate', name: '东门', en: 'EAST GATE', cat: '行政门户',
    x: 401, z: 52, r: 22, ringY: 0.9, pinY: 12.5,
    cam: [514, 54, 128], target: [390, 7, 52],
    desc: '学校主入口，位于东侧鲁泰大道一侧。宽约 22 米的门廊以深色钢梁托起横匾，“山东农业工程学院”校名嵌于正中，两侧设门卫与祥云纹文化墙；入门即接明德广场与东西向礼仪轴。',
    facts: [['地位', '主入口'], ['门宽', '约 22 m（模型示意）'], ['朝向', '东 · 面向鲁泰大道'], ['轴线段', '东门 → 明德广场 → 图书馆']]
  },
  {
    id: 'north_gate', name: '北门（鲁泰大道）', en: 'NORTH GATE · LUTAI AVENUE', cat: '行政门户',
    x: 30, z: -302, r: 56, ringY: 0.9, pinY: 6.9,
    cam: [58, 24, -388], target: [30, 4.4, -304],
    photo: PHOTO.northGate,
    desc: '北门正对城市主干道鲁泰大道（淄博市周村区鲁泰大道6666号），是北学术轴的起点。门区横向舒展：东西两座低矮的平顶门房托起出挑深檐，中央白色石材景墙左端斜切，八枚红色行楷大字“山东农业工程学院”嵌于墙上；墙前白石花池内红黄花团高低错落，外绕白色小栅栏，两侧跌落式翼墙向外延展。门外鲁泰大道设双向六车道、中央绿化带、斑马线与公交站，穿门而过即为立德广场，轴线直望图书馆。',
    facts: [['形制', '双平顶门房 + 斜切景墙 + 翼墙'], ['门牌', '鲁泰大道 6666 号'], ['亮点', '校名景墙 · 立体花坛 · 鲁泰大道'], ['轴线段', '鲁泰大道 → 北门 → 立德广场']]
  },
  {
    id: 'south_gate', name: '南门', en: 'SOUTH GATE', cat: '行政门户',
    x: 29, z: 317, r: 15, ringY: 0.7, pinY: 9.2,
    cam: [98, 36, 370], target: [29, 5, 315],
    desc: '南向次入口，连接南学术轴与校园南环路。入门为躬艺广场，北望博学楼与博文楼之间的中央步道；向南临近校外干道，距离 9 号、10 号公寓与第二运动场较近。',
    facts: [['地位', '次入口 · 南学术轴起点'], ['相邻', '躬艺广场 / 文法组团'], ['轴线段', '南门 → 躬艺广场 → 图书馆'], ['方向', '南']]
  },
  {
    id: 'west_gate', name: '西门', en: 'WEST GATE', cat: '行政门户',
    x: -450, z: -208, r: 15, ringY: 0.7, pinY: 9.0,
    cam: [-516, 34, -160], target: [-448, 5, -208],
    desc: '西向次入口，位于校园西北角，志远广场正对门内。向西衔接城市道路，向东沿林荫道可直达励耕山北麓、北区公寓与第三运动场，是西北生活区和运动区的主要人行出入口。',
    facts: [['地位', '次入口'], ['相邻', '志远广场 / 教师公寓 / 后勤楼'], ['方向', '西'], ['服务', '西北生活区 · 运动区']]
  },
  {
    id: 'gym', name: '体育馆', en: 'GYMNASIUM', cat: '生活运动',
    x: 242, z: -212, r: 48, ringY: 1.4, pinY: 39.5,
    cam: [358, 98, -296], target: [242, 15, -210],
    desc: '校园东北部的大型综合体育建筑，由比赛馆、训练馆和标准化保龄球馆组成。主馆上部为银白色拱形金属屋面，跨度约 72 米；与南侧训练馆相连，可承接篮球、排球等赛事与大型校园活动。',
    facts: [['组成', '比赛馆 · 训练馆 · 保龄球馆'], ['主馆跨度', '约 72 m（模型示意）'], ['屋面', '银白色拱形金属屋面'], ['位置', '第一运动场西侧']]
  },
  {
    id: 'track1', name: '第一运动场', en: 'FIRST SPORTS FIELD', cat: '生活运动',
    x: 360, z: -188, r: 48, ringY: 1.2, pinY: 3,
    cam: [468, 84, -278], target: [352, 3, -184],
    photo: PHOTO.stadium,
    desc: '校园东部的标准田径场兼足球场，红色塑胶跑道环绕绿色草坪，西侧设看台，紧邻体育馆与训练馆；向南为公共教学组团和工程训练中心，是体育课、运动会与日常慢跑的主场地。',
    facts: [['类型', '田径场 + 足球场'], ['跑道', '红色塑胶 · 6 道（示意）'], ['毗邻', '体育馆 / 训练馆'], ['位置', '东北体育组团']]
  },
  {
    id: 'track3', name: '第三运动场', en: 'THIRD SPORTS FIELD', cat: '生活运动',
    x: -424, z: -60, r: 42, ringY: 1.2, pinY: 3,
    cam: [-332, 66, -128], target: [-424, 3, -56],
    desc: '校园西部的田径运动场，紧邻西门内侧。红色跑道与足球场合为一体，东侧集中布置 8 片篮球、排球场，北接西北生活区，南邻西南球类区，共同构成西区运动带。',
    facts: [['类型', '田径场 + 足球场'], ['东侧场地', '8 片篮 / 排球场'], ['邻近', '西门 / 教师公寓 / 励耕山'], ['位置', '西区运动带北段']]
  },
  {
    id: 'sports2', name: '西南球类区', en: 'SOUTHWEST COURTS', cat: '生活运动',
    x: -320, z: 200, r: 72, ringY: 1.0, pinY: 3,
    cam: [-206, 84, 268], target: [-322, 3, 196],
    desc: '校园西南部的成片球类场地：北侧 4 片红色标准篮球场，南侧 8 片绿色篮球场，成组排列、林荫围合。场地紧邻 6—8 号学生公寓与丰味园，是南生活区课后运动最密集的场所。',
    facts: [['规模', '4 片红场 + 8 片绿场'], ['类型', '标准篮球场（示意）'], ['邻近', '6—8 号公寓 / 丰味园'], ['位置', '西南角']]
  },
  {
    id: 'hexiang', name: '禾香苑（第一餐厅）', en: 'HEXIANG CANTEEN', cat: '生活运动',
    x: -139, z: -164, r: 38, ringY: 1.3, pinY: 17,
    cam: [-44, 42, -96], target: [-140, 7, -158],
    photo: PHOTO.canteen,
    desc: '北区学生餐厅，3 层建筑位于颐静湖北侧、流苏大道北侧。南侧临街设弧形通高玻璃厅，隔路可望见湖面与图书馆；内部集中各档口与清真窗口，与北区 1—5 号公寓共同形成生活核心。',
    facts: [['层数', '3 层'], ['立面特征', '弧形通高玻璃厅'], ['服务', '北区 1—5 号公寓'], ['位置', '颐静湖北侧 · 流苏大道北侧']]
  },
  {
    id: 'fengwei', name: '丰味园（第二餐厅）', en: 'FENGWEI CANTEEN', cat: '生活运动',
    x: -139, z: 113, r: 36, ringY: 1.3, pinY: 19.8,
    cam: [-62, 44, 88], target: [-140, 8, 114],
    desc: '南区学生餐厅，4 层建筑，位于流溪花径南侧、6—8 号公寓之间。餐厅与流苏大道、西南球类区步行相连，主要服务南生活区学生；浅色墙面配蓝绿色点缀，与禾香苑遥相呼应。',
    facts: [['层数', '4 层'], ['服务', '南区 6—8 号公寓'], ['邻近', '流溪花径 / 西南球类区'], ['位置', '南生活区中部']]
  },
  {
    id: 'dorm9', name: '9 号学生公寓', en: 'DORMITORY NO.9', cat: '生活运动',
    x: 235, z: 214, r: 46, ringY: 1.3, pinY: 24,
    cam: [148, 56, 278], target: [236, 10, 214],
    photo: PHOTO.dorm,
    desc: '东南生活区的新建 6 层学生公寓，与 10 号楼成对布置。平面为开口向西的 U 形，围合小院；浅米色墙面配蓝灰竖向遮阳，顶层设规律窗洞，底层与南侧林荫道、第二运动场相接。',
    facts: [['层数', '6 层'], ['平面', 'U 形 · 开口向西'], ['床位规模', '约 1200 人（示意）'], ['位置', '东南生活区']]
  },
  {
    id: 'dorm10', name: '10 号学生公寓', en: 'DORMITORY NO.10', cat: '生活运动',
    x: 338, z: 214, r: 46, ringY: 1.3, pinY: 24,
    cam: [264, 60, 282], target: [338, 10, 214],
    desc: '与 9 号楼同形制的 6 层学生公寓，位于东南生活区东侧，U 形院落向西开口。两楼之间为南北向支路与绿化带，向北连接南侧东西向干道，向南可至南环路，生活出入便捷。',
    facts: [['层数', '6 层'], ['平面', 'U 形 · 开口向西'], ['相邻', '9 号公寓 / 南区支路'], ['位置', '东南生活区东侧']]
  },
  {
    id: 'dorm_north', name: '北区学生公寓', en: 'NORTH RESIDENCE QUARTER', cat: '生活运动',
    x: -228, z: -214, r: 98, ringY: 1.2, pinY: 23.5,
    cam: [16, 112, -72], target: [-220, 6, -212],
    desc: '1—5 号学生公寓分列于校园西北部生活区，均为 6 层 U 形院落式布局：1、2 号楼居西，3、5 号楼居北，4 号楼居中。院落内植常绿树，南接禾香苑与颐静湖，西邻国际交流中心、教师公寓与后勤楼。',
    facts: [['楼栋', '1—5 号公寓'], ['层数', '6 层'], ['形制', 'U 形院落式'], ['配套', '禾香苑 / 国际交流中心 / 励耕山']]
  },
  {
    id: 'dorm_south', name: '南区学生公寓', en: 'SOUTH RESIDENCE QUARTER', cat: '生活运动',
    x: -205, z: 206, r: 68, ringY: 1.2, pinY: 23.5,
    cam: [-96, 86, 308], target: [-202, 7, 206],
    desc: '6—8 号学生公寓与丰味园共同构成南生活区：6、7 号楼居西呈南北排列，8 号楼居东，均为 6 层 U 形院落。北侧紧邻南侧东西向林荫道，南侧为西南球类区，是集餐饮、住宿、运动于一体的生活组团。',
    facts: [['楼栋', '6—8 号公寓'], ['层数', '6 层'], ['形制', 'U 形院落式'], ['配套', '丰味园 / 西南球类区 / 流溪花径']]
  }
];

const ZIBO_TOUR = [
  { lm: 'east_gate', title: '东门 · 礼仪起点', sub: '从主入口沿东西向公共轴进入校园', cam: [512, 58, 130], target: [386, 8, 52] },
  { lm: 'lawn', title: '中央礼仪草坪', sub: '三块条状草坪铺展在公共教学南北楼之间', cam: [304, 54, 90], target: [194, 6, 38] },
  { lm: 'teaching_n', title: '公共教学北楼', sub: '通长柱廊与竖向遮阳面向草坪展开', cam: [266, 64, -90], target: [196, 9, -28] },
  { lm: 'library', title: '图书馆', sub: '上圆下方 · 150 榀铜色竹简格栅', cam: [148, 76, 124], target: [54, 20, 40] },
  { lm: 'lake', title: '颐静湖', sub: '约 2.1 万㎡ 的湖面三面环抱图书馆', cam: [-124, 54, 134], target: [18, 8, 34] },
  { lm: null, title: '环翠廊', sub: '沿湖西岸蜿蜒的白色廊架与美人靠', cam: [-146, 36, 104], target: [-196, 5, 48], ring: { x: -196, z: 48, r: 22, y: 0.8 } },
  { lm: 'hill', title: '励耕山 · 行知亭', sub: '拾级而上，在山顶八角亭远眺校园', cam: [-112, 62, 42], target: [-232, 12, -38] },
  { lm: 'activity', title: '大学生活动中心', sub: '花形坡屋顶与绿色草坪屋面', cam: [-146, 54, 104], target: [-272, 7, 48] },
  { lm: 'hexiang', title: '禾香苑 · 第一餐厅', sub: '南侧弧形玻璃厅隔流苏大道望向颐静湖', cam: [-44, 42, -96], target: [-140, 7, -158] },
  { lm: 'dorm_north', title: '北区学生公寓', sub: '1—5 号 U 形院落式公寓组团', cam: [-84, 82, -148], target: [-252, 9, -226] },
  { lm: 'north_gate', title: '北门 · 鲁泰大道', sub: '斜切校名景墙、立体花坛、门外大道与斑马线', cam: [58, 24, -388], target: [30, 4.4, -304] },
  { lm: 'gym', title: '体育馆 · 第一运动场', sub: '银白拱顶主馆、训练馆与标准田径场', cam: [438, 96, -292], target: [298, 9, -198] },
  { lm: 'dorm10', title: '东南生活区', sub: '9 号、10 号公寓成对布置于林荫道南侧', cam: [470, 108, 344], target: [288, 10, 214] }
];

function buildZiboCampus() {
  const group = new THREE.Group();
  group.name = '淄博校区';
  group.visible = false;
  scene.add(group);
  const campus = {
    id: 'zibo', name: '淄博校区', short: '淄博', group,
    pickables: [], landmarks: ZIBO_LANDMARKS, presets: ZIBO_PRESETS, tour: ZIBO_TOUR, home: ZIBO_HOME
  };
  campuses.zibo = campus;
  buildTarget = campus;
  EXCL = []; roads = [];
  drawZiboGround(group);
  const buildingChildStart = group.children.length;
  buildZiboBuildings(group);
  // 小游戏碰撞体：只取建筑/校门阶段的 EXCL，避免把广场、草坪和运动场的植被留白区当成障碍
  campus.solids = EXCL.map(e => ({ ...e }));
  attachEnterableSolids();
  for (const en of ENTERABLE_BUILDINGS) {
    if (!en.ex) continue;
    const idx = EXCL.indexOf(en.ex);
    if (idx >= 0 && campus.solids[idx]) {
      en.solidRef = campus.solids[idx];
      campus.solids[idx].enter = en;
    }
  }
  campus.enterables = ENTERABLE_BUILDINGS.filter(en => en.ex);
  // 建筑阶段新增的顶层对象（用于小游戏按 EXCL 归组为可炸毁建筑）
  campus.buildingObjects = group.children.slice(buildingChildStart);
  campus.roads = roads.map(r => ({ w: r.w, pts: r.pts.map(p => p.slice()) }));
  buildZiboLandscape(group);
}

/* ===== 02e_zibo_details.js ===== */
/* ==========================================================================
   02E · 淄博校区：细节 enrich —— 北门前场停车、广场家具、校训石、导览牌、花钵
   ========================================================================== */

/* ------------------------------ 小型车辆（实例化） ------------------------------ */
function createCarSystem(group, cars) {
  if (!cars || !cars.length) return;
  const n = cars.length;
  const rnd = seeded(88231);
  const bodyMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.42, metalness: 0.28 });
  const glassMat = new THREE.MeshStandardMaterial({ color: '#22333d', roughness: 0.16, metalness: 0.55 });
  const roofMatCar = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.42, metalness: 0.25 });
  const darkMat = new THREE.MeshStandardMaterial({ color: '#1f2223', roughness: 0.88 });
  const headMat = new THREE.MeshStandardMaterial({ color: '#fff4d8', roughness: 0.35, emissive: '#ffe7b0', emissiveIntensity: 0.25 });
  const tailMat = new THREE.MeshStandardMaterial({ color: '#b32722', roughness: 0.5, emissive: '#ff3b2e', emissiveIntensity: 0.18 });

  const bodies = new THREE.InstancedMesh(new THREE.BoxGeometry(1.82, 0.54, 4.22), bodyMat, n);
  const cabins = new THREE.InstancedMesh(new THREE.BoxGeometry(1.6, 0.5, 2.2), glassMat, n);
  const roofs = new THREE.InstancedMesh(new THREE.BoxGeometry(1.46, 0.07, 1.72), roofMatCar, n);
  const wheels = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.33, 0.33, 0.24, 10), darkMat, n * 4);
  const heads = new THREE.InstancedMesh(new THREE.BoxGeometry(0.36, 0.14, 0.06), headMat, n * 2);
  const tails = new THREE.InstancedMesh(new THREE.BoxGeometry(0.36, 0.12, 0.06), tailMat, n * 2);
  bodies.castShadow = cabins.castShadow = true;
  roofs.castShadow = false; wheels.castShadow = false;
  [bodies, cabins, roofs, wheels, heads, tails].forEach(m => { m.frustumCulled = false; });

  const palette = ['#f1f0eb', '#e4e5e6', '#c8ccd0', '#8e9499', '#5e6a72', '#27333d', '#a5352c', '#334f6d', '#d8d2c2', '#40464a'];
  const yAxis = new THREE.Vector3(0, 1, 0), zAxis = new THREE.Vector3(0, 0, 1), xAxis = new THREE.Vector3(1, 0, 0);
  const qYaw = new THREE.Quaternion(), qTmp = new THREE.Quaternion();
  const put = (inst, idx, car, lx, ly, lz, q) => {
    const c = Math.cos(car.rot || 0), s = Math.sin(car.rot || 0);
    tempObj.position.set(car.x + lx * c + lz * s, (car.y || 0) + ly, car.z - lx * s + lz * c);
    tempObj.quaternion.copy(q);
    tempObj.scale.set(1, 1, 1);
    tempObj.updateMatrix();
    inst.setMatrixAt(idx, tempObj.matrix);
  };

  cars.forEach((car, i) => {
    qYaw.setFromAxisAngle(yAxis, car.rot || 0);
    put(bodies, i, car, 0, 0.58, 0, qYaw);
    put(cabins, i, car, 0, 1.07, -0.18, qYaw);
    put(roofs, i, car, 0, 1.345, -0.18, qYaw);
    // 车灯
    put(heads, i * 2, car, -0.58, 0.66, 2.12, qYaw);
    put(heads, i * 2 + 1, car, 0.58, 0.66, 2.12, qYaw);
    put(tails, i * 2, car, -0.58, 0.68, -2.12, qYaw);
    put(tails, i * 2 + 1, car, 0.58, 0.68, -2.12, qYaw);
    // 四个车轮（圆柱轴转到本地 X 向）
    qTmp.setFromAxisAngle(zAxis, Math.PI / 2);
    const qw = qYaw.clone().multiply(qTmp);
    const wheelPos = [[-0.86, 1.32], [0.86, 1.32], [-0.86, -1.32], [0.86, -1.32]];
    wheelPos.forEach(([lx, lz], k) => put(wheels, i * 4 + k, car, lx, 0.34, lz, qw));

    const col = new THREE.Color(car.color || palette[Math.floor(rnd() * palette.length)]);
    bodies.setColorAt(i, col);
    roofs.setColorAt(i, col);
  });
  [bodies, cabins, roofs, wheels, heads, tails].forEach(m => { m.instanceMatrix.needsUpdate = true; });
  if (bodies.instanceColor) bodies.instanceColor.needsUpdate = true;
  if (roofs.instanceColor) roofs.instanceColor.needsUpdate = true;
  group.add(bodies, cabins, roofs, wheels, heads, tails);
}

/* ------------------------------ 长椅（实例化木条 + 金属脚） ------------------------------ */
function createBenchSystem(group, benches) {
  if (!benches || !benches.length) return;
  const n = benches.length;
  const wood = new THREE.MeshStandardMaterial({ color: '#9c6a43', roughness: 0.82, metalness: 0.02 });
  const metal = new THREE.MeshStandardMaterial({ color: '#3c4542', roughness: 0.62, metalness: 0.35 });
  const seats = new THREE.InstancedMesh(new THREE.BoxGeometry(2.3, 0.055, 0.16), wood, n * 3);
  const backs = new THREE.InstancedMesh(new THREE.BoxGeometry(2.3, 0.145, 0.055), wood, n * 2);
  const legs = new THREE.InstancedMesh(new THREE.BoxGeometry(0.09, 0.46, 0.56), metal, n * 2);
  const posts = new THREE.InstancedMesh(new THREE.BoxGeometry(0.075, 0.66, 0.075), metal, n * 2);
  seats.castShadow = backs.castShadow = true;
  legs.castShadow = posts.castShadow = false;
  [seats, backs, legs, posts].forEach(m => { m.frustumCulled = false; });
  const yAxis = new THREE.Vector3(0, 1, 0), xAxis = new THREE.Vector3(1, 0, 0);
  const qYaw = new THREE.Quaternion(), qTilt = new THREE.Quaternion();
  const put = (inst, idx, b, lx, ly, lz, q) => {
    const c = Math.cos(b.rot || 0), s = Math.sin(b.rot || 0);
    tempObj.position.set(b.x + lx * c + lz * s, (b.y || 0) + ly, b.z - lx * s + lz * c);
    tempObj.quaternion.copy(q);
    tempObj.scale.set(1, 1, 1);
    tempObj.updateMatrix();
    inst.setMatrixAt(idx, tempObj.matrix);
  };
  benches.forEach((b, i) => {
    qYaw.setFromAxisAngle(yAxis, b.rot || 0);
    // 座面三条木条
    [-0.21, 0, 0.21].forEach((lz, k) => put(seats, i * 3 + k, b, 0, 0.47, lz, qYaw));
    // 靠背两条木条（向后微倾）
    qTilt.setFromAxisAngle(xAxis, -0.16).premultiply(qYaw);
    put(backs, i * 2, b, 0, 0.71, -0.325, qTilt);
    put(backs, i * 2 + 1, b, 0, 0.89, -0.35, qTilt);
    // 金属脚与靠背立柱
    put(legs, i * 2, b, -0.92, 0.235, 0, qYaw);
    put(legs, i * 2 + 1, b, 0.92, 0.235, 0, qYaw);
    put(posts, i * 2, b, -0.92, 0.7, -0.345, qYaw);
    put(posts, i * 2 + 1, b, 0.92, 0.7, -0.345, qYaw);
  });
  [seats, backs, legs, posts].forEach(m => { m.instanceMatrix.needsUpdate = true; });
  group.add(seats, backs, legs, posts);
}

/* ------------------------------ 校训石铜牌纹理 ------------------------------ */
function makeMottoPlaqueTexture() {
  const c = document.createElement('canvas'); c.width = 256; c.height = 512;
  const x = c.getContext('2d');
  x.clearRect(0, 0, 256, 512);
  const g = x.createLinearGradient(0, 0, 0, 512);
  g.addColorStop(0, '#f6dc9f'); g.addColorStop(0.5, '#d9ae62'); g.addColorStop(1, '#b3853f');
  x.strokeStyle = g; x.lineWidth = 5; x.strokeRect(14, 14, 228, 484);
  x.lineWidth = 1.5; x.strokeRect(24, 24, 208, 464);
  x.fillStyle = g; x.textAlign = 'center'; x.textBaseline = 'middle';
  x.font = `700 86px ${FONT_SERIF}`;
  const colRight = '厚德自强', colLeft = '求是笃行';
  for (let i = 0; i < 4; i++) {
    x.fillText(colRight[i], 172, 102 + i * 102);
    x.fillText(colLeft[i], 84, 102 + i * 102);
  }
  // 左下角小印
  x.fillStyle = '#b7322a'; x.fillRect(42, 436, 40, 40);
  x.fillStyle = '#f5e4c2'; x.font = `700 20px ${FONT_SERIF}`;
  x.fillText('德', 62, 448); x.fillText('行', 62, 468);
  return canvasTexture(c, true);
}

/* ------------------------------ 导览牌地图纹理 ------------------------------ */
function makeCampusMapTexture() {
  const c = document.createElement('canvas'); c.width = 960; c.height = 560;
  const x = c.getContext('2d');
  x.fillStyle = '#f7f3e9'; x.fillRect(0, 0, 960, 560);
  // 顶部标题栏
  x.fillStyle = '#1c4634'; x.fillRect(0, 0, 960, 74);
  x.textAlign = 'left'; x.textBaseline = 'middle';
  x.fillStyle = '#f4efe2'; x.font = `700 30px ${FONT_SERIF}`;
  x.fillText('山东农业工程学院 · 淄博校区', 28, 31);
  x.font = `600 12px ${FONT_SANS}`; x.fillStyle = 'rgba(244,239,226,.7)';
  x.fillText('CAMPUS GUIDE MAP  ·  ZIBO CAMPUS', 30, 58);
  x.textAlign = 'right'; x.font = `600 13px ${FONT_SANS}`; x.fillStyle = '#e8c98f';
  x.fillText('北门 · 立德广场导览牌', 932, 38);
  // 地图底色
  x.fillStyle = '#eef2e3'; x.fillRect(20, 88, 920, 394);

  const MX = wx => 480 + wx * 0.52;
  const MY = wz => 286 + wz * 0.52;

  // 红线边界
  x.save();
  x.beginPath();
  ZIBO_BOUNDARY.forEach((p, i) => { const px = MX(p[0]), py = MY(p[1]); i ? x.lineTo(px, py) : x.moveTo(px, py); });
  x.closePath();
  x.fillStyle = '#dfeacb'; x.fill();
  x.lineWidth = 2.4; x.strokeStyle = '#5c8558'; x.stroke();
  x.restore();

  // 路网
  for (const rd of roads) {
    x.save();
    x.lineCap = 'round'; x.lineJoin = 'round';
    x.beginPath();
    rd.pts.forEach((p, i) => { const px = MX(p[0]), py = MY(p[1]); i ? x.lineTo(px, py) : x.moveTo(px, py); });
    x.strokeStyle = rd.center ? 'rgba(104,111,114,.86)' : 'rgba(118,126,127,.62)';
    x.lineWidth = Math.max(1.4, rd.w * 0.25);
    x.stroke();
    x.restore();
  }

  // 颐静湖
  x.beginPath();
  ZIBO_LAKE.forEach((p, i) => { const px = MX(p[0]), py = MY(p[1]); i ? x.lineTo(px, py) : x.moveTo(px, py); });
  x.closePath();
  x.fillStyle = '#67a7cd'; x.fill();
  x.lineWidth = 1.4; x.strokeStyle = 'rgba(255,255,255,.72)'; x.stroke();

  // 励耕山
  x.beginPath(); x.arc(MX(ZIBO_HILL.x), MY(ZIBO_HILL.z), ZIBO_HILL.r * 0.52, 0, TAU);
  x.fillStyle = '#9dc17f'; x.fill(); x.strokeStyle = 'rgba(70,110,70,.35)'; x.lineWidth = 1.2; x.stroke();

  // 中央礼仪草坪与北轴草坪
  x.fillStyle = '#a7cc82';
  x.fillRect(MX(140), MY(9), 126 * 0.52, 58 * 0.52);
  x.fillRect(MX(12), MY(-236), 36 * 0.52, 34 * 0.52);
  x.fillRect(MX(12), MY(-192), 36 * 0.52, 34 * 0.52);
  x.fillRect(MX(12), MY(-150), 36 * 0.52, 34 * 0.52);

  // 第一运动场
  x.beginPath(); x.ellipse(MX(360), MY(-188), 38 * 0.52, 60 * 0.52, 0, 0, TAU);
  x.fillStyle = '#d78a6e'; x.fill();
  x.beginPath(); x.ellipse(MX(360), MY(-188), 24 * 0.52, 44 * 0.52, 0, 0, TAU);
  x.fillStyle = '#8ab86a'; x.fill();

  // 图书馆（上圆下方）
  x.fillStyle = '#e5dfd2'; x.fillRect(MX(-32), MY(7), 124 * 0.52, 66 * 0.52);
  x.beginPath(); x.arc(MX(30), MY(40), 17 * 0.52, 0, TAU);
  x.fillStyle = '#c1794f'; x.fill(); x.lineWidth = 2; x.strokeStyle = '#f4eee2'; x.stroke();

  // 西侧田径场示意
  x.beginPath(); x.ellipse(MX(-424), MY(-60), 26 * 0.52, 46 * 0.52, 0, 0, TAU);
  x.fillStyle = '#d78a6e'; x.fill();

  // 标注
  const label = (txt, wx, wz, size = 14, color = '#274435', weight = 700) => {
    x.font = `${weight} ${size}px ${FONT_SANS}`; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.lineWidth = 4.2; x.strokeStyle = 'rgba(247,243,233,.94)'; x.strokeText(txt, MX(wx), MY(wz));
    x.fillStyle = color; x.fillText(txt, MX(wx), MY(wz));
  };
  label('图书馆', 30, 76, 15, '#8c4a28');
  label('颐静湖', -58, 36, 15, '#22567a');
  label('励耕山·行知亭', -232, -38, 13);
  label('中央礼仪草坪', 203, 38, 13);
  label('体育馆', 242, -212, 13);
  label('大学生活动中心', -272, 48, 12);
  label('东门', 401, 74, 15, '#a1442f');
  label('鲁泰大道', 30, -350, 10, '#51616a', 600);
  label('北门', 30, -312, 15, '#a1442f');
  label('南门', 29, 332, 14, '#a1442f');
  label('西门', -452, -186, 14, '#a1442f');

  // “您在此处” 标记
  const px = MX(30), py = MY(-302);
  x.beginPath(); x.arc(px, py, 9, 0, TAU); x.fillStyle = 'rgba(199,50,42,.18)'; x.fill();
  x.beginPath(); x.arc(px, py, 5.2, 0, TAU); x.fillStyle = '#c7322a'; x.fill();
  x.lineWidth = 2; x.strokeStyle = '#fff'; x.stroke();
  x.font = `700 13px ${FONT_SANS}`; x.textAlign = 'left'; x.fillStyle = '#b22a23';
  x.fillText('您在此处 · 北门', px + 12, py - 17);

  // 指北针
  x.save();
  x.translate(896, 122);
  x.fillStyle = 'rgba(28,70,52,.9)';
  x.beginPath(); x.moveTo(0, -20); x.lineTo(7, 9); x.lineTo(0, 4); x.lineTo(-7, 9); x.closePath(); x.fill();
  x.fillStyle = '#1c4634'; x.font = `700 13px ${FONT_SANS}`; x.textAlign = 'center'; x.fillText('N', 0, -28);
  x.restore();

  // 底部校训栏
  x.fillStyle = '#1c4634'; x.fillRect(0, 498, 960, 62);
  x.textAlign = 'left'; x.textBaseline = 'middle'; x.fillStyle = '#f4efe2';
  x.font = `700 21px ${FONT_SERIF}`; x.fillText('厚德 · 自强 · 求是 · 笃行', 28, 529);
  x.textAlign = 'right'; x.font = `500 12px ${FONT_SANS}`; x.fillStyle = 'rgba(244,239,226,.72)';
  x.fillText('依据公开资料艺术化绘制 · 非测绘精度', 932, 529);
  return canvasTexture(c, true);
}

/* ------------------------------ 北门广场家具与细节总装 ------------------------------ */
function buildZiboDetails(group) {
  const GX = ZIBO_NORTH_GATE.x, GZ = ZIBO_NORTH_GATE.z;

  /* ---------- 1. 北门前场停车（沥青车场内 12 辆） ---------- */
  const carSpots = [];
  const carPalette = [
    ['#f1f0eb', '#c8ccd0', '#5e6a72', '#e4e5e6', '#a5352c', '#27333d'],
    ['#e4e5e6', '#27333d', '#f1f0eb', '#8e9499', '#334f6d', '#d8d2c2']
  ];
  const leftOccupy = [0, 1, 3, 4, 6, 7];
  const rightOccupy = [0, 2, 3, 5, 6, 7];
  [-1, 1].forEach((sx, si) => {
    const occ = sx < 0 ? leftOccupy : rightOccupy;
    occ.forEach((bay, k) => {
      carSpots.push({
        x: GX + sx * (22.2 + 2.65 * (bay + 0.5)),
        z: GZ - 8.45,
        y: 0.12,
        rot: (k % 2 === 0) ? (sx < 0 ? Math.PI : 0) : (sx < 0 ? 0 : Math.PI),
        color: carPalette[si][k % carPalette[si].length]
      });
    });
  });
  createCarSystem(group, carSpots);

  /* ---------- 2. 北门内侧石球挡车 + 两侧补植 ---------- */
  const stoneMat = new THREE.MeshStandardMaterial({ color: '#cfcbc0', roughness: 0.72, metalness: 0.04 });
  const ballGeo = new THREE.SphereGeometry(0.38, 16, 12);
  const balls = new THREE.InstancedMesh(ballGeo, stoneMat, 5);
  balls.castShadow = true; balls.frustumCulled = false;
  [-8, -4, 0, 4, 8].forEach((dx, i) => {
    tempObj.position.set(GX + dx, 0.37, GZ + 9.1);
    tempObj.rotation.set(0, 0, 0); tempObj.scale.set(1, 1, 1); tempObj.updateMatrix();
    balls.setMatrixAt(i, tempObj.matrix);
  });
  balls.instanceMatrix.needsUpdate = true;
  group.add(balls); tagPick(balls, 'north_gate');

  // 北门前场两翼补植：银杏、常绿与红枫，框住水平展开的门墙
  createTreeSystem(group, [
    { x: GX - 54.5, z: GZ - 5.5, kind: 'ginkgo', s: 1.02 },
    { x: GX - 56.5, z: GZ - 0.5, kind: 'green', s: 0.94 },
    { x: GX - 61.0, z: GZ - 8.0, kind: 'maple', s: 0.92 },
    { x: GX - 58.0, z: GZ + 4.2, kind: 'green', s: 0.9 },
    { x: GX + 54.5, z: GZ - 5.5, kind: 'ginkgo', s: 1.02 },
    { x: GX + 56.5, z: GZ - 0.5, kind: 'green', s: 0.94 },
    { x: GX + 61.0, z: GZ - 8.0, kind: 'green', s: 1.04 },
    { x: GX + 58.0, z: GZ + 4.2, kind: 'maple', s: 0.9 }
  ]);

  /* ---------- 3. 立德广场：四个石材花钵 + 四张长椅 + 校训石 ---------- */
  const planterStone = new THREE.MeshStandardMaterial({ color: '#ece8de', roughness: 0.82 });
  const soilMat = new THREE.MeshStandardMaterial({ color: '#584636', roughness: 1 });
  const plBush = [], plFlower = [];
  const prnd = seeded(55219);
  const planterCenters = [[12, -278], [48, -278], [12, -262], [48, -262]];
  const pAdd = (w, h, d, x, y, z, mat) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true;
    group.add(m); tagPick(m, 'north_gate');
    return m;
  };
  for (const [px, pz] of planterCenters) {
    const S = 2.9, h = 0.68, t = 0.26;
    pAdd(S, h, t, px, h / 2, pz - S / 2 + t / 2, planterStone);
    pAdd(S, h, t, px, h / 2, pz + S / 2 - t / 2, planterStone);
    pAdd(t, h, S - t * 2, px - S / 2 + t / 2, h / 2, pz, planterStone);
    pAdd(t, h, S - t * 2, px + S / 2 - t / 2, h / 2, pz, planterStone);
    const soil = new THREE.Mesh(new THREE.BoxGeometry(S - t * 2, 0.08, S - t * 2), soilMat);
    soil.position.set(px, h - 0.14, pz); group.add(soil);
    // 中心小灌木
    for (let k = 0; k < 5; k++) {
      plBush.push({ x: px + (prnd() - 0.5) * 1.6, z: pz + (prnd() - 0.5) * 1.6, s: 0.55 + prnd() * 0.35 });
    }
    // 一圈红花与粉花
    for (let k = 0; k < 18; k++) {
      const a = prnd() * TAU, rr = 0.35 + prnd() * 0.85;
      plFlower.push({
        x: px + Math.cos(a) * rr, z: pz + Math.sin(a) * rr,
        y: 0.9 + prnd() * 0.16, s: 0.78 + prnd() * 0.55,
        c: prnd() < 0.6 ? ['#cf2f2a', '#de3b32', '#c52622'][Math.floor(prnd() * 3)] : ['#e78096', '#f2a7b9', '#f2bf52', '#f6efe3'][Math.floor(prnd() * 4)]
      });
    }
  }
  const bushMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.92 });
  const plBushMesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.42, 1), bushMat, plBush.length);
  plBushMesh.frustumCulled = false; plBushMesh.castShadow = false;
  const plGreens = ['#447c46', '#51894b', '#3a7040', '#62985a'];
  plBush.forEach((b, i) => {
    tempObj.position.set(b.x, 0.82 + b.s * 0.12, b.z);
    tempObj.rotation.set(prnd() * 0.4, prnd() * TAU, 0); tempObj.scale.set(b.s * 1.2, b.s * 0.82, b.s);
    tempObj.updateMatrix(); plBushMesh.setMatrixAt(i, tempObj.matrix);
    plBushMesh.setColorAt(i, new THREE.Color(plGreens[i % plGreens.length]));
  });
  plBushMesh.instanceMatrix.needsUpdate = true; if (plBushMesh.instanceColor) plBushMesh.instanceColor.needsUpdate = true;
  group.add(plBushMesh);
  const plFlowerMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.78 });
  const plFlowerMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(0.19, 6, 5), plFlowerMat, plFlower.length);
  plFlowerMesh.frustumCulled = false;
  plFlower.forEach((f, i) => {
    tempObj.position.set(f.x, f.y, f.z);
    tempObj.rotation.set(prnd(), prnd() * TAU, prnd()); tempObj.scale.set(f.s, f.s * 0.8, f.s);
    tempObj.updateMatrix(); plFlowerMesh.setMatrixAt(i, tempObj.matrix);
    plFlowerMesh.setColorAt(i, new THREE.Color(f.c));
  });
  plFlowerMesh.instanceMatrix.needsUpdate = true; if (plFlowerMesh.instanceColor) plFlowerMesh.instanceColor.needsUpdate = true;
  group.add(plFlowerMesh);

  // 校训石：卧石 + 竖向铜牌（面向广场中轴）
  const rockMat = new THREE.MeshStandardMaterial({ color: '#b6b1a4', roughness: 0.96 });
  const rock1 = new THREE.Mesh(new THREE.DodecahedronGeometry(1, 1), rockMat);
  rock1.position.set(42.6, 1.02, -270); rock1.scale.set(1.55, 1.18, 1.95); rock1.rotation.set(0.12, 0.35, -0.06);
  rock1.castShadow = true; rock1.receiveShadow = true; group.add(rock1); tagPick(rock1, 'north_gate');
  const rock2 = new THREE.Mesh(new THREE.DodecahedronGeometry(1, 0), rockMat);
  rock2.position.set(43.4, 0.42, -267.6); rock2.scale.set(0.95, 0.68, 0.8); rock2.rotation.set(0.2, 1.1, 0.1);
  rock2.castShadow = true; group.add(rock2); tagPick(rock2, 'north_gate');
  const plaqueBack = new THREE.Mesh(new THREE.BoxGeometry(0.08, 2.36, 1.28), new THREE.MeshStandardMaterial({ color: '#3a3229', roughness: 0.6, metalness: 0.25 }));
  plaqueBack.position.set(40.98, 1.36, -270); group.add(plaqueBack);
  const plaqueMat = new THREE.MeshBasicMaterial({ map: makeMottoPlaqueTexture(), transparent: true, toneMapped: false });
  const plaque = new THREE.Mesh(new THREE.PlaneGeometry(1.24, 2.48), plaqueMat);
  plaque.position.set(40.93, 1.37, -270); plaque.rotation.y = -Math.PI / 2;
  group.add(plaque); tagPick(plaque, 'north_gate');
  const stoneGlow = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.07, 0.12), new THREE.MeshStandardMaterial({ color: '#f4e7ce', roughness: 0.5, emissive: '#ffcf8e', emissiveIntensity: 0.3 }));
  stoneGlow.position.set(40.1, 0.12, -270); group.add(stoneGlow);

  /* ---------- 4. 导览牌（立德广场东北角，面向北门来客） ---------- */
  const board = new THREE.Group();
  board.position.set(17.2, 0, -289.4);
  group.add(board);
  const frameMat = new THREE.MeshStandardMaterial({ color: '#243d33', roughness: 0.56, metalness: 0.3 });
  const bAdd = (w, h, d, x, y, z, mat, pick = true) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z); m.castShadow = true; board.add(m); if (pick) tagPick(m, 'north_gate'); return m;
  };
  for (const px of [-1.35, 1.35]) {
    bAdd(0.14, 2.8, 0.14, px, 1.4, 0.05, frameMat);
    bAdd(0.34, 0.14, 0.34, px, 0.07, 0.05, frameMat);
  }
  bAdd(2.86, 0.12, 0.12, 0, 2.74, 0.05, frameMat);
  bAdd(3.18, 1.94, 0.14, 0, 2.12, 0, frameMat);
  bAdd(3.36, 0.14, 0.62, 0, 3.17, -0.04, frameMat);
  const mapMat = new THREE.MeshBasicMaterial({ map: makeCampusMapTexture(), toneMapped: false });
  const faceN = new THREE.Mesh(new THREE.PlaneGeometry(3.06, 1.79), mapMat);
  faceN.position.set(0, 2.12, -0.076); faceN.rotation.y = Math.PI;
  board.add(faceN); tagPick(faceN, 'north_gate');
  // 南侧背板的一行小字铭牌
  const backPlate = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 0.24), new THREE.MeshBasicMaterial({ map: makeGateTexture('校园导览', 'CAMPUS GUIDE MAP'), toneMapped: false }));
  backPlate.position.set(0, 2.12, 0.076);
  board.add(backPlate);

  /* ---------- 5. 校园长椅系统 ---------- */
  const benches = [];
  const addBench = (x, z, rot) => benches.push({ x, z, rot });
  // 中央礼仪草坪南北两侧
  for (const bx of [155, 181, 224.5, 250.5]) {
    addBench(bx, 4.8, 0);
    addBench(bx, 71.2, Math.PI);
  }
  // 北轴线三块草坪两侧
  for (const bz of [-219, -175, -133]) {
    addBench(10.3, bz, Math.PI / 2);
    addBench(49.7, bz, -Math.PI / 2);
  }
  // 至善广场东西两侧
  for (const bz of [14, 70]) {
    addBench(100.3, bz, Math.PI / 2);
    addBench(135.7, bz, -Math.PI / 2);
  }
  // 明德广场四向
  addBench(322, 20.5, 0);
  addBench(322, 75.5, Math.PI);
  addBench(286.5, 48, Math.PI / 2);
  addBench(357.5, 48, -Math.PI / 2);
  // 立德广场花钵内侧
  addBench(15.5, -278, -Math.PI / 2);
  addBench(15.5, -262, -Math.PI / 2);
  addBench(44.5, -278, Math.PI / 2);
  addBench(44.5, -262, Math.PI / 2);
  createBenchSystem(group, benches);

  /* ---------- 6. 北门区路灯与入口氛围照明 ---------- */
  addStreetLamps(group, [
    [GX - 45.5, GZ - 9.4, 1, 0],
    [GX + 45.5, GZ - 9.4, -1, 0],
    [GX - 28.0, GZ + 6.9, 1, 0],
    [GX + 28.0, GZ + 6.9, -1, 0]
  ]);
}

/* ===== 03_jinan.js ===== */
/* ==========================================================================
   03 · 济南校区：示意性数字复原（以官方手绘图与公开资料为依据）
   ========================================================================== */

const JINAN_BOUNDARY = [
  [-255, -164], [-40, -176], [140, -172], [252, -160], [256, 30],
  [252, 172], [30, 178], [-110, 174], [-255, 166]
];

const JINAN_POND = [
  [-94, 60], [-91, 54], [-84, 51], [-76, 53], [-71, 59],
  [-73, 66], [-81, 69], [-89, 67]
];

const JINAN_HOME = { cam: [348, 240, 252], target: [-14, 4, 12] };

function drawJinanGround(group) {
  const W = 1360, H = 1040, S = 2;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.setTransform(S, 0, 0, S, 340 * S, 260 * S);
  const ext = { x: -340, z: -260, w: 680, h: 520 };
  const rnd = seeded(73195);

  ctx.fillStyle = '#7f9b67';
  ctx.fillRect(ext.x, ext.z, ext.w, ext.h);
  const fieldCols = ['#7a9962', '#85a26d', '#90ab75', '#78955f', '#99ad7b'];
  for (let i = 0; i < 46; i++) {
    ctx.fillStyle = fieldCols[Math.floor(rnd() * fieldCols.length)];
    ctx.globalAlpha = 0.45 + rnd() * 0.3;
    ctx.fillRect(ext.x + rnd() * ext.w - 50, ext.z + rnd() * ext.h - 40, 60 + rnd() * 150, 36 + rnd() * 90);
  }
  ctx.globalAlpha = 1;
  // 城市肌理示意（低饱和街区底纹）
  ctx.strokeStyle = 'rgba(70,92,66,.16)'; ctx.lineWidth = 1.6;
  for (let i = 0; i < 9; i++) {
    const gx = ext.x + 28 + i * 78;
    ctx.beginPath(); ctx.moveTo(gx, ext.z); ctx.lineTo(gx + 24, ext.z + ext.h); ctx.stroke();
  }

  // 校园红线
  ctx.save();
  ctx.shadowColor = 'rgba(20,44,24,.35)'; ctx.shadowBlur = 22; ctx.shadowOffsetY = 5;
  drawGroundPolygon(ctx, JINAN_BOUNDARY, '#b3d193', null);
  ctx.restore();
  drawGroundPolygon(ctx, JINAN_BOUNDARY, null, '#5d7f55', 2.8);

  ctx.save();
  drawGroundPolygon(ctx, JINAN_BOUNDARY, null);
  ctx.clip();
  for (let i = 0; i < 24; i++) {
    ctx.fillStyle = i % 2 ? 'rgba(255,255,255,.045)' : 'rgba(40,86,36,.05)';
    ctx.beginPath();
    ctx.ellipse(-230 + rnd() * 470, -150 + rnd() * 310, 18 + rnd() * 42, 12 + rnd() * 26, rnd() * 3, 0, TAU);
    ctx.fill();
  }

  // 广场与铺装
  drawPlaza(ctx, 15, 152, 58, 42, { fill: '#ded8ca', grid: 6 });       // 正门广场
  drawPlaza(ctx, 15, 23, 66, 13, { fill: '#ded8ca', grid: 5 });        // 行政楼前
  drawPlaza(ctx, 150, 8, 112, 84, { fill: '#d9d3c5', grid: 8 });       // 东餐厅 / 活动中心前区
  drawPlaza(ctx, 16, 62, 10, 44, { fill: '#d6cfbf', grid: 0, border: null }); // 教学区中央步道
  drawPlaza(ctx, 166, 136, 96, 44, { fill: '#d7d1c3', grid: 7 });      // 1 号公寓内院
  drawPlaza(ctx, -85, 58, 38, 38, { fill: '#9ccb70', grid: 0, border: 'rgba(60,80,55,.2)' });
  // 怡园圆形铺装与草坪
  ctx.beginPath(); ctx.arc(-84, 58, 24, 0, TAU); ctx.fillStyle = '#ddd6c6'; ctx.fill();
  ctx.strokeStyle = 'rgba(60,76,56,.25)'; ctx.lineWidth = 0.9; ctx.stroke();
  ctx.beginPath(); ctx.arc(-84, 58, 20.5, 0, TAU); ctx.fillStyle = '#9fd072'; ctx.fill();
  // 园路
  ctx.strokeStyle = '#d9d0bd'; ctx.lineWidth = 2.4; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(-60, 58); ctx.lineTo(-30, 50); ctx.lineTo(2, 34); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(-84, 36); ctx.lineTo(-82, 20); ctx.lineTo(-84, 10); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(-104, 66); ctx.lineTo(-128, 78); ctx.lineTo(-160, 84); ctx.stroke();
  // 园林池底
  traceSmooth(ctx, JINAN_POND, true); ctx.fillStyle = '#5689a6'; ctx.fill();
  ctx.strokeStyle = '#d9d2c0'; ctx.lineWidth = 1.8; ctx.stroke();
  // 教学区小游园
  drawPlaza(ctx, -70, 22, 46, 22, { fill: '#d6cfbf', grid: 0, border: null });
  drawLawnBlock(ctx, -70, 22, 38, 15, { bw: 2 });
  drawLawnBlock(ctx, 58, 108, 26, 12, { bw: 0 });
  drawLawnBlock(ctx, -214, 76, 26, 40, { bw: 0 });
  drawLawnBlock(ctx, 204, 92, 44, 10, { bw: 0 });

  // 停车场
  const parking = (x, z, w, d) => {
    ctx.fillStyle = '#5d6264'; ctx.fillRect(x - w / 2, z - d / 2, w, d);
    ctx.strokeStyle = 'rgba(255,255,255,.55)'; ctx.lineWidth = 0.24;
    for (let px = x - w / 2 + 3; px <= x + w / 2 - 3; px += 2.9) {
      ctx.beginPath(); ctx.moveTo(px, z - d / 2 + 1); ctx.lineTo(px, z + d / 2 - 1); ctx.stroke();
    }
  };
  parking(64, -54, 60, 25);
  parking(164, -62, 48, 22);

  // 乒乓球场
  for (const cx of [-106, -78]) {
    drawCourt(ctx, cx, -130, 22, 18, 0, '#4f7f72', 'flat');
    for (const off of [-5, 5]) {
      ctx.fillStyle = '#2f6b9a'; ctx.fillRect(cx + off - 1.37, -130 - 0.76, 2.74, 1.52);
      ctx.strokeStyle = 'rgba(255,255,255,.8)'; ctx.lineWidth = 0.15; ctx.strokeRect(cx + off - 1.37, -130 - 0.76, 2.74, 1.52);
      ctx.beginPath(); ctx.moveTo(cx + off, -130.9); ctx.lineTo(cx + off, -129.1); ctx.strokeStyle = '#f2f2ee'; ctx.lineWidth = 0.14; ctx.stroke();
    }
  }

  // 道路
  roads = [
    { w: 8, center: true, pts: [[-242, -150], [-120, -157], [-10, -159], [100, -155], [238, -147], [242, -40]] },
    { w: 8, center: true, pts: [[242, -40], [242, 30], [242, 88]] },
    { w: 8, center: true, pts: [[-246, -60], [-246, 40], [-244, 142], [-180, 140], [-92, 137], [-46, 134]] },
    { w: 9, center: true, pts: [[15, 177], [15, 120], [15, 95], [15, 60], [15, 33.5], [15, 24]] },
    { w: 7.5, center: true, pts: [[-58, 35], [10, 33.5], [48, 35], [100, 34], [170, 34], [242, 36]] },
    { w: 7.5, center: true, pts: [[15, 95], [64, 95], [120, 95], [180, 93], [242, 88]] },
    { w: 7, center: false, pts: [[48, 35], [48, 95]] },
    { w: 7, center: false, pts: [[-20, -176], [-20, -157]] },
    { w: 7, center: false, pts: [[-242, -150], [-246, -60]] },
    { w: 7, center: false, pts: [[196, -24], [242, -24]] },
    { w: 7, center: false, pts: [[110, -82], [110, -40]] },
    { w: 7, center: false, pts: [[40, 10], [15, 24]] }
  ];
  for (const rd of roads) {
    ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    traceSmooth(ctx, rd.pts, false);
    ctx.strokeStyle = '#d3ccbd'; ctx.lineWidth = rd.w + 3.8; ctx.stroke();
    traceSmooth(ctx, rd.pts, false);
    ctx.strokeStyle = '#5f6467'; ctx.lineWidth = rd.w; ctx.stroke();
    if (rd.center) {
      traceSmooth(ctx, rd.pts, false);
      ctx.strokeStyle = 'rgba(240,233,212,.7)'; ctx.lineWidth = 0.42; ctx.setLineDash([3.5, 5.5]); ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  // 步行道
  const paths = [
    [[15, 140], [15, 122], [15, 104]],
    [[48, 70], [86, 72], [78, 96]],
    [[-58, 47], [-44, 52], [-36, 70]],
    [[-170, 84], [-130, 94], [-110, 112]],
    [[-188, -30], [-150, -30], [-124, -44]],
    [[104, 120], [98, 134], [96, 150]],
    [[-140, -140], [-100, -140], [-70, -112]],
    [[-62, 70], [-44, 66], [-30, 58]]
  ];
  for (const p of paths) {
    ctx.save(); ctx.lineCap = 'round';
    traceSmooth(ctx, p, false); ctx.strokeStyle = 'rgba(80,88,74,.22)'; ctx.lineWidth = 3.4; ctx.stroke();
    traceSmooth(ctx, p, false); ctx.strokeStyle = '#d9d1be'; ctx.lineWidth = 2.6; ctx.stroke();
    ctx.restore();
  }

  // 运动场地（压在道路之上）
  drawTrack(ctx, 35, -112, 86, 40);
  // 看台底色
  ctx.fillStyle = '#cfc9bc'; ctx.fillRect(14, -68, 42, 7);

  ctx.restore();

  // 校门连接道路
  ctx.strokeStyle = '#5c6265'; ctx.lineWidth = 10;
  ctx.beginPath(); ctx.moveTo(15, 176); ctx.lineTo(15, 212); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(-20, -174); ctx.lineTo(-20, -214); ctx.stroke();
  ctx.save(); ctx.lineCap = 'butt';
  ctx.strokeStyle = '#d0c9bb'; ctx.lineWidth = 13;
  ctx.beginPath(); ctx.moveTo(-300, 202); ctx.lineTo(300, 202); ctx.stroke();
  ctx.strokeStyle = '#5c6265'; ctx.lineWidth = 10;
  ctx.beginPath(); ctx.moveTo(-300, 202); ctx.lineTo(300, 202); ctx.stroke();
  ctx.restore();
  ctx.strokeStyle = 'rgba(60,90,55,.16)'; ctx.lineWidth = 4;
  ctx.strokeRect(ext.x + 2, ext.z + 2, ext.w - 4, ext.h - 4);

  const tex = canvasTexture(c, true);
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(680, 520), new THREE.MeshStandardMaterial({ map: tex, roughness: 1 }));
  mesh.rotation.x = -Math.PI / 2; mesh.receiveShadow = true;
  group.add(mesh);
  const horizon = new THREE.Mesh(new THREE.PlaneGeometry(5200, 5200), new THREE.MeshStandardMaterial({ color: 0x7f9a68, roughness: 1 }));
  horizon.rotation.x = -Math.PI / 2; horizon.position.set(0, -0.55, 0);
  group.add(horizon);
}

function buildJinanBuildings(group) {
  /* 第一教学楼（L 形） */
  addSlab({ x: -95, z: -7, w: 140, d: 24, h: 19, floors: 4, style: 'teach', name: '第一教学楼', accent: '#3f7259', roof: '#bfc2bd', id: 'j_teach1', seed: 811 });
  addSlab({ x: -160, z: 20, w: 24, d: 62, h: 19, floors: 4, style: 'teach', accent: '#3f7259', roof: '#bfc2bd', id: 'j_teach1', seed: 812 });
  EXCL.push({ x: -95, z: -7, w: 148, d: 31 }, { x: -160, z: 20, w: 31, d: 68 });

  /* 行政办公楼（内设图书馆与自习室） */
  addSlab({ x: -5, z: 4, w: 70, d: 26, h: 22, floors: 5, style: 'admin', name: '行政办公楼', accent: '#a56a4f', roof: '#c6c2b8', id: 'j_admin', seed: 813, stripe: true, lit: 0.42 });
  EXCL.push({ x: -5, z: 4, w: 76, d: 32 });

  /* 第二教学楼（L 形，带东翼） */
  addSlab({ x: -95, z: 108, w: 150, d: 26, h: 17.5, floors: 4, style: 'teach', name: '第二教学楼', accent: '#3f7259', roof: '#bfc2bd', id: 'j_teach2', seed: 814 });
  addSlab({ x: -26, z: 128, w: 26, d: 52, h: 17.5, floors: 4, style: 'teach', accent: '#3f7259', roof: '#bfc2bd', id: 'j_teach2', seed: 815 });
  EXCL.push({ x: -95, z: 108, w: 156, d: 33 }, { x: -26, z: 128, w: 33, d: 57 });

  /* 第三教学楼（带北翼） */
  addSlab({ x: 98, z: 76, w: 80, d: 28, h: 19, floors: 4, style: 'teach', name: '第三教学楼', accent: '#3f7259', roof: '#bfc2bd', id: 'j_teach3', seed: 816 });
  addSlab({ x: 72, z: 60, w: 26, d: 40, h: 19, floors: 4, style: 'teach', accent: '#3f7259', roof: '#bfc2bd', id: 'j_teach3', seed: 817 });
  EXCL.push({ x: 98, z: 76, w: 85, d: 34 }, { x: 72, z: 60, w: 32, d: 45 });

  /* 东餐厅、西餐厅、大学生活动中心 */
  addSlab({ x: 152, z: -24, w: 88, d: 30, h: 12.5, floors: 3, style: 'canteen', name: '东餐厅', accent: '#3f6d6a', roof: '#c2c4c0', id: 'j_dining', seed: 820, lit: 0.42 });
  EXCL.push({ x: 152, z: -24, w: 94, d: 36 });
  addSlab({ x: -120, z: 70, w: 38, d: 19, h: 10.5, floors: 3, style: 'canteen', name: '西餐厅', accent: '#3f6d6a', roof: '#c2c4c0', id: 'j_west_dining', seed: 821, lit: 0.42 });
  EXCL.push({ x: -120, z: 70, w: 43, d: 24 });
  addSlab({ x: 124, z: 14, w: 52, d: 26, h: 10.5, floors: 2, style: 'gym', name: '大学生活动中心', accent: '#3f6a66', roof: '#c7c8c2', id: 'j_activity', seed: 822, lit: 0.4 });
  EXCL.push({ x: 124, z: 14, w: 57, d: 31 });

  /* 1—3 号学生公寓 */
  addUBlock({ x: 166, z: 136, w: 134, d: 64, h: 22, floors: 6, style: 'dorm', open: 'west', wt: 14, accent: '#3c6d59', roof: '#b6bab6', id: 'j_dorm1', seed: 830, lit: 0.4 });
  EXCL.push({ x: 166, z: 136, w: 140, d: 70 });
  addSlab({ x: 215, z: 38, w: 40, d: 82, h: 22, floors: 6, style: 'dorm', name: '2号学生公寓', accent: '#3c6d59', roof: '#b6bab6', id: 'j_dorm2', seed: 831, lit: 0.4 });
  EXCL.push({ x: 215, z: 38, w: 45, d: 87 });
  addSlab({ x: 218, z: -125, w: 36, d: 64, h: 22, floors: 6, style: 'dorm', name: '3号学生公寓', accent: '#3c6d59', roof: '#b6bab6', id: 'j_dorm3', seed: 832, lit: 0.4 });
  EXCL.push({ x: 218, z: -125, w: 41, d: 69 });

  /* 两栋 14 层职工住宅 */
  addSlab({ x: -178, z: -84, w: 26, d: 24, h: 40, floors: 14, style: 'tower', name: '职工住宅', accent: '#8c6b55', roof: '#bcb9b0', id: 'j_staff', seed: 833, lit: 0.4 });
  addSlab({ x: -128, z: -52, w: 26, d: 24, h: 40, floors: 14, style: 'tower', name: '职工住宅', accent: '#8c6b55', roof: '#bcb9b0', id: 'j_staff', seed: 834, lit: 0.4 });
  EXCL.push({ x: -178, z: -84, w: 31, d: 29 }, { x: -128, z: -52, w: 31, d: 29 });

  /* 配套设施 */
  addSlab({ x: 222, z: -45, w: 10, d: 12, h: 5.2, floors: 1, style: 'teach', accent: '#6b7a70', roof: '#b9bbb6', id: 'j_util', seed: 840, units: false, lit: 0.2 });
  addSlab({ x: 214, z: -13, w: 10, d: 11, h: 6.2, floors: 1, style: 'teach', accent: '#6b7a70', roof: '#b9bbb6', id: 'j_util', seed: 841, units: false, lit: 0.2 });
  EXCL.push({ x: 218, z: -29, w: 20, d: 42 });
  addSlab({ x: -232, z: -30, w: 18, d: 26, h: 6.2, floors: 1, style: 'teach', name: '配电室', accent: '#66786d', roof: '#b9bbb6', id: 'j_util', seed: 842, units: false, lit: 0.2 });
  EXCL.push({ x: -232, z: -30, w: 22, d: 30 });
  addSlab({ x: -85, z: -160, w: 26, d: 14, h: 6.2, floors: 1, style: 'teach', name: '体育器材室', accent: '#66786d', roof: '#b9bbb6', id: 'j_sports_eq', seed: 843, units: false, lit: 0.2 });
  EXCL.push({ x: -85, z: -160, w: 30, d: 18 });

  /* 校门 */
  addGate({ x: 15, z: 175.2, rot: 0, name: '西门', main: '山东农业工程学院', w: 18, h: 9.2, id: 'j_west_gate' });
  addGate({ x: -20, z: -171.5, rot: 0, name: '北门', main: '北门', w: 11, h: 7.5, id: 'j_north_gate' });

  /* 运动场看台 */
  const bleacherMat = roofMat('#d0cabd');
  for (let i = 0; i < 5; i++) {
    const step = new THREE.Mesh(new THREE.BoxGeometry(46, 0.55 * (i + 1), 1.55), bleacherMat);
    step.position.set(35, 0.275 * (i + 1), -65.2 + i * 1.45);
    step.castShadow = true; step.receiveShadow = true; group.add(step);
    tagPick(step, 'j_track');
  }
  addPicker(35, 1.6, -60, 48, 3.2, 10, 'j_track');
  addPicker(35, 2, -112, 174, 4, 82, 'j_track');
  addPicker(-92, 1.2, -130, 58, 2.4, 24, 'j_sports_eq');
}

function buildJinanGarden(group) {
  const id = 'j_garden';
  const g = new THREE.Group();
  g.position.set(-84, 0, 58);
  group.add(g);

  // 池塘水体
  const shape = shapeFromXZ(JINAN_POND);
  const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.18, bevelEnabled: false, curveSegments: 8, steps: 1 });
  geo.rotateX(-Math.PI / 2);
  const water = new THREE.Mesh(geo, makeWaterMaterial());
  water.position.set(0, 0.08, 0); water.userData.noExport = true; group.add(water);

  // 池岸石
  const rockMat = new THREE.MeshStandardMaterial({ color: '#9c9991', roughness: 0.95 });
  const rocks = [[-95, 59, 1.8], [-88, 50, 1.5], [-75, 52, 1.4], [-69, 60, 1.7], [-73, 69, 1.3], [-86, 70, 1.6], [-52, 58, 1.2], [-63, 48, 1.4]];
  for (const [rx, rz, rs] of rocks) {
    const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(1, 0), rockMat);
    rock.position.set(rx + 84, 0.35, rz - 58);
    rock.rotation.set(rs, rx, rz * 0.3);
    rock.scale.set(rs, rs * 0.62, rs * 0.82);
    rock.castShadow = true; g.add(rock); tagPick(rock, id);
  }

  // 四角小亭（位于园东）
  const pav = new THREE.Group();
  pav.position.set(16, 0, 6);
  g.add(pav);
  const base = new THREE.Mesh(new THREE.BoxGeometry(5.2, 0.42, 5.2), sharedMats.stone);
  base.position.y = 0.21; base.receiveShadow = true; base.castShadow = true; pav.add(base); tagPick(base, id);
  const colMat = new THREE.MeshStandardMaterial({ color: '#ece6d8', roughness: 0.6 });
  for (const [cx, cz] of [[-1.85, -1.85], [1.85, -1.85], [-1.85, 1.85], [1.85, 1.85]]) {
    const col = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.21, 3.3, 8), colMat);
    col.position.set(cx, 0.42 + 1.65, cz); col.castShadow = true; pav.add(col); tagPick(col, id);
  }
  const beam = new THREE.Mesh(new THREE.BoxGeometry(4.6, 0.3, 0.28), new THREE.MeshStandardMaterial({ color: '#8d5a41', roughness: 0.7 }));
  beam.position.set(0, 3.72, -1.85); pav.add(beam); tagPick(beam, id);
  const beam2 = beam.clone(); beam2.position.z = 1.85; pav.add(beam2); tagPick(beam2, id);
  const beam3 = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.3, 4.0), beam.material); beam3.position.set(-1.85, 3.72, 0); pav.add(beam3); tagPick(beam3, id);
  const beam4 = beam3.clone(); beam4.position.x = 1.85; pav.add(beam4); tagPick(beam4, id);
  const roof = new THREE.Mesh(new THREE.ConeGeometry(4.1, 2.25, 4), new THREE.MeshStandardMaterial({ color: '#5c6663', roughness: 0.62 }));
  roof.position.y = 4.08 + 1.1; roof.rotation.y = Math.PI / 4; roof.castShadow = true; pav.add(roof); tagPick(roof, id);
  const eave = new THREE.Mesh(new THREE.ConeGeometry(4.35, 0.34, 4), roof.material);
  eave.position.y = 4.08; eave.rotation.y = Math.PI / 4; pav.add(eave); tagPick(eave, id);
  const finial = new THREE.Mesh(new THREE.SphereGeometry(0.28, 10, 8), new THREE.MeshStandardMaterial({ color: '#d7b15b', metalness: 0.4, roughness: 0.4 }));
  finial.position.y = 6.5; pav.add(finial); tagPick(finial, id);

  // 园中景石题刻与长椅
  const stone = new THREE.Mesh(new THREE.BoxGeometry(0.7, 1.9, 2.2), roofMat('#bbb5a8'));
  stone.position.set(-15, 0.95, -9); stone.rotation.y = 0.45; stone.castShadow = true; g.add(stone); tagPick(stone, id);
  const vt = makeVerticalTextTexture('怡园', '#5f3a2d');
  const sm = new THREE.MeshBasicMaterial({ map: vt, transparent: true, depthWrite: false });
  const label = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 1.6), sm);
  label.position.set(-15 + 0.02, 1.0, -9); label.rotation.y = 0.45 + Math.PI / 2; g.add(label); tagPick(label, id);
  for (const [bx, bz, br] of [[-14, 2, 1.1], [3, -14, 0.2], [-12, -11, 0.8]]) {
    const bench = new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.16, 0.55), roofMat('#a9805d'));
    bench.position.set(bx, 0.52, bz); bench.rotation.y = br; g.add(bench); tagPick(bench, id);
    const leg1 = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.5, 0.5), sharedMats.stone); leg1.position.set(bx, 0.25, bz); g.add(leg1);
  }
  EXCL.push({ x: -84, z: 58, r: 24.5 });
}

function buildJinanParkedCars(group) {
  const rnd = seeded(9917);
  const colors = ['#e8e6e1', '#d4d7da', '#333a40', '#b33a33', '#3e6088', '#c9c3b6', '#4f5751'];
  const lots = [[64, -54, 56, 19, 9], [164, -62, 44, 17, 6]];
  for (const [lx, lz, lw, ld, n] of lots) {
    for (let i = 0; i < n; i++) {
      const col = Math.floor(i / Math.ceil(n / 2)), row = i % Math.ceil(n / 2);
      const cx = lx - lw / 2 + 4 + col * 2.9 + (rnd() - 0.5) * 0.3;
      const cz = lz + (row % 2 === 0 ? -ld * 0.24 : ld * 0.24) + (rnd() - 0.5) * 0.5;
      if (rnd() < 0.25) continue;
      const car = new THREE.Group();
      const body = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.7, 4.2), new THREE.MeshStandardMaterial({ color: colors[Math.floor(rnd() * colors.length)], roughness: 0.45, metalness: 0.3 }));
      body.position.y = 0.62; body.castShadow = true; car.add(body);
      const cab = new THREE.Mesh(new THREE.BoxGeometry(1.62, 0.55, 2.15), new THREE.MeshStandardMaterial({ color: '#2c3d4c', roughness: 0.2, metalness: 0.5 }));
      cab.position.set(0, 1.18, -0.15); cab.castShadow = true; car.add(cab);
      car.position.set(cx, 0, cz);
      car.rotation.y = (rnd() - 0.5) * 0.04;
      group.add(car);
    }
  }
}

function buildJinanVegetation(group) {
  const rnd = seeded(44823);
  EXCL.push(
    { x: 35, z: -112, w: 178, d: 86 },
    { x: -92, z: -130, w: 58, d: 24 },
    { x: 64, z: -54, w: 64, d: 29 },
    { x: 164, z: -62, w: 52, d: 26 },
    { x: 15, z: 154, w: 62, d: 44 },
    { x: 15, z: 23, w: 66, d: 14 },
    { x: 150, z: 8, w: 108, d: 74 }
  );
  const trees = [];
  const pushTree = (x, z, kind, s) => trees.push({ x, z, kind, s });

  // 怡园植物（园内手工布置）
  const gardenTrees = [
    [-101, 50, 'blossom', 0.9], [-70, 47, 'ginkgo', 0.9], [-98, 73, 'maple', 0.85],
    [-68, 70, 'blossom', 0.86], [-86, 38, 'ginkgo', 0.82], [-104, 60, 'blossom', 0.8],
    [-66, -44, 'green', 0.95], [-137, -48, 'ginkgo', 0.92]
  ];
  for (const [x, z, k, s] of gardenTrees) pushTree(x, z, k, s);

  // 1 号公寓内院
  for (const [x, z, k] of [[130, 121, 'green'], [158, 122, 'ginkgo'], [188, 121, 'green'], [216, 121, 'green'], [150, 151, 'maple'], [196, 151, 'green']]) pushTree(x, z, k, 0.86);

  // 主干道与环路行道树（过滤避让）
  for (let z = 50; z <= 122; z += 18) {
    for (const x of [7.4, 22.6]) {
      if (isFreeSpot(x, z, 0.7)) pushTree(x, z, 'ginkgo', 0.88 + rnd() * 0.14);
    }
  }
  for (let x = -48; x <= 232; x += 20) {
    for (const z of [24.4, 42.6]) {
      const jx = x + (rnd() - 0.5) * 2;
      if (isFreeSpot(jx, z, 0.7)) pushTree(jx, z, 'ginkgo', 0.88 + rnd() * 0.16);
    }
  }
  for (let x = 22; x <= 236; x += 22) {
    for (const z of [86.2, 103.6]) {
      const jx = x + (rnd() - 0.5) * 2;
      if (isFreeSpot(jx, z, 0.7)) pushTree(jx, z, 'green', 0.86 + rnd() * 0.18);
    }
  }
  for (let z = -130; z <= 128; z += 22) {
    const x = -235.5 + (rnd() - 0.5) * 1.5;
    if (isFreeSpot(x, z, 0.8)) pushTree(x, z, z % 44 === 0 ? 'maple' : 'ginkgo', 0.88 + rnd() * 0.16);
  }

  // 北侧环路外侧与看台旁
  for (let x = -224; x <= 230; x += 18) {
    let tz = -166 + (x + 242) * 0.012;
    if (x > 120) tz = -158;
    const jx = x + (rnd() - 0.5) * 2;
    if (isFreeSpot(jx, tz, 0.9)) pushTree(jx, tz, rnd() > 0.35 ? 'green' : 'pine', 0.9 + rnd() * 0.22);
  }

  // 随机林地
  let tries = 0, placed = 0;
  const scatter = [];
  while (placed < 140 && tries++ < 2600) {
    const x = -250 + rnd() * 500, z = -170 + rnd() * 340;
    if (!isFreeSpot(x, z, 2.0)) continue;
    if (scatter.some(t => Math.hypot(t.x - x, t.z - z) < 7)) continue;
    const roll = rnd();
    const kind = roll < 0.58 ? 'green' : roll < 0.78 ? 'ginkgo' : roll < 0.9 ? 'maple' : 'blossom';
    scatter.push({ x, z, kind, s: 0.88 + rnd() * 0.42 });
    placed++;
  }
  for (const t of scatter) pushTree(t.x, t.z, t.kind, t.s);

  // 红线外环状林带
  const B = JINAN_BOUNDARY;
  for (let i = 0; i < B.length; i++) {
    const A = B[i], C = B[(i + 1) % B.length];
    const dx = C[0] - A[0], dz = C[1] - A[1], len = Math.hypot(dx, dz);
    const ux = dx / len, uz = dz / len, nx = uz, nz = -ux;
    const steps = Math.floor(len / 16);
    for (let k = 0; k < steps; k++) {
      const t = (k + 0.5) / steps;
      const off = 7 + rnd() * 4;
      const x = A[0] + dx * t + nx * off, z = A[1] + dz * t + nz * off;
      const roll = rnd();
      pushTree(x, z, roll < 0.6 ? 'green' : roll < 0.85 ? 'ginkgo' : 'maple', 0.92 + rnd() * 0.32);
    }
  }
  createTreeSystem(group, trees);

  // 灌木：怡园外圈、正门广场、东餐厅前
  const bushes = [];
  for (let i = 0; i < 26; i++) {
    const a = i / 26 * TAU;
    bushes.push({ x: -84 + Math.cos(a) * 22.2, z: 58 + Math.sin(a) * 22.2, s: 0.48 + rnd() * 0.18 });
  }
  for (let x = -6; x <= 36; x += 3.2) {
    bushes.push({ x, z: 136.5, s: 0.5 + rnd() * 0.15 });
    bushes.push({ x, z: 169.5, s: 0.5 + rnd() * 0.15 });
  }
  for (let x = 102; x <= 198; x += 4.2) bushes.push({ x, z: 34.8, s: 0.46 + rnd() * 0.14 });
  for (let z = 100; z <= 164; z += 4) for (const x of [94.6, 238.2]) bushes.push({ x, z, s: 0.46 + rnd() * 0.12 });
  createBushes(group, bushes);
}

function buildJinanLamps(group) {
  const lamps = [];
  for (let z = 58; z <= 126; z += 34) lamps.push([23.2, z, -1, 0]);
  for (let x = -36; x <= 228; x += 52) lamps.push([x, 25.6, 0, 1]);
  for (let x = 26; x <= 234; x += 52) lamps.push([x, 102.6, 0, -1]);
  for (const [x, z] of [[-150, -161], [-70, -164], [10, -166], [90, -163], [170, -158], [228, -153]]) lamps.push([x, z, 0, 1]);
  for (const [x, z] of [[234, -48], [234, 26], [234, 78]]) lamps.push([x, z, 1, 0]);
  for (const [x, z] of [[-238, 80], [-238, 126]]) lamps.push([x, z, -1, 0]);
  addStreetLamps(group, lamps);
}

function buildJinanLandscape(group) {
  buildJinanGarden(group);
  buildJinanParkedCars(group);
  buildJinanLamps(group);
  addFlagPole(group, 35, 20, 18, 0.05, true);
  addFlagPole(group, 41, 20, 17, 0.05, false);
  buildJinanVegetation(group);
}

/* ------------------------------ 济南校区地标数据 ------------------------------ */
const JINAN_PRESETS = [
  { id: 'overview', label: '全景鸟瞰', cam: [348, 240, 252], target: [-14, 4, 12] },
  { id: 'teach', label: '教学区', cam: [128, 76, 116], target: [-16, 8, 20] },
  { id: 'track', label: '田径场', cam: [152, 70, -24], target: [35, 4, -112] },
  { id: 'life', label: '公寓生活区', cam: [292, 100, 134], target: [178, 9, 58] },
  { id: 'garden', label: '怡园', cam: [-24, 32, 104], target: [-84, 4, 58] }
];

const JINAN_LANDMARKS = [
  {
    id: 'j_west_gate', name: '西门（主校门）', en: 'WEST GATE · MAIN ENTRANCE', cat: '行政门户',
    x: 15, z: 175.2, r: 20, ringY: 0.8, pinY: 11,
    cam: [92, 44, 218], target: [15, 6, 172],
    desc: '济南校区位于济南市历城区农干院路 866 号，主校门设在校园南侧，称“西门”。门内即正门广场，向北经行政办公区可直达教学区与田径场，是日常师生进出与校园形象展示的首要节点。',
    facts: [['地址', '济南市历城区农干院路 866 号'], ['朝向', '校园南侧 · 称西门'], ['门内', '正门广场 / 行政办公楼'], ['功能', '主要人行车行出入口']]
  },
  {
    id: 'j_admin', name: '行政办公楼', en: 'ADMINISTRATION BUILDING', cat: '行政门户',
    x: -5, z: 4, r: 42, ringY: 1.4, pinY: 23.6,
    cam: [68, 48, 66], target: [-4, 10, 4],
    desc: '居于校园南北主轴的 5 层行政办公楼，内设图书馆与自习室。楼前为行政广场与升旗台，向北正对田径场，向南沿林荫道连接正门；与东侧大学生活动中心、东西餐厅共同构成校园中心服务区。',
    facts: [['层数', '5 层'], ['内设', '图书馆 · 自习室'], ['位置', '校园南北主轴中段'], ['前广场', '行政广场 / 升旗台']]
  },
  {
    id: 'j_teach1', name: '第一教学楼', en: 'NO.1 TEACHING BUILDING', cat: '教学科研',
    x: -112, z: 8, r: 64, ringY: 1.4, pinY: 20.5,
    cam: [-8, 54, 72], target: [-112, 9, 4],
    desc: '校园西北部的 L 形 4 层教学楼：北翼东西向长约 140 米，西翼向南伸出，与周边树木共同围合出安静的教学前庭。主要承担公共基础课与部分专业课程教学，东侧临近职工住宅与田径场。',
    facts: [['层数', '4 层'], ['形制', 'L 形 · 北翼 + 西翼'], ['北翼长度', '约 140 m（示意）'], ['位置', '教学区西北部']]
  },
  {
    id: 'j_teach2', name: '第二教学楼', en: 'NO.2 TEACHING BUILDING', cat: '教学科研',
    x: -95, z: 108, r: 80, ringY: 1.4, pinY: 19.2,
    cam: [-2, 52, 170], target: [-96, 8, 108],
    desc: '校园西南部的 4 层教学楼，由东西向主楼与东翼组成 L 形。北临怡园与西餐厅，东接南北向主干道，南侧隔林带靠近正门广场，是济南校区主要的大班授课与公共课教学场所。',
    facts: [['层数', '4 层'], ['形制', 'L 形 · 主楼 + 东翼'], ['主楼长度', '约 150 m（示意）'], ['位置', '教学区西南部']]
  },
  {
    id: 'j_teach3', name: '第三教学楼', en: 'NO.3 TEACHING BUILDING', cat: '教学科研',
    x: 98, z: 76, r: 46, ringY: 1.4, pinY: 20.6,
    cam: [170, 50, 134], target: [98, 8, 76],
    desc: '校园东部的 4 层教学楼，主楼东西向展开并在西端向北伸出北翼。其北侧为大学生活动中心与东餐厅，南侧紧邻 1 号学生公寓，西侧隔主干道与怡园相望，是东区教学与生活联系的枢纽。',
    facts: [['层数', '4 层'], ['形制', '主楼 + 北翼'], ['主楼长度', '约 80 m（示意）'], ['位置', '教学区东部']]
  },
  {
    id: 'j_garden', name: '怡园', en: 'YI GARDEN', cat: '地标景观',
    x: -84, z: 58, r: 24, ringY: 0.9, pinY: 7.2,
    cam: [-24, 32, 104], target: [-84, 4, 58],
    desc: '位于第三教学楼方向与一、二号宿舍、西餐厅之间的中心小游园。园内以环形草坪、自然水池、景石与四角亭构成“一池一亭”的江南意趣，四周花木环合，是师生课间散步、晨读与休憩的口袋公园。',
    facts: [['位置', '教学区与生活区之间'], ['组成', '水池 · 四角亭 · 景石 · 环形草坪'], ['植物', '银杏 · 流苏 · 红枫 · 垂柳'], ['功能', '课间休憩 · 晨读 · 交流']]
  },
  {
    id: 'j_track', name: '田径运动场', en: 'ATHLETICS FIELD', cat: '生活运动',
    x: 35, z: -112, r: 60, ringY: 1.0, pinY: 3.2,
    cam: [154, 74, -26], target: [35, 3, -110],
    desc: '校园东北部的标准田径运动场兼足球场，红色塑胶跑道呈东西向展开，南侧设阶梯看台。操场西侧为乒乓球场，北侧为体育器材室，南面直达行政办公楼与教学区，是体育教学、运动会与日常锻炼的核心场地。',
    facts: [['类型', '田径场 + 足球场'], ['朝向', '东西向展开'], ['看台', '南侧阶梯看台'], ['周边', '乒乓球场 / 体育器材室 / 行政楼']]
  },
  {
    id: 'j_dining', name: '东餐厅 · 大学生活动中心', en: 'EAST CANTEEN & STUDENT CENTER', cat: '生活运动',
    x: 142, z: -12, r: 60, ringY: 1.2, pinY: 15.5,
    cam: [96, 42, -86], target: [144, 7, -10],
    desc: '校园中东部的餐饮与活动综合体：东餐厅为 3 层建筑，主楼主立面朝东；其西南侧为 2 层大学生活动中心。二者与东侧水泵房、换热站相邻，南接 2 号、3 号学生公寓，是东区生活服务核心。',
    facts: [['东餐厅', '3 层 · 约 88 × 30 m（示意）'], ['活动中心', '2 层 · 约 52 × 26 m（示意）'], ['配套', '水泵房 · 换热站'], ['位置', '东区生活服务核心']]
  },
  {
    id: 'j_west_dining', name: '西餐厅', en: 'WEST CANTEEN', cat: '生活运动',
    x: -120, z: 70, r: 24, ringY: 1.2, pinY: 12.2,
    cam: [-52, 36, 118], target: [-120, 6, 70],
    desc: '校园西部的 3 层学生餐厅，位于怡园西侧、第二教学楼以北。与西侧职工住宅、南侧 1—3 号生活区步道相连，主要服务西区教学与住宿师生；体量亲切，与怡园绿意相互渗透。',
    facts: [['层数', '3 层'], ['位置', '怡园西侧 / 第二教学楼北'], ['功能', '西区师生就餐'], ['邻近', '怡园 · 第二教学楼 · 职工住宅']]
  },
  {
    id: 'j_dorm1', name: '1 号学生公寓', en: 'DORMITORY NO.1', cat: '生活运动',
    x: 166, z: 136, r: 74, ringY: 1.3, pinY: 24.2,
    cam: [72, 62, 188], target: [166, 10, 136],
    desc: '校园东南部的 6 层学生公寓，体量最大：平面为开口向西的 U 形，东西向展开约 134 米，围合出安静的内院与入口广场。北依主干道，西侧经林荫步道连接第三教学楼与第二运动区，南望校园南界。',
    facts: [['层数', '6 层'], ['形制', 'U 形 · 开口向西'], ['东西长度', '约 134 m（示意）'], ['位置', '东南生活区']]
  },
  {
    id: 'j_dorm2', name: '2 号学生公寓', en: 'DORMITORY NO.2', cat: '生活运动',
    x: 215, z: 38, r: 48, ringY: 1.3, pinY: 24.2,
    cam: [152, 54, 88], target: [214, 10, 38],
    desc: '校园东部的 6 层板式学生公寓，南北向长约 82 米。北端邻近换热站与东餐厅，西面为大学生活动中心与 1 号公寓入口区，东侧紧邻校园东环路，生活与就餐动线短捷。',
    facts: [['层数', '6 层'], ['形制', '南北向板式'], ['长度', '约 82 m（示意）'], ['位置', '东区生活带中段']]
  },
  {
    id: 'j_dorm3', name: '3 号学生公寓', en: 'DORMITORY NO.3', cat: '生活运动',
    x: 218, z: -125, r: 42, ringY: 1.3, pinY: 24.2,
    cam: [150, 54, -86], target: [217, 10, -124],
    desc: '校园东北角的 6 层学生公寓，南北向布置，与运动区一路之隔。西侧步行可达东餐厅与大学生活动中心，南侧连接 2 号公寓，北侧靠近校园北环路，是东区北片的主要住宿单元。',
    facts: [['层数', '6 层'], ['形制', '南北向板式'], ['长度', '约 64 m（示意）'], ['位置', '东区北片 · 近运动区']]
  },
  {
    id: 'j_staff', name: '职工住宅', en: 'STAFF RESIDENCES', cat: '生活运动',
    x: -152, z: -68, r: 52, ringY: 1.3, pinY: 42.5,
    cam: [-68, 60, -124], target: [-154, 18, -68],
    desc: '校园西北部的两栋 14 层职工住宅，是校区内最高建筑。两楼呈西南—东北错落布置，北侧为校园北环路，东邻田径场，南接第一教学楼与怡园生活区，构成校园天际线的竖向支点。',
    facts: [['栋数', '2 栋'], ['层数', '14 层'], ['高度', '约 40 m（示意）'], ['位置', '西北角 · 田径场西侧']]
  }
];

const JINAN_TOUR = [
  { lm: 'j_west_gate', title: '西门 · 正门广场', sub: '济南市历城区农干院路 866 号', cam: [92, 44, 218], target: [15, 6, 172] },
  { lm: 'j_admin', title: '行政办公楼', sub: '内设图书馆与自习室，居南北主轴', cam: [68, 48, 66], target: [-4, 10, 4] },
  { lm: 'j_teach1', title: '第一教学楼', sub: '北翼与西翼围合的 L 形教学楼', cam: [-8, 54, 72], target: [-112, 9, 4] },
  { lm: 'j_garden', title: '怡园', sub: '一池一亭，藏在教学与生活之间的口袋公园', cam: [-24, 32, 104], target: [-84, 4, 58] },
  { lm: 'j_teach2', title: '第二教学楼', sub: '主楼与东翼相接的 4 层大教学楼', cam: [-2, 52, 170], target: [-96, 8, 108] },
  { lm: 'j_track', title: '田径运动场', sub: '东西向展开的标准田径场与南侧看台', cam: [154, 74, -26], target: [35, 3, -110] },
  { lm: 'j_dining', title: '东餐厅 · 大学生活动中心', sub: '东区生活服务核心', cam: [96, 42, -86], target: [144, 7, -10] },
  { lm: 'j_teach3', title: '第三教学楼', sub: '主楼加北翼，便捷联系东区生活组团', cam: [170, 50, 134], target: [98, 8, 76] },
  { lm: 'j_dorm1', title: '1 号学生公寓', sub: 'U 形院落式公寓，围合安静的西向庭院', cam: [72, 62, 188], target: [166, 10, 136] }
];

function buildJinanCampus() {
  const group = new THREE.Group();
  group.name = '济南校区';
  group.visible = false;
  scene.add(group);
  const campus = {
    id: 'jinan', name: '济南校区', short: '济南', group,
    pickables: [], landmarks: JINAN_LANDMARKS, presets: JINAN_PRESETS, tour: JINAN_TOUR, home: JINAN_HOME
  };
  campuses.jinan = campus;
  buildTarget = campus;
  EXCL = []; roads = [];
  drawJinanGround(group);
  buildJinanBuildings(group);
  campus.solids = EXCL.map(e => ({ ...e }));
  buildJinanLandscape(group);
}

/* ===== 04a_game.js ===== */
/* ==========================================================================
   04A · 3D 小游戏「奶娃 · 校园大作战」
   奶娃主角 + 火箭筒拆楼 / 第三人称行走 / 徽章收集 / 小地图与触屏操控
   ========================================================================== */

const GAME_START = { x: 30, z: -357.2, yaw: 0 };   // 北门外 · 鲁泰大道北侧人行道，面向校门
const GAME_LIFT = 0.12;
const GAME_PLAYER_R = 0.55;
const GAME_ORB_DEFS = [
  { id: 'north', name: '北门 · 立德广场', x: 30, z: -271, fact: '北门是北学术轴的起点，白色校名景墙与立体花坛横向展开。' },
  { id: 'axis', name: '北学术轴 · 明德笃行之间', x: 30, z: -208, fact: '明德楼与笃行楼隔轴相望，这条轴线一路向南直望图书馆。' },
  { id: 'library', name: '图书馆 · 至善广场', x: 112, z: 68, fact: '图书馆“上圆下方”，150 榀铜色竹简格栅让它成为校园地标，曾获鲁班奖。' },
  { id: 'lake', name: '颐静湖 · 南岸', x: 0, z: 134, fact: '约 2.1 万㎡ 的湖面三面环抱图书馆，环湖布置慢跑道、环翠廊与观澜桥。' },
  { id: 'hill', name: '励耕山 · 行知亭', x: -224, z: -32, fact: '登上约 11.5 米的山顶，行知亭可以俯瞰颐静湖与整座校园。' },
  { id: 'lawn', name: '中央礼仪草坪', x: 190, z: 38, fact: '三块条状草坪夹在公共教学南北楼之间，是东西向礼仪轴的核心段。' },
  { id: 'sports', name: '体育馆 · 第一运动场', x: 348, z: -188, fact: '银白拱顶的体育馆与标准田径场相邻，是校园里最具活力的运动组团。' },
  { id: 'fringe', name: '流苏大道', x: -235, z: -112, fact: '每年四月下旬，流苏花开如“四月雪”，是山农工最浪漫的风景线。' }
];

const game = {
  ready: false, active: false, sound: true, audioCtx: null, noiseBuf: null,
  intro: 1, introDur: 1.15, introFromPos: null, introFromTarget: null, introToPos: null, introToTarget: null,
  keys: Object.create(null), joyX: 0, joyY: 0, joyId: null, sprintTouch: false, jumpQueued: false,
  time: 0, distance: 0, collected: 0, won: false, winOpen: false, winTimer: 0,
  questAccum: 0, nearest: null, nearestDist: 0, glbNoop: null,
  orbs: [], bursts: [], rockets: [], blasts: [], smokes: [], shockwaves: [], flyDebris: [], collapses: [],
  buildings: [], destroyed: 0, cooldown: 0, reloadT: 0, recoil: 0, shake: 0, shakeOffset: null, faceLock: 0,
  aimAccum: 0, aimBuilding: null, aimDist: 0, aimText: '', aimPoint: new THREE.Vector3(), aimMarker: null, aimTex: null,
  smokeTex: null, fxRoot: null, rocketProto: null, rubbleGeo: null, rubbleMat: null, rubbleMats: {},
  savedOrbit: null,
  // FPS 式越肩自由视角：yaw 水平 360° 无限旋转，pitch 可抬头/低头；后坐力 kick 为临时偏移
  look: { yaw: GAME_START.yaw, pitch: -0.1, locked: false },
  kickPitch: 0, kickYaw: 0, zoom: false, lockFailed: false, lastUnlockAt: -9999,
  player: { x: GAME_START.x, y: GAME_LIFT, z: GAME_START.z, vx: 0, vz: 0, vy: 0, yaw: GAME_START.yaw, onGround: true, walkPhase: 0, moveAmt: 0, landT: 0, coyote: 0, sprint: false },
  root: null, avatar: null, ringFx: null, glowTex: null, ui: null, noticeTimers: [],
  // ==== 自由爆破沙盒状态 ====
  hp: 100, maxHp: 100, armor: 0, ammo: 12, maxAmmo: 24, kills: 0, result: null,
  sections: [], sectionCount: 0, cutSeq: 0, sectionRoot: null,
  jump: null, chute: null, chuteTex: null, bots: [], botBullets: [], pickups: [],
  zone: null, zoneWall: null, zoneNextRing: null, airdrop: null, nextAirdrop: 22,
  holeTex: null, scorchTex: null, decalMat: null, scorchMat: null,
  decals: [], damageSites: [], scorches: [], blastLight: null, blastLightT: 0,
  hurtFlash: 0, outside: false, zoneTick: 0, hudAccum: 0, compassAccum: 0,
  hitTimeout: 0, bulletGeo: null, bulletMat: null, wasInCombat: 0
};

const _gv1 = new THREE.Vector3();
const _gv2 = new THREE.Vector3();
const _gv3 = new THREE.Vector3();
const _gv4 = new THREE.Vector3();
const _gvN = new THREE.Vector3();
const _rocketDir = new THREE.Vector3();
const _aimOrigin = new THREE.Vector3();
const _gameViewDir = new THREE.Vector3();
const _gameRight = new THREE.Vector3();
const _gameCamPos = new THREE.Vector3();
const _gameCamTgt = new THREE.Vector3();
const _rocketPrev = new THREE.Vector3();
const _rocketNext = new THREE.Vector3();
const _rocketStep = new THREE.Vector3();

/* ------------------------------ 地形 / 碰撞 ------------------------------ */
function ziboGroundY(x, z) {
  if (typeof ZIBO_HILL !== 'undefined' && ZIBO_HILL && ZIBO_HILL.r > 0) {
    const d = Math.hypot(x - ZIBO_HILL.x, z - ZIBO_HILL.z);
    if (d < ZIBO_HILL.r) return ZIBO_HILL.h * Math.sqrt(Math.max(0, 1 - (d / ZIBO_HILL.r) ** 2));
  }
  return 0;
}

// 北门不是一整块实心障碍：中部校名景墙/花坛、东西门房、两侧翼墙分别阻挡，
// 留出东西两条车行道（x≈17、x≈43）让奶娃能从北门穿过进入校园。
function northGateBlocks(x, z, pad = GAME_PLAYER_R) {
  const GX = ZIBO_NORTH_GATE.x, GZ = ZIBO_NORTH_GATE.z;
  // 中部：校名景墙 + 立体花坛 + 收拢的电动伸缩门，局部 z 约 -3.3…0.7
  if (Math.abs(x - GX) < 13.9 + pad && Math.abs(z - (GZ - 1.35)) < 2.05 + pad) return true;
  // 东西平顶门房（中心 ±24.8，半宽 7.85）
  if (Math.abs(Math.abs(x - GX) - 24.8) < 7.85 + pad && Math.abs(z - GZ) < 3.8 + pad) return true;
  // 两侧跌落式翼墙（32.4 起，三段共 17.4）
  if (Math.abs(Math.abs(x - GX) - 41.1) < 8.95 + pad && Math.abs(z - GZ) < 0.95 + pad) return true;
  return false;
}

function gameBlocked(x, z, pad = GAME_PLAYER_R) {
  if (!pointInPoly(x, z, ZIBO_BOUNDARY)) return true;
  if (distToPolygonEdge(x, z, ZIBO_BOUNDARY) < 1.9) return true;
  const solids = (campuses.zibo && campuses.zibo.solids) || [];
  if (pointInPoly(x, z, ZIBO_LAKE)) {
    let inEnterable = false;
    for (const e of solids) {
      if (e.destroyed || e.gate || e.r || !e.enter) continue;
      const f = e.enter.foot;
      if (!f) continue;
      if (x >= f.x0 - pad && x <= f.x1 + pad && z >= f.z0 - pad && z <= f.z1 + pad && !enterableBlocked(x, z, pad, e.enter)) { inEnterable = true; break; }
    }
    if (!inEnterable) return true;
  }
  for (const e of solids) {
    if (e.destroyed) continue;
    if (e.gate) { if (northGateBlocks(x, z, pad)) return true; continue; }
    if (e.r) {
      if (Math.hypot(x - e.x, z - e.z) < e.r + pad) return true;
    } else if (Math.abs(x - e.x) < e.w / 2 + pad && Math.abs(z - e.z) < e.d / 2 + pad) {
      if (e.enter) {
        if (enterableBlocked(x, z, pad, e.enter)) return true;
      } else {
        return true;
      }
    }
  }
  return false;
}

/* 综合地面高度（地形 + 可进入建筑室内/台阶与平台） */
function gameGroundY(x, z) {
  return Math.max(ziboGroundY(x, z), gameFloorZoneY(x, z));
}

function findFreeGameSpot(x, z, pad = 1.0) {
  if (!gameBlocked(x, z, pad)) return { x, z };
  for (let r = 2; r <= 20; r += 2) {
    for (let a = 0; a < 16; a++) {
      const ang = a / 16 * TAU;
      const nx = x + Math.cos(ang) * r, nz = z + Math.sin(ang) * r;
      if (!gameBlocked(nx, nz, pad)) return { x: nx, z: nz };
    }
  }
  return { x, z };
}

/* ------------------------------ 角色与徽章建模 ------------------------------ */
function gameStd(color, rough = 0.78) {
  return new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: 0 });
}

function gameLimbCapsule(radius, len, mat) {
  const m = new THREE.Mesh(new THREE.CapsuleGeometry(radius, len, 4, 10), mat);
  m.castShadow = false; m.receiveShadow = false;
  return m;
}

function makeBlobShadowTexture() {
  const c = document.createElement('canvas'); c.width = 128; c.height = 128;
  const x = c.getContext('2d');
  const g = x.createRadialGradient(64, 64, 4, 64, 64, 62);
  g.addColorStop(0, 'rgba(6,16,10,0.66)');
  g.addColorStop(0.52, 'rgba(6,16,10,0.34)');
  g.addColorStop(1, 'rgba(6,16,10,0)');
  x.fillStyle = g; x.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function gameLathe(points, segments, mat) {
  const pts = points.map(p => new THREE.Vector2(p[0], p[1]));
  const geo = new THREE.LatheGeometry(pts, segments);
  geo.computeVertexNormals();
  const m = new THREE.Mesh(geo, mat);
  m.castShadow = false; m.receiveShadow = false;
  return m;
}

/* 奶娃斜挎在身侧的 RPG-7 火箭筒：橄榄绿筒身、木质护木、黄铜箍、红色弹头（缩短握持，不挡脸） */
function buildNaiwaLauncher() {
  const g = new THREE.Group();
  const mOlive = new THREE.MeshStandardMaterial({ color: '#5c6843', roughness: 0.6, metalness: 0.3 });
  const mOliveD = new THREE.MeshStandardMaterial({ color: '#3c462e', roughness: 0.68, metalness: 0.24 });
  const mWood = new THREE.MeshStandardMaterial({ color: '#8e5c35', roughness: 0.72, metalness: 0.05 });
  const mIron = new THREE.MeshStandardMaterial({ color: '#2e3230', roughness: 0.45, metalness: 0.62 });
  const mBrass = new THREE.MeshStandardMaterial({ color: '#c99a48', roughness: 0.42, metalness: 0.55 });
  const mWar = new THREE.MeshStandardMaterial({ color: '#7e8a6d', roughness: 0.5, metalness: 0.35 });
  const mRed = new THREE.MeshStandardMaterial({ color: '#c4452e', roughness: 0.5, metalness: 0.25 });
  const mCap = new THREE.MeshStandardMaterial({ color: '#d8d2be', roughness: 0.5, metalness: 0.3 });

  // 发射筒（沿 +Z 朝前）
  const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 1.14, 16), mOlive);
  tube.rotation.x = Math.PI / 2; tube.position.z = 0.05; g.add(tube);
  // 后部喇叭口
  const bell = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.155, 0.3, 16, 1, true), mOliveD);
  bell.rotation.x = Math.PI / 2; bell.position.z = -0.64; g.add(bell);
  const bellLip = new THREE.Mesh(new THREE.TorusGeometry(0.152, 0.019, 6, 18), mIron);
  bellLip.position.z = -0.79; g.add(bellLip);
  const bellInner = new THREE.Mesh(new THREE.CircleGeometry(0.145, 16), new THREE.MeshBasicMaterial({ color: '#23271c', side: THREE.DoubleSide }));
  bellInner.position.z = -0.765; bellInner.rotation.y = Math.PI; g.add(bellInner);
  // 木质护木 + 金属箍
  const wood = new THREE.Mesh(new THREE.CylinderGeometry(0.125, 0.125, 0.38, 16), mWood);
  wood.rotation.x = Math.PI / 2; wood.position.z = 0.24; g.add(wood);
  for (const zz of [-0.02, 0.42]) {
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.133, 0.133, 0.044, 16), mBrass);
    band.rotation.x = Math.PI / 2; band.position.z = zz; g.add(band);
  }
  // 前部加粗隔热筒
  const front = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.114, 0.26, 16), mOliveD);
  front.rotation.x = Math.PI / 2; front.position.z = 0.70; g.add(front);
  // 弹头（发射时隐藏，装填时再长出来）
  const warhead = new THREE.Group();
  const wBody = new THREE.Mesh(new THREE.SphereGeometry(0.132, 16, 12), mWar);
  wBody.scale.set(1, 1, 1.72); wBody.position.z = 0.98; warhead.add(wBody);
  const wBand = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.07, 16), mRed);
  wBand.rotation.x = Math.PI / 2; wBand.position.z = 0.90; warhead.add(wBand);
  const wNeck = new THREE.Mesh(new THREE.CylinderGeometry(0.073, 0.103, 0.13, 14), mCap);
  wNeck.rotation.x = Math.PI / 2; wNeck.position.z = 1.21; warhead.add(wNeck);
  const wTip = new THREE.Mesh(new THREE.ConeGeometry(0.073, 0.17, 14), mRed);
  wTip.rotation.x = Math.PI / 2; wTip.position.z = 1.36; warhead.add(wTip);
  g.add(warhead);
  // 准星 / 瞄具
  const sightBase = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.1, 0.19), mIron);
  sightBase.position.set(0, 0.135, 0.1); g.add(sightBase);
  const sightRing = new THREE.Mesh(new THREE.TorusGeometry(0.053, 0.012, 6, 14), mIron);
  sightRing.position.set(0, 0.205, 0.17); g.add(sightRing);
  // 握把、前握把与扳机护圈
  const grip = new THREE.Mesh(new THREE.BoxGeometry(0.065, 0.21, 0.095), mWood);
  grip.position.set(0, -0.17, 0.03); grip.rotation.x = -0.22; g.add(grip);
  const trigger = new THREE.Mesh(new THREE.TorusGeometry(0.056, 0.01, 5, 10, Math.PI), mIron);
  trigger.position.set(0, -0.135, 0.13); trigger.rotation.y = Math.PI / 2; g.add(trigger);
  const foreGrip = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.13, 0.08), mWood);
  foreGrip.position.set(0, -0.145, 0.4); g.add(foreGrip);

  g.userData = { warhead, muzzleLocal: new THREE.Vector3(0, 0, 1.44) };
  return g;
}

/* 按高度给几何体顶点上色，做出奶娃“黄→暖橙/棕”的皮肤渐变 */
function paintGeometryByY(geo, y0, y1, stops) {
  const pos = geo.attributes.position, n = pos.count;
  const colors = new Float32Array(n * 3);
  const cA = new THREE.Color(), cB = new THREE.Color(), c = new THREE.Color();
  const span = Math.max(1e-5, y1 - y0);
  for (let i = 0; i < n; i++) {
    const t = clamp((pos.getY(i) - y0) / span, 0, 1);
    let k = 0;
    while (k < stops.length - 2 && t > stops[k + 1][0]) k++;
    const s0 = stops[k], s1 = stops[k + 1] || s0;
    const f = s1[0] === s0[0] ? 0 : clamp((t - s0[0]) / Math.max(1e-5, s1[0] - s0[0]), 0, 1);
    cA.set(s0[1]); cB.set(s1[1]); c.copy(cA).lerp(cB, f);
    colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  return geo;
}

/* 网络爆火的“奶娃 / 奶蛙（NAIWA / Milky Frog）”：对照全网三视图与设计原则重做——
   黄油色（#F8D060）梨形身体、头身一体无脖子的顺滑轮廓、绿色眼圈（#83CC73）+ 纯黑瞳孔、
   奶油色大肚皮、短粗手臂渐变成深橄榄色“手套”、短腿大脚；RPG-7 斜挎在右侧，不挡脸 */
function buildGameAvatar() {
  const g = new THREE.Group();
  const body = new THREE.Group(); g.add(body);

  const PEAR_X = 1.20, PEAR_Z = 0.97;
  const mSkin = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.5, metalness: 0, vertexColors: true, emissive: '#c18716', emissiveIntensity: 0.3 });
  const mBelly = new THREE.MeshStandardMaterial({ color: '#fff1d2', roughness: 0.62, metalness: 0, emissive: '#6b4b1f', emissiveIntensity: 0.28 });
  const mFoot = new THREE.MeshStandardMaterial({ color: '#a19072', roughness: 0.8, metalness: 0 });
  const mToe = new THREE.MeshStandardMaterial({ color: '#85745b', roughness: 0.84, metalness: 0 });
  const mHand = new THREE.MeshStandardMaterial({ color: '#6d6348', roughness: 0.8, metalness: 0 });
  const mFinger = new THREE.MeshStandardMaterial({ color: '#585039', roughness: 0.84, metalness: 0 });

  const pearPts = [
    [0.0, 0.45], [0.13, 0.47], [0.28, 0.53], [0.42, 0.63], [0.51, 0.76], [0.55, 0.90],
    [0.565, 1.05], [0.555, 1.20], [0.535, 1.34], [0.495, 1.48], [0.45, 1.60], [0.40, 1.71],
    [0.345, 1.81], [0.30, 1.9], [0.265, 1.99], [0.22, 2.07], [0.155, 2.14], [0.078, 2.195], [0.0, 2.21]
  ];
  const bodyR = y => {
    if (y <= pearPts[0][1]) return pearPts[0][0];
    for (let i = 1; i < pearPts.length; i++) {
      if (y <= pearPts[i][1]) {
        const r0 = pearPts[i - 1][0], y0 = pearPts[i - 1][1], r1 = pearPts[i][0], y1 = pearPts[i][1];
        return r0 + (r1 - r0) * clamp((y - y0) / Math.max(1e-5, y1 - y0), 0, 1);
      }
    }
    return 0;
  };

  // 梨形身体：头身一体、溜肩收顶、下腹最宽；横向加宽成奶娃的圆胖梨形
  const bodyGeo = new THREE.LatheGeometry(pearPts.map(p => new THREE.Vector2(p[0], p[1])), 44);
  paintGeometryByY(bodyGeo, 0.45, 2.21, [[0, '#e4a93f'], [0.2, '#f0bc4c'], [0.48, '#f8d060'], [0.75, '#fbd66a'], [1, '#ffe486']]);
  bodyGeo.computeVertexNormals();
  const pear = new THREE.Mesh(bodyGeo, mSkin);
  pear.scale.set(PEAR_X, 1, PEAR_Z);
  body.add(pear);

  // 奶油色大肚皮：按身体曲面贴合生成大椭圆贴片，覆盖胸腹正面
  const bellyR = 28, bellyC = 32, bellyCY = 1.22, bellyB = 0.38, bellyMaxTh = 0.98;
  {
    const pos = [], idx = [], uvs = [];
    for (let i = 0; i <= bellyR; i++) {
      const v = -1 + 2 * i / bellyR, y = bellyCY + v * bellyB;
      const thMax = bellyMaxTh * Math.sqrt(Math.max(0, 1 - v * v));
      for (let j = 0; j <= bellyC; j++) {
        const th = -thMax + 2 * thMax * j / bellyC;
        const rad = bodyR(y) + 0.012;
        pos.push(rad * PEAR_X * Math.sin(th), y, rad * PEAR_Z * Math.cos(th) + 0.004);
        uvs.push(j / bellyC, i / bellyR);
      }
    }
    for (let i = 0; i < bellyR; i++) for (let j = 0; j < bellyC; j++) {
      const a0 = i * (bellyC + 1) + j, b0 = a0 + 1, c0 = a0 + bellyC + 1, d0 = c0 + 1;
      idx.push(a0, b0, c0, b0, d0, c0);
    }
    const bellyGeo = new THREE.BufferGeometry();
    bellyGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    bellyGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    bellyGeo.setIndex(idx); bellyGeo.computeVertexNormals();
    body.add(new THREE.Mesh(bellyGeo, mBelly));
  }

  /* 短粗腿 + 大脚蹼（从梨形身体下缘长出，脚踝起渐变成橄榄灰褐色，四趾大脚掌外八） */
  const makeLeg = sx => {
    const pivot = new THREE.Group();
    pivot.position.set(sx * 0.27, 0.70, 0.015);
    const legPts = [[0.13, 0.05], [0.18, 0.01], [0.19, -0.08], [0.178, -0.18], [0.16, -0.28], [0.14, -0.37], [0.12, -0.46], [0.104, -0.54], [0.095, -0.58], [0.09, -0.60]];
    const legGeo = new THREE.LatheGeometry(legPts.map(p => new THREE.Vector2(p[0], p[1])), 24);
    paintGeometryByY(legGeo, -0.60, 0.05, [[0, '#8a7b60'], [0.12, '#a68a58'], [0.27, '#d29f3d'], [0.55, '#efb946'], [0.82, '#f8d060'], [1, '#fbd86c']]);
    legGeo.computeVertexNormals();
    const leg = new THREE.Mesh(legGeo, mSkin); pivot.add(leg);
    const foot = new THREE.Group();
    foot.position.set(0, -0.60, 0.03); foot.rotation.y = sx * 0.5; // 脚掌外八
    const sole = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 14), mFoot);
    sole.scale.set(0.155, 0.09, 0.36); sole.position.set(0, -0.005, 0.11); foot.add(sole);
    const heel = new THREE.Mesh(new THREE.SphereGeometry(1, 14, 10), mFoot);
    heel.scale.set(0.118, 0.085, 0.175); heel.position.set(0, -0.006, -0.09); foot.add(heel);
    for (let k = -1.5; k <= 1.5; k += 1) {
      const toe = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 9), mToe);
      toe.scale.set(0.056, 0.062, 0.094); toe.position.set(k * 0.06, -0.012, 0.405 - Math.abs(k) * 0.024); foot.add(toe);
    }
    pivot.add(foot);
    body.add(pivot);
    return pivot;
  };
  const legL = makeLeg(-1), legR = makeLeg(1);

  /* 短而厚实的手臂：从溜肩自然下垂，手腕以下渐变成深橄榄棕手掌与三指；右臂前抬托住火箭筒 */
  const makeArm = sx => {
    const pivot = new THREE.Group();
    pivot.position.set(sx * 0.52, 1.50, 0.02);
    const armPts = [[0.0, 0.125], [0.09, 0.105], [0.145, 0.07], [0.176, 0.02], [0.182, -0.08], [0.168, -0.18], [0.15, -0.28], [0.132, -0.37], [0.116, -0.44], [0.102, -0.49], [0.09, -0.52]];
    const armGeo = new THREE.LatheGeometry(armPts.map(p => new THREE.Vector2(p[0], p[1])), 24);
    paintGeometryByY(armGeo, -0.52, 0.125, [[0, '#c18d36'], [0.18, '#e2ab40'], [0.45, '#f4c34e'], [0.75, '#fbd568'], [1, '#ffe07a']]);
    armGeo.computeVertexNormals();
    const arm = new THREE.Mesh(armGeo, mSkin); pivot.add(arm);
    const hand = new THREE.Group(); hand.position.set(0, -0.51, 0.025);
    const palm = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), mHand);
    palm.scale.set(0.135, 0.15, 0.12); palm.position.y = -0.04; hand.add(palm);
    for (let k = -1; k <= 1; k++) {
      const finger = new THREE.Mesh(new THREE.CapsuleGeometry(0.042, 0.065, 4, 8), mFinger);
      finger.position.set(k * 0.064, -0.135 + Math.abs(k) * 0.01, 0.02); finger.rotation.z = k * 0.14; finger.rotation.x = 0.16; hand.add(finger);
    }
    const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.038, 0.055, 4, 8), mFinger);
    thumb.position.set(-sx * 0.125, -0.045, 0.035); thumb.rotation.z = sx * 0.78; hand.add(thumb);
    pivot.add(hand);
    // 左臂自然下垂略外撑；右臂前抬，托在火箭筒下方
    pivot.rotation.set(sx < 0 ? -0.05 : -0.42, 0, sx * 0.26);
    body.add(pivot);
    return pivot;
  };
  const armL = makeArm(-1), armR = makeArm(1);

  /* 火箭筒：斜挎在右侧身，随视线抬头/低头俯仰，不再横挡在脸前 */
  const launcher = buildNaiwaLauncher();
  const launcherBase = new THREE.Vector3(0.76, 1.42, 0.12);
  launcher.position.copy(launcherBase);
  launcher.rotation.set(-0.06, 0.07, 0.035);
  body.add(launcher);

  /* 脸：嵌在圆顶脑袋上，绿色眼圈 + 纯黑瞳孔（无眼白），小弧线微笑 */
  const face = new THREE.Group(); face.position.set(0, 1.90, 0); body.add(face);
  const mEyeRim = new THREE.MeshStandardMaterial({ color: '#35582c', roughness: 0.48 });
  const mEyeGreen = new THREE.MeshStandardMaterial({ color: '#83cc73', roughness: 0.32, emissive: '#3f8a2b', emissiveIntensity: 0.42 });
  const mPupil = new THREE.MeshStandardMaterial({ color: '#050604', roughness: 0.26 });
  const mLine = new THREE.MeshBasicMaterial({ color: '#4f3417' });
  const eyes = [];
  for (const sx of [-1, 1]) {
    const eye = new THREE.Group();
    eye.position.set(sx * 0.165, 0.055, 0.255); eye.rotation.y = sx * 0.30;
    const rim = new THREE.Mesh(new THREE.SphereGeometry(0.09, 22, 16), mEyeRim);
    rim.scale.set(1, 1.05, 0.52); eye.add(rim);
    const iris = new THREE.Mesh(new THREE.SphereGeometry(0.078, 22, 16), mEyeGreen);
    iris.scale.set(1, 1.05, 0.44); iris.position.z = 0.014; eye.add(iris);
    const pupil = new THREE.Mesh(new THREE.SphereGeometry(0.05, 20, 14), mPupil);
    pupil.scale.set(1, 1.06, 0.4); pupil.position.z = 0.030; eye.add(pupil);
    face.add(eye); eyes.push(eye);
  }
  const smileCurve = new THREE.QuadraticBezierCurve3(
    new THREE.Vector3(-0.095, -0.020, 0.286),
    new THREE.Vector3(0, -0.085, 0.334),
    new THREE.Vector3(0.095, -0.020, 0.286)
  );
  const mouth = new THREE.Mesh(new THREE.TubeGeometry(smileCurve, 20, 0.0078, 6, false), mLine);
  face.add(mouth);

  return {
    group: g, body, legL, legR, armL, armR, head: face, eyes, mouth, launcher, launcherBase, bottle: null, turn: 0,
    armBase: { armL: armL.rotation.clone(), armR: armR.rotation.clone() }
  };
}

function buildGameRingFx() {
  const g = new THREE.Group();
  const blob = new THREE.Mesh(
    new THREE.PlaneGeometry(1.55, 1.55),
    new THREE.MeshBasicMaterial({ map: makeBlobShadowTexture(), transparent: true, opacity: 0.9, depthWrite: false, toneMapped: false })
  );
  blob.rotation.x = -Math.PI / 2; blob.position.y = 0.012; blob.renderOrder = 2; g.add(blob);
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.66, 0.75, 40),
    new THREE.MeshBasicMaterial({ color: '#ffe18f', transparent: true, opacity: 0.66, side: THREE.DoubleSide, depthWrite: false, toneMapped: false })
  );
  ring.rotation.x = -Math.PI / 2; ring.position.y = 0.04; ring.renderOrder = 3; g.add(ring);
  g.userData.ring = ring;
  return g;
}

function buildOrbObject() {
  const g = new THREE.Group();
  const coreMat = new THREE.MeshStandardMaterial({ color: '#ffc84a', emissive: '#ff9a1f', emissiveIntensity: 1.0, roughness: 0.26, metalness: 0.38 });
  const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.4, 0), coreMat);
  core.scale.set(1, 1.35, 1); g.add(core);
  const innerMat = new THREE.MeshStandardMaterial({ color: '#fff4c8', emissive: '#ffe39a', emissiveIntensity: 1.5, roughness: 0.3, metalness: 0.2 });
  const inner = new THREE.Mesh(new THREE.OctahedronGeometry(0.17, 0), innerMat);
  inner.scale.set(1, 1.45, 1); g.add(inner);
  const ringMat = new THREE.MeshStandardMaterial({ color: '#fff0b8', emissive: '#ffc24a', emissiveIntensity: 0.95, roughness: 0.3, metalness: 0.4 });
  const ringA = new THREE.Mesh(new THREE.TorusGeometry(0.58, 0.045, 8, 34), ringMat);
  ringA.rotation.x = 0.55; g.add(ringA);
  const ringB = new THREE.Mesh(new THREE.TorusGeometry(0.46, 0.032, 8, 30), ringMat);
  ringB.rotation.x = -0.7; g.add(ringB);
  const glowMat = new THREE.SpriteMaterial({ map: game.glowTex, color: '#ffbe4d', transparent: true, opacity: 0.52, depthWrite: false, blending: THREE.AdditiveBlending });
  const glow = new THREE.Sprite(glowMat); glow.scale.set(2.15, 2.15, 1); g.add(glow);
  const beamMat = new THREE.MeshBasicMaterial({ color: '#ffd97a', transparent: true, opacity: 0.075, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, fog: false });
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.46, 15, 10, 1, true), beamMat);
  beam.position.y = 5.8; g.add(beam);
  g.userData = { core, inner, ringA, ringB, glow, beam };
  return g;
}

function makeBurst(pos) {
  const n = 26;
  const arr = new Float32Array(n * 3);
  const vel = [];
  for (let i = 0; i < n; i++) {
    const ang = Math.random() * TAU, up = 2.4 + Math.random() * 3.8, sp = 1.6 + Math.random() * 3.2;
    vel.push(new THREE.Vector3(Math.cos(ang) * sp, up, Math.sin(ang) * sp));
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(arr, 3));
  const mat = new THREE.PointsMaterial({ color: '#ffd772', size: 0.42, map: game.glowTex, transparent: true, opacity: 1, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true });
  const pts = new THREE.Points(geo, mat);
  pts.position.copy(pos); pts.frustumCulled = false;
  game.root.add(pts);
  game.bursts.push({ pts, geo, mat, vel, life: 0, dur: 0.85, size: 0.44, grav: 9.2 });
}

/* ------------------------------ 武器特效与可摧毁建筑 ------------------------------ */
function makeSmokeTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const x = c.getContext('2d');
  const gr = x.createRadialGradient(32, 32, 2, 32, 32, 31);
  gr.addColorStop(0, 'rgba(255,255,255,0.95)');
  gr.addColorStop(0.45, 'rgba(255,255,255,0.55)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = gr; x.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  return t;
}

function makeAimTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const x = c.getContext('2d');
  x.clearRect(0, 0, 128, 128);
  x.lineCap = 'round';
  x.strokeStyle = 'rgba(255,255,255,0.92)'; x.lineWidth = 9;
  x.beginPath(); x.arc(64, 64, 38, 0, TAU); x.stroke();
  x.strokeStyle = '#ff5a36'; x.lineWidth = 5;
  x.beginPath(); x.arc(64, 64, 38, 0, TAU); x.stroke();
  x.strokeStyle = '#ff5a36'; x.lineWidth = 6;
  for (let i = 0; i < 4; i++) {
    const a = i * Math.PI / 2 + Math.PI / 4;
    x.beginPath(); x.moveTo(64 + Math.cos(a) * 26, 64 + Math.sin(a) * 26); x.lineTo(64 + Math.cos(a) * 54, 64 + Math.sin(a) * 54); x.stroke();
  }
  x.fillStyle = '#fff4dc'; x.beginPath(); x.arc(64, 64, 6, 0, TAU); x.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function buildRocketMesh() {
  const g = new THREE.Group();
  const mBody = new THREE.MeshStandardMaterial({ color: '#d8d4c3', roughness: 0.45, metalness: 0.35 });
  const mRed = new THREE.MeshStandardMaterial({ color: '#c8432c', roughness: 0.5, metalness: 0.2 });
  const mDark = new THREE.MeshStandardMaterial({ color: '#343b2c', roughness: 0.5, metalness: 0.4 });
  const bodyM = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.095, 0.5, 12), mBody);
  bodyM.rotation.x = Math.PI / 2; g.add(bodyM);
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.105, 0.3, 14), mRed);
  nose.rotation.x = Math.PI / 2; nose.position.z = 0.4; g.add(nose);
  const tail = new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.07, 0.18, 12), mDark);
  tail.rotation.x = Math.PI / 2; tail.position.z = -0.34; g.add(tail);
  const flame = new THREE.Sprite(new THREE.SpriteMaterial({
    map: game.glowTex, color: '#ffb347', transparent: true, opacity: 0.95, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false
  }));
  flame.scale.set(1.7, 1.7, 1); flame.position.z = -0.64; g.add(flame);
  return g;
}

/* 将建筑阶段生成的顶层对象按 XZ 包围盒最大重叠归组到 campus.solids 的碰撞体上 */
function initGameDestructibles() {
  const campus = campuses.zibo;
  if (!campus || !campus.solids || !campus.buildingObjects || game.buildings.length) return;
  const solids = campus.solids;
  const lmMap = {};
  for (const lm of campus.landmarks || []) lmMap[lm.id] = lm.name;
  const buildings = solids.map((ex, i) => ({
    id: i, ex, name: '校园建筑', objects: [], records: [], colors: [], empty: false,
    box: new THREE.Box3(), center: new THREE.Vector3(ex.x, 8, ex.z), w: ex.w || 20, d: ex.d || 20, h: 10,
    state: 'intact', anim: 0, rubble: null
  }));
  const bb = new THREE.Box3(), tbox = new THREE.Box3();
  for (const o of campus.buildingObjects) {
    if (!o) continue;
    let invisible = false;
    o.traverse(c => { if (c.isMesh && c.material && c.material.visible === false) invisible = true; });
    if (invisible) continue; // 透明拾取代理不参与破坏
    bb.setFromObject(o);
    if (bb.isEmpty()) continue;
    let best = -1, bestArea = 0;
    for (let i = 0; i < solids.length; i++) {
      const e = solids[i]; if (e.r) continue;
      const ox = Math.min(bb.max.x, e.x + e.w / 2) - Math.max(bb.min.x, e.x - e.w / 2);
      const oz = Math.min(bb.max.z, e.z + e.d / 2) - Math.max(bb.min.z, e.z - e.d / 2);
      if (ox <= 0 || oz <= 0) continue;
      const area = ox * oz;
      if (area > bestArea) { bestArea = area; best = i; }
    }
    if (best < 0) continue; // 旗杆、导视牌等景观小品保持不可摧毁
    const b = buildings[best];
    const e0 = new THREE.Euler().setFromQuaternion(o.quaternion);
    b.objects.push(o);
    b.records.push({
      obj: o, p0: o.position.clone(), q0: o.quaternion.clone(), s0: o.scale.clone(),
      rx0: e0.x, ry0: e0.y, rz0: e0.z,
      tiltX: (Math.random() - 0.5) * 0.52, tiltZ: (Math.random() - 0.5) * 0.52, dropK: 0.84 + Math.random() * 0.28
    });
    o.traverse(c => {
      const id = c.userData && c.userData.landmarkId;
      if (id && lmMap[id] && b.name === '校园建筑') b.name = lmMap[id];
      if (c.isMesh && c.material) {
        const mats = Array.isArray(c.material) ? c.material : [c.material];
        for (const m of mats) {
          if (m && m.visible !== false && m.color && b.colors.length < 24) {
            const hex = '#' + m.color.getHexString();
            if (!b.colors.includes(hex)) b.colors.push(hex);
          }
        }
      }
    });
  }
  for (const b of buildings) {
    if (!b.objects.length) { b.empty = true; continue; }
    bb.makeEmpty();
    for (const o of b.objects) { tbox.setFromObject(o); bb.union(tbox); }
    if (bb.isEmpty()) { b.empty = true; continue; }
    b.box.copy(bb);
    bb.getCenter(b.center);
    b.h = Math.max(4, bb.max.y - bb.min.y);
    // 结构耐久：按体量、高度与是否校门综合估算；火箭弹需多发命中才会整体倒塌
    // 普通楼 5~7 发、图书馆 11 发、校门 4~6 发；不存在一发火箭就整栋消失的情况
    const isGate = !!(b.ex && b.ex.gate);
    b.maxHp = Math.round(360 + b.w * b.d * 0.068 + b.h * 14);
    if (isGate) {
      b.maxHp = Math.round(b.maxHp * 1.4);
      // 北门：建筑包围盒含门前铺装与车道，火箭命中/瞄准改用贴合门房·景墙·翼墙实体轮廓的 hitBox
      const GX = ZIBO_NORTH_GATE.x, GZ = ZIBO_NORTH_GATE.z;
      if (Math.abs(b.center.z - GZ) < 25) b.hitBox = new THREE.Box3(new THREE.Vector3(GX - 50.5, 0, GZ - 4.5), new THREE.Vector3(GX + 50.5, 6.3, GZ + 4.5));
    } else b.maxHp = Math.min(1900, b.maxHp);
    b.hp = b.maxHp;
    b.damageStage = 0;
    b.decals = [];
    b.craters = [];
    b.sites = [];
    b.sections = [];
    b.sectionCount = 0;
    b.cutMats = new Set();
    b.cutCache = new Map();
    // 识别 addSlab 生成的主体楼板盒子（六面材质数组），用于单发局部坍塌时精准挖除被击中的那一段
    b.slabs = [];
    for (const rec of b.records) {
      const o = rec.obj;
      if (!o || !o.isMesh || !Array.isArray(o.material) || o.material.length !== 6) continue;
      const par = o.geometry && o.geometry.parameters;
      if (!par || par.width == null || par.height == null || par.depth == null) continue;
      if (Math.abs(o.rotation.x || 0) > 0.01 || Math.abs(o.rotation.z || 0) > 0.01 || Math.abs(o.rotation.y || 0) > 0.01) continue;
      const topY = o.position.y + par.height / 2;
      const roofRec = b.records.find(r => r !== rec && r.obj && r.obj.isGroup &&
        Math.abs(r.obj.position.x - o.position.x) < 0.3 && Math.abs(r.obj.position.z - o.position.z) < 0.3 && Math.abs(r.obj.position.y - topY) < 0.6) || null;
      rec.isSlabBody = true; rec.cutCache = new Map(); rec.cutMats = new Set();
      if (roofRec) { roofRec.isSlabRoof = true; roofRec.cutCache = new Map(); roofRec.cutMats = new Set(); }
      b.slabs.push({
        bodyRec: rec, roofRec,
        x: o.position.x, z: o.position.z, w: par.width, h: par.height, d: par.depth,
        baseY: o.position.y - par.height / 2, topY,
        x0: o.position.x - par.width / 2, x1: o.position.x + par.width / 2,
        z0: o.position.z - par.depth / 2, z1: o.position.z + par.depth / 2
      });
    }
  }
  game.buildings = buildings;
}

function restoreGameBuildings() {
  for (const b of game.buildings) {
    if (b.ex) b.ex.destroyed = false;
    b.state = 'intact'; b.anim = 0; b.damageStage = 0; b.dead = false;
    if (b.maxHp) b.hp = b.maxHp;
    b.sites = [];
    b.sec = {};
    clearBuildingSections(b);
    b.sectionCount = 0;
    if (b.decals && b.decals.length) {
      for (const d of b.decals) if (d.parent) d.parent.remove(d);
      b.decals = [];
    }
    if (b.craters && b.craters.length) {
      for (const c of b.craters) if (c.parent) c.parent.remove(c);
      b.craters = [];
    }
    for (const r of b.records) {
      r.obj.position.copy(r.p0); r.obj.quaternion.copy(r.q0); r.obj.scale.copy(r.s0); r.obj.visible = true;
    }
    if (b.rubble) { if (b.rubble.parent) b.rubble.parent.remove(b.rubble); b.rubble = null; }
  }
  game.decals = [];
  game.damageSites = [];
  game.destroyed = 0;
  game.aimBuilding = null; game.aimDist = 0;
  updateGameHud();
}

function clearGameFx() {
  for (const r of game.rockets) { if (r.mesh && r.mesh.parent) r.mesh.parent.remove(r.mesh); }
  game.rockets.length = 0;
  for (const e of game.blasts) { if (e.sprite && e.sprite.parent) e.sprite.parent.remove(e.sprite); if (e.mat) e.mat.dispose(); }
  game.blasts.length = 0;
  for (const sm of game.smokes) { if (sm.sprite && sm.sprite.parent) sm.sprite.parent.remove(sm.sprite); if (sm.mat) sm.mat.dispose(); }
  game.smokes.length = 0;
  for (const d of game.flyDebris) { if (d.mesh && d.mesh.parent) d.mesh.parent.remove(d.mesh); }
  game.flyDebris.length = 0;
  for (const w of game.shockwaves) { if (w.mesh && w.mesh.parent) w.mesh.parent.remove(w.mesh); w.geo.dispose(); w.mat.dispose(); }
  game.shockwaves.length = 0;
  game.collapses.length = 0;
  if (game.sections && game.sections.length) {
    for (const sec of game.sections) disposeSection(sec);
    game.sections.length = 0;
  }
  if (game.sectionRoot) { while (game.sectionRoot.children.length) game.sectionRoot.remove(game.sectionRoot.children[0]); }
  game.sectionCount = 0;
  if (game.scorches) {
    for (const sc of game.scorches) if (sc.parent) sc.parent.remove(sc);
    game.scorches.length = 0;
  }
  if (game.decals) {
    for (const d of game.decals) if (d.parent) d.parent.remove(d);
    game.decals.length = 0;
  }
  game.damageSites = [];
  for (const bl of (game.botBullets || [])) if (bl.mesh && bl.mesh.parent) bl.mesh.parent.remove(bl.mesh);
  if (game.botBullets) game.botBullets.length = 0;
  if (game.blastLight) { game.blastLight.intensity = 0; game.blastLightT = 0; }
  if (game.aimMarker) game.aimMarker.visible = false;
  game.aimBuilding = null; game.aimDist = 0;
  if (game.avatar && game.avatar.launcher) {
    const w = game.avatar.launcher.userData.warhead;
    if (w) { w.visible = true; w.scale.setScalar(1); }
  }
}

function spawnGameSmoke(x, y, z, color, size, grow, life, opts = {}) {
  if (!game.fxRoot || !game.smokeTex) return null;
  const mat = new THREE.SpriteMaterial({
    map: game.smokeTex, color, transparent: true, opacity: opts.opacity != null ? opts.opacity : 0.78,
    depthWrite: false, blending: opts.additive ? THREE.AdditiveBlending : THREE.NormalBlending, toneMapped: !opts.additive
  });
  const sp = new THREE.Sprite(mat);
  sp.position.set(x, y, z);
  sp.scale.set(size, size, 1);
  game.fxRoot.add(sp);
  const v = opts.vel || { x: (Math.random() - 0.5) * 0.8, y: 0.5 + Math.random() * 0.9, z: (Math.random() - 0.5) * 0.8 };
  game.smokes.push({
    sprite: sp, mat, size0: size, grow, life: 0, dur: life, opacity0: mat.opacity,
    vx: v.x, vy: v.y, vz: v.z, drag: opts.drag != null ? opts.drag : 1.6
  });
  return sp;
}

function spawnGameFlash(x, y, z, s0, s1, dur, color, opacity = 1) {
  if (!game.fxRoot) return;
  const mat = new THREE.SpriteMaterial({
    map: game.glowTex, color, transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false
  });
  const sp = new THREE.Sprite(mat);
  sp.position.set(x, y, z); sp.scale.set(s0, s0, 1);
  game.fxRoot.add(sp);
  game.blasts.push({ sprite: sp, mat, life: 0, dur, s0, s1, op0: opacity });
}

function makeSparkBurst(pos, scale = 1, n = 34) {
  const arr = new Float32Array(n * 3);
  const vel = [];
  for (let i = 0; i < n; i++) {
    const ang = Math.random() * TAU, el = 0.15 + Math.random() * Math.PI * 0.48, sp = (3 + Math.random() * 8.5) * scale;
    vel.push(new THREE.Vector3(Math.cos(ang) * Math.cos(el) * sp, Math.sin(el) * sp * 0.9 + 2.4, Math.sin(ang) * Math.cos(el) * sp));
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(arr, 3));
  const size = 0.58 * Math.min(scale, 1.8);
  const mat = new THREE.PointsMaterial({ color: '#ffb347', size, map: game.glowTex, transparent: true, opacity: 1, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true });
  const pts = new THREE.Points(geo, mat);
  pts.position.copy(pos); pts.frustumCulled = false;
  game.root.add(pts);
  game.bursts.push({ pts, geo, mat, vel, life: 0, dur: 1.05, size, grav: 16 });
}

/* 爆炸冲击波：把玩家和空中碎块沿径向推开，距离越近推力越大 */
function applyGameBlastImpulse(x, y, z, scale = 1) {
  const g = game, p = g.player;
  const radius = 20 + scale * 5;
  const px = p.x, py = p.y + 1.0, pz = p.z;
  const dx = px - x, dy = py - y, dz = pz - z;
  const dist = Math.hypot(dx, dy, dz);
  if (dist < radius && g.intro >= 1 && !g.winOpen) {
    const fall = Math.pow(1 - dist / radius, 1.35);
    const hl = Math.hypot(dx, dz) || 1;
    const push = fall * (6.6 + scale * 2.2);
    p.vx += (dx / hl) * push;
    p.vz += (dz / hl) * push;
    const up = fall * (2.8 + scale * 1.5) * (dy > -2 ? 1 : 0.45);
    p.vy += up;
    if (fall > 0.08) { p.onGround = false; p.coyote = 0; }
  }
  for (const d of g.flyDebris) {
    const bx = d.mesh.position.x - x, by = d.mesh.position.y - y, bz = d.mesh.position.z - z;
    const bd = Math.hypot(bx, by, bz);
    if (bd < radius * 0.95) {
      const f = Math.pow(1 - bd / (radius * 0.95), 1.2) * scale;
      // 轻碎块被抛得更远，大块混凝土只被推倒翻滚
      const massF = clamp(0.95 / (0.35 + d.radius), 0.32, 1.35);
      d.vx += (bx / (bd || 1)) * 8.5 * f * massF;
      d.vy += (by / (bd || 1)) * 5.6 * f * massF + 2.0 * f * massF;
      d.vz += (bz / (bd || 1)) * 8.5 * f * massF;
      d.rx += (Math.random() - 0.5) * 6 * f * massF;
      d.ry += (Math.random() - 0.5) * 6 * f * massF;
      d.rz += (Math.random() - 0.5) * 6 * f * massF;
      d.settled = false;
    }
  }
}

function spawnExplosion(pos, scale = 1, opts = {}) {
  if (!game.fxRoot) return;
  const x = pos.x, y = pos.y, z = pos.z;
  const gRingY = ziboGroundY(x, z);
  if (!opts.quiet) {
    if (game.blastLight) { game.blastLight.position.set(x, y + 1.4, z); game.blastLight.intensity = 300 * scale; game.blastLightT = 0.38; }
    if (Math.abs(y - (gRingY + 1.5)) < 4.5 || y < 5.5) spawnGroundScorch(x, z, scale);
  }
  applyGameBlastImpulse(x, y, z, opts.quiet ? scale * 0.45 : scale);
  if (opts.quiet) {
    spawnGameFlash(x, y, z, 1.4 * scale, 7.5 * scale, 0.26, '#ff9a3f', 0.85);
    for (let i = 0; i < 6; i++) {
      const a = Math.random() * TAU, r = Math.random() * 1.3 * scale;
      spawnGameSmoke(x + Math.cos(a) * r, y + (Math.random() - 0.3) * scale, z + Math.sin(a) * r, i < 3 ? '#ff9b3d' : '#57544e', (0.9 + Math.random() * 0.9) * scale, 1.8, 0.7 + Math.random() * 0.6, {
        opacity: 0.82, vel: { x: Math.cos(a) * 1.4 * scale, y: 1.2 + Math.random() * 1.4, z: Math.sin(a) * 1.4 * scale }, drag: 1.4
      });
    }
    return;
  }
  spawnGameFlash(x, y, z, 2.2 * scale, 15 * scale, 0.34, '#ffb04a', 0.95);
  spawnGameFlash(x, y, z, 1.0 * scale, 7.5 * scale, 0.22, '#fff6d8', 1);
  for (let i = 0; i < 12; i++) {
    const a = Math.random() * TAU, r = Math.random() * 1.8 * scale;
    const col = i < 5 ? '#ffb347' : (i < 9 ? '#ff7a2f' : '#5c5a55');
    spawnGameSmoke(x + Math.cos(a) * r, y + (Math.random() - 0.3) * 1.4 * scale, z + Math.sin(a) * r, col, (1.2 + Math.random() * 1.3) * scale, 2.2 + Math.random() * 2.4, 0.8 + Math.random() * 0.9, {
      opacity: i < 5 ? 0.9 : 0.82, vel: { x: Math.cos(a) * (1.5 + Math.random() * 2.6) * scale, y: 1.6 + Math.random() * 3.2, z: Math.sin(a) * (1.5 + Math.random() * 2.6) * scale }, drag: 1.4
    });
  }
  for (let i = 0; i < 6; i++) {
    spawnGameSmoke(x + (Math.random() - 0.5) * 3 * scale, y + 1 + Math.random() * 2, z + (Math.random() - 0.5) * 3 * scale, i % 2 ? '#4b4a46' : '#6a675f', (1.8 + Math.random()) * scale, 3.4, 1.6 + Math.random() * 1.1, {
      opacity: 0.7, vel: { x: (Math.random() - 0.5) * 0.9, y: 1.5 + Math.random() * 1.2, z: (Math.random() - 0.5) * 0.9 }, drag: 0.7
    });
  }
  if (Math.abs(y - (gRingY + 1.5)) < 4.5 || y < 5.5) {
    const geo = new THREE.RingGeometry(0.72, 1, 48);
    const mat = new THREE.MeshBasicMaterial({ color: '#ffe0a3', transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false });
    const ring = new THREE.Mesh(geo, mat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(x, Math.max(gRingY + 0.22, y - 0.9), z);
    ring.scale.setScalar(1);
    game.fxRoot.add(ring);
    game.shockwaves.push({ mesh: ring, geo, mat, life: 0, dur: 0.5, s1: 8.5 * scale });
  }
  makeSparkBurst(pos, scale);
  // 地面/墙面崩落的小碎块与尘土
  spawnFlyingDebris(null, pos, Math.round(clamp(7 * scale, 5, 14)), { small: true, dir: opts.dir || null });
  playExplosionSound(scale, opts.vol != null ? opts.vol : 1);
  game.shake = Math.min(1.15, Math.max(game.shake, 0.5 + 0.3 * scale));
  // 范围伤害：对手波及伤害 + 玩家自伤（贴脸开火会被冲击波震伤）
  if (opts.damage !== false) applyBlastDamage(pos, scale, opts);
}

function gameDebrisMat(hex) {
  if (!game.rubbleMats[hex]) game.rubbleMats[hex] = new THREE.MeshStandardMaterial({ color: hex, roughness: 0.9, metalness: 0.02 });
  return game.rubbleMats[hex];
}

function spawnFlyingDebris(b, origin, n, opts = {}) {
  const out = [];
  const palette = ['#c8c3b7', '#a9a79e', '#8d9798', '#7c8b93', '#9b6a4f', '#5f6f73'];
  const wallPal = b && b.colors && b.colors.length ? b.colors : null;
  const bias = opts.dir || null;
  const small = !!opts.small;
  for (let i = 0; i < n; i++) {
    // 优先取建筑自身的立面材质色，让碎块像从墙上崩下来的
    const hex = (wallPal && Math.random() < 0.5) ? wallPal[Math.floor(Math.random() * wallPal.length)] : palette[Math.floor(Math.random() * palette.length)];
    const m = new THREE.Mesh(game.rubbleGeo, gameDebrisMat(hex));
    if (small) m.scale.set(0.16 + Math.random() * 0.36, 0.12 + Math.random() * 0.28, 0.16 + Math.random() * 0.36);
    else m.scale.set(0.34 + Math.random() * 1.02, 0.26 + Math.random() * 0.78, 0.34 + Math.random() * 1.02);
    // 球面随机抛射：低角度高速 + 高抛抛物线 + 弹头方向动量
    const a = Math.random() * TAU, sp = (small ? 5.5 : 4.5) + Math.random() * (small ? 10.5 : 12.5);
    const el = 0.16 + Math.random() * 1.06;
    const hs = sp * Math.cos(el);
    let vx = Math.cos(a) * hs, vy = sp * Math.sin(el) * 0.92 + 1.2, vz = Math.sin(a) * hs;
    if (bias) { vx += bias.x * sp * 0.46; vy += Math.max(0, bias.y) * sp * 0.22; vz += bias.z * sp * 0.46; }
    m.position.set(origin.x + (Math.random() - 0.5) * (small ? 1.2 : 2.4), origin.y + (Math.random() - 0.5) * (small ? 1.0 : 1.8), origin.z + (Math.random() - 0.5) * (small ? 1.2 : 2.4));
    m.rotation.set(Math.random() * 3, Math.random() * 3, Math.random() * 3);
    game.fxRoot.add(m);
    const item = {
      mesh: m, vx, vy, vz,
      rx: (Math.random() - 0.5) * 12, ry: (Math.random() - 0.5) * 12, rz: (Math.random() - 0.5) * 12,
      life: 0, dur: (small ? 2.2 : 3.6) + Math.random() * 2.0, rest: 0,
      bounce: 0.2 + Math.random() * 0.2, fric: 0.52 + Math.random() * 0.2,
      radius: 0.14 + m.scale.y * 0.3, spinFade: 0.4 + Math.random() * 0.3
    };
    game.flyDebris.push(item); out.push(item);
  }
  return out;
}

function spawnRubble(b) {
  if (b.rubble || !game.fxRoot) return;
  const count = clamp(Math.round((b.w * b.d) / 72), 32, 86);
  const inst = new THREE.InstancedMesh(game.rubbleGeo, game.rubbleMat, count);
  inst.frustumCulled = false; inst.castShadow = false; inst.receiveShadow = false;
  const dummy = new THREE.Object3D();
  const col = new THREE.Color();
  const palette = ['#c8c3b7', '#b1aea4', '#9b9e98', '#7f8b94', '#8a6a55', '#a56a4f', '#d8d3c6', '#68757c'];
  const groundY = ziboGroundY(b.center.x, b.center.z);
  const maxPile = Math.min(10.5, 2.0 + b.h * 0.14);
  for (let i = 0; i < count; i++) {
    const big = i < 5; // 几块大楼板
    let sx, sy, sz;
    if (big) {
      sx = Math.min(b.w * 0.42, 8 + Math.random() * 10);
      sz = Math.min(b.d * 0.4, 6 + Math.random() * 8);
      sy = 0.5 + Math.random() * 0.6;
    } else {
      sx = 1.4 + Math.random() * Math.min(5.2, 1.8 + b.w * 0.045);
      sz = 1.2 + Math.random() * Math.min(4.6, 1.6 + b.d * 0.045);
      sy = 0.55 + Math.random() * (1.2 + Math.min(1.8, b.h * 0.045));
    }
    const rx = (Math.random() * 2 - 1) * b.w * 0.4;
    const rz = (Math.random() * 2 - 1) * b.d * 0.4;
    const dn = clamp(1 - Math.hypot(rx / (b.w * 0.5 + 0.01), rz / (b.d * 0.5 + 0.01)), 0, 1);
    dummy.position.set(b.center.x + rx, groundY + dn * maxPile * (0.45 + Math.random() * 0.55) + sy * 0.34, b.center.z + rz);
    dummy.rotation.set((Math.random() - 0.5) * (big ? 0.95 : 0.6), Math.random() * TAU, (Math.random() - 0.5) * (big ? 0.95 : 0.6));
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    inst.setMatrixAt(i, dummy.matrix);
    col.set(palette[Math.floor(Math.random() * palette.length)]);
    col.offsetHSL(0, 0, (Math.random() - 0.5) * 0.08);
    inst.setColorAt(i, col);
  }
  inst.instanceMatrix.needsUpdate = true;
  if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
  game.fxRoot.add(inst);
  b.rubble = inst;
}

/* 射线与 AABB 求交（slab），返回最近正向距离，未命中返回 Infinity */
function rayBoxDist(origin, dir, box) {
  let tmin = 0, tmax = Infinity;
  const pad = 0.35;
  for (const axis of ['x', 'y', 'z']) {
    const o = origin[axis], d = dir[axis];
    const bmin = box.min[axis] - pad, bmax = box.max[axis] + pad;
    if (Math.abs(d) < 1e-6) {
      if (o < bmin || o > bmax) return Infinity;
    } else {
      let t1 = (bmin - o) / d, t2 = (bmax - o) / d;
      if (t1 > t2) { const tt = t1; t1 = t2; t2 = tt; }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) return Infinity;
    }
  }
  return tmin > 0.01 ? tmin : (tmax > 0.01 ? 0.01 : Infinity);
}

/* 视角朝向（含后坐力临时偏移）：yaw 水平 360°，pitch 抬头为正、低头为负 */
function getGameViewAngles() {
  const L = game.look;
  return {
    yaw: L.yaw + game.kickYaw,
    pitch: clamp(L.pitch + game.kickPitch, -1.22, 1.42)
  };
}

function getGameAimDir(out) {
  const a = getGameViewAngles();
  const cp = Math.cos(a.pitch);
  out.set(Math.sin(a.yaw) * cp, Math.sin(a.pitch), Math.cos(a.yaw) * cp);
  return out;
}

function getGameLaunchOrigin(out, yaw) {
  const p = game.player, s = Math.sin(yaw), c = Math.cos(yaw);
  // 右侧身斜挎火箭筒的炮口位置（随俯仰抬起/压低）
  const pa = clamp(game.look.pitch + game.kickPitch, -0.95, 1.15);
  const tilt = 0.06 + pa * 0.5 + 0.16 * clamp(game.recoil, 0, 1);
  const fwd = 0.12 + Math.cos(tilt) * 1.44;
  const lift = Math.sin(tilt) * 1.44;
  out.set(p.x + 0.54 * c + fwd * s, p.y + 1.42 + lift, p.z - 0.54 * s + fwd * c);
  return out;
}

function findGameAimHit(origin, dir, maxDist) {
  let bestB = null, bestT = maxDist;
  for (const b of game.buildings) {
    if ((b.state !== 'intact' && b.state !== 'damaged') || b.empty) continue;
    const t = rayBoxDist(origin, dir, b.hitBox || b.box);
    if (t < bestT) { bestT = t; bestB = b; }
  }
  // 地面也按真实三维射线步进求交（支持俯射）
  let gT = Infinity;
  const lim = Math.min(maxDist, bestT);
  for (let s = 1.5; s <= lim; s += 1.5) {
    const px = origin.x + dir.x * s, py = origin.y + dir.y * s, pz = origin.z + dir.z * s;
    if (py <= ziboGroundY(px, pz) + 0.22) { gT = s; break; }
  }
  if (gT < bestT) return { building: null, t: gT };
  if (bestB) return { building: bestB, t: bestT };
  return { building: null, t: 0 };
}

function bumpGameDestroyed() {
  const el = game.ui && game.ui.destroyed;
  if (!el) return;
  el.classList.remove('bump');
  void el.offsetWidth;
  el.classList.add('bump');
}

/* 强制击毁（保留给外部/调试接口）：直接进入倒塌流程 */
function destroyBuilding(b, hitPoint, dir) {
  if (!b || b.empty || b.state === 'collapsing' || b.state === 'destroyed') return;
  if (b.state === 'intact') b.state = 'damaged';
  b.hp = 0;
  collapseBuilding(b, hitPoint, dir);
}

function removeGameRocket(i) {
  const r = game.rockets[i];
  if (r && r.mesh && r.mesh.parent) r.mesh.parent.remove(r.mesh);
  game.rockets.splice(i, 1);
}

function tryFireRocket() {
  const g = game, p = g.player;
  if (!g.active || g.winOpen || g.result || g.intro < 1 || g.cooldown > 0.02) return false;
  if (g.ammo <= 0) {
    g.cooldown = 0.25;
    showGameFeed('弹药耗尽 · 拾取校园里的金色徽章补给火箭弹（约 30 秒刷新）');
    gameTone(150, 0, 0.09, 'square', 0.035);
    return false;
  }
  ensureGameAudio();
  g.ammo--; updateGameHud();
  getGameAimDir(_rocketDir);
  const yaw = Math.atan2(_rocketDir.x, _rocketDir.z);
  g.faceLock = 0.34;
  g.cooldown = 0.62; g.recoil = 1; g.reloadT = 0.62;
  // 后坐力：抬头 + 轻微左右抖动
  g.kickPitch = clamp(g.kickPitch + 0.034 + Math.random() * 0.01, -0.1, 0.14);
  g.kickYaw = clamp(g.kickYaw + (Math.random() - 0.5) * 0.022, -0.06, 0.06);
  const launcher = g.avatar && g.avatar.launcher;
  if (launcher) { const w = launcher.userData.warhead; if (w) { w.visible = false; w.scale.setScalar(1); } }
  getGameLaunchOrigin(_aimOrigin, yaw);
  const mesh = g.rocketProto.clone(true);
  mesh.position.copy(_aimOrigin);
  _gv1.set(0, 0, 1);
  mesh.quaternion.setFromUnitVectors(_gv1, _rocketDir);
  g.fxRoot.add(mesh);
  const speed0 = 62;
  g.rockets.push({
    mesh, dir: _rocketDir.clone(), vel: _rocketDir.clone().multiplyScalar(speed0),
    speed: speed0, life: 0, trail: 0, trailAcc: 0
  });
  // 炮口烟团与尾焰
  for (let i = 0; i < 5; i++) {
    spawnGameSmoke(_aimOrigin.x - _rocketDir.x * (0.35 + i * 0.4), _aimOrigin.y + 0.08 + (Math.random() - 0.5) * 0.2, _aimOrigin.z - _rocketDir.z * (0.35 + i * 0.4), '#d9d5cb', 0.42, 1.0, 0.75 + Math.random() * 0.45, {
      opacity: 0.72, vel: { x: (Math.random() - 0.5) * 0.6, y: 0.35 + Math.random() * 0.5, z: (Math.random() - 0.5) * 0.6 }, drag: 1.5
    });
  }
  const back = new THREE.Vector3(p.x - _rocketDir.x * 1.3, p.y + 1.7, p.z - _rocketDir.z * 1.3);
  for (let i = 0; i < 4; i++) {
    spawnGameSmoke(back.x, back.y, back.z, '#efe9da', 0.55, 1.1, 0.55 + Math.random() * 0.45, {
      opacity: 0.5, vel: { x: -_rocketDir.x * 2.2 + (Math.random() - 0.5), y: 0.5 + Math.random() * 0.6, z: -_rocketDir.z * 2.2 + (Math.random() - 0.5) }, drag: 1.8
    });
  }
  spawnGameFlash(_aimOrigin.x, _aimOrigin.y, _aimOrigin.z, 1.2, 3.4, 0.14, '#ffd58a', 0.95);
  g.shake = Math.min(1, g.shake + 0.24);
  playRocketSound();
  return true;
}

function updateGameWeapons(dt, t) {
  const g = game;
  if (g.cooldown > 0) g.cooldown = Math.max(0, g.cooldown - dt);
  if (g.ui && g.ui.btnFire) g.ui.btnFire.classList.toggle('cooling', g.cooldown > 0.06);
  if (g.reloadT > 0 && g.avatar && g.avatar.launcher) {
    g.reloadT = Math.max(0, g.reloadT - dt);
    const w = g.avatar.launcher.userData.warhead;
    if (w) {
      if (g.reloadT <= 0.34) {
        w.visible = true;
        w.scale.setScalar(clamp((0.34 - g.reloadT) / 0.32, 0.06, 1));
      }
    }
  }
  if (g.recoil > 0) g.recoil = Math.max(0, g.recoil - dt / 0.26);
  if (g.faceLock > 0) g.faceLock = Math.max(0, g.faceLock - dt);

  // 瞄准线与锁定提示
  if (g.intro >= 1 && !g.winOpen && !g.result) {
    getGameAimDir(_rocketDir);
    const yaw = Math.atan2(_rocketDir.x, _rocketDir.z);
    getGameLaunchOrigin(_aimOrigin, yaw);
    const hit = findGameAimHit(_aimOrigin, _rocketDir, 130);
    if (hit.building) {
      g.aimBuilding = hit.building; g.aimDist = hit.t;
      g.aimPoint.copy(_aimOrigin).addScaledVector(_rocketDir, hit.t);
      const bpct = hit.building.maxHp ? Math.round(hit.building.hp / hit.building.maxHp * 100) : 100;
      const bneed = Math.max(1, Math.ceil(hit.building.hp / GAME_ROCKET_DMG));
      g.aimText = `锁定：${hit.building.name} · 结构 ${bpct}% · 命中处局部坍塌（整体约需 ${bneed} 发） · ${Math.round(hit.t)} m`;
    } else {
      g.aimBuilding = null; g.aimDist = 0;
      const d = hit.t > 0 ? hit.t : 34;
      _gv3.copy(_aimOrigin).addScaledVector(_rocketDir, d);
      const py = ziboGroundY(_gv3.x, _gv3.z) + 0.25;
      g.aimPoint.set(_gv3.x, Math.min(_gv3.y, py), _gv3.z);
      g.aimText = g.ammo > 0 ? 'RPG-7 就绪 · 左键 / F 发射' : '弹药耗尽 · 拾取金色徽章补给火箭弹';
    }
    if (g.aimMarker) {
      g.aimMarker.visible = true;
      g.aimMarker.position.copy(g.aimPoint);
      const s = (g.aimBuilding ? 2.3 : 1.5) + Math.sin(t * 5) * 0.14;
      g.aimMarker.scale.set(s, s, 1);
      g.aimMarker.material.opacity = g.aimBuilding ? 0.96 : 0.68;
    }
    g.aimAccum -= dt;
    if (g.aimAccum <= 0) {
      g.aimAccum = 0.1;
      if (g.ui.aimText && g.ui.aimText.textContent !== g.aimText) g.ui.aimText.textContent = g.aimText;
      if (g.ui.aim) g.ui.aim.classList.toggle('locked', !!g.aimBuilding);
      if (g.ui.crosshair) g.ui.crosshair.classList.toggle('locked', !!g.aimBuilding);
    }
  } else if (g.aimMarker) {
    g.aimMarker.visible = false;
  }

  // 飞行中的火箭弹：重力抛物线 + 子步进扫掠检测（建筑 / 地面）
  for (let i = g.rockets.length - 1; i >= 0; i--) {
    const r = g.rockets[i];
    r.life += dt;
    let exploded = false;
    const speed = r.vel.length();
    const sub = clamp(Math.ceil(speed * dt / 1.8), 1, 8);
    const h = dt / sub;
    for (let k = 0; k < sub && !exploded; k++) {
      r.vel.y -= 7.6 * h; // 火箭弹受重力下坠
      _rocketPrev.copy(r.mesh.position);
      _rocketNext.copy(_rocketPrev).addScaledVector(r.vel, h);
      _rocketStep.copy(_rocketNext).sub(_rocketPrev);
      const segLen = _rocketStep.length();
      let hitB = null, hitT = Infinity;
      if (segLen > 1e-5) {
        _rocketStep.multiplyScalar(1 / segLen);
        for (const b of g.buildings) {
          if ((b.state !== 'intact' && b.state !== 'damaged') || b.empty) continue;
          const tt = rayBoxDist(_rocketPrev, _rocketStep, b.hitBox || b.box);
          if (tt <= segLen + 0.35 && tt < hitT) { hitT = tt; hitB = b; }
        }
      }
      if (hitB) {
        const hp = new THREE.Vector3().copy(_rocketPrev).addScaledVector(_rocketStep, clamp(hitT, 0.05, segLen));
        const bias = r.vel.clone().normalize();
        removeGameRocket(i);
        hitBuildingWithRocket(hitB, hp, bias);
        exploded = true; break;
      }
      const gy = ziboGroundY(_rocketNext.x, _rocketNext.z) + 0.25;
      const outBound = !pointInPoly(_rocketNext.x, _rocketNext.z, ZIBO_BOUNDARY) && r.life > 0.35;
      if (_rocketNext.y <= gy || outBound || r.life > 5) {
        const hp = _rocketNext.clone();
        hp.y = Math.max(hp.y, gy + 0.12);
        removeGameRocket(i);
        // 近地空爆/触地：对周围建筑造成较小的溅射结构损伤
        damageBuildingsInRadius(hp, GAME_ROCKET_DMG * 0.2, 14, null);
        spawnExplosion(hp, 0.82, { credit: true, vol: 0.9 });
        exploded = true; break;
      }
      r.mesh.position.copy(_rocketNext);
    }
    if (exploded) continue;
    r.dir.copy(r.vel).normalize();
    _gv1.set(0, 0, 1);
    r.mesh.quaternion.setFromUnitVectors(_gv1, r.dir);
    r.trailAcc = (r.trailAcc || 0) + speed * dt;
    if (r.trailAcc >= 1.4) {
      r.trailAcc = 0;
      const rp = r.mesh.position;
      spawnGameSmoke(rp.x - r.dir.x * 0.6, rp.y - 0.02, rp.z - r.dir.z * 0.6, '#e8e3d8', 0.3, 0.95, 0.72 + Math.random() * 0.35, {
        opacity: 0.62, vel: { x: (Math.random() - 0.5) * 0.35, y: 0.25 + Math.random() * 0.35, z: (Math.random() - 0.5) * 0.35 }, drag: 1.2
      });
      if (Math.random() < 0.65) {
        spawnGameSmoke(rp.x - r.dir.x * 0.95, rp.y + 0.04, rp.z - r.dir.z * 0.95, '#ffb04a', 0.4, 0.5, 0.2, {
          opacity: 0.9, additive: true, vel: { x: 0, y: 0.1, z: 0 }, drag: 1
        });
      }
    }
  }

  // 闪光 / 火球 sprite
  for (let i = g.blasts.length - 1; i >= 0; i--) {
    const b = g.blasts[i];
    b.life += dt;
    const k = b.life / b.dur;
    if (k >= 1) {
      if (b.sprite.parent) b.sprite.parent.remove(b.sprite);
      b.mat.dispose(); g.blasts.splice(i, 1); continue;
    }
    const e = 1 - Math.pow(1 - k, 2);
    const sc = b.s0 + (b.s1 - b.s0) * e;
    b.sprite.scale.set(sc, sc, 1);
    b.mat.opacity = b.op0 * Math.pow(1 - k, 1.4);
  }

  // 烟雾 / 火团
  for (let i = g.smokes.length - 1; i >= 0; i--) {
    const sm = g.smokes[i];
    sm.life += dt;
    const k = sm.life / sm.dur;
    if (k >= 1) {
      if (sm.sprite.parent) sm.sprite.parent.remove(sm.sprite);
      sm.mat.dispose(); g.smokes.splice(i, 1); continue;
    }
    const dragF = Math.exp(-sm.drag * dt);
    sm.vx *= dragF; sm.vz *= dragF; sm.vy += 0.32 * dt;
    const sp = sm.sprite.position;
    sp.x += sm.vx * dt; sp.y += sm.vy * dt; sp.z += sm.vz * dt;
    const sc = sm.size0 + sm.grow * (1 - Math.pow(1 - k, 2));
    sm.sprite.scale.set(sc, sc, 1);
    sm.mat.opacity = sm.opacity0 * Math.min(1, (1 - k) * 1.7) * Math.min(1, 0.35 + k * 10);
  }

  // 地面冲击波
  for (let i = g.shockwaves.length - 1; i >= 0; i--) {
    const w = g.shockwaves[i];
    w.life += dt;
    const k = w.life / w.dur;
    if (k >= 1) {
      if (w.mesh.parent) w.mesh.parent.remove(w.mesh);
      w.geo.dispose(); w.mat.dispose(); g.shockwaves.splice(i, 1); continue;
    }
    const e = 1 - Math.pow(1 - k, 2.4);
    w.mesh.scale.setScalar(1 + (w.s1 - 1) * e);
    w.mat.opacity = 0.85 * Math.pow(1 - k, 1.3);
  }

  // 飞溅碎块：重力 + 空气阻力 + 地面弹跳/摩擦 + 静止后停留并淡出
  for (let i = g.flyDebris.length - 1; i >= 0; i--) {
    const d = g.flyDebris[i];
    d.life += dt;
    const m = d.mesh;
    if (!d.s0) d.s0 = m.scale.clone();
    if (d.vy !== 0 || d.vx !== 0 || d.vz !== 0 || !d.settled) {
      d.vy -= 21.5 * dt;
      const air = Math.exp(-0.12 * dt); d.vx *= air; d.vz *= air;
      m.position.x += d.vx * dt; m.position.y += d.vy * dt; m.position.z += d.vz * dt;
      m.rotation.x += d.rx * dt; m.rotation.y += d.ry * dt; m.rotation.z += d.rz * dt;
      const gy = ziboGroundY(m.position.x, m.position.z) + d.radius;
      if (m.position.y < gy) {
        m.position.y = gy;
        if (d.vy < -1.4) {
          d.vy = -d.vy * d.bounce;
          d.vx *= d.fric; d.vz *= d.fric;
          const sf = d.spinFade || 0.52;
          d.rx *= sf; d.ry *= sf; d.rz *= sf;
          if (d.vy > 1.1 && Math.random() < 0.16) {
            spawnGameSmoke(m.position.x, gy - 0.08, m.position.z, '#c9c1b2', 0.32, 0.9, 0.5 + Math.random() * 0.4, {
              opacity: 0.32, vel: { x: d.vx * 0.1, y: 0.25, z: d.vz * 0.1 }, drag: 1.6
            });
          }
        } else {
          d.vy = 0;
          const fr = Math.exp(-8.5 * dt);
          d.vx *= fr; d.vz *= fr; d.rx *= fr; d.ry *= fr; d.rz *= fr;
          if (Math.hypot(d.vx, d.vz) < 0.25) { d.vx = 0; d.vz = 0; d.rx = 0; d.ry = 0; d.rz = 0; d.settled = true; }
        }
      }
    } else {
      // 静止碎块若有微小位移（被爆炸二次推动）会自动重新进入上面的模拟
      m.position.y = Math.max(m.position.y, ziboGroundY(m.position.x, m.position.z) + d.radius);
    }
    const remaining = d.dur - d.life;
    if (remaining < 0.5) {
      const k = clamp(remaining / 0.5, 0.02, 1);
      m.scale.copy(d.s0).multiplyScalar(k);
    }
    if (d.life >= d.dur) {
      if (m.parent) m.parent.remove(m);
      g.flyDebris.splice(i, 1);
    }
  }

  // 建筑渐进式倒塌动画：各层/各翼按顺序错落下坠、倾斜，伴随连续扬尘与内部闷爆
  for (let i = g.collapses.length - 1; i >= 0; i--) {
    const b = g.collapses[i].building;
    b.anim += dt;
    let allDone = true;
    for (const rec of b.records) {
      const delay = rec.cDelay || 0, dur = rec.cDur || 1.2;
      const k = clamp((b.anim - delay) / dur, 0, 1);
      if (k < 1) allDone = false;
      const e = k * k * (2.2 - 1.2 * k);
      const o = rec.obj;
      o.position.set(rec.p0.x, rec.p0.y - e * (rec.cDrop || b.h * 0.85 + 2) + (rec.p0.x === undefined ? 0 : 0), rec.p0.z);
      o.rotation.set(rec.rx0 + e * (rec.cTiltX || rec.tiltX || 0), rec.ry0, rec.rz0 + e * (rec.cTiltZ || rec.tiltZ || 0));
    }
    // 内部殉爆（错开时间，营造逐层坍塌）
    b.secondT = (b.secondT || 0) + dt;
    if (!b.sec) b.sec = {};
    for (const tt of [0.42, 1.15, 2.05, 2.95]) {
      if (b.secondT >= tt && !b.sec[tt]) {
        b.sec[tt] = true;
        const sx = b.center.x + (Math.random() - 0.5) * b.w * 0.55;
        const sz = b.center.z + (Math.random() - 0.5) * b.d * 0.55;
        const sy = ziboGroundY(sx, sz) + clamp(b.h * (0.3 + Math.random() * 0.45), 3, b.h * 0.8);
        spawnExplosion(new THREE.Vector3(sx, sy, sz), 0.62, { quiet: true, damage: false });
        spawnFlyingDebris(b, new THREE.Vector3(sx, sy + 1, sz), 8, { small: true });
      }
    }
    // 连续烟尘
    if (b.anim > 0.12 && Math.random() < dt * 36) {
      const gx = b.center.x + (Math.random() - 0.5) * b.w * 0.9;
      const gz = b.center.z + (Math.random() - 0.5) * b.d * 0.9;
      const gy = ziboGroundY(gx, gz);
      const fall = clamp(1 - b.anim / 4.6, 0.1, 1);
      spawnGameSmoke(gx, gy + 0.8 + Math.random() * b.h * 0.55 * fall, gz, Math.random() < 0.5 ? '#9b958a' : '#c4bdb0', 2.5 + Math.random() * 3.0, 5.8, 1.7 + Math.random() * 1.2, {
        opacity: 0.58, vel: { x: (Math.random() - 0.5) * 3.0, y: 1.1 + Math.random() * 2.0, z: (Math.random() - 0.5) * 3.0 }, drag: 0.95
      });
    }
    if (allDone) {
      for (const rec of b.records) rec.obj.visible = false;
      b.state = 'destroyed';
      if (b.ex) b.ex.destroyed = true;
      spawnRubble(b);
      for (let j = 0; j < 12; j++) {
        const gx = b.center.x + (Math.random() - 0.5) * b.w * 0.86, gz = b.center.z + (Math.random() - 0.5) * b.d * 0.86;
        spawnGameSmoke(gx, ziboGroundY(gx, gz) + 0.9 + Math.random() * 3.2, gz, j % 2 ? '#b1aa9c' : '#8f897e', 3.4 + Math.random() * 3.2, 7.2, 2.2 + Math.random() * 1.2, {
          opacity: 0.55, vel: { x: (Math.random() - 0.5) * 4.2, y: 1.0 + Math.random() * 2.2, z: (Math.random() - 0.5) * 4.2 }, drag: 0.85
        });
      }
      const pd = Math.hypot(g.player.x - b.center.x, g.player.z - b.center.z);
      if (pd < Math.max(b.w, b.d) * 0.9 + 26) g.shake = Math.min(1.15, Math.max(g.shake, 0.55));
      spawnFlyingDebris(b, b.center, 24, {});
      g.collapses.splice(i, 1);
    }
  }
}

/* ==========================================================================
   吃鸡战斗系统：跳伞、14 名对手 AI、信号区缩圈、空投补给、建筑耐久与渐进破坏
   ========================================================================== */
const GAME_ROCKET_DMG = 175;
const GAME_BOT_NAMES = ['干饭王阿强', '图书馆钉子户', '卷王小美', '夜跑达人', '早八战神', '快递侠阿杰', '社团扛把子', '学霸阿珍', '篮球场霸主', '自习室幽灵', '奶茶续命者', '宿舍歌神', '实验课代表', '巡逻学长'];
const GAME_BOT_SPOTS = [
  [30, -270], [30, -222], [35, -172], [120, -124], [120, -46], [150, 16], [162, 68], [246, 22], [262, 118], [330, 92], [366, 22],
  [350, -92], [300, -132], [120, 152], [120, 262], [62, 188], [-82, -72], [-22, 42], [-62, 122], [-172, 62], [-202, 202], [-100, 172],
  [204, 272], [-42, 298], [302, 262], [386, 182], [-362, 82], [-352, -72], [-250, -52], [-252, -132], [-32, 152], [204, 182]
];
const GAME_ZONE_PHASES = [
  { wait: 24, shrink: 24, r: 250, dps: 2 },
  { wait: 20, shrink: 22, r: 160, dps: 4 },
  { wait: 18, shrink: 20, r: 100, dps: 7 },
  { wait: 16, shrink: 18, r: 58, dps: 11 },
  { wait: 14, shrink: 16, r: 28, dps: 15 }
];
const angleDelta = a => Math.atan2(Math.sin(a), Math.cos(a));

/* ---------- 贴图与资源 ---------- */
function makeParachuteTexture() {
  const c = document.createElement('canvas'); c.width = 256; c.height = 128;
  const x = c.getContext('2d');
  const cols = ['#e2552d', '#f5efe2'];
  const n = 8;
  for (let i = 0; i < n; i++) { x.fillStyle = cols[i % 2]; x.fillRect(i * 256 / n, 0, 256 / n + 1, 128); }
  x.fillStyle = 'rgba(40,30,24,.28)';
  for (let i = 0; i <= n; i++) x.fillRect(i * 256 / n - 1, 0, 2, 128);
  x.fillStyle = 'rgba(255,255,255,.16)'; x.fillRect(0, 28, 256, 3); x.fillRect(0, 74, 256, 3);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}
function makeBlastHoleTexture() {
  const c = document.createElement('canvas'); c.width = 256; c.height = 256;
  const x = c.getContext('2d'); const rnd = seeded(90210);
  const g = x.createRadialGradient(128, 128, 28, 128, 128, 126);
  g.addColorStop(0, 'rgba(22,20,18,.96)'); g.addColorStop(.5, 'rgba(40,36,30,.8)');
  g.addColorStop(.8, 'rgba(60,54,46,.42)'); g.addColorStop(1, 'rgba(60,54,46,0)');
  x.fillStyle = g; x.beginPath(); x.arc(128, 128, 126, 0, TAU); x.fill();
  // 不规则弹孔
  x.beginPath();
  const pts = 22;
  for (let i = 0; i < pts; i++) {
    const a = i / pts * TAU; const r = 34 + rnd() * 30 + (i % 3 === 0 ? 12 : 0);
    const px = 128 + Math.cos(a) * r, py = 128 + Math.sin(a) * r;
    if (i) x.lineTo(px, py); else x.moveTo(px, py);
  }
  x.closePath(); x.fillStyle = '#151311'; x.fill();
  x.save(); x.clip(); x.fillStyle = '#2c2620'; x.beginPath(); x.ellipse(140, 138, 42, 30, 0.4, 0, TAU); x.fill(); x.restore();
  // 碎裂砖块
  for (let i = 0; i < 28; i++) {
    const a = rnd() * TAU, r = 62 + rnd() * 28;
    x.save(); x.translate(128 + Math.cos(a) * r, 128 + Math.sin(a) * r); x.rotate(a + rnd() * 0.8);
    x.fillStyle = ['#b8b1a3', '#8f8a7f', '#d6d0c2', '#9c6e52'][Math.floor(rnd() * 4)]; x.globalAlpha = 0.9;
    x.fillRect(-5 - rnd() * 6, -3 - rnd() * 4, 10 + rnd() * 9, 6 + rnd() * 5); x.restore();
  }
  // 放射状裂缝
  x.strokeStyle = 'rgba(28,24,20,.75)';
  for (let i = 0; i < 18; i++) {
    const a = rnd() * TAU; let r = 52 + rnd() * 10;
    let px = 128 + Math.cos(a) * r, py = 128 + Math.sin(a) * r;
    x.lineWidth = 1.6 + rnd() * 1.8; x.beginPath(); x.moveTo(px, py);
    for (let k = 0; k < 4; k++) { r += 8 + rnd() * 14; const aa = a + (rnd() - 0.5) * 0.5; px = 128 + Math.cos(aa) * r; py = 128 + Math.sin(aa) * r; x.lineTo(px, py); }
    x.stroke();
  }
  // 灰尘碎屑
  for (let i = 0; i < 90; i++) {
    const a = rnd() * TAU, r = 55 + rnd() * 66;
    x.fillStyle = `rgba(${60 + rnd() * 40 | 0},${55 + rnd() * 35 | 0},${48 + rnd() * 30 | 0},${.25 + rnd() * .35})`;
    x.fillRect(128 + Math.cos(a) * r, 128 + Math.sin(a) * r, 2 + rnd() * 4, 2 + rnd() * 4);
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
function makeScorchTexture() {
  const c = document.createElement('canvas'); c.width = 256; c.height = 256;
  const x = c.getContext('2d'); const rnd = seeded(41721);
  const g = x.createRadialGradient(128, 128, 6, 128, 128, 126);
  g.addColorStop(0, 'rgba(16,13,10,.92)'); g.addColorStop(.42, 'rgba(30,25,20,.7)');
  g.addColorStop(.78, 'rgba(46,39,31,.32)'); g.addColorStop(1, 'rgba(46,39,31,0)');
  x.fillStyle = g; x.beginPath(); x.arc(128, 128, 126, 0, TAU); x.fill();
  x.strokeStyle = 'rgba(18,15,12,.55)';
  for (let i = 0; i < 26; i++) {
    const a = rnd() * TAU, r1 = 30 + rnd() * 26, r2 = r1 + 30 + rnd() * 60;
    x.lineWidth = 2 + rnd() * 5; x.beginPath(); x.moveTo(128 + Math.cos(a) * r1, 128 + Math.sin(a) * r1); x.lineTo(128 + Math.cos(a) * r2, 128 + Math.sin(a) * r2); x.stroke();
  }
  for (let i = 0; i < 60; i++) {
    const a = rnd() * TAU, r = 20 + rnd() * 94;
    x.fillStyle = `rgba(14,12,10,${.3 + rnd() * .4})`;
    x.beginPath(); x.arc(128 + Math.cos(a) * r, 128 + Math.sin(a) * r, 1.5 + rnd() * 4.5, 0, TAU); x.fill();
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function beamBetween(a, b, mat, radius = 0.035) {
  const dir = new THREE.Vector3().subVectors(b, a); const len = dir.length() || 0.01;
  const m = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, len, 5), mat);
  m.position.copy(a).addScaledVector(dir, 0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
  return m;
}

function initGameBattleAssets() {
  const g = game;
  g.holeTex = makeBlastHoleTexture(); g.scorchTex = makeScorchTexture(); g.chuteTex = makeParachuteTexture();
  g.decalMat = new THREE.MeshBasicMaterial({ map: g.holeTex, transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, toneMapped: false });
  g.scorchMat = new THREE.MeshBasicMaterial({ map: g.scorchTex, transparent: true, opacity: 0.86, depthWrite: false, side: THREE.DoubleSide, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
  // 3D 贯穿破洞资产（焦黑内腔 + 破碎外圈 + 崩落混凝土块 + 外露钢筋）
  g.craterDiscGeo = new THREE.CircleGeometry(1, 12);
  g.craterRimGeo = new THREE.RingGeometry(0.84, 1.14, 12);
  g.craterChunkGeo = new THREE.DodecahedronGeometry(1, 0);
  g.craterDarkMat = new THREE.MeshBasicMaterial({ color: '#14110e', side: THREE.DoubleSide });
  g.craterInnerMat = new THREE.MeshBasicMaterial({ color: '#2a211a', side: THREE.DoubleSide });
  g.craterRimMat = new THREE.MeshStandardMaterial({ color: '#6b655a', roughness: 0.96, metalness: 0, side: THREE.DoubleSide });
  g.rebarMat = new THREE.MeshStandardMaterial({ color: '#5c3f2b', roughness: 0.72, metalness: 0.45 });
  g.blastLight = new THREE.PointLight('#ff9a3c', 0, 95, 1.6); g.blastLight.position.set(0, -100, 0); g.fxRoot.add(g.blastLight);
  // 单发局部坍塌：剖面内衬、楼板/墙板碎块与废墟堆材质
  g.cutBackMat = new THREE.MeshStandardMaterial({ color: '#2b2824', roughness: 1, metalness: 0 });
  g.cutConcreteMat = new THREE.MeshStandardMaterial({ color: '#8f897d', roughness: 0.96, metalness: 0 });
  g.cutConcreteDarkMat = new THREE.MeshStandardMaterial({ color: '#6d685f', roughness: 0.98, metalness: 0 });
  g.cutSlabMats = ['#9b968b', '#8a867d', '#a7a297', '#7f7c74', '#b1aca0'].map(c => new THREE.MeshStandardMaterial({ color: c, roughness: 0.95, metalness: 0 }));
  g.cutWallMats = ['#d8d3c7', '#c6c1b5', '#b5aea2', '#cfc9ba', '#9aa0a0', '#e2ddd1'].map(c => new THREE.MeshStandardMaterial({ color: c, roughness: 0.9, metalness: 0 }));
  g.sectionRoot = new THREE.Group(); g.sectionRoot.name = '局部坍塌剖面与废墟';
  g.fxRoot.add(g.sectionRoot);
  g.sections = []; g.sectionCount = 0; g.cutSeq = 0;
}

function buildGameChute() {
  const grp = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ map: game.chuteTex, roughness: 0.8, metalness: 0, side: THREE.DoubleSide });
  const canopy = new THREE.Mesh(new THREE.SphereGeometry(4.2, 28, 12, 0, TAU, 0, Math.PI * 0.42), mat);
  canopy.scale.y = 0.72; canopy.position.y = 8.4; grp.add(canopy);
  const top = new THREE.Mesh(new THREE.SphereGeometry(1.25, 16, 8, 0, TAU, 0, Math.PI * 0.5), new THREE.MeshStandardMaterial({ color: '#e2552d', roughness: 0.8 }));
  top.position.y = 11.2; grp.add(top);
  const lineMat = new THREE.MeshBasicMaterial({ color: '#2c2722' });
  const rimY = 8.4 + Math.cos(Math.PI * 0.42) * 4.2 * 0.72;
  const rimR = 4.2 * Math.sin(Math.PI * 0.42);
  for (let i = 0; i < 8; i++) {
    const a = i / 8 * TAU;
    const rim = new THREE.Vector3(Math.cos(a) * rimR, rimY, Math.sin(a) * rimR);
    const sh = new THREE.Vector3(Math.cos(a) * 0.5, 1.6, Math.sin(a) * 0.5);
    grp.add(beamBetween(rim, sh, lineMat));
  }
  grp.userData.canopy = canopy;
  return grp;
}

/* ---------- 清理与重置 ---------- */
function teardownGameBattle() {
  const g = game;
  for (const b of g.bots) { if (b.model && b.model.parent) b.model.parent.remove(b.model); }
  g.bots = [];
  for (const bl of g.botBullets) { if (bl.mesh && bl.mesh.parent) bl.mesh.parent.remove(bl.mesh); }
  g.botBullets = [];
  for (const pk of g.pickups) { if (pk.obj && pk.obj.parent) pk.obj.parent.remove(pk.obj); }
  g.pickups = [];
  if (g.airdrop) { if (g.airdrop.obj && g.airdrop.obj.parent) g.airdrop.obj.parent.remove(g.airdrop.obj); g.airdrop = null; }
  if (g.chute) g.chute.visible = false;
  if (g.zoneWall) g.zoneWall.visible = false;
  if (g.zoneNextRing) g.zoneNextRing.visible = false;
  if (g.blastLight) g.blastLight.intensity = 0;
  if (g.ui) {
    if (g.ui.feed) g.ui.feed.innerHTML = '';
    if (g.ui.zoneFx) g.ui.zoneFx.classList.remove('outside');
    if (g.ui.hurtFx) g.ui.hurtFx.style.opacity = '0';
    if (g.ui.hitMark) g.ui.hitMark.classList.remove('show', 'kill');
  }
}

function resetBattleState() {
  const g = game;
  teardownGameBattle();
  g.hp = 100; g.maxHp = 100; g.armor = 0; g.ammo = 12; g.maxAmmo = 24; g.kills = 0;
  g.result = null; g.endTimer = 0; g.hurtFlash = 0; g.outside = false; g.zoneTick = 0; g.hudAccum = 0;
  g.nextAirdrop = 0; g.airdrop = null;
  g.bots = []; g.zone = null; g.botBullets = []; g.pickups = [];
  g.sectionCount = 0;
  updateGameHud();
}

/* ---------- 建筑损伤与渐进倒塌 ---------- */
function spawnGroundScorch(x, z, scale) {
  if (!game.fxRoot || !game.scorchTex) return;
  const gy = ziboGroundY(x, z);
  const geo = new THREE.PlaneGeometry(1, 1);
  const m = new THREE.Mesh(geo, game.scorchMat);
  m.rotation.x = -Math.PI / 2; m.rotation.z = Math.random() * TAU;
  const s = (5.6 + Math.random() * 3.0) * scale; m.scale.set(s, s, 1);
  m.position.set(x, gy + 0.09 + Math.random() * 0.03, z);
  game.fxRoot.add(m); game.scorches.push(m);
  while (game.scorches.length > 28) {
    const old = game.scorches.shift();
    if (old.parent) old.parent.remove(old);
    old.geometry.dispose();
  }
}

function spawnBuildingDecal(b, point, dir, size, quiet) {
  if (!b || !game.fxRoot || !game.decalMat) return;
  const bb = b.box; const pt = point.clone();
  const dmin = Math.abs(pt.x - bb.min.x), dmax = Math.abs(pt.x - bb.max.x), dn = Math.abs(pt.z - bb.min.z), df = Math.abs(pt.z - bb.max.z), dlo = Math.abs(pt.y - bb.min.y), dhi = Math.abs(pt.y - bb.max.y);
  const arr = [[dmin, -1, 0, 0], [dmax, 1, 0, 0], [dn, 0, 0, -1], [df, 0, 0, 1], [dhi, 0, 1, 0], [dlo, 0, -1, 0]];
  arr.sort((a, b2) => a[0] - b2[0]);
  const n = new THREE.Vector3(arr[0][1], arr[0][2], arr[0][3]);
  if (n.y < -0.5) n.set(0, 0, 1);
  const sz = size || 5.2;
  const d = new THREE.Mesh(new THREE.PlaneGeometry(sz, sz), game.decalMat);
  d.rotation.order = 'YXZ';
  d.position.copy(pt).addScaledVector(n, 0.24);
  if (n.y > 0.5) { d.rotation.x = -Math.PI / 2; d.rotation.z = Math.random() * TAU; }
  else if (n.y < -0.5) { d.rotation.x = Math.PI / 2; d.rotation.z = Math.random() * TAU; }
  else { d.rotation.y = Math.atan2(n.x, n.z); d.rotation.z = Math.random() * TAU; }
  game.fxRoot.add(d); b.decals.push(d); game.decals.push(d);
  if (b.decals.length > 14) {
    const old = b.decals.shift();
    if (old.parent) old.parent.remove(old);
    const idx = game.decals.indexOf(old); if (idx >= 0) game.decals.splice(idx, 1);
    old.geometry.dispose();
  }
  if (!quiet) {
    spawnGameSmoke(pt.x + n.x * 0.4, pt.y + n.y * 0.4, pt.z + n.z * 0.4, '#c9c2b5', 1.3, 3.2, 1.3, {
      opacity: 0.55, vel: { x: (Math.random() - 0.5) * 1.4, y: 1.1, z: (Math.random() - 0.5) * 1.4 }, drag: 1.4
    });
  }
}

/* 北门命中点吸附：把火箭命中/爆点/弹孔拉回真实的景墙·门房·翼墙立面，避免在门前铺装上空“隔空爆炸” */
function snapNorthGateHit(b, p, dir) {
  if (!b || !b.ex || !b.ex.gate) return p;
  const GX = ZIBO_NORTH_GATE.x, GZ = ZIBO_NORTH_GATE.z;
  if (p.y > 6.2) return p;
  let front;
  if (dir) { const dl = Math.hypot(dir.x, dir.z) || 1; const hz = dir.z / dl; if (Math.abs(hz) > 0.25) front = hz > 0 ? -1 : 1; }
  if (front === undefined) front = p.z < GZ ? -1 : 1;
  const x = clamp(p.x, GX - 49.2, GX + 49.2);
  const ax = Math.abs(x - GX);
  if (ax <= 13.8) { p.x = clamp(x, GX - 12.2, GX + 12.2); p.z = GZ + front * 0.78; p.y = clamp(p.y, 1.35, 2.45); }
  else if (ax <= 33.6) { p.x = clamp(x, GX - 32.8, GX + 32.8); p.z = GZ + front * 3.72; p.y = clamp(p.y, 0.95, 4.9); }
  else { p.x = x; p.z = GZ + front * 0.9; p.y = clamp(p.y, 0.7, 2.8); }
  return p;
}

/* 局部贯穿破洞：贴在受击立面法向上的 3D 弹孔组，随建筑一起重置/清理 */
function spawnBuildingCrater(b, point, dir, size) {
  if (!b || !game.fxRoot || !game.craterDarkMat) return;
  const bb = b.box; const pt = point.clone();
  if (pt.y > bb.max.y - 0.5) return; // 屋顶命中走贴花，不在屋顶开洞
  // 立面法向：优先取火箭来向的水平反方向（-dir），否则选最近的水平包围盒面
  let nx = 0, nz = 0;
  if (dir) { const dl = Math.hypot(dir.x, dir.z); if (dl > 0.35) { nx = -dir.x / dl; nz = -dir.z / dl; } }
  let n;
  if (nx !== 0 || nz !== 0) n = new THREE.Vector3(nx, 0, nz);
  else {
    const arr = [[Math.abs(pt.x - bb.min.x), -1, 0, 0], [Math.abs(pt.x - bb.max.x), 1, 0, 0], [Math.abs(pt.z - bb.min.z), 0, 0, -1], [Math.abs(pt.z - bb.max.z), 0, 0, 1]];
    arr.sort((a, b2) => a[0] - b2[0]);
    n = new THREE.Vector3(arr[0][1], arr[0][2], arr[0][3]);
  }
  pt.y = clamp(pt.y, bb.min.y + 1.0, bb.max.y - 0.6);
  if (b.ex && b.ex.gate) snapNorthGateHit(b, pt, dir);
  if (!b.craters) b.craters = [];
  while (b.craters.length >= 5) {
    const old = b.craters.shift();
    if (old.parent) old.parent.remove(old);
  }
  const grp = new THREE.Group();
  grp.position.copy(pt).addScaledVector(n, 0.3);
  grp.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
  let r = clamp(size * 0.36, 1.25, 2.65);
  if (b.ex && b.ex.gate) {
    // 校门景墙较矮较薄：破洞收小，避免一发火箭糊掉半面校名
    const axg = Math.abs(pt.x - ZIBO_NORTH_GATE.x);
    r = Math.min(r, axg <= 13.8 ? 1.05 : axg <= 33.6 ? 2.0 : 1.55);
  }
  const rnd = seeded(Math.floor(Math.random() * 999983) + 13);
  // 焦黑内腔与外圈崩口
  const disc = new THREE.Mesh(game.craterDiscGeo, game.craterDarkMat);
  disc.scale.set(r * 1.12, r * 0.9, 1); disc.position.z = 0.03; grp.add(disc);
  const inner = new THREE.Mesh(game.craterDiscGeo, game.craterInnerMat);
  inner.scale.set(r * 0.72, r * 0.56, 1); inner.position.set(r * 0.08, -r * 0.06, 0.05); grp.add(inner);
  const rim = new THREE.Mesh(game.craterRimGeo, game.craterRimMat);
  rim.scale.set(r * 1.16, r * 0.94, 1); rim.position.z = 0.06; grp.add(rim);
  // 外圈崩落的混凝土碎块（取建筑自身立面材质色）
  const cols = (b.colors && b.colors.length) ? b.colors : ['#c8c3b7', '#a9a79e', '#8d9798'];
  for (let i = 0; i < 9; i++) {
    const a = i / 9 * TAU + rnd() * 0.5;
    const rr = r * (1.0 + rnd() * 0.34);
    const m = new THREE.Mesh(game.craterChunkGeo, gameDebrisMat(cols[Math.floor(rnd() * cols.length)]));
    m.position.set(Math.cos(a) * rr * 1.08, Math.sin(a) * rr * 0.88, 0.12 + rnd() * 0.26);
    m.scale.set(0.26 + rnd() * 0.38, 0.2 + rnd() * 0.3, 0.22 + rnd() * 0.3);
    m.rotation.set(rnd() * 3, rnd() * 3, rnd() * 3);
    grp.add(m);
  }
  // 外露弯曲钢筋
  for (let i = 0; i < 3; i++) {
    const a = -0.95 + i * 0.8 + rnd() * 0.3;
    const len = 0.75 + rnd() * 0.85;
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.026, len, 5), game.rebarMat);
    bar.position.set(Math.cos(a) * r * 0.92, Math.sin(a) * r * 0.68, 0.3);
    bar.rotation.set(Math.PI / 2 + (rnd() - 0.5) * 0.9, (rnd() - 0.5) * 0.5, a + (rnd() - 0.5) * 0.6);
    grp.add(bar);
  }
  game.fxRoot.add(grp);
  b.craters.push(grp);
}

function randomPointOnBuildingFace(b) {
  const bb = b.box; const side = Math.floor(Math.random() * 5);
  let x, y, z;
  const yMin = bb.min.y + 2, ySpan = Math.max(2, bb.max.y - bb.min.y - 4);
  if (side === 0) { x = bb.min.x - 0.06; z = bb.min.z + Math.random() * (bb.max.z - bb.min.z); y = yMin + Math.random() * ySpan; }
  else if (side === 1) { x = bb.max.x + 0.06; z = bb.min.z + Math.random() * (bb.max.z - bb.min.z); y = yMin + Math.random() * ySpan; }
  else if (side === 2) { z = bb.min.z - 0.06; x = bb.min.x + Math.random() * (bb.max.x - bb.min.x); y = yMin + Math.random() * ySpan; }
  else if (side === 3) { z = bb.max.z + 0.06; x = bb.min.x + Math.random() * (bb.max.x - bb.min.x); y = yMin + Math.random() * ySpan; }
  else { y = bb.max.y + 0.08; x = bb.min.x + Math.random() * (bb.max.x - bb.min.x); z = bb.min.z + Math.random() * (bb.max.z - bb.min.z); }
  return new THREE.Vector3(x, y, z);
}

function addDamageSite(b, point) {
  if (!b.sites) b.sites = [];
  if (b.sites.length >= 5) return;
  const bb = b.box; const p = point ? point.clone() : b.center.clone();
  p.x = clamp(p.x, bb.min.x + 1, bb.max.x - 1);
  p.z = clamp(p.z, bb.min.z + 1, bb.max.z - 1);
  p.y = clamp(p.y, bb.min.y + 2, bb.max.y - 1);
  b.sites.push({ x: p.x, y: p.y, z: p.z, acc: Math.random() * 0.1 });
}

/* ==========================================================================
   单发局部坍塌系统
   —— 火箭命中后只挖除被击中楼板/外墙的那一段：世界坐标裁剪外墙与屋顶，
      生成剖面内衬（暗色内墙、楼板断面、侧墙、底板、外露钢筋）、断口残块、
      逐层坠落的楼板与墙板、持续扬尘、落地反弹与废墟堆；建筑其余部分保持站立。
   ========================================================================== */
const GAME_CUT_MAX = 14;
function makeGameCutUniforms() {
  return {
    minU: { value: Array.from({ length: GAME_CUT_MAX }, () => new THREE.Vector3(1e6, 1e6, 1e6)) },
    maxU: { value: Array.from({ length: GAME_CUT_MAX }, () => new THREE.Vector3(-1e6, -1e6, -1e6)) },
    countU: { value: 0 },
    applied: new Set()
  };
}
function cloneGameCutMaterial(mat, cache) {
  if (!mat) return mat;
  if (cache.has(mat)) return cache.get(mat);
  const c = mat.clone();
  const ud = makeGameCutUniforms();
  c.userData = Object.assign({}, mat.userData, { gameCut: ud });
  c.onBeforeCompile = (shader) => {
    shader.uniforms.uGameCutMin = ud.minU;
    shader.uniforms.uGameCutMax = ud.maxU;
    shader.uniforms.uGameCutCount = ud.countU;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGameCutWorld;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
#ifdef USE_INSTANCING
  vGameCutWorld = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
#else
  vGameCutWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
#endif`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vGameCutWorld;
uniform vec3 uGameCutMin[${GAME_CUT_MAX}];
uniform vec3 uGameCutMax[${GAME_CUT_MAX}];
uniform int uGameCutCount;`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
  for (int gi = 0; gi < ${GAME_CUT_MAX}; gi++) {
    if (gi >= uGameCutCount) break;
    if (vGameCutWorld.x > uGameCutMin[gi].x && vGameCutWorld.x < uGameCutMax[gi].x &&
        vGameCutWorld.y > uGameCutMin[gi].y && vGameCutWorld.y < uGameCutMax[gi].y &&
        vGameCutWorld.z > uGameCutMin[gi].z && vGameCutWorld.z < uGameCutMax[gi].z) discard;
  }`);
  };
  c.customProgramCacheKey = () => 'gamecut_v1';
  c.needsUpdate = true;
  cache.set(mat, c);
  return c;
}
function addGameCutToMesh(mesh, cut, cache, matSet) {
  if (!mesh || !mesh.isMesh || !mesh.material) return false;
  const isArr = Array.isArray(mesh.material);
  const orig = isArr ? mesh.material : [mesh.material];
  let assigned = false;
  const next = orig.map(m => {
    if (!m) return m;
    const cm = cloneGameCutMaterial(m, cache);
    const ud = cm.userData && cm.userData.gameCut;
    if (ud) {
      if (ud.applied.has(cut.id)) assigned = true;
      else if (ud.countU.value < GAME_CUT_MAX) {
        const i = ud.countU.value;
        ud.minU.value[i].set(cut.x0, cut.y0, cut.z0);
        ud.maxU.value[i].set(cut.x1, cut.y1, cut.z1);
        ud.countU.value = i + 1;
        ud.applied.add(cut.id);
        cm.needsUpdate = true;
        assigned = true;
      }
    }
    if (matSet) matSet.add(cm);
    return cm;
  });
  if (isArr) mesh.material = next; else mesh.material = next[0];
  return assigned;
}
function addGameCutToObject(rootObj, cut, cache, matSet) {
  if (!rootObj) return false;
  const cb = new THREE.Box3(new THREE.Vector3(cut.x0, cut.y0, cut.z0), new THREE.Vector3(cut.x1, cut.y1, cut.z1));
  let applied = false;
  const stack = [rootObj];
  while (stack.length) {
    const o = stack.pop();
    if (!o || o.visible === false) continue;
    if (o.isMesh) {
      const bb = new THREE.Box3().setFromObject(o);
      if (!bb.isEmpty() && bb.intersectsBox(cb)) {
        if (addGameCutToMesh(o, cut, cache, matSet)) applied = true;
      }
    }
    if (o.children && o.children.length) for (let i = 0; i < o.children.length; i++) stack.push(o.children[i]);
  }
  return applied;
}
function addGameCutToRecord(rec, cut) {
  if (!rec || !rec.obj) return false;
  if (!rec.cutCache) rec.cutCache = new Map();
  if (!rec.cutMats) rec.cutMats = new Set();
  return addGameCutToObject(rec.obj, cut, rec.cutCache, rec.cutMats);
}
function addGameCutToBuildObjects(b, cut) {
  if (!b || !b.objects || !b.objects.length) return false;
  if (!b.cutCache) b.cutCache = new Map();
  if (!b.cutMats) b.cutMats = new Set();
  let applied = false;
  for (const o of b.objects) {
    if (addGameCutToObject(o, cut, b.cutCache, b.cutMats)) applied = true;
  }
  return applied;
}
function resetBuildingCuts(b) {
  if (!b) return;
  const mats = new Set();
  if (b.cutMats) for (const m of b.cutMats) mats.add(m);
  for (const rec of b.records || []) {
    if (rec.cutMats) for (const m of rec.cutMats) mats.add(m);
  }
  for (const m of mats) {
    const ud = m.userData && m.userData.gameCut;
    if (!ud) continue;
    if (ud.countU.value !== 0 || ud.applied.size) {
      ud.countU.value = 0;
      ud.applied.clear();
      m.needsUpdate = true;
    }
  }
}
function disposeSection(sec) {
  if (!sec || !sec.root) return;
  if (sec.root.parent) sec.root.parent.remove(sec.root);
  sec.root.traverse(o => {
    if (o.isMesh && o.geometry && o.geometry !== (game && game.rubbleGeo) && o.geometry !== (game && game.craterChunkGeo)) {
      o.geometry.dispose();
    }
  });
  sec.pieces = [];
}
function clearBuildingSections(b) {
  const g = game;
  if (!b) return;
  if (g && g.sections && g.sections.length) {
    for (let i = g.sections.length - 1; i >= 0; i--) {
      if (g.sections[i].b === b) { disposeSection(g.sections[i]); g.sections.splice(i, 1); }
    }
  }
  if (b.sections) b.sections.length = 0;
  resetBuildingCuts(b);
}

/* 对异形建筑（图书馆、活动中心、体育馆屋面、校门）用射线找出真实的建筑表面命中点 */
function refineCompositeHitPoint(b, hp, dir) {
  if (!b || !b.objects || !b.objects.length || !dir) return hp;
  const dl = dir.length();
  if (dl < 1e-4) return hp;
  const d = dir.clone().multiplyScalar(1 / dl);
  const origin = hp.clone().addScaledVector(d, -160);
  try {
    const rc = new THREE.Raycaster(origin, d, 0, 320);
    const hits = rc.intersectObjects(b.objects, true);
    for (const h of hits) {
      const o = h.object;
      if (!o || !o.visible || o.isSprite) continue;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      if (mats.every(m => !m || m.visible === false)) continue;
      return h.point.clone();
    }
  } catch (e) { /* 忽略拾取异常，退回包围盒命中点 */ }
  return hp;
}

/* 计算某一段局部坍塌的裁剪盒与剖面参数 */
function makeSectionSpec(b, bounds, hp, dir, opts = {}) {
  const baseY = opts.baseY != null ? opts.baseY : 0;
  const top = opts.top != null ? opts.top : (bounds.top || 10);
  const fh = opts.floorH || 4.0;
  const w = bounds.x1 - bounds.x0, d = bounds.z1 - bounds.z0;
  let bx = dir ? dir.x : 0, bz = dir ? dir.z : 0; const bl = Math.hypot(bx, bz);
  if (bl > 1e-4) { bx /= bl; bz /= bl; } else { bx = 0; bz = 1; }
  let N;
  if (opts.useFace) {
    const faces = [
      { n: new THREE.Vector3(0, 0, -1), prox: Math.abs(hp.z - bounds.z0) },
      { n: new THREE.Vector3(0, 0, 1), prox: Math.abs(hp.z - bounds.z1) },
      { n: new THREE.Vector3(-1, 0, 0), prox: Math.abs(hp.x - bounds.x0) },
      { n: new THREE.Vector3(1, 0, 0), prox: Math.abs(hp.x - bounds.x1) }
    ];
    let bs = -Infinity;
    for (const f of faces) {
      const dot = -(bx * f.n.x + bz * f.n.z);
      const s = dot * 2.2 - f.prox * 0.9;
      if (s > bs) { bs = s; N = f.n; }
    }
  } else if (opts.forceN) {
    N = opts.forceN.clone();
  } else if (Math.abs(bx) >= Math.abs(bz)) {
    N = new THREE.Vector3(bx > 0 ? -1 : 1, 0, 0);
  } else {
    N = new THREE.Vector3(0, 0, bz > 0 ? -1 : 1);
  }
  const T = new THREE.Vector3(-N.z, 0, N.x);
  const alongX = Math.abs(T.x) > 0.5;
  const tmin = alongX ? bounds.x0 : bounds.z0;
  const tmax = alongX ? bounds.x1 : bounds.z1;
  const facadeLen = tmax - tmin;
  const perpDim = alongX ? d : w;
  const tc = alongX ? hp.x : hp.z;
  let bw = opts.bayW != null ? opts.bayW : clamp(facadeLen * 0.28, 5.8, 10.2);
  bw = Math.min(bw, Math.max(3.2, facadeLen - 0.4));
  let cd = opts.depth != null ? opts.depth : clamp(perpDim * 0.52, 3.8, 9.2);
  if (opts.fullDepth) cd = perpDim + 0.5;
  else if (!opts.fixedDepth) cd = Math.min(cd, Math.max(2.0, perpDim - (opts.keepBack != null ? opts.keepBack : 2.0)));
  // 竖向：从受击楼层的地面向屋顶掏空（高层命中只塌其上部若干层）
  let Y0, Y1;
  if (opts.y0 != null) Y0 = opts.y0;
  else {
    const rel = clamp(hp.y - baseY, 0, Math.max(0.1, top - baseY - 0.05));
    let lv = Math.floor(rel / fh);
    if (opts.roofTopFloor !== false && hp.y > top - 0.45) lv = Math.max(0, Math.round((top - baseY) / fh) - 1);
    Y0 = lv <= 0 ? baseY : baseY + lv * fh;
  }
  Y1 = opts.y1 != null ? opts.y1 : top + (opts.topPad != null ? opts.topPad : 1.35);
  // 沿立面方向夹取爆心；若落在已坍塌区段，则自动选取最近的未塌“跨”向两侧扩展
  let minC = tmin + Math.min(bw / 2 + 0.2, facadeLen / 2);
  let maxC = tmax - Math.min(bw / 2 + 0.2, facadeLen / 2);
  if (maxC < minC) { minC = maxC = (tmin + tmax) / 2; }
  let bayC = clamp(tc, minC, maxC);
  let bayReused = false;
  if (facadeLen > bw + 0.9 && b && b.sections && b.sections.length) {
    const prevs = b.sections.filter(prev => prev && prev.N && prev.bayAxisT === (alongX ? 'x' : 'z') && prev.N.dot(N) >= 0.8 &&
      !(prev.Y1 <= Y0 + 0.5 || prev.Y0 >= Y1 - 0.5));
    if (prevs.length) {
      const hitLim = (prev, c) => Math.abs(prev.bayC - c) < (prev.bayW + bw) * 0.5 * 0.96;
      const isFree = c => !prevs.some(prev => hitLim(prev, c));
      if (!isFree(bayC)) {
        const step = bw + 0.3;
        const mid = (tmin + tmax) / 2;
        const span = Math.max(0, maxC - minC);
        const nSlot = Math.max(1, Math.floor(span / step) + 1);
        const cands = [bayC, mid];
        for (let i = 0; i < nSlot; i++) cands.push(nSlot === 1 ? mid : minC + span * (i / (nSlot - 1)));
        for (const prev of prevs) cands.push(prev.bayC + step, prev.bayC - step, prev.bayC + step * 0.72, prev.bayC - step * 0.72);
        const uniq = [];
        for (const c of cands) {
          const cc = clamp(c, minC, maxC);
          if (!uniq.some(v => Math.abs(v - cc) < 0.25)) uniq.push(cc);
        }
        uniq.sort((a, c) => Math.abs(a - tc) - Math.abs(c - tc));
        const free = uniq.find(isFree);
        if (free != null) bayC = free;
        else bayReused = true;
      }
    }
  }
  // 命中面沿外法线轴的坐标
  let facePlane;
  if (opts.useFace) {
    if (N.z !== 0) facePlane = N.z < 0 ? bounds.z0 : bounds.z1;
    else facePlane = N.x < 0 ? bounds.x0 : bounds.x1;
  } else {
    facePlane = N.z !== 0 ? clamp(hp.z, bounds.z0, bounds.z1) : clamp(hp.x, bounds.x0, bounds.x1);
  }
  const outPad = opts.outPad != null ? opts.outPad : 0; // 向立面外侧多挖一段，保证外墙饰条/雨棚/凸窗被一起切掉
  let x0, x1, z0, z1;
  if (alongX) {
    x0 = bayC - bw / 2; x1 = bayC + bw / 2;
    const zA = facePlane + N.z * outPad, zB = facePlane - N.z * cd;
    z0 = Math.min(zA, zB); z1 = Math.max(zA, zB);
  } else {
    z0 = bayC - bw / 2; z1 = bayC + bw / 2;
    const xA = facePlane + N.x * outPad, xB = facePlane - N.x * cd;
    x0 = Math.min(xA, xB); x1 = Math.max(xA, xB);
  }
  const cut = { x0, x1, y0: Y0, y1: Y1, z0, z1, id: 0 };
  const bayPoint = alongX ? new THREE.Vector3(bayC, 0, facePlane) : new THREE.Vector3(facePlane, 0, bayC);
  const gY = ziboGroundY(bayPoint.x, bayPoint.z);
  return {
    cut, N, T, bayC, bayW: bw, depth: cd, Y0, Y1, fh, top, slabTop: top, bayPoint,
    bayAxisT: alongX ? 'x' : 'z', bounds, baseY, bayReused,
    floorTop: Math.max(Y0 + 0.03, gY + 0.16), groundY: gY, topPad: opts.topPad != null ? opts.topPad : 1.35
  };
}

/* 北门专属：按景墙 / 门房 / 翼墙分段挖塌 */
function applyNorthGateLocalCollapse(b, hp, dir) {
  const GX = ZIBO_NORTH_GATE.x, GZ = ZIBO_NORTH_GATE.z;
  const p = hp.clone();
  snapNorthGateHit(b, p, dir);
  const ax = Math.abs(p.x - GX);
  let bounds, opts;
  if (ax <= 13.9) {
    // 校名白麻石景墙
    bounds = { x0: GX - 12.2, x1: GX + 12.2, z0: GZ - 1.2, z1: GZ + 1.2 };
    opts = { baseY: 0.15, top: 3.32, floorH: 1.6, y0: 0.16, y1: 3.52, bayW: 5.4, depth: 2.5, fixedDepth: true, roofTopFloor: false, outPad: 0.85 };
  } else if (ax <= 33.6) {
    // 两座白麻石门房
    const sxS = p.x >= GX ? 1 : -1;
    const px = GX + sxS * 24.8;
    bounds = { x0: px - 7.7, x1: px + 7.7, z0: GZ - 4.35, z1: GZ + 4.35 };
    opts = { baseY: 0.5, top: 5.86, floorH: 2.9, y0: 0.55, y1: 6.04, bayW: 6.2, depth: 4.6, fixedDepth: true, roofTopFloor: false, outPad: 1.5 };
  } else {
    // 两侧跌落式翼墙
    const sxW = p.x >= GX ? 1 : -1;
    bounds = {
      x0: sxW > 0 ? GX + 32.4 : GX - 49.8, x1: sxW > 0 ? GX + 49.8 : GX - 32.4,
      z0: GZ - 2.85, z1: GZ + 0.62
    };
    opts = { baseY: 0.06, top: 2.72, floorH: 1.4, y0: 0.08, y1: 2.96, bayW: 4.6, depth: 2.0, fixedDepth: true, roofTopFloor: false, outPad: 1.8 };
  }
  const hp2 = new THREE.Vector3(clamp(p.x, bounds.x0, bounds.x1), clamp(p.y, opts.baseY, opts.top), clamp(p.z, bounds.z0, bounds.z1));
  const spec = makeSectionSpec(b, bounds, hp2, dir, opts);
  if (spec.bayReused) return 2;
  spec.cut.id = ++game.cutSeq;
  const applied = addGameCutToBuildObjects(b, spec.cut);
  if (!applied) return false;
  spawnSectionCollapse(b, Object.assign(spec, { gate: true, hitPoint: p }));
  return true;
}

/* 标准 addSlab 楼体：从命中楼层掏到屋顶 */
function applySlabLocalCollapse(b, slab, hp, dir) {
  const fh = clamp(slab.h / Math.max(1, Math.round(slab.h / 3.85)), 3.0, 4.7);
  const bounds = { x0: slab.x0, x1: slab.x1, z0: slab.z0, z1: slab.z1 };
  const hp2 = new THREE.Vector3(clamp(hp.x, bounds.x0, bounds.x1), clamp(hp.y, slab.baseY, slab.topY), clamp(hp.z, bounds.z0, bounds.z1));
  const spec = makeSectionSpec(b, bounds, hp2, dir, {
    baseY: slab.baseY, top: slab.topY, floorH: fh, topPad: 1.55, keepBack: 2.0, useFace: true, roofTopFloor: true, outPad: 0.65
  });
  if (spec.bayReused) return 2;
  spec.slab = slab;
  spec.hitPoint = hp.clone();
  spec.cut.id = ++game.cutSeq;
  // 整栋楼所有构件（含窗框、腰线、雨棚等）一起按世界空间裁剪，避免留下悬空的饰条
  let applied = addGameCutToBuildObjects(b, spec.cut);
  if (!applied) {
    applied = addGameCutToRecord(slab.bodyRec, spec.cut) || applied;
    if (slab.roofRec && addGameCutToRecord(slab.roofRec, spec.cut)) applied = true;
  }
  if (!applied) return false;
  spawnSectionCollapse(b, spec);
  return true;
}

/* 异形 / 组合建筑（图书馆、活动中心、体育馆屋面等） */
function applyCompositeLocalCollapse(b, hp, dir) {
  const bb = b.box;
  const name = b.name || '';
  let point = refineCompositeHitPoint(b, hp, dir);
  let bounds, opts;
  const libLike = name.includes('图书馆') || (b.w > 100 && b.d > 90 && b.h > 28);
  const gymLike = name.includes('体育馆') || (!!(b.slabs && b.slabs.length) && b.h > 20 && b.w > 55 && b.d > 55);
  if (libLike) {
    bounds = { x0: bb.min.x + 0.3, x1: bb.max.x - 0.3, z0: bb.min.z + 0.3, z1: bb.max.z - 0.3 };
    const rC = Math.hypot(point.x - 30, point.z - 40);
    if (point.y < 20.1 || rC < 36) {
      opts = { baseY: 1.4, top: 21.2, floorH: 4.55, y1: 21.25, bayW: 8.4, depth: 8.5, fixedDepth: true, roofTopFloor: false, outPad: 1.0 };
    } else {
      const lv = clamp(Math.floor((point.y - 19.6) / 4.5), 0, 4);
      const Y0 = 19.6 + lv * 4.5;
      opts = { baseY: 19.6, top: 42.7, floorH: 4.5, y0: Y0, y1: Math.min(42.95, Y0 + 9.3), bayW: 7.6, depth: 8.2, fixedDepth: true, roofTopFloor: false, outPad: 1.0 };
    }
  } else if (gymLike && point.y > 16.6) {
    bounds = { x0: bb.min.x + 0.4, x1: bb.max.x - 0.4, z0: bb.min.z + 0.4, z1: bb.max.z - 0.4 };
    opts = { baseY: 0, top: bb.max.y, floorH: 4.2, bayW: 9.2, depth: 8.5, fixedDepth: true, outPad: 0.9 };
  } else {
    bounds = { x0: bb.min.x + 0.3, x1: bb.max.x - 0.3, z0: bb.min.z + 0.3, z1: bb.max.z - 0.3 };
    opts = {
      baseY: bb.min.y + 0.2, top: bb.max.y, floorH: 3.9,
      bayW: clamp(Math.min(b.w, b.d) * 0.26, 5.8, 8.2),
      depth: clamp(Math.min(b.w, b.d) * 0.3, 5.0, 8.0), fixedDepth: true, outPad: 0.85
    };
  }
  const point2 = new THREE.Vector3(clamp(point.x, bounds.x0, bounds.x1), clamp(point.y, opts.baseY, opts.top), clamp(point.z, bounds.z0, bounds.z1));
  const spec = makeSectionSpec(b, bounds, point2, dir, opts);
  if (spec.bayReused) return 2;
  spec.cut.id = ++game.cutSeq;
  const applied = addGameCutToBuildObjects(b, spec.cut);
  if (!applied) return false;
  spec.hitPoint = point;
  spawnSectionCollapse(b, spec);
  return true;
}

function applyLocalCollapse(b, hp, dir) {
  if (!b || b.empty) return false;
  if (b.ex && b.ex.gate) return applyNorthGateLocalCollapse(b, hp, dir);
  let bestSlab = null, bestDist = Infinity, nearest = null, nearDist = Infinity;
  for (const s of (b.slabs || [])) {
    const dx = Math.max(s.x0 - hp.x, 0, hp.x - s.x1);
    const dz = Math.max(s.z0 - hp.z, 0, hp.z - s.z1);
    const top = s.topY;
    const dy = Math.max(s.baseY - hp.y, 0, hp.y - top);
    const d = dx + dz + dy * 0.6;
    if (d < nearDist) { nearDist = d; nearest = s; }
    if (dx < 2.0 && dz < 2.5 && hp.y <= top + 0.75 && hp.y >= s.baseY - 2.0 && d < bestDist) { bestDist = d; bestSlab = s; }
  }
  if (bestSlab) return applySlabLocalCollapse(b, bestSlab, hp, dir);
  const ok = applyCompositeLocalCollapse(b, hp, dir);
  if (ok === 2) return 2;
  if (!ok && nearest && nearDist < 26) {
    const nx = clamp(hp.x, nearest.x0 + 0.8, nearest.x1 - 0.8);
    const nz = clamp(hp.z, nearest.z0 + 0.8, nearest.z1 - 0.8);
    const ny = clamp(hp.y, nearest.baseY + 1.0, nearest.topY - 0.5);
    return applySlabLocalCollapse(b, nearest, new THREE.Vector3(nx, ny, nz), dir);
  }
  return ok;
}

/* 生成局部坍塌的剖面内衬、断口残块、坠落楼板/墙板、扬尘与废墟堆 */
function spawnSectionCollapse(b, spec) {
  const g = game;
  const sec = Object.assign({}, spec, { b, t: 0, done: false, smokeAcc: 0, dustDur: 2.4, pieces: [] });
  const root = new THREE.Group();
  g.sectionRoot.add(root);
  sec.root = root;
  const cut = sec.cut, N = sec.N, T = sec.T, bayPoint = sec.bayPoint, bayW = sec.bayW, cd = sec.depth, Y0 = sec.Y0, Y1 = sec.Y1, fh = sec.fh;
  const alongX = Math.abs(T.x) > 0.5;
  const H = Y1 - Y0;
  const box = (wT, hY, dN, tOff, yC, dIn, mat) => {
    const geo = alongX ? new THREE.BoxGeometry(wT, hY, dN) : new THREE.BoxGeometry(dN, hY, wT);
    const m = new THREE.Mesh(geo, mat);
    m.position.set(bayPoint.x + T.x * tOff - N.x * dIn, yC, bayPoint.z + T.z * tOff - N.z * dIn);
    m.castShadow = false; m.receiveShadow = false;
    root.add(m);
    return m;
  };
  // 1) 剖面内衬：暗色内墙 + 楼板断面 + 侧墙 + 底板
  if (cd > 0.8) {
    box(bayW - 0.06, Math.max(0.4, H - 0.06), 0.34, 0, (Y0 + Y1) / 2, cd - 0.17, g.cutBackMat);
    const nFloor = Math.max(0, Math.floor(H / fh + 0.001));
    for (let k = 1; k <= nFloor; k++) {
      const yk = Y0 + k * fh;
      if (yk > Y1 - 0.35 || yk < Y0 + 0.8) continue;
      box(bayW - 0.16, 0.42, Math.min(0.9, cd * 0.4), 0, yk, cd - 0.42, g.cutConcreteMat);
    }
  }
  if (cd > 1.4) {
    for (const sgn of [-1, 1]) {
      box(0.3, Math.max(0.4, H - 0.04), cd - 0.16, sgn * (bayW / 2 - 0.15), (Y0 + Y1) / 2, cd / 2, g.cutConcreteDarkMat);
    }
  }
  box(bayW - 0.04, 0.36, Math.max(0.4, cd - 0.04), 0, sec.floorTop - 0.16, cd / 2, g.cutConcreteMat);
  if (g.craterDarkMat) {
    const scorch = new THREE.Mesh(new THREE.CircleGeometry(1, 14), g.craterDarkMat);
    scorch.rotation.x = -Math.PI / 2;
    const dSc = clamp(cd * 0.28, 0.5, 2.2);
    scorch.position.set(bayPoint.x - N.x * dSc, sec.floorTop + 0.025, bayPoint.z - N.z * dSc);
    scorch.scale.set(clamp(bayW * 0.22, 1.0, 2.4), clamp(bayW * 0.18, 0.8, 2.0), 1);
    root.add(scorch);
  }
  if (cd > 1.2 && g.rebarMat) {
    for (let i = 0; i < 7; i++) {
      const tt = (Math.random() - 0.5) * bayW * 0.72;
      const yy = Y0 + 0.45 + Math.random() * Math.max(0.5, Math.min(H - 1, 9));
      const bx0 = bayPoint.x + T.x * tt - N.x * (cd - 0.35), bz0 = bayPoint.z + T.z * tt - N.z * (cd - 0.35);
      const len = 0.7 + Math.random() * 1.25;
      const a = new THREE.Vector3(bx0, yy, bz0);
      const bEnd = new THREE.Vector3(bx0 + N.x * len + (Math.random() - 0.5) * 0.4, yy + (Math.random() - 0.5) * 0.8, bz0 + N.z * len + (Math.random() - 0.5) * 0.4);
      const rod = beamBetween(a, bEnd, g.rebarMat);
      if (rod) root.add(rod);
    }
  }
  // 2) 断口残块：打散笔直的裁剪边
  if (g.craterChunkGeo) {
    const edgeMats = [g.cutConcreteMat, g.cutConcreteDarkMat, g.cutSlabMats[0], g.cutSlabMats[1], g.cutWallMats[0]];
    for (let i = 0; i < 10; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const onSide = i < 8;
      const tt = onSide ? side * (bayW / 2 - 0.15 - Math.random() * 0.25) : (Math.random() - 0.5) * bayW * 0.8;
      const dd = onSide ? 0.3 + Math.random() * Math.max(0.3, cd - 0.6) : cd - 0.3 - Math.random() * 0.3;
      const yy = Y0 + 0.4 + Math.random() * Math.max(0.6, Math.min(H - 0.8, 12));
      const ch = new THREE.Mesh(g.craterChunkGeo, edgeMats[i % edgeMats.length]);
      const s = 0.28 + Math.random() * 0.44;
      ch.scale.set(s * (0.8 + Math.random() * 0.6), s * (0.7 + Math.random() * 0.5), s * (0.8 + Math.random() * 0.5));
      ch.rotation.set(Math.random() * TAU, Math.random() * TAU, Math.random() * TAU);
      ch.position.set(bayPoint.x + T.x * tt - N.x * dd, yy, bayPoint.z + T.z * tt - N.z * dd);
      root.add(ch);
    }
  }
  // 3) 逐层坠落的楼板与墙板
  const highCut = (Y0 - sec.groundY) > 1.25;
  const levels = clamp(Math.round((sec.slabTop - Y0) / fh), 1, 6);
  const bandH = H / levels;
  let groundSlot = 0, floorSlot = 0;
  const pushPiece = (wT, hY, dN, tOff, y, dIn, mat, isPanel, idx) => {
    const geo = alongX ? new THREE.BoxGeometry(wT, hY, dN) : new THREE.BoxGeometry(dN, hY, wT);
    const mesh = new THREE.Mesh(geo, mat);
    const x0 = bayPoint.x + T.x * tOff - N.x * dIn;
    const z0 = bayPoint.z + T.z * tOff - N.z * dIn;
    mesh.position.set(x0, y, z0);
    mesh.rotation.y = Math.random() * TAU;
    mesh.castShadow = false; mesh.receiveShadow = false;
    root.add(mesh);
    const toFloor = highCut && Math.random() < (isPanel ? 0.42 : 0.58);
    let tx, ty, tz;
    if (toFloor) {
      const dInT = Math.min(cd - 0.45, 0.6 + Math.random() * Math.max(0.3, cd - 1.2));
      const tOffT = (Math.random() - 0.5) * Math.max(0.3, bayW - Math.max(wT, 1.2) - 0.3) * 0.8;
      tx = bayPoint.x + T.x * tOffT - N.x * dInT;
      tz = bayPoint.z + T.z * tOffT - N.z * dInT;
      ty = sec.floorTop + hY * 0.55 + floorSlot * 0.3;
      floorSlot++;
    } else {
      const out = 1.0 + Math.random() * (2.4 + cd * 0.34);
      const tOffT = (Math.random() - 0.5) * Math.max(0.6, bayW * 0.92);
      tx = bayPoint.x + T.x * tOffT + N.x * out;
      tz = bayPoint.z + T.z * tOffT + N.z * out;
      ty = ziboGroundY(tx, tz) + 0.2 + hY * 0.55 + groundSlot * 0.3;
      groundSlot++;
    }
    let rx1, rz1;
    if (isPanel) {
      if (Math.abs(N.z) > 0.5) { rx1 = -N.z * (1.22 + Math.random() * 0.3); rz1 = (Math.random() - 0.5) * 0.6; }
      else { rz1 = N.x * (1.22 + Math.random() * 0.3); rx1 = (Math.random() - 0.5) * 0.6; }
    } else {
      rx1 = (Math.random() - 0.5) * 0.34; rz1 = (Math.random() - 0.5) * 0.34;
    }
    sec.pieces.push({
      mesh, delay: idx * 0.11 + Math.random() * 0.14, t: 0,
      x: x0, y, z: z0, y0: y, tx, ty, tz, vy: -0.6 - Math.random() * 1.2,
      rx1, ry1: Math.random() * TAU, rz1, rotY: Math.random() * TAU, landed: false, bounced: 0, seed: Math.random() * 10,
      mode: toFloor ? 'floor' : 'ground'
    });
  };
  for (let i = 0; i < levels; i++) {
    const frac = (i + 0.5) / levels;
    const yc = Y0 + frac * H;
    const sMat = g.cutSlabMats[i % g.cutSlabMats.length];
    const wMat = g.cutWallMats[i % g.cutWallMats.length];
    pushPiece(bayW * (0.72 + Math.random() * 0.22), 0.3 + Math.random() * 0.14, cd * (0.64 + Math.random() * 0.24),
      (Math.random() - 0.5) * bayW * 0.16, yc + 0.2, cd * (0.34 + Math.random() * 0.22), sMat, false, i * 2);
    pushPiece(bayW * (0.42 + Math.random() * 0.38), Math.max(0.8, bandH * (0.62 + Math.random() * 0.26)), 0.34 + Math.random() * 0.1,
      (Math.random() - 0.5) * bayW * 0.36, yc + 0.15, 0.22, wMat, true, i * 2 + 1);
  }
  // 4) 废墟堆小碎块（实例化）
  if (g.rubbleGeo && g.rubbleMat) {
    const cnt = 26;
    const inst = new THREE.InstancedMesh(g.rubbleGeo, g.rubbleMat, cnt);
    const pal = ['#c8c3b7', '#b1aea4', '#9b9e98', '#8f897e', '#7c7b75', '#d8d3c6', '#a56a4f', '#6d6960'];
    const dummy = new THREE.Object3D(); const col = new THREE.Color();
    for (let i = 0; i < cnt; i++) {
      const onFloor = highCut && i < 9;
      const tt = (Math.random() - 0.5) * bayW * 0.86;
      let px, py, pz;
      if (onFloor) {
        const dd = Math.min(cd - 0.4, 0.5 + Math.random() * Math.max(0.3, cd - 1));
        px = bayPoint.x + T.x * tt - N.x * dd; pz = bayPoint.z + T.z * tt - N.z * dd;
        py = sec.floorTop + 0.14;
      } else {
        const out = 0.7 + Math.random() * (2.8 + cd * 0.32);
        px = bayPoint.x + T.x * tt + N.x * out; pz = bayPoint.z + T.z * tt + N.z * out;
        py = ziboGroundY(px, pz) + 0.14;
      }
      const s = 0.24 + Math.pow(Math.random(), 1.4) * 0.62;
      dummy.position.set(px, py + s * 0.16, pz);
      dummy.rotation.set(Math.random() * TAU, Math.random() * TAU, Math.random() * TAU);
      dummy.scale.set(s * (0.8 + Math.random() * 0.7), s * (0.5 + Math.random() * 0.5), s * (0.8 + Math.random() * 0.6));
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
      inst.setColorAt(i, col.set(pal[Math.floor(Math.random() * pal.length)]));
    }
    inst.instanceMatrix.needsUpdate = true; if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    inst.castShadow = false; inst.receiveShadow = false; inst.frustumCulled = false;
    root.add(inst);
  }
  // 5) 起爆瞬间的扬尘与碎屑
  const hitT = sec.hitPoint ? ((alongX ? sec.hitPoint.x : sec.hitPoint.z) - sec.bayC) : 0;
  const hitTClamped = clamp(hitT, -bayW * 0.3, bayW * 0.3);
  const hitWorld = new THREE.Vector3(
    bayPoint.x + T.x * hitTClamped + N.x * 0.4,
    clamp(sec.hitPoint ? sec.hitPoint.y : Y0 + 2, Y0 + 1, Y1 - 0.5),
    bayPoint.z + T.z * hitTClamped + N.z * 0.4
  );
  for (let i = 0; i < 9; i++) {
    const tt = (Math.random() - 0.5) * bayW * 0.9;
    const dd = 0.4 + Math.random() * cd * 0.8;
    const yy = Y0 + 0.6 + Math.random() * Math.min(H * 0.75, 8);
    spawnGameSmoke(bayPoint.x + T.x * tt - N.x * dd + N.x * 1.2, yy, bayPoint.z + T.z * tt - N.z * dd + N.z * 1.2,
      i % 2 ? '#c7c0b2' : '#a39c90', 2.2 + Math.random() * 2.2, 4.6, 1.6 + Math.random() * 1.3,
      { opacity: 0.46, vel: { x: N.x * (1.0 + Math.random() * 1.5) + (Math.random() - 0.5) * 1.2, y: 0.7 + Math.random() * 1.3, z: N.z * (1.0 + Math.random() * 1.5) + (Math.random() - 0.5) * 1.2 }, drag: 0.95 });
  }
  spawnFlyingDebris(b, hitWorld, 22, { dir: N });
  playCollapseSound();
  sec.dustDur = 1.1 + levels * 0.32 + 1.0;
  sec.done = false;
  g.sections.push(sec);
  if (!b.sections) b.sections = [];
  b.sections.push(sec);
  b.sectionCount = (b.sectionCount || 0) + 1;
  g.sectionCount = (g.sectionCount || 0) + 1;
  addDamageSite(b, hitWorld);
  if (typeof bumpGameSections === 'function') bumpGameSections();
  updateGameHud();
  return sec;
}

function updateGameSections(dt) {
  const g = game;
  if (!g || !g.sections || !g.sections.length) return;
  for (const sec of g.sections) {
    if (sec.done) continue;
    sec.t += dt;
    const N = sec.N, T = sec.T, bayPoint = sec.bayPoint, bayW = sec.bayW, cd = sec.depth, Y0 = sec.Y0, Y1 = sec.Y1;
    const H = Math.max(1, Y1 - Y0);
    if (sec.t < sec.dustDur) {
      sec.smokeAcc += dt;
      const iv = 0.085;
      let guard = 0;
      while (sec.smokeAcc >= iv && guard < 4) {
        sec.smokeAcc -= iv; guard++;
        const tt = (Math.random() - 0.5) * bayW * 0.95;
        const dd = 0.3 + Math.random() * cd * 0.85;
        const yy = Y0 + 0.5 + Math.random() * Math.min(H * 0.8, 8.5);
        const px = bayPoint.x + T.x * tt - N.x * dd + N.x * 1.1;
        const pz = bayPoint.z + T.z * tt - N.z * dd + N.z * 1.1;
        spawnGameSmoke(px, yy, pz, Math.random() < 0.55 ? '#c8c1b4' : '#9f988c', 1.9 + Math.random() * 1.9, 4.8, 1.5 + Math.random() * 1.2, {
          opacity: 0.36, vel: { x: N.x * (0.8 + Math.random() * 1.5) + (Math.random() - 0.5) * 1.3, y: 0.4 + Math.random() * 0.9, z: N.z * (0.8 + Math.random() * 1.5) + (Math.random() - 0.5) * 1.3 }, drag: 0.95
        });
      }
    }
    let allSettled = true;
    for (const pc of sec.pieces) {
      if (pc.landed) continue;
      allSettled = false;
      pc.t += dt;
      const m = pc.mesh;
      if (pc.t < pc.delay) continue;
      pc.vy -= 17.5 * dt;
      pc.y += pc.vy * dt;
      const k = 1 - Math.exp(-dt * 2.2);
      pc.x += (pc.tx - pc.x) * k; pc.z += (pc.tz - pc.z) * k;
      if (pc.y <= pc.ty) {
        if (pc.vy < -4.5 && pc.bounced < 1) {
          pc.bounced++;
          pc.y = pc.ty; pc.vy = -pc.vy * 0.17;
          spawnGameSmoke(pc.x, pc.y + 0.3, pc.z, '#c2bbae', 1.4, 4.0, 1.2, { opacity: 0.34, vel: { x: (Math.random() - 0.5) * 1.4, y: 0.7, z: (Math.random() - 0.5) * 1.4 }, drag: 1.3 });
          if (g.shake < 0.25 && Math.hypot(g.player.x - pc.x, g.player.z - pc.z) < 30) g.shake = Math.max(g.shake, 0.18);
        } else {
          pc.landed = true;
          pc.x = pc.tx; pc.y = pc.ty; pc.z = pc.tz; pc.vy = 0;
          m.position.set(pc.x, pc.y, pc.z);
          m.rotation.set(pc.rx1 + (Math.random() - 0.5) * 0.06, pc.ry1, pc.rz1 + (Math.random() - 0.5) * 0.06);
          for (let j = 0; j < 2; j++) {
            spawnGameSmoke(pc.x + (Math.random() - 0.5) * 2, pc.y + 0.35, pc.z + (Math.random() - 0.5) * 2, j ? '#c9c2b5' : '#a59e91', 1.3 + Math.random(), 4.2, 1.2 + Math.random() * 0.8, { opacity: 0.36, vel: { x: (Math.random() - 0.5) * 1.6, y: 0.6 + Math.random() * 0.6, z: (Math.random() - 0.5) * 1.6 }, drag: 1.2 });
          }
          spawnFlyingDebris(null, new THREE.Vector3(pc.x, pc.y + 0.25, pc.z), 3, { small: true });
          if (g.shake < 0.35 && Math.hypot(g.player.x - pc.x, g.player.z - pc.z) < 38) g.shake = Math.max(g.shake, 0.22);
        }
      }
      if (!pc.landed) {
        m.position.set(pc.x, pc.y, pc.z);
        const span = Math.max(2.5, pc.y0 - pc.ty);
        const fall = clamp(1 - (pc.y - pc.ty) / span, 0, 1);
        const rr = fall * fall * (3 - 2 * fall);
        m.rotation.set(pc.rx1 * rr, pc.ry1 * rr + pc.rotY * (1 - rr), pc.rz1 * rr);
      }
    }
    if (allSettled && sec.t > sec.dustDur) sec.done = true;
  }
}

function damageBuilding(b, dmg, hitPoint, dir, opts = {}) {
  if (!b || b.empty || b.state === 'destroyed' || b.state === 'collapsing') return;
  if (!b.maxHp) { b.maxHp = 400; b.hp = 400; b.decals = []; b.sites = []; b.damageStage = 0; b.sections = []; }
  const prevPct = b.hp / b.maxHp;
  b.hp = Math.max(0, b.hp - dmg);
  const pct = b.hp / b.maxHp;
  if (b.state === 'intact' && b.hp < b.maxHp) b.state = 'damaged';
  const hp = hitPoint ? hitPoint.clone() : b.center.clone();
  const dirV = dir || new THREE.Vector3(0, 0, 1);
  if (b.hp <= 0) { collapseBuilding(b, hp, dirV); return; }
  if (opts.direct) {
    // 只让火箭命中的那一段楼体局部坍塌，其余楼体保持站立
    const localOk = applyLocalCollapse(b, hp, dirV);
    if (!localOk) {
      // 异形建筑暂无法裁剪时的兜底：3D 破洞 + 贴花 + 碎屑，仍然不会整栋消失
      spawnBuildingCrater(b, hp, dirV, clamp(3.6 + dmg * 0.02, 3.8, 6.2));
      spawnBuildingDecal(b, hp, dirV, clamp(3.3 + dmg * 0.018, 3.8, 6.0));
      addDamageSite(b, hp);
      spawnFlyingDebris(b, hp, Math.round(clamp(dmg * 0.055, 6, 15)), { dir: dirV, palette: 'wall' });
    }
    const need = Math.max(1, Math.ceil(b.hp / GAME_ROCKET_DMG));
    if (localOk === 2) {
      showGameFeed(`<b>${b.name}</b> 该跨已成废墟 · 结构剩余 ${Math.round(pct * 100)}% · 约 ${need} 发整体失稳`, 'warn');
    } else if (localOk) {
      const secs = b.sectionCount || 0;
      showGameFeed(`<b>${b.name}</b> 受击部位局部坍塌！结构剩余 ${Math.round(pct * 100)}%${secs > 1 ? ` · 已塌 ${secs} 处` : ''} · 约 ${need} 发整体失稳`, 'warn');
    } else {
      showGameFeed(`<b>${b.name}</b> 中弹 · 结构剩余 ${Math.round(pct * 100)}%（约 ${need} 发整体失稳）`);
    }
  } else {
    // 溅射/空爆：只造成轻微结构损伤和少量表面贴花，不触发局部坍塌
    if (Math.random() < 0.45) {
      const rp = randomPointOnBuildingFace(b);
      spawnBuildingDecal(b, rp, dirV, 2.6 + Math.random() * 1.6, true);
    }
  }
  // 结构损伤阶段（只做音效与提示，不再随机批量加破洞）
  const prevStage = b.damageStage || 0;
  const stage = pct <= 0.3 ? 2 : pct <= 0.6 ? 1 : 0;
  if (stage > prevStage) {
    b.damageStage = stage;
    playCrackSound();
    if (stage === 2) showGameFeed(`<b>${b.name}</b> 结构濒临失稳 · 再中几发可能整体倒塌！`, 'warn');
  }
  updateGameHud();
}

function collapseBuilding(b, hitPoint, dir) {
  if (!b || b.empty || b.state === 'collapsing' || b.state === 'destroyed' || b.dead) return;
  b.state = 'collapsing'; b.anim = 0; b.secondT = 0; b.dead = true;
  b.sites = [];
  b.sec = {};
  clearBuildingSections(b);
  const hy = hitPoint ? clamp(hitPoint.y, b.box.min.y, b.box.max.y) : b.box.min.y + b.h * 0.35;
  const lowY = b.box.min.y;
  for (const rec of b.records) {
    const yN = clamp((rec.p0.y - lowY) / Math.max(1, b.h), 0, 1);
    const hitDist = Math.abs(rec.p0.y - hy) / Math.max(1, b.h);
    // 靠近命中点的楼层先失稳，上部滞后 0.1~1.3s 错落跟塌，单层下坠 1.35~2.3s
    rec.cDelay = 0.1 + hitDist * 0.55 + yN * 0.42 + Math.random() * 0.3;
    rec.cDur = 1.35 + Math.random() * 0.95;
    rec.cDrop = Math.max(2.2, rec.p0.y - lowY) * (0.58 + Math.random() * 0.22);
    rec.cTiltX = (rec.tiltX || 0) * 1.7 + (Math.random() - 0.5) * 0.34;
    rec.cTiltZ = (rec.tiltZ || 0) * 1.7 + (Math.random() - 0.5) * 0.34;
  }
  if (b.decals && b.decals.length) {
    for (const d of b.decals) {
      if (d.parent) d.parent.remove(d);
      const idx = game.decals.indexOf(d); if (idx >= 0) game.decals.splice(idx, 1);
    }
    b.decals = [];
  }
  if (b.craters && b.craters.length) {
    for (const c of b.craters) if (c.parent) c.parent.remove(c);
    b.craters = [];
  }
  game.destroyed++;
  bumpGameDestroyed();
  updateGameHud();
  if (game.aimBuilding === b) { game.aimBuilding = null; game.aimDist = 0; }
  const scale = clamp(1 + Math.min(b.w, b.d) / 70, 1, 2.2);
  const hp = hitPoint ? hitPoint.clone() : b.center.clone();
  spawnExplosion(hp, scale, { damage: false, dir, vol: 1 });
  game.shake = Math.min(1.2, Math.max(game.shake, 0.8 + scale * 0.1));
  spawnFlyingDebris(b, hp, 28 + Math.round(scale * 10), { dir, palette: 'wall' });
  playCollapseSound();
  game.collapses.push({ building: b });
  showGameFeed(`<b>${b.name}</b> 结构失稳 · 整栋倒塌！`, 'warn');
}

function damageBuildingsInRadius(pos, baseDmg, radius, exclude) {
  for (const b of game.buildings) {
    if (b === exclude || b.empty || b.state === 'destroyed' || b.state === 'collapsing') continue;
    const d = b.box.distanceToPoint(pos);
    if (d < radius) {
      const f = Math.pow(1 - d / radius, 1.35);
      if (f > 0.05) {
        let p = b.box.clampPoint(pos, new THREE.Vector3());
        const bb = b.box;
        if (bb.containsPoint(p)) p.set(clamp(p.x, bb.min.x, bb.max.x), bb.max.y + 0.1, clamp(p.z, bb.min.z, bb.max.z));
        const dir = pos.clone().sub(p); if (dir.lengthSq() < 1e-4) dir.set(0, 1, 0); dir.normalize();
        damageBuilding(b, baseDmg * f, p, dir, {});
      }
    }
  }
}

function hitBuildingWithRocket(hitB, hp, bias) {
  const dmg = GAME_ROCKET_DMG;
  const p = hp.clone();
  if (hitB.ex && hitB.ex.gate) snapNorthGateHit(hitB, p, bias);
  p.x = clamp(p.x, hitB.box.min.x, hitB.box.max.x);
  p.y = clamp(p.y, hitB.box.min.y, hitB.box.max.y);
  p.z = clamp(p.z, hitB.box.min.z, hitB.box.max.z);
  // 先结算爆炸视觉/音效，再结算建筑的局部坍塌与溅射损伤
  spawnExplosion(p.clone(), 1.0, { credit: true, dir: bias, vol: 1 });
  damageBuilding(hitB, dmg, p, bias, { direct: true });
  damageBuildingsInRadius(p, dmg * 0.26, 18, hitB);
}

function applyBlastDamage(pos, scale, opts) {
  // 自由爆破模式：没有敌人、子弹与毒圈；冲击波只产生屏幕震动与轻微闪光，不淘汰玩家
  const g = game;
  if (!g.active || !g.player) return;
  const p = g.player;
  const d = Math.hypot(p.x - pos.x, (p.y + 1.0) - pos.y, p.z - pos.z);
  const pr = 15 * scale;
  if (d < pr) {
    const f = Math.pow(1 - d / pr, 1.25);
    g.hurtFlash = Math.min(0.42, (g.hurtFlash || 0) + 0.08 + f * 0.2);
    if (d < 8) g.shake = Math.min(1.0, Math.max(g.shake, 0.16 + f * 0.2));
  }
}

/* ---------- 对手受伤 / 淘汰 ---------- */
function damageBot(bot, dmg, source, cause) {
  if (!bot || !bot.alive) return;
  bot.hp -= dmg;
  bot.lastHit = clock.elapsedTime;
  if (bot.hp <= 0) { killBot(bot, source, cause); return; }
  if (source === 'player') showHitMark(false);
}
function killBot(bot, source, cause) {
  if (!bot || !bot.alive) return;
  const g = game;
  bot.alive = false; bot.hp = 0; bot.deadT = 0; bot.dropDone = false; bot.vx = 0; bot.vz = 0; bot.state = 'dead';
  if (source === 'player') {
    g.kills++;
    bumpGameKills();
    showHitMark(true);
    showGameFeed(`<b>奶娃</b> ${cause === 'collapse' ? '用倒塌建筑' : '用 RPG-7'} 淘汰了 <b>${bot.name}</b>`, 'warn');
    playKillSound();
  } else if (source === 'zone') {
    showGameFeed(`<b>${bot.name}</b> 被信号区淘汰`, 'zone');
  } else {
    showGameFeed(`<b>${bot.name}</b> 被爆炸波及淘汰`, 'zone');
  }
  updateGameHud();
  if (g.bots.length && g.bots.every(b => !b.alive) && !g.result) {
    g.result = 'win'; g.won = true; g.winTimer = 1.5;
    showGameFeed('<b>全场仅剩你一人！</b> 大吉大利，今晚吃鸡！', 'warn');
    playWinSound();
  }
}

/* ---------- 玩家生命 / 淘汰 ---------- */
function damagePlayer(amount, source, silent) {
  const g = game;
  if (!g.active || g.winOpen || g.result || g.intro < 1) return;
  if (!(amount > 0)) return;
  if (g.armor > 0 && source !== 'zone' && source !== 'collapse') {
    const absorb = Math.min(g.armor, amount * 0.55);
    g.armor = Math.max(0, g.armor - absorb);
    amount -= absorb;
  }
  g.hp = Math.max(0, g.hp - amount);
  if (!silent) {
    g.hurtFlash = Math.min(1, (g.hurtFlash || 0) + 0.3 + Math.min(0.4, amount * 0.014));
    if (amount > 2.5) g.shake = Math.min(1.0, Math.max(g.shake, 0.16 + Math.min(0.32, amount * 0.01)));
  } else if (source === 'zone') {
    g.hurtFlash = Math.max(g.hurtFlash || 0, 0.12);
  }
  if (g.hp <= 0) eliminatePlayer(source);
  else updateGameHud();
}
function eliminatePlayer(source) {
  const g = game; if (g.result) return;
  g.result = 'lose'; g.won = false; g.winTimer = 1.15; g.player.vx = 0; g.player.vz = 0; g.hurtFlash = 1;
  const txt = source === 'zone' ? '<b>你</b> 倒在了信号区外' : source === 'collapse' ? '<b>你</b> 被倒塌的建筑砸中' : source === 'bot' ? '<b>你</b> 被对手淘汰' : '<b>你</b> 被火箭弹波及';
  showGameFeed(txt, 'warn');
  ensureGameAudio(); gameTone(220, 0, 0.35, 'sine', 0.07); gameTone(146.8, 0.3, 0.6, 'sine', 0.07);
}

/* ---------- 音效小件 ---------- */
function playHitSound() { ensureGameAudio(); gameTone(320, 0, 0.07, 'square', 0.035); }
function playKillSound() { ensureGameAudio(); gameTone(660, 0, 0.12, 'triangle', 0.06); gameTone(880, 0.1, 0.2, 'triangle', 0.06); }
function playCrackSound() { ensureGameAudio(); gameTone(90, 0, 0.22, 'sawtooth', 0.05); }
function playLandSound() { ensureGameAudio(); gameTone(70, 0, 0.18, 'sine', 0.09); }
function playHurtBeep() { ensureGameAudio(); gameTone(440, 0, 0.06, 'square', 0.03); gameTone(330, 0.07, 0.08, 'square', 0.03); }
function playZoneWarning() { ensureGameAudio(); gameTone(523, 0, 0.14, 'triangle', 0.05); gameTone(392, 0.16, 0.22, 'triangle', 0.05); }

/* ---------- 界面提示 / 播报 / 命中标记 ---------- */
function showGameFeed(html, cls = '') {
  const u = game.ui; if (!u || !u.feed) return;
  const el = document.createElement('div');
  el.className = 'gf-item' + (cls ? ' ' + cls : '');
  el.innerHTML = html;
  u.feed.appendChild(el);
  while (u.feed.children.length > 5) u.feed.removeChild(u.feed.firstChild);
  setTimeout(() => { el.classList.add('fade'); setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, 560); }, 4200);
}
function showHitMark(kill) {
  const u = game.ui; if (!u || !u.hitMark) return;
  u.hitMark.classList.toggle('kill', !!kill);
  u.hitMark.classList.add('show');
  clearTimeout(game.hitTimeout);
  game.hitTimeout = setTimeout(() => { if (u.hitMark) u.hitMark.classList.remove('show', 'kill'); }, kill ? 360 : 160);
}
function bumpGameKills() {
  const el = game.ui && game.ui.kills;
  if (!el) return;
  el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump');
}
function bumpGameSections() {
  const el = game.ui && game.ui.sections;
  if (!el) return;
  el.textContent = String(game.sectionCount || 0);
  el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump');
}

/* ---------- 信号区（毒圈） ---------- */
function initGameZone() {
  const g = game;
  g.zone = { cx: 0, cz: -8, r: 430, fromCx: 0, fromCz: -8, fromR: 430, nextCx: 0, nextCz: -8, nextR: 250, phase: -1, state: 'wait', timer: GAME_ZONE_PHASES[0].wait, waitDur: GAME_ZONE_PHASES[0].wait, shrinkDur: GAME_ZONE_PHASES[0].shrink, done: false };
  pickGameZoneTarget();
  if (g.zoneWall) g.zoneWall.visible = false;
  if (g.zoneNextRing) g.zoneNextRing.visible = false;
  g.outside = false; g.zoneTick = 0;
  if (g.ui && g.ui.zoneFx) g.ui.zoneFx.classList.remove('outside');
}
function pickGameZoneTarget() {
  const z = game.zone;
  const conf = GAME_ZONE_PHASES[Math.min(z.phase + 1, GAME_ZONE_PHASES.length - 1)];
  let best = null, bestScore = Infinity;
  const fallbackPts = [[30, -240], [30, -170], [112, 62], [120, 20], [-70, -96], [-10, -110], [-90, 196], [200, 56], [236, 250], [-350, -80], [-350, 64], [30, 168], [112, 286], [-130, -32], [150, -140], [260, 130]];
  for (let i = 0; i < 44; i++) {
    let cx, cz;
    if (i >= 20) { const fp = fallbackPts[(i - 20) % fallbackPts.length]; cx = fp[0] + (Math.random() - 0.5) * 20; cz = fp[1] + (Math.random() - 0.5) * 20; }
    else {
      const ang = Math.random() * TAU;
      const maxOff = Math.max(10, (z.r - conf.r) * 0.52);
      const off = Math.sqrt(Math.random()) * maxOff;
      cx = z.cx + Math.cos(ang) * off; cz = z.cz + Math.sin(ang) * off;
    }
    const distNow = Math.hypot(cx - z.cx, cz - z.cz);
    if (distNow > z.r - conf.r * 0.5) continue; // 新圈必须大部分落在旧圈内
    let ok = !gameBlocked(cx, cz, 5) && !pointInPoly(cx, cz, ZIBO_LAKE);
    let score = distNow;
    if (!ok) score += 10000;
    if (score < bestScore) { bestScore = score; best = { cx, cz }; }
    if (ok) break;
  }
  if (!best) best = { cx: clamp(z.cx, -80, 120), cz: clamp(z.cz, -90, 120) };
  z.nextCx = best.cx; z.nextCz = best.cz; z.nextR = conf.r;
}
function updateGameZone(dt) {
  const g = game, z = g.zone, p = g.player;
  if (!z) return;
  if (!z.done && !g.result) {
    if (z.state === 'wait') {
      z.timer -= dt;
      if (z.timer <= 0) {
        z.state = 'shrink'; z.timer = z.shrinkDur;
        z.fromCx = z.cx; z.fromCz = z.cz; z.fromR = z.r;
        showGameFeed(`第 ${z.phase + 2} 轮信号区开始收缩！`, 'zone');
        playZoneWarning();
      }
    } else if (z.state === 'shrink') {
      z.timer -= dt;
      const k = clamp(1 - z.timer / z.shrinkDur, 0, 1);
      z.cx = z.fromCx + (z.nextCx - z.fromCx) * k;
      z.cz = z.fromCz + (z.nextCz - z.fromCz) * k;
      z.r = z.fromR + (z.nextR - z.fromR) * k;
      if (z.timer <= 0) {
        z.cx = z.nextCx; z.cz = z.nextCz; z.r = z.nextR;
        z.phase++;
        if (z.phase >= GAME_ZONE_PHASES.length - 1) {
          z.done = true; z.state = 'final'; z.timer = 0;
          showGameFeed('决赛圈已锁定 · 淘汰所有对手即可吃鸡！', 'warn');
          playZoneWarning();
        } else {
          pickGameZoneTarget();
          z.state = 'wait';
          z.waitDur = z.timer = GAME_ZONE_PHASES[z.phase + 1].wait;
          z.shrinkDur = GAME_ZONE_PHASES[z.phase + 1].shrink;
          showGameFeed(`第 ${z.phase + 2} 轮信号区已刷新 · 白色圆圈为下一安全区`, 'zone');
        }
      }
    }
  }
  // 3D 边界与下一安全区提示
  if (g.zoneWall) {
    g.zoneWall.visible = true;
    g.zoneWall.position.set(z.cx, ziboGroundY(z.cx, z.cz) + 46, z.cz);
    g.zoneWall.scale.set(z.r, 92, z.r);
  }
  if (g.zoneNextRing) {
    const show = !z.done && z.state === 'wait' && !g.result;
    g.zoneNextRing.visible = show;
    if (show) {
      g.zoneNextRing.position.set(z.nextCx, ziboGroundY(z.nextCx, z.nextCz) + 0.55, z.nextCz);
      g.zoneNextRing.scale.set(z.nextR, z.nextR, 1);
    }
  }
  if (g.result) return;
  const dps = GAME_ZONE_PHASES[Math.min(Math.max(z.phase, 0), GAME_ZONE_PHASES.length - 1)].dps;
  const pOut = Math.hypot(p.x - z.cx, p.z - z.cz) > z.r;
  g.outside = pOut;
  if (pOut) {
    damagePlayer(dps * dt, 'zone', true);
    g.zoneTick -= dt;
    if (g.zoneTick <= 0) { g.zoneTick = 1.0; playHurtBeep(); }
  }
  for (const bot of g.bots) {
    if (!bot.alive) continue;
    if (Math.hypot(bot.x - z.cx, bot.z - z.cz) > z.r) {
      bot.zoneAcc = (bot.zoneAcc || 0) + dt;
      if (bot.zoneAcc >= 0.5) { bot.zoneAcc -= 0.5; damageBot(bot, dps * 0.5, 'zone', 'zone'); }
    }
  }
}

/* ---------- 对手（参赛选手）AI ---------- */
function makeBotTagSprite(name, color) {
  const c = document.createElement('canvas'); c.width = 256; c.height = 64;
  const x = c.getContext('2d');
  x.fillStyle = 'rgba(8,18,13,.62)';
  x.beginPath();
  if (x.roundRect) x.roundRect(8, 12, 240, 40, 12); else x.rect(8, 12, 240, 40);
  x.fill();
  x.fillStyle = color; x.beginPath(); x.arc(28, 32, 6, 0, TAU); x.fill();
  x.font = '700 24px "Microsoft YaHei", "PingFang SC", sans-serif';
  x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillStyle = '#fff';
  x.fillText(name, 138, 33);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false });
  const sp = new THREE.Sprite(mat); sp.scale.set(2.9, 0.72, 1);
  return sp;
}
function buildBotModel(i) {
  const outfits = ['#3f6b8f', '#8a4d6b', '#b5653d', '#567a4f', '#6b5b8e', '#a34c45', '#3f7a75', '#8a7a3f', '#4d648a', '#7a4f8a', '#b07a3d', '#435c63', '#8f5560', '#5a7a5f'];
  const pantsCols = ['#2c3640', '#3a3631', '#273b4a', '#3d352b'];
  const skins = ['#f1d0af', '#e6bf9c', '#d8ab86'];
  const hairCols = ['#261f1b', '#3a2a20', '#1d1c20', '#4a3524'];
  const outfit = outfits[i % outfits.length];
  const group = new THREE.Group();
  const matOut = new THREE.MeshStandardMaterial({ color: outfit, roughness: 0.86, metalness: 0 });
  const matPants = new THREE.MeshStandardMaterial({ color: pantsCols[i % pantsCols.length], roughness: 0.9 });
  const matSkin = new THREE.MeshStandardMaterial({ color: skins[i % skins.length], roughness: 0.82 });
  const matHair = new THREE.MeshStandardMaterial({ color: hairCols[i % hairCols.length], roughness: 0.88 });
  const matDark = new THREE.MeshStandardMaterial({ color: '#262a2d', roughness: 0.6, metalness: 0.35 });
  const matPack = new THREE.MeshStandardMaterial({ color: i % 2 ? '#5a5c3d' : '#4a5560', roughness: 0.9 });
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.33, 0.42, 4, 10), matOut); torso.position.y = 1.04; torso.castShadow = true; group.add(torso);
  const hood = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.36, 0.16, 12), matOut); hood.position.y = 1.42; group.add(hood);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.295, 16, 12), matSkin); head.position.y = 1.66; head.castShadow = true; group.add(head);
  const hairMat = i % 3 === 0 ? new THREE.MeshStandardMaterial({ color: '#4b5843', roughness: 0.7, metalness: 0.15 }) : matHair;
  const hair = new THREE.Mesh(new THREE.SphereGeometry(0.312, 14, 8, 0, TAU, 0, i % 3 === 0 ? Math.PI * 0.62 : Math.PI * 0.52), hairMat);
  hair.position.y = 1.69; hair.rotation.x = -0.12; group.add(hair);
  const eyeMat = new THREE.MeshBasicMaterial({ color: '#211a17' });
  for (const sx of [-0.1, 0.1]) { const eye = new THREE.Mesh(new THREE.SphereGeometry(0.036, 8, 6), eyeMat); eye.position.set(sx, 1.64, 0.272); group.add(eye); }
  const armGeo = new THREE.CapsuleGeometry(0.1, 0.32, 4, 8);
  const armL = new THREE.Mesh(armGeo, matOut); armL.position.set(-0.42, 1.1, 0.16); armL.rotation.set(-0.95, 0, -0.32); group.add(armL);
  const armR = new THREE.Mesh(armGeo, matOut); armR.position.set(0.42, 1.1, 0.2); armR.rotation.set(-1.05, 0, 0.3); group.add(armR);
  const legGeo = new THREE.CapsuleGeometry(0.13, 0.3, 4, 8);
  for (const sx of [-0.18, 0.18]) {
    const leg = new THREE.Mesh(legGeo, matPants); leg.position.set(sx, 0.42, 0); leg.castShadow = true; group.add(leg);
    const shoe = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.13, 0.38), matDark); shoe.position.set(sx, 0.12, 0.05); group.add(shoe);
  }
  const pack = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.52, 0.26), matPack); pack.position.set(0, 1.06, -0.36); pack.castShadow = true; group.add(pack);
  const roll = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.5, 10), matPack); roll.rotation.z = Math.PI / 2; roll.position.set(0, 1.37, -0.38); group.add(roll);
  const gun = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.16, 0.72), matDark); body.position.set(0, 0, 0.12); gun.add(body);
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.42, 8), matDark); barrel.rotation.x = Math.PI / 2; barrel.position.set(0, 0.04, 0.66); gun.add(barrel);
  const mag = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.28, 0.13), matDark); mag.position.set(0, -0.18, 0.08); mag.rotation.x = 0.22; gun.add(mag);
  const stock = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.15, 0.3), matDark); stock.position.set(0, -0.02, -0.36); gun.add(stock);
  gun.position.set(0.3, 1.1, 0.46); group.add(gun);
  const tag = makeBotTagSprite(GAME_BOT_NAMES[i % GAME_BOT_NAMES.length], outfit);
  tag.position.set(0, 2.42, 0); group.add(tag);
  group.scale.setScalar(0.96);
  return { group, head, torso, tag };
}
function spawnGameBots() {
  const g = game;
  const valid = GAME_BOT_SPOTS.filter(([x, z]) => !gameBlocked(x, z, 0.8) && Math.hypot(x - GAME_START.x, z - GAME_START.z) > 32).slice();
  let seed = 20261222;
  const rr = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = valid.length - 1; i > 0; i--) { const j = Math.floor(rr() * (i + 1)); const t = valid[i]; valid[i] = valid[j]; valid[j] = t; }
  const bots = [];
  const n = Math.min(14, valid.length);
  for (let i = 0; i < n; i++) {
    const [x, z] = valid[i];
    const name = GAME_BOT_NAMES[i % GAME_BOT_NAMES.length];
    const info = buildBotModel(i);
    const gy = ziboGroundY(x, z) + GAME_LIFT;
    info.group.position.set(x, gy, z);
    info.group.rotation.y = rr() * TAU;
    g.root.add(info.group);
    bots.push({
      id: i, name, x, z, y: gy, yaw: info.group.rotation.y, vx: 0, vz: 0, hp: 100, maxHp: 100, alive: true,
      state: 'roam', targetX: x, targetZ: z, thinkT: 0.5 + rr() * 3, fireCd: 1.2 + rr() * 2, strafeDir: rr() < 0.5 ? -1 : 1,
      lastHit: -99, lastShot: -99, deadT: 0, dropDone: false, zoneAcc: 0, bob: rr() * 6, model: info.group, tag: info.tag, baseY: gy
    });
  }
  return bots;
}
function findBotRoamPoint(z) {
  for (let i = 0; i < 26; i++) {
    const a = Math.random() * TAU, rr = Math.sqrt(Math.random()) * (z ? Math.max(20, z.r * 0.82) : 300);
    const x = clamp((z ? z.cx : 0) + Math.cos(a) * rr, GAME_MAP_BOUNDS.x0 + 18, GAME_MAP_BOUNDS.x1 - 18);
    const zz = clamp((z ? z.cz : 0) + Math.sin(a) * rr, GAME_MAP_BOUNDS.z0 + 18, GAME_MAP_BOUNDS.z1 - 18);
    if (!gameBlocked(x, zz, 0.9)) return { x, z: zz };
  }
  return null;
}
function fireBotBullet(bot, dist) {
  const g = game, p = g.player;
  const ox = bot.x + Math.sin(bot.yaw) * 0.95 + Math.cos(bot.yaw) * 0.28;
  const oy = bot.y + 1.28;
  const oz = bot.z + Math.cos(bot.yaw) * 0.95 - Math.sin(bot.yaw) * 0.28;
  const lead = 0.22;
  let dx = (p.x + p.vx * lead) - ox, dy = (p.y + 1.12) - oy, dz = (p.z + p.vz * lead) - oz;
  const d = Math.hypot(dx, dy, dz) || 1;
  const spread = 0.036 + dist * 0.0012;
  const yawOff = (Math.random() - 0.5) * spread, pitchOff = (Math.random() - 0.5) * spread * 0.7;
  const horiz = Math.hypot(dx, dz) || 1; const hx = dx / horiz, hz = dz / horiz;
  const rx2 = -hz, rz2 = hx;
  dx += rx2 * yawOff * d; dz += rz2 * yawOff * d; dy += pitchOff * d;
  const dl = Math.hypot(dx, dy, dz) || 1;
  const sp = 62;
  const mesh = new THREE.Mesh(g.bulletGeo, g.bulletMat);
  mesh.position.set(ox, oy, oz);
  g.root.add(mesh);
  g.botBullets.push({ mesh, vx: dx / dl * sp, vy: dy / dl * sp + 0.6, vz: dz / dl * sp, life: 1.5, dmg: 7.5 + Math.random() * 5.5, trailAcc: 0 });
  spawnGameFlash(ox, oy, oz, 0.45, 1.4, 0.09, '#ffd58a', 0.9);
  bot.lastShot = clock.elapsedTime;
  if (dist < 62) { ensureGameAudio(); gameTone(140 + Math.random() * 30, 0, 0.09, 'sawtooth', 0.035 * clamp(1 - dist / 75, 0.25, 1)); }
}
function updateGameBots(dt, t) {
  const g = game, p = g.player, z = g.zone;
  for (const bot of g.bots) {
    if (!bot.alive) {
      if (bot.model.visible) {
        bot.deadT += dt;
        const k = clamp(bot.deadT / 0.55, 0, 1);
        bot.model.rotation.x = -k * Math.PI * 0.5;
        bot.model.position.y = bot.baseY + Math.sin(k * Math.PI * 0.5) * 0.22 + 0.1 * k;
        if (bot.deadT > 0.55 && !bot.dropDone) {
          bot.dropDone = true;
          const type = (g.ammo < 9 || Math.random() < 0.55) ? 'ammo' : 'heal';
          let dx = bot.x, dz = bot.z;
          if (gameBlocked(dx, dz, 0.6)) dx += 1.2;
          spawnPickup(dx, dz, type);
        }
        if (bot.deadT > 2.4) bot.model.visible = false;
      }
      continue;
    }
    const dxp = p.x - bot.x, dzp = p.z - bot.z, dp = Math.hypot(dxp, dzp);
    const inZone = !z || Math.hypot(bot.x - z.cx, bot.z - z.cz) <= Math.max(1, z.r - 0.5);
    bot.fireCd -= dt; bot.thinkT -= dt;
    let tx = bot.targetX, tz = bot.targetZ, speed = 3.3, allowMove = false;
    if (g.result || g.winOpen || g.intro < 1) {
      bot.vx *= Math.exp(-dt * 8); bot.vz *= Math.exp(-dt * 8);
      allowMove = g.intro >= 1 && !g.result && !g.winOpen;
    } else if (!inZone && z) {
      bot.state = 'zone'; tx = z.cx; tz = z.cz; speed = 4.8; allowMove = true;
    } else if (dp < 48) {
      bot.state = 'fight';
      const wantYaw = Math.atan2(dxp, dzp);
      bot.yaw += angleDelta(wantYaw - bot.yaw) * (1 - Math.exp(-dt * 7));
      const dirK = dp > 26 ? 1 : dp < 12 ? -1 : 0;
      const fx = dxp / (dp || 1), fz = dzp / (dp || 1);
      tx = bot.x + fx * dirK * 5 - fz * bot.strafeDir * 4;
      tz = bot.z + fz * dirK * 5 + fx * bot.strafeDir * 4;
      speed = 3.9; allowMove = true;
      if (bot.thinkT <= 0) { bot.thinkT = 1.4 + Math.random() * 1.8; bot.strafeDir *= -1; }
      if (bot.fireCd <= 0 && dp < 50) {
        bot.fireCd = 1.35 + Math.random() * 1.5 + (dp > 32 ? 0.45 : 0);
        fireBotBullet(bot, dp);
      }
    } else {
      bot.state = 'roam';
      if (bot.thinkT <= 0 || Math.hypot(bot.x - tx, bot.z - tz) < 2.2) {
        bot.thinkT = 4 + Math.random() * 4;
        const pick = findBotRoamPoint(z);
        if (pick) { bot.targetX = pick.x; bot.targetZ = pick.z; }
        tx = bot.targetX; tz = bot.targetZ;
      }
      const wantYaw = Math.atan2(tx - bot.x, tz - bot.z);
      bot.yaw += angleDelta(wantYaw - bot.yaw) * (1 - Math.exp(-dt * 4));
      allowMove = true;
    }
    if (allowMove) {
      const mdx = tx - bot.x, mdz = tz - bot.z, ml = Math.hypot(mdx, mdz);
      if (ml > 0.5) {
        const vx = mdx / ml * speed, vz = mdz / ml * speed;
        const a = 1 - Math.exp(-dt * 5.5);
        bot.vx += (vx - bot.vx) * a; bot.vz += (vz - bot.vz) * a;
      } else { const fr = Math.exp(-dt * 6); bot.vx *= fr; bot.vz *= fr; }
      const nx = bot.x + bot.vx * dt, nz = bot.z + bot.vz * dt;
      let moved = false;
      if (!gameBlocked(nx, bot.z, 0.5)) { bot.x = nx; moved = true; } else bot.vx *= -0.25;
      if (!gameBlocked(bot.x, nz, 0.5)) { bot.z = nz; moved = true; } else bot.vz *= -0.25;
      if (!moved && bot.state === 'roam') bot.thinkT = Math.min(bot.thinkT, 0);
      bot.x = clamp(bot.x, GAME_MAP_BOUNDS.x0 + 5, GAME_MAP_BOUNDS.x1 - 5);
      bot.z = clamp(bot.z, GAME_MAP_BOUNDS.z0 + 5, GAME_MAP_BOUNDS.z1 - 5);
    } else { const fr = Math.exp(-dt * 8); bot.vx *= fr; bot.vz *= fr; }
    const gy = ziboGroundY(bot.x, bot.z) + GAME_LIFT;
    bot.y += (gy - bot.y) * (1 - Math.exp(-dt * 12));
    const sp = Math.hypot(bot.vx, bot.vz);
    const sw = Math.sin(t * 8 + bot.bob) * Math.min(1, sp / 3.0);
    bot.model.position.set(bot.x, bot.y + Math.abs(sw) * 0.045, bot.z);
    bot.model.rotation.y = bot.yaw;
    bot.model.rotation.x = 0;
    bot.model.rotation.z = sw * 0.035;
    const sinceHit = t - bot.lastHit;
    if (sinceHit < 0.14) bot.model.scale.setScalar(0.96 * (1 + (0.14 - sinceHit) * 1.2));
    else if (Math.abs(bot.model.scale.x - 0.96) > 0.001) bot.model.scale.setScalar(0.96);
    if (bot.tag) bot.tag.material.opacity = clamp(1.25 - dp / 70, 0.15, 1);
  }
}
function updateBotBullets(dt) {
  const g = game, p = g.player;
  for (let i = g.botBullets.length - 1; i >= 0; i--) {
    const b = g.botBullets[i];
    b.life -= dt; b.vy -= 1.6 * dt;
    const nx = b.mesh.position.x + b.vx * dt, ny = b.mesh.position.y + b.vy * dt, nz = b.mesh.position.z + b.vz * dt;
    b.mesh.position.set(nx, ny, nz);
    b.trailAcc += dt * 62;
    if (b.trailAcc >= 1.7) {
      b.trailAcc = 0;
      spawnGameSmoke(nx, ny, nz, '#ffb04a', 0.22, 0.3, 0.18, { opacity: 0.75, additive: true, vel: { x: 0, y: 0.1, z: 0 }, drag: 1 });
    }
    let dead = b.life <= 0;
    const gy = ziboGroundY(nx, nz) + 0.2;
    if (ny <= gy) dead = true;
    if (!dead && g.intro >= 1 && !g.result && !g.winOpen) {
      const d = Math.hypot(nx - p.x, ny - (p.y + 1.15), nz - p.z);
      if (d < 0.95) { damagePlayer(b.dmg, 'bot'); playHitSound(); dead = true; }
    }
    if (!dead && ny < 22 && cameraInsideGameSolid(nx, nz, 0.25)) {
      dead = true;
      spawnGameSmoke(nx, ny, nz, '#cfc7b8', 0.32, 0.8, 0.35, { opacity: 0.4, vel: { x: 0, y: 0.3, z: 0 } });
    }
    if (dead) { g.root.remove(b.mesh); g.botBullets.splice(i, 1); }
  }
}

/* ---------- 补给箱 / 空投 ---------- */
function buildPickupModel(type) {
  const grp = new THREE.Group();
  const isAmmo = type === 'ammo';
  const bodyMat = new THREE.MeshStandardMaterial({ color: isAmmo ? '#c2913f' : '#e9e4d6', roughness: 0.72, metalness: 0.12 });
  const box = new THREE.Mesh(new THREE.BoxGeometry(0.82, 0.58, 0.82), bodyMat); box.castShadow = true; grp.add(box);
  const strapMat = new THREE.MeshStandardMaterial({ color: isAmmo ? '#4c3b22' : '#b24234', roughness: 0.8 });
  for (const s of [-0.25, 0.25]) {
    const st = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.6, 0.85), strapMat); st.position.x = s; grp.add(st);
    const st2 = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.6, 0.12), strapMat); st2.position.z = s; grp.add(st2);
  }
  if (!isAmmo) {
    const crossMat = new THREE.MeshStandardMaterial({ color: '#c53a2c', roughness: 0.7 });
    const c1 = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.06, 0.12), crossMat); c1.position.y = 0.3; grp.add(c1);
    const c2 = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.06, 0.34), crossMat); c2.position.y = 0.3; grp.add(c2);
  } else {
    // 火箭弹标志（两枚小弹体）
    const rkMat = new THREE.MeshStandardMaterial({ color: '#d9d4c8', roughness: 0.6 });
    for (const sx of [-0.13, 0.13]) {
      const rk = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.4, 8), rkMat); rk.rotation.x = Math.PI / 2; rk.position.set(sx, 0.33, 0); grp.add(rk);
      const tip = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.14, 8), new THREE.MeshStandardMaterial({ color: '#c9462c', roughness: 0.6 })); tip.rotation.x = Math.PI / 2; tip.position.set(sx, 0.33, 0.27); grp.add(tip);
    }
  }
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: game.glowTex, color: isAmmo ? '#ffcf6a' : '#8cf0a0', transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }));
  glow.position.y = -0.35; glow.scale.set(2.6, 2.6, 1); grp.add(glow);
  const beamMat = new THREE.MeshBasicMaterial({ color: isAmmo ? '#ffcf6a' : '#8cf0a0', transparent: true, opacity: 0.3, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false, fog: false });
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.22, 5.2, 8, 1, true), beamMat); beam.position.y = 2.6; grp.add(beam);
  return grp;
}
function spawnPickup(x, z, type) {
  const g = game;
  const obj = buildPickupModel(type);
  const gy = ziboGroundY(x, z) + GAME_LIFT;
  obj.position.set(x, gy + 0.72, z);
  g.root.add(obj);
  g.pickups.push({ x, z, gy, type, obj, phase: Math.random() * 6, ttl: 55 });
}
function updatePickups(dt, t) {
  const g = game, p = g.player;
  for (let i = g.pickups.length - 1; i >= 0; i--) {
    const pk = g.pickups[i];
    pk.ttl -= dt; pk.phase += dt;
    pk.obj.rotation.y += dt * 0.9;
    pk.obj.position.y = pk.gy + 0.78 + Math.sin(pk.phase * 2.2) * 0.12;
    if (pk.ttl <= 0) { g.root.remove(pk.obj); g.pickups.splice(i, 1); continue; }
    if (g.intro >= 1 && !g.result && Math.hypot(p.x - pk.x, p.z - pk.z) < 2.4 && Math.abs((p.y + 0.9) - (pk.gy + 0.8)) < 3.5) {
      if (pk.type === 'ammo') { g.ammo = Math.min(g.maxAmmo, g.ammo + 2); showGameFeed('拾取补给：<b>火箭弹 +2</b>'); }
      else { g.hp = Math.min(g.maxHp, g.hp + 28); showGameFeed('拾取补给：<b>生命 +28</b>'); }
      makeBurst(new THREE.Vector3(pk.x, pk.gy + 1.0, pk.z)); playCollectSound(5); updateGameHud();
      g.root.remove(pk.obj); g.pickups.splice(i, 1);
    }
  }
}
function buildAirdropModel() {
  const grp = new THREE.Group();
  const crateMat = new THREE.MeshStandardMaterial({ color: '#5d6a4a', roughness: 0.8, metalness: 0.1 });
  const crate = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.1, 1.5), crateMat); crate.castShadow = true; grp.add(crate);
  const bandMat = new THREE.MeshStandardMaterial({ color: '#e5dfcd', roughness: 0.8 });
  for (const sx of [-0.48, 0.48]) { const bd = new THREE.Mesh(new THREE.BoxGeometry(0.16, 1.16, 1.56), bandMat); bd.position.x = sx; grp.add(bd); }
  const topBand = new THREE.Mesh(new THREE.BoxGeometry(1.56, 0.16, 1.56), new THREE.MeshStandardMaterial({ color: '#d2692b', roughness: 0.75 })); topBand.position.y = 0.42; grp.add(topBand);
  const chuteParts = [];
  const canopy = new THREE.Mesh(new THREE.SphereGeometry(3.3, 24, 10, 0, TAU, 0, Math.PI * 0.42), new THREE.MeshStandardMaterial({ map: game.chuteTex, roughness: 0.8, side: THREE.DoubleSide }));
  canopy.scale.y = 0.72; canopy.position.y = 6.2; grp.add(canopy); chuteParts.push(canopy);
  const lineMat = new THREE.MeshBasicMaterial({ color: '#39342d' });
  for (const a of [0, Math.PI / 2, Math.PI, Math.PI * 1.5]) {
    const rim = new THREE.Vector3(Math.cos(a) * 3.17, 6.2 + Math.cos(Math.PI * 0.42) * 3.3 * 0.72, Math.sin(a) * 3.17);
    const low = new THREE.Vector3(Math.cos(a) * 0.55, 0.62, Math.sin(a) * 0.55);
    const ln = beamBetween(rim, low, lineMat); grp.add(ln); chuteParts.push(ln);
  }
  const beamMat = new THREE.MeshBasicMaterial({ color: '#ff9c3c', transparent: true, opacity: 0.36, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false, fog: false });
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.42, 18, 10, 1, true), beamMat); beam.position.y = 9; beam.visible = false; grp.add(beam);
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: game.glowTex, color: '#ff8a3c', transparent: true, opacity: 0.6, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }));
  glow.position.y = 0.9; glow.scale.set(3, 3, 1); glow.visible = false; grp.add(glow);
  grp.userData.chuteParts = chuteParts; grp.userData.beam = beam; grp.userData.glow = glow;
  return grp;
}
function spawnAirdrop() {
  const g = game, z = g.zone, p = g.player;
  if (!z || g.airdrop) return;
  const baseCx = z.state === 'wait' && !z.done ? z.nextCx : z.cx;
  const baseCz = z.state === 'wait' && !z.done ? z.nextCz : z.cz;
  const rr = Math.min(z.state === 'wait' && !z.done ? z.nextR : z.r, 170) * 0.8;
  let x = baseCx, zz = baseCz, found = false;
  for (let i = 0; i < 36; i++) {
    const a = Math.random() * TAU, r = Math.sqrt(Math.random()) * rr;
    const tx = clamp(baseCx + Math.cos(a) * r, -420, 380), tz = clamp(baseCz + Math.sin(a) * r, -270, 290);
    if (!gameBlocked(tx, tz, 1.2) && Math.hypot(tx - p.x, tz - p.z) > 26) { x = tx; zz = tz; found = true; break; }
  }
  if (!found) return;
  const obj = buildAirdropModel();
  const gy = ziboGroundY(x, zz) + GAME_LIFT;
  obj.position.set(x, gy + 76, zz);
  g.root.add(obj);
  g.airdrop = { x, z: zz, gy, obj, y: gy + 76, targetY: gy + 0.72, landed: false, smokeAcc: 0 };
  showGameFeed('空投补给正在降落 · 留意小地图橙色标记', 'warn');
  ensureGameAudio(); gameTone(110, 0, 1.2, 'sine', 0.05); gameTone(132, 0.6, 1.2, 'triangle', 0.04);
}
function updateAirdrop(dt, t) {
  const g = game, a = g.airdrop, p = g.player;
  if (!a) return;
  a.obj.rotation.y += dt * 0.22;
  if (!a.landed) {
    const k = clamp((a.y - a.targetY) / 76, 0, 1);
    a.y -= (4.2 + (1 - k) * 8) * dt;
    a.obj.position.set(a.x + Math.sin(t * 1.4) * 0.8, a.y, a.z + Math.cos(t * 1.1) * 0.6);
    if (a.y <= a.targetY) {
      a.landed = true; a.obj.position.set(a.x, a.targetY, a.z); a.obj.rotation.y = 0;
      const ud = a.obj.userData;
      if (ud.chuteParts) for (const c of ud.chuteParts) c.visible = false;
      if (ud.beam) ud.beam.visible = true;
      if (ud.glow) ud.glow.visible = true;
      for (let i = 0; i < 10; i++) {
        const ang = Math.random() * TAU, r = 1 + Math.random() * 1.6;
        spawnGameSmoke(a.x + Math.cos(ang) * r, a.gy + 0.4, a.z + Math.sin(ang) * r, '#cfc6b4', 1.2, 2.8, 1.0 + Math.random() * 0.6, { opacity: 0.5, vel: { x: Math.cos(ang) * 2.0, y: 0.5, z: Math.sin(ang) * 2.0 }, drag: 2 });
      }
      g.shake = Math.min(0.8, Math.max(g.shake, 0.25));
      showGameFeed('空投补给已落地 · <b>橙色光柱</b>位置', 'warn');
      playLandSound();
    }
  } else {
    const ud = a.obj.userData;
    if (ud.beam) ud.beam.material.opacity = 0.26 + Math.sin(t * 4) * 0.12;
    if (ud.glow) ud.glow.scale.setScalar(2.8 + Math.sin(t * 5) * 0.4);
    a.smokeAcc += dt;
    if (a.smokeAcc > 0.22) {
      a.smokeAcc = 0;
      spawnGameSmoke(a.x + (Math.random() - 0.5) * 0.8, a.gy + 1.2, a.z + (Math.random() - 0.5) * 0.8, '#e2643a', 0.9 + Math.random() * 0.4, 2.6, 1.8 + Math.random() * 0.8, {
        opacity: 0.55, vel: { x: (Math.random() - 0.5) * 0.5, y: 1.4 + Math.random() * 0.8, z: (Math.random() - 0.5) * 0.5 }, drag: 0.8
      });
    }
    if (g.intro >= 1 && !g.result && Math.hypot(p.x - a.x, p.z - a.z) < 2.8) {
      g.ammo = Math.min(g.maxAmmo, g.ammo + 4); g.hp = Math.min(g.maxHp, g.hp + 50); g.armor = Math.min(100, g.armor + 45);
      showGameFeed('打开空投：<b>火箭弹 +4 · 生命 +50 · 护甲 +45</b>', 'warn');
      showGameNotice('空投补给到手！', '火箭弹 +4、生命 +50、护甲 +45。', 2600);
      makeBurst(new THREE.Vector3(a.x, a.gy + 1, a.z)); playCollectSound(8); updateGameHud();
      g.root.remove(a.obj); g.airdrop = null; g.nextAirdrop = 58;
    }
  }
}

/* ---------- 建筑受损持续冒烟/起火 ---------- */
function updateDmgSites(dt, t) {
  const g = game;
  for (const b of g.buildings) {
    if (!b.sites || !b.sites.length || b.state === 'destroyed' || b.state === 'collapsing') continue;
    const pct = b.maxHp ? b.hp / b.maxHp : 1;
    for (const s of b.sites) {
      s.acc += dt;
      const iv = pct < 0.35 ? 0.1 : 0.17;
      if (s.acc < iv) continue;
      s.acc = 0;
      const dark = pct < 0.55;
      spawnGameSmoke(s.x + (Math.random() - 0.5) * 1.2, s.y + (Math.random() - 0.5) * 1.0, s.z + (Math.random() - 0.5) * 1.2,
        dark ? (Math.random() < 0.5 ? '#3c3a36' : '#59554d') : (Math.random() < 0.5 ? '#6e6a62' : '#8b857a'),
        dark ? 1.6 + Math.random() * 1.2 : 1.2 + Math.random() * 0.8, 3.4 + Math.random() * 2.2, 2.6 + Math.random() * 1.4, {
          opacity: dark ? 0.62 : 0.48, vel: { x: (Math.random() - 0.5) * 0.8, y: 1.4 + Math.random() * 1.4, z: (Math.random() - 0.5) * 0.8 }, drag: 0.55
        });
      if (pct < 0.5 && Math.random() < 0.75) {
        spawnGameSmoke(s.x + (Math.random() - 0.5) * 0.8, s.y, s.z + (Math.random() - 0.5) * 0.8, Math.random() < 0.5 ? '#ff8a2f' : '#ffc35e', 0.8 + Math.random() * 0.7, 1.3, 0.35 + Math.random() * 0.25, {
          opacity: 0.9, additive: true, vel: { x: 0, y: 1.5 + Math.random(), z: 0 }, drag: 1
        });
      }
    }
  }
}

/* ---------- 指南针 ---------- */
function drawGameCompass() {
  const u = game.ui; if (!u || !u.compass) return;
  const cv = u.compass, x = cv.getContext('2d');
  const W = cv.width, H = cv.height;
  x.clearRect(0, 0, W, H);
  const yaw = game.look.yaw + game.kickYaw;
  const bearing = ((yaw * 180 / Math.PI + 180) % 360 + 360) % 360;
  const pxPerDeg = W / 118;
  const labels = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  for (let d = Math.floor((bearing - 62) / 5) * 5; d <= bearing + 62; d += 5) {
    const off = (d - bearing) * pxPerDeg;
    const cx = W / 2 + off;
    const dd = ((d % 360) + 360) % 360;
    const major = dd % 15 === 0;
    x.strokeStyle = major ? 'rgba(255,255,255,.95)' : 'rgba(255,255,255,.42)';
    x.lineWidth = major ? 2.4 : 1.4;
    x.beginPath(); x.moveTo(cx, H * 0.3); x.lineTo(cx, major ? H * 0.58 : H * 0.46); x.stroke();
    if (major) {
      const main = dd % 45 === 0;
      if (main) {
        x.font = '700 22px system-ui, sans-serif';
        x.fillStyle = dd === 0 ? '#ffd26b' : '#ffffff';
        x.textAlign = 'center'; x.textBaseline = 'middle';
        x.fillText(labels[Math.round(dd / 45) % 8], cx, H * 0.84);
      } else {
        x.font = '600 13px system-ui, sans-serif';
        x.fillStyle = 'rgba(255,255,255,.78)';
        x.textAlign = 'center'; x.textBaseline = 'middle';
        x.fillText(String(dd), cx, H * 0.16);
      }
    }
  }
  x.fillStyle = '#ffd26b';
  x.beginPath(); x.moveTo(W / 2, H - 4); x.lineTo(W / 2 - 8, H - 17); x.lineTo(W / 2 + 8, H - 17); x.closePath(); x.fill();
  x.globalCompositeOperation = 'destination-in';
  const grd = x.createLinearGradient(0, 0, W, 0);
  grd.addColorStop(0, 'rgba(0,0,0,0)'); grd.addColorStop(0.13, 'rgba(0,0,0,1)');
  grd.addColorStop(0.87, 'rgba(0,0,0,1)'); grd.addColorStop(1, 'rgba(0,0,0,0)');
  x.fillStyle = grd; x.fillRect(0, 0, W, H);
  x.globalCompositeOperation = 'source-over';
}

/* ---------- 战斗主更新（缩圈 / 对手 / 子弹 / 补给 / 灯光 / HUD 节流） ---------- */
function updateGameBattle(dt, t) {
  const g = game, p = g.player, u = g.ui;
  if (g.blastLightT > 0) {
    g.blastLightT = Math.max(0, g.blastLightT - dt);
    const k = g.blastLightT / 0.38;
    if (g.blastLight) g.blastLight.intensity = 300 * k * k;
  } else if (g.blastLight && g.blastLight.intensity !== 0) g.blastLight.intensity = 0;
  updateDmgSites(dt, t);
  updateGameSections(dt);
  if (g.hurtFlash > 0) g.hurtFlash = Math.max(0, g.hurtFlash - dt * 2.2);
  if (u && u.hurtFx) u.hurtFx.style.opacity = String(clamp(g.hurtFlash * 0.85, 0, 1));
  g.hudAccum -= dt;
  if (g.hudAccum <= 0) {
    g.hudAccum = 0.08;
    updateGameHud();
    g.compassAccum -= 0.08;
    if (g.compassAccum <= 0) { g.compassAccum = 0.08; drawGameCompass(); }
    if (u && u.questText) {
      let txt;
      const ab = g.aimBuilding;
      if (ab && ab.maxHp) {
        const need = Math.max(1, Math.ceil(ab.hp / GAME_ROCKET_DMG));
        txt = `瞄准 ${ab.name} · 结构 ${Math.round(ab.hp / ab.maxHp * 100)}% · 单发局部坍塌（整体约需 ${need} 发）`;
      } else {
        txt = `自由爆破模式 · 已局部坍塌 ${g.sectionCount || 0} 处 · 已整体拆毁 ${g.destroyed || 0} 栋 · 金色徽章可补给火箭弹`;
      }
      if (u.questText.textContent !== txt) u.questText.textContent = txt;
    }
  }
}
/* ------------------------------ 音效（WebAudio 合成） ------------------------------ */
function ensureGameAudio() {
  if (game.audioCtx) { if (game.audioCtx.state === 'suspended') game.audioCtx.resume().catch(() => {}); return; }
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) game.audioCtx = new AC();
  } catch (e) { game.audioCtx = null; }
}

function gameTone(freq, start, dur, type = 'sine', vol = 0.05) {
  if (!game.sound || !game.audioCtx) return;
  const ctx = game.audioCtx, t0 = ctx.currentTime + start;
  const osc = ctx.createOscillator(), gn = ctx.createGain();
  osc.type = type; osc.frequency.setValueAtTime(freq, t0);
  gn.gain.setValueAtTime(0.0001, t0);
  gn.gain.exponentialRampToValueAtTime(vol, t0 + 0.02);
  gn.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(gn); gn.connect(ctx.destination);
  osc.start(t0); osc.stop(t0 + dur + 0.04);
}

function playCollectSound(n) {
  ensureGameAudio();
  const scale = [523.25, 587.33, 659.25, 783.99, 880, 987.77, 1046.5, 1174.66];
  const base = scale[Math.min(n - 1, scale.length - 1)];
  gameTone(base, 0, 0.22, 'triangle', 0.06);
  gameTone(base * 1.25, 0.075, 0.24, 'triangle', 0.05);
  gameTone(base * 1.5, 0.15, 0.3, 'sine', 0.045);
}
function playJumpSound() {
  if (!game.sound || !game.audioCtx) return;
  const ctx = game.audioCtx, t0 = ctx.currentTime;
  const osc = ctx.createOscillator(), gn = ctx.createGain();
  osc.type = 'sine'; osc.frequency.setValueAtTime(240, t0); osc.frequency.exponentialRampToValueAtTime(520, t0 + 0.14);
  gn.gain.setValueAtTime(0.0001, t0); gn.gain.exponentialRampToValueAtTime(0.035, t0 + 0.02); gn.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.17);
  osc.connect(gn); gn.connect(ctx.destination); osc.start(t0); osc.stop(t0 + 0.2);
}
function playWinSound() {
  ensureGameAudio();
  [523.25, 659.25, 783.99, 1046.5, 1318.5, 1568].forEach((f, i) => gameTone(f, i * 0.11, 0.42, i % 2 ? 'triangle' : 'sine', 0.055));
  gameTone(261.63, 0, 0.7, 'sine', 0.035);
}

function ensureGameNoise() {
  if (game.noiseBuf || !game.audioCtx) return;
  const ctx = game.audioCtx, len = Math.floor(ctx.sampleRate * 1.4);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  game.noiseBuf = buf;
}
function playRocketSound() {
  if (!game.sound || !game.audioCtx) return;
  const ctx = game.audioCtx; ensureGameNoise();
  const t0 = ctx.currentTime;
  try {
    const osc = ctx.createOscillator(), og = ctx.createGain();
    osc.type = 'sine'; osc.frequency.setValueAtTime(150, t0); osc.frequency.exponentialRampToValueAtTime(46, t0 + 0.28);
    og.gain.setValueAtTime(0.0001, t0); og.gain.exponentialRampToValueAtTime(0.16, t0 + 0.02); og.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.36);
    osc.connect(og); og.connect(ctx.destination); osc.start(t0); osc.stop(t0 + 0.4);
    const src = ctx.createBufferSource(); src.buffer = game.noiseBuf;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.setValueAtTime(1400, t0); bp.frequency.exponentialRampToValueAtTime(260, t0 + 0.45); bp.Q.value = 0.9;
    const ng = ctx.createGain(); ng.gain.setValueAtTime(0.0001, t0); ng.gain.exponentialRampToValueAtTime(0.12, t0 + 0.03); ng.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.52);
    src.connect(bp); bp.connect(ng); ng.connect(ctx.destination); src.start(t0); src.stop(t0 + 0.55);
  } catch (e) { /* ignore audio errors */ }
}
function playExplosionSound(scale = 1, vol = 1) {
  if (!game.sound || !game.audioCtx) return;
  const ctx = game.audioCtx; ensureGameNoise();
  const t0 = ctx.currentTime, sc = clamp(scale, 0.7, 2);
  try {
    const src = ctx.createBufferSource(); src.buffer = game.noiseBuf;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(1000, t0); lp.frequency.exponentialRampToValueAtTime(110, t0 + 0.9);
    const ng = ctx.createGain(); ng.gain.setValueAtTime(0.0001, t0); ng.gain.exponentialRampToValueAtTime(0.22 * vol * sc, t0 + 0.015); ng.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.15);
    src.connect(lp); lp.connect(ng); ng.connect(ctx.destination); src.start(t0); src.stop(t0 + 1.2);
    const osc = ctx.createOscillator(), og = ctx.createGain();
    osc.type = 'sine'; osc.frequency.setValueAtTime(92, t0); osc.frequency.exponentialRampToValueAtTime(30, t0 + 0.55);
    og.gain.setValueAtTime(0.0001, t0); og.gain.exponentialRampToValueAtTime(0.24 * vol * sc, t0 + 0.02); og.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.8);
    osc.connect(og); og.connect(ctx.destination); osc.start(t0); osc.stop(t0 + 0.85);
  } catch (e) { /* ignore audio errors */ }
}
function playCollapseSound() {
  if (!game.sound || !game.audioCtx) return;
  const ctx = game.audioCtx; ensureGameNoise();
  const t0 = ctx.currentTime + 0.12;
  try {
    const src = ctx.createBufferSource(); src.buffer = game.noiseBuf; src.playbackRate.value = 0.55;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(240, t0); lp.frequency.exponentialRampToValueAtTime(70, t0 + 1.2);
    const ng = ctx.createGain(); ng.gain.setValueAtTime(0.0001, t0); ng.gain.exponentialRampToValueAtTime(0.18, t0 + 0.12); ng.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.3);
    src.connect(lp); lp.connect(ng); ng.connect(ctx.destination); src.start(t0); src.stop(t0 + 1.35);
  } catch (e) { /* ignore audio errors */ }
}

/* ------------------------------ 界面辅助 ------------------------------ */
function fmtGameTime(s) {
  s = Math.max(0, Math.floor(s));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
function fmtGameDist(m) {
  return m >= 1000 ? (m / 1000).toFixed(2) + ' km' : Math.round(m) + ' m';
}

function showGameNotice(title, sub, dur = 3200) {
  const u = game.ui; if (!u || !u.notice) return;
  game.noticeTimers.forEach(t => clearTimeout(t));
  game.noticeTimers = [];
  u.gnTitle.textContent = title;
  u.gnSub.textContent = sub || '';
  u.gnSub.style.display = sub ? '' : 'none';
  u.notice.classList.remove('hidden');
  requestAnimationFrame(() => u.notice.classList.add('show'));
  game.noticeTimers.push(setTimeout(() => {
    u.notice.classList.remove('show');
    game.noticeTimers.push(setTimeout(() => u.notice.classList.add('hidden'), 340));
  }, dur));
}
function hideGameNotice() {
  const u = game.ui; if (!u || !u.notice) return;
  game.noticeTimers.forEach(t => clearTimeout(t));
  game.noticeTimers = [];
  u.notice.classList.remove('show');
  u.notice.classList.add('hidden');
}

function updateGameHudInit() {
  const u = game.ui; if (!u) return;
  updateGameHud();
}
function updateGameHud() {
  const u = game.ui; if (!u) return;
  if (u.sections) u.sections.textContent = String(game.sectionCount || 0);
  if (u.time) u.time.textContent = fmtGameTime(game.time);
  if (u.destroyed) u.destroyed.textContent = String(game.destroyed || 0);
  if (u.hpFill) {
    const pct = clamp((game.hp / (game.maxHp || 100)) * 100, 0, 100);
    u.hpFill.style.width = pct + '%';
    if (u.hpFill.parentElement) u.hpFill.parentElement.classList.toggle('low', game.hp <= 35);
  }
  if (u.hpText) u.hpText.textContent = `${Math.max(0, Math.ceil(game.hp))} / ${game.maxHp || 100}`;
  if (u.armorFill) u.armorFill.style.width = clamp(game.armor || 0, 0, 100) + '%';
  if (u.armorText) u.armorText.textContent = String(Math.round(game.armor || 0));
  if (u.ammo) {
    u.ammo.textContent = String(game.ammo);
    if (u.ammoWrap) u.ammoWrap.classList.toggle('empty', game.ammo <= 0);
  }
}

/* ------------------------------ 状态重置 / 开始 / 退出 ------------------------------ */
function failGamePointerLock() {
  const g = game;
  if (g._lockFailHandled) return;
  g._lockFailHandled = true;
  g.lockFailed = true;
  // 若刚才是点击画面尝试锁定时失败，退化为“点击即开火”
  if (performance.now() - (g._lockReqAt || -9e9) < 900) tryFireRocket();
}

function requestGamePointerLock() {
  const g = game;
  if (!g.active || g.winOpen || g.intro < 1) return false;
  if (!canvas.requestPointerLock || g.lockFailed) return false;
  try {
    g._lockReqAt = performance.now();
    g._lockFailHandled = false;
    const reqAt = g._lockReqAt;
    const p = canvas.requestPointerLock();
    if (p && typeof p.catch === 'function') p.catch(() => failGamePointerLock());
    // 某些环境（无头浏览器/权限被拒）既不成功也不报错，超时后降级
    setTimeout(() => {
      if (g.active && !g.winOpen && g._lockReqAt === reqAt && document.pointerLockElement !== canvas) failGamePointerLock();
    }, 480);
    return true;
  } catch (e) { failGamePointerLock(); return false; }
}

function releaseGamePointer() {
  if (document.pointerLockElement === canvas && document.exitPointerLock) document.exitPointerLock();
  game.look.locked = false;
  game.zoom = false;
  document.body.classList.remove('fps-locked');
}

function lookGame(dx, dy, sens = 0.0021) {
  const g = game;
  if (!g.active || g.winOpen) return;
  const L = g.look;
  L.yaw -= dx * sens;
  L.pitch = clamp(L.pitch - dy * sens, -1.22, 1.42);
  if (L.yaw > Math.PI) L.yaw -= TAU;
  else if (L.yaw < -Math.PI) L.yaw += TAU;
}

/* 越肩 FPS 机位：肩部锚点 + 沿视线反向的弹簧臂；俯仰无限制（仅受地面/建筑与 pitch 夹取保护） */
function getGameCameraPose(outPos, outTarget) {
  const g = game, p = g.player, L = g.look;
  const a = getGameViewAngles();
  const cp = Math.cos(a.pitch);
  _gameViewDir.set(Math.sin(a.yaw) * cp, Math.sin(a.pitch), Math.cos(a.yaw) * cp);
  _gameRight.set(-Math.cos(a.yaw), 0, Math.sin(a.yaw));
  const shoulder = 0.72, pivotY = 1.76;
  const tx = p.x + _gameRight.x * shoulder, ty = p.y + pivotY, tz = p.z + _gameRight.z * shoulder;
  const wantDist = g.zoom ? 4.8 : 5.4;
  let dist = wantDist;
  // 弹簧臂只对建筑做遮挡收缩；地面用“抬高机位”处理，这样抬头看天时镜头不会贴到后背
  const steps = 16;
  for (let i = 1; i <= steps; i++) {
    const d = wantDist * i / steps;
    const cx = tx - _gameViewDir.x * d, cy = ty - _gameViewDir.y * d, cz = tz - _gameViewDir.z * d;
    if (cameraInsideGameSolid(cx, cz, 0.45)) { dist = Math.max(0.78, wantDist * (i - 1) / steps); break; }
  }
  let cx = tx - _gameViewDir.x * dist, cy = ty - _gameViewDir.y * dist, cz = tz - _gameViewDir.z * dist;
  const minY = ziboGroundY(cx, cz) + 0.34;
  if (cy < minY) cy = minY;
  outPos.set(cx, cy, cz);
  // 视线方向始终等于准星方向；即使机位被地面抬高，也沿同一方向看向远处
  outTarget.set(cx + _gameViewDir.x * 30, cy + _gameViewDir.y * 30, cz + _gameViewDir.z * 30);
  return dist;
}

function resetGameState() {
  const g = game, p = g.player, start = GAME_START;
  restoreGameBuildings();
  clearGameFx();
  resetBattleState();
  g.cooldown = 0; g.reloadT = 0; g.recoil = 0; g.shake = 0; g.faceLock = 0;
  g.kickPitch = 0; g.kickYaw = 0; g.zoom = false; g.winOrbit = 0;
  g.look.yaw = start.yaw; g.look.pitch = -0.08; g.look.locked = false;
  g.aimAccum = 0; g.aimBuilding = null; g.aimDist = 0; g.aimText = '';
  p.x = start.x; p.z = start.z; p.y = gameGroundY(start.x, start.z) + GAME_LIFT;
  p.vx = 0; p.vz = 0; p.vy = 0; p.yaw = start.yaw; p.onGround = true; p.walkPhase = 0; p.moveAmt = 0; p.landT = 0; p.coyote = 0; p.sprint = false;
  g.time = 0; g.distance = 0; g.collected = 0; g.won = false; g.winOpen = false; g.winTimer = 0; g.result = null;
  document.body.classList.remove('win-open');
  g.keys = Object.create(null); g.joyX = 0; g.joyY = 0; g.joyId = null; g.sprintTouch = false; g.jumpQueued = false;
  g.questAccum = 0; g.nearest = null; g.nearestDist = 0;
  for (const o of g.orbs) { o.collected = false; o.anim = 0; o.respawnT = 0; o.obj.visible = true; o.obj.scale.setScalar(1); o.obj.position.set(o.x, o.baseY, o.z); }
  if (g.chute) g.chute.visible = false;
  if (g.ui) {
    if (g.ui.win) { g.ui.win.classList.add('hidden'); g.ui.win.setAttribute('aria-hidden', 'true'); g.ui.win.classList.remove('lose'); }
    if (g.ui.joyKnob) g.ui.joyKnob.style.transform = '';
    if (g.ui.btnSprint) g.ui.btnSprint.classList.remove('hold');
    if (g.ui.btnFire) g.ui.btnFire.classList.remove('cooling');
    if (g.ui.aim) g.ui.aim.classList.remove('locked');
    if (g.ui.crosshair) g.ui.crosshair.classList.remove('locked');
    if (g.ui.aimText) g.ui.aimText.textContent = 'RPG-7 就绪 · 左键 / F 发射';
    if (g.ui.hurtFx) g.ui.hurtFx.style.opacity = '0';
    if (g.ui.hitMark) g.ui.hitMark.classList.remove('show', 'kill');
    updateGameHud();
  }
  if (g.avatar) {
    const a = g.avatar;
    a.group.position.set(p.x, p.y, p.z); a.group.rotation.y = p.yaw; a.group.visible = true;
    if (a.turn !== undefined) a.turn = 0;
    a.body.position.set(0, 0, 0); a.body.rotation.set(0, 0, 0); a.body.scale.set(1, 1, 1);
    a.legL.rotation.x = 0; a.legR.rotation.x = 0;
    if (a.armBase) { a.armL.rotation.copy(a.armBase.armL); a.armR.rotation.copy(a.armBase.armR); }
    a.head.rotation.set(0, 0, 0);
    if (a.eyes) { a.eyes[0].scale.y = 1; a.eyes[1].scale.y = 1; }
    if (a.launcher) {
      a.launcher.position.copy(a.launcherBase);
      a.launcher.rotation.set(-0.06, 0.07, 0.035);
      const w = a.launcher.userData.warhead;
      if (w) { w.visible = true; w.scale.setScalar(1); }
    }
  }
  if (g.ringFx) {
    g.ringFx.visible = true;
    g.ringFx.position.set(p.x, gameGroundY(p.x, p.z) + GAME_LIFT + 0.035, p.z);
    g.ringFx.scale.setScalar(1);
  }
}

function resetGame(useIntro = false) {
  // 自由爆破模式：不再播放跳伞过场，直接从北门外的鲁泰大道人行道出发
  resetGameState();
  const g = game, p = g.player, start = GAME_START;
  g.jump = null;
  g.intro = 1; g.introDur = 0;
  p.x = start.x; p.z = start.z; p.y = gameGroundY(start.x, start.z) + GAME_LIFT;
  p.vx = 0; p.vz = 0; p.vy = 0; p.onGround = true; p.landT = 0; p.yaw = start.yaw;
  g.look.yaw = start.yaw; g.look.pitch = -0.07; g.look.locked = false;
  controls.enabled = false;
  if (g.chute) g.chute.visible = false;
  if (g.ringFx) { g.ringFx.visible = true; g.ringFx.position.set(p.x, gameGroundY(p.x, p.z) + GAME_LIFT + 0.035, p.z); }
  if (g.avatar) {
    const a = g.avatar;
    a.group.position.set(p.x, p.y, p.z); a.group.rotation.y = p.yaw; a.group.visible = true;
    if (a.turn !== undefined) a.turn = 0;
    a.body.position.set(0, 0, 0); a.body.rotation.set(0, 0, 0); a.body.scale.set(1, 1, 1);
    if (a.launcher) { const w = a.launcher.userData.warhead; if (w) { w.visible = true; w.scale.setScalar(1); } }
  }
  updateGameCamera(0.016);
  updateGameHud();
}

function startGame() {
  if (game.active || !game.ready) return;
  if (state.touring) stopTour(false, true);
  closeSidebar(); closeDetail(); closeModal();
  if (state.campus !== 'zibo') switchCampus('zibo', true);
  clearSelection();
  cameraAnim = null;
  ensureGameAudio();

  game.active = true;
  game.lockFailed = false; game.lastUnlockAt = -9999;
  document.body.classList.add('game-mode');
  game.root.visible = true; game.ringFx.visible = true;
  if (game.fxRoot) game.fxRoot.visible = true;
  game.ui.hud.classList.remove('hidden');

  if (!game.savedOrbit) {
    game.savedOrbit = {
      minDistance: controls.minDistance, maxDistance: controls.maxDistance,
      minPolarAngle: controls.minPolarAngle, maxPolarAngle: controls.maxPolarAngle,
      enablePan: controls.enablePan, rotateSpeed: controls.rotateSpeed,
      fov: camera.fov, near: camera.near
    };
  }
  controls.enabled = false;
  controls.enablePan = false;
  camera.fov = 64; camera.near = 0.25; camera.updateProjectionMatrix();

  resetGame(false);
  showGameNotice('奶娃出击 · 校园爆破开始！', '从北门外的鲁泰大道出发：WASD 移动、Shift 冲刺、空格跳跃，鼠标（点击画面锁定或直接拖动）360° 环视并抬头低头；左键 / F 发射 RPG-7。火箭命中建筑的哪一部分，哪一部分就会像现实里一样局部坍塌，其余楼体保持站立；累计多发后整栋才会失稳。', 5200);
}

function exitGame(silent = false) {
  if (!game.active) return;
  releaseGamePointer();
  game.active = false;
  game.keys = Object.create(null); game.joyX = 0; game.joyY = 0; game.joyId = null; game.sprintTouch = false; game.jumpQueued = false; game.zoom = false;
  game.winOpen = false;
  document.body.classList.remove('game-mode', 'win-open', 'fps-locked');
  if (game.ui) {
    game.ui.hud.classList.add('hidden');
    if (game.ui.win) { game.ui.win.classList.add('hidden'); game.ui.win.setAttribute('aria-hidden', 'true'); }
  }
  hideGameNotice();
  restoreGameBuildings();
  clearGameFx();
  teardownGameBattle();
  game.result = null; game.intro = 1; game.winTimer = 0; game.won = false;
  game.shake = 0; game.recoil = 0; game.cooldown = 0; game.reloadT = 0; game.faceLock = 0;
  game.kickPitch = 0; game.kickYaw = 0;
  if (game.aimMarker) game.aimMarker.visible = false;
  if (game.root) game.root.visible = false;
  if (game.ringFx) game.ringFx.visible = false;
  if (game.fxRoot) game.fxRoot.visible = false;
  camerasCleanupGameOrbit();
  cameraAnim = null;
  const campus = activeCampus || campuses.zibo;
  if (campus) {
    setDockActive('overview');
    flyTo(campus.home.cam, campus.home.target, reducedMotion ? 0.5 : 1.15);
  }
  if (!silent) showToast('已退出小游戏 · 回到校园导览', 2000);
}

function camerasCleanupGameOrbit() {
  const s = game.savedOrbit;
  controls.enabled = true;
  if (s) {
    controls.minDistance = s.minDistance; controls.maxDistance = s.maxDistance;
    controls.minPolarAngle = s.minPolarAngle; controls.maxPolarAngle = s.maxPolarAngle;
    controls.enablePan = s.enablePan; controls.rotateSpeed = s.rotateSpeed;
    camera.fov = s.fov; camera.near = s.near;
  } else {
    controls.minDistance = 32; controls.maxDistance = 1500;
    controls.minPolarAngle = 0.1; controls.maxPolarAngle = Math.PI / 2 - 0.035;
    controls.enablePan = true; controls.rotateSpeed = 0.55;
    camera.fov = 40; camera.near = 1.5;
  }
  camera.updateProjectionMatrix();
}

function openGameWin() {
  // 自由爆破模式没有淘汰与胜负结算，保留空实现避免旧接口误触发
}
function closeGameWin(continueRoam = true) {
  game.winOpen = false; game.winOrbit = 0;
  document.body.classList.remove('win-open');
  if (game.ui && game.ui.win) { game.ui.win.classList.add('hidden'); game.ui.win.setAttribute('aria-hidden', 'true'); }
  if (continueRoam) exitGame();
}
function gameEscape() {
  if (!game.active) return;
  if (document.pointerLockElement === canvas) { releaseGamePointer(); return; }
  if (game.winOpen) closeGameWin(true);
  else exitGame();
}

/* ------------------------------ 收集与反馈 ------------------------------ */
function collectGameOrb(o) {
  if (o.collected) return;
  o.collected = true; o.anim = 0.42; o.respawnT = 30;
  game.collected++;
  game.ammo = Math.min(game.maxAmmo, game.ammo + 4);
  updateGameHud();
  const pos = new THREE.Vector3(o.x, o.baseY, o.z);
  makeBurst(pos);
  playCollectSound(4);
  showGameNotice(`补给点 · ${o.name}`, `已拾取：火箭弹 +4（约 30 秒后刷新）。${o.fact || ''}`, 3000);
  showGameFeed(`拾取补给点 <b>${o.name}</b>：火箭弹 +4`);
  game.questAccum = 0;
}

/* ------------------------------ 小地图 ------------------------------ */
const GAME_MAP_BOUNDS = { x0: -496, x1: 466, z0: -382, z1: 345 };
function drawGameMap() {
  const u = game.ui; if (!u || !u.map) return;
  const cv = u.map, x = cv.getContext('2d');
  const W = cv.width, H = cv.height;
  const sx = W / (GAME_MAP_BOUNDS.x1 - GAME_MAP_BOUNDS.x0), sz = H / (GAME_MAP_BOUNDS.z1 - GAME_MAP_BOUNDS.z0);
  const mx = wx => (wx - GAME_MAP_BOUNDS.x0) * sx;
  const mz = wz => (wz - GAME_MAP_BOUNDS.z0) * sz;
  x.clearRect(0, 0, W, H);
  x.fillStyle = 'rgba(8, 25, 17, 0.86)';
  x.fillRect(0, 0, W, H);

  const poly = (pts, fill, stroke, lw = 2) => {
    x.beginPath();
    pts.forEach((p, i) => { i ? x.lineTo(mx(p[0]), mz(p[1])) : x.moveTo(mx(p[0]), mz(p[1])); });
    x.closePath();
    if (fill) { x.fillStyle = fill; x.fill(); }
    if (stroke) { x.strokeStyle = stroke; x.lineWidth = lw; x.stroke(); }
  };
  poly(ZIBO_BOUNDARY, 'rgba(73, 124, 86, 0.58)', 'rgba(226, 244, 231, 0.38)', 2.2);

  // 道路
  const roads = (campuses.zibo && campuses.zibo.roads) || [];
  x.lineJoin = 'round'; x.lineCap = 'round';
  for (const rd of roads) {
    if (!rd.pts || rd.pts.length < 2) continue;
    x.beginPath();
    rd.pts.forEach((p, i) => { i ? x.lineTo(mx(p[0]), mz(p[1])) : x.moveTo(mx(p[0]), mz(p[1])); });
    x.strokeStyle = 'rgba(235, 228, 208, 0.3)';
    x.lineWidth = Math.max(2, rd.w * sx * 0.7);
    x.stroke();
  }

  // 湖与山
  poly(ZIBO_LAKE, '#3f84ab', 'rgba(200, 232, 246, 0.45)', 1.4);
  x.beginPath();
  x.arc(mx(ZIBO_HILL.x), mz(ZIBO_HILL.z), ZIBO_HILL.r * sx, 0, TAU);
  x.fillStyle = 'rgba(126, 168, 98, 0.62)'; x.fill();

  // 建筑体块（被炸毁的建筑用暗橙色碎块范围表示）
  const solids = (campuses.zibo && campuses.zibo.solids) || [];
  for (const e of solids) {
    if (e.r) {
      x.fillStyle = 'rgba(247, 242, 226, 0.4)';
      x.beginPath(); x.arc(mx(e.x), mz(e.z), Math.max(2, e.r * sx), 0, TAU); x.fill();
    } else if (e.destroyed) {
      x.fillStyle = 'rgba(214, 146, 88, 0.72)';
      x.fillRect(mx(e.x - e.w * 0.36), mz(e.z - e.d * 0.36), Math.max(2.5, e.w * 0.72 * sx), Math.max(2.5, e.d * 0.72 * sz));
    } else {
      x.fillStyle = 'rgba(247, 242, 226, 0.4)';
      x.fillRect(mx(e.x - e.w / 2), mz(e.z - e.d / 2), Math.max(2, e.w * sx), Math.max(2, e.d * sz));
    }
  }

  // 信号区（蓝圈外为危险区）与下一安全区白圈
  const z = game.zone;
  if (z && game.intro >= 1) {
    x.save();
    x.beginPath();
    x.rect(0, 0, W, H);
    x.arc(mx(z.cx), mz(z.cz), Math.max(1, z.r * sx), 0, TAU, true);
    x.fillStyle = 'rgba(38, 96, 200, 0.24)';
    x.fill('evenodd');
    x.restore();
    x.beginPath(); x.arc(mx(z.cx), mz(z.cz), Math.max(1, z.r * sx), 0, TAU);
    x.strokeStyle = '#58a6ff'; x.lineWidth = 2.4; x.stroke();
    if (!z.done && z.state === 'wait' && !game.result) {
      x.save(); x.setLineDash([5, 4]);
      x.beginPath(); x.arc(mx(z.nextCx), mz(z.nextCz), Math.max(1, z.nextR * sx), 0, TAU);
      x.strokeStyle = 'rgba(255,255,255,.94)'; x.lineWidth = 1.8; x.stroke();
      x.restore();
    }
  }

  // 补给箱 / 空投
  if (game.pickups) {
    for (const pk of game.pickups) {
      const px = mx(pk.x), py = mz(pk.z);
      x.fillStyle = pk.type === 'ammo' ? '#ffd166' : '#7fe89a';
      x.beginPath(); x.arc(px, py, 3.0, 0, TAU); x.fill();
      x.lineWidth = 1; x.strokeStyle = 'rgba(10,20,14,.8)'; x.stroke();
    }
  }
  if (game.airdrop) {
    const ad = game.airdrop, ax = mx(ad.x), ay = mz(ad.z);
    const pulse = 6.5 + Math.sin(clock.elapsedTime * 6) * 1.8;
    x.beginPath(); x.arc(ax, ay, pulse, 0, TAU);
    x.strokeStyle = 'rgba(255, 156, 60, 0.9)'; x.lineWidth = 2; x.stroke();
    x.fillStyle = '#ff9c3c'; x.fillRect(ax - 3.5, ay - 3.5, 7, 7);
  }
  // 最近开火的对手（红色圆点）
  if (game.bots) {
    for (const bot of game.bots) {
      if (!bot.alive) continue;
      const recentFire = clock.elapsedTime - (bot.lastShot || -99) < 3.2;
      if (!recentFire && bot.state !== 'fight') continue;
      if (!recentFire) continue;
      x.beginPath(); x.arc(mx(bot.x), mz(bot.z), 3.4, 0, TAU);
      x.fillStyle = '#ff5d4d'; x.fill();
      x.lineWidth = 1.2; x.strokeStyle = 'rgba(255,255,255,.85)'; x.stroke();
    }
  }

  // 瞄准虚线
  if (game.intro >= 1 && !game.winOpen && !game.result && game.aimPoint) {
    const pl = game.player, ax = mx(game.aimPoint.x), ay = mz(game.aimPoint.z);
    x.save();
    x.setLineDash(game.aimBuilding ? [5, 3] : [3, 4]);
    x.strokeStyle = game.aimBuilding ? 'rgba(255, 120, 66, 0.95)' : 'rgba(255, 180, 105, 0.62)';
    x.lineWidth = game.aimBuilding ? 2 : 1.4;
    x.beginPath(); x.moveTo(mx(pl.x), mz(pl.z)); x.lineTo(ax, ay); x.stroke();
    x.restore();
    x.beginPath();
    x.arc(ax, ay, 4.2 + (game.aimBuilding ? Math.sin(clock.elapsedTime * 6) * 0.9 : 0), 0, TAU);
    x.fillStyle = game.aimBuilding ? '#ff6a3d' : 'rgba(255, 180, 105, 0.78)'; x.fill();
    x.lineWidth = 1.4; x.strokeStyle = 'rgba(255, 248, 232, 0.92)'; x.stroke();
  }

  // 徽章
  for (const o of game.orbs) {
    const px = mx(o.x), py = mz(o.z);
    if (o.collected) {
      x.beginPath(); x.arc(px, py, 3.2, 0, TAU);
      x.fillStyle = 'rgba(230, 240, 230, 0.32)'; x.fill();
      continue;
    }
    const isNear = game.nearest === o;
    if (isNear) {
      const pulse = 7 + (Math.sin(clock.elapsedTime * 5) * 0.5 + 0.5) * 5;
      x.beginPath(); x.arc(px, py, pulse, 0, TAU);
      x.strokeStyle = 'rgba(255, 221, 130, 0.7)'; x.lineWidth = 2; x.stroke();
    }
    x.beginPath(); x.arc(px, py, 4.6, 0, TAU);
    x.fillStyle = '#ffd467'; x.fill();
    x.lineWidth = 1.6; x.strokeStyle = 'rgba(255, 250, 225, 0.9)'; x.stroke();
  }

  // 玩家
  const p = game.player, px = mx(p.x), py = mz(p.z);
  const dirX = Math.sin(p.yaw), dirY = Math.cos(p.yaw);
  const perpX = -dirY, perpY = dirX;
  x.beginPath();
  x.moveTo(px + dirX * 12, py + dirY * 12);
  x.lineTo(px - dirX * 7 + perpX * 6.5, py - dirY * 7 + perpY * 6.5);
  x.lineTo(px - dirX * 3.5, py - dirY * 3.5);
  x.lineTo(px - dirX * 7 - perpX * 6.5, py - dirY * 7 - perpY * 6.5);
  x.closePath();
  x.fillStyle = '#ffffff'; x.fill();
  x.lineWidth = 2.4; x.strokeStyle = '#1b5a3c'; x.stroke();
}

/* ------------------------------ 角色动画 ------------------------------ */
function updateGameAvatar(dt, t) {
  const a = game.avatar, p = game.player;
  if (!a) return;
  if (game.intro < 1) {
    // 空降姿态：双手抓伞绳、双腿微屈、火箭筒背在身侧
    const sway = Math.sin(t * 1.9) * 0.05;
    a.group.position.set(p.x, p.y, p.z);
    a.group.rotation.y = p.yaw;
    a.body.position.set(0, 0, 0);
    a.body.scale.set(1, 1, 1);
    a.body.rotation.set(-0.14, 0, sway);
    a.legL.rotation.x = 0.42 + Math.sin(t * 2.4) * 0.1;
    a.legR.rotation.x = 0.18 - Math.sin(t * 2.4) * 0.1;
    if (a.armBase) {
      a.armL.rotation.set(-2.6, 0, a.armBase.armL.z - 0.42);
      a.armR.rotation.set(-2.6, 0, a.armBase.armR.z + 0.42);
    }
    if (a.launcher) a.launcher.rotation.x = -1.05;
    if (game.chute) {
      game.chute.position.set(p.x, p.y, p.z);
      game.chute.rotation.y = p.yaw;
      game.chute.rotation.x = Math.sin(t * 1.3) * 0.07;
      game.chute.rotation.z = Math.sin(t * 1.7) * 0.1;
    }
    return;
  }
  const sp = Math.hypot(p.vx, p.vz);
  p.walkPhase += sp * dt * 2.0;
  const targetMove = clamp(sp / 6.1, 0, 1.35);
  p.moveAmt += (targetMove - p.moveAmt) * (1 - Math.exp(-dt * 10));
  if (p.landT > 0) p.landT = Math.max(0, p.landT - dt);

  a.group.position.set(p.x, p.y, p.z);
  // 站定片刻后，奶娃会转过身面向镜头“看你”，走动 / 瞄准 / 开火时自动转回前方
  const idleLook = game.time > 0.8 && sp < 0.22 && p.onGround && !game.zoom && game.faceLock <= 0.01 && game.cooldown <= 0.02;
  const turnTarget = idleLook ? Math.PI : 0;
  a.turn = a.turn || 0;
  a.turn += (turnTarget - a.turn) * (1 - Math.exp(-dt * (idleLook ? 2.4 : (game.faceLock > 0.01 ? 26 : 10))));
  a.group.rotation.y = p.yaw + a.turn;
  const sw = Math.sin(p.walkPhase), sw2 = Math.sin(p.walkPhase * 2);
  const walk = p.moveAmt * (p.onGround ? 1 : 0.22);
  const air = p.onGround ? 0 : 1;
  const swing = 0.58 * walk;

  // 短腿交替迈步，空中收起
  a.legL.rotation.x = -sw * swing + air * 0.3;
  a.legR.rotation.x = sw * swing - air * 0.22;
  // 左臂自然摆动；右臂托着火箭筒，只做小幅缓冲
  if (a.armBase) {
    a.armL.rotation.x = a.armBase.armL.x + sw * 0.44 * walk + air * 0.26;
    a.armR.rotation.x = a.armBase.armR.x - sw * 0.12 * walk + air * 0.10;
    a.armL.rotation.z = a.armBase.armL.z - sw2 * 0.035 * walk + air * 0.06;
    a.armR.rotation.z = a.armBase.armR.z + sw2 * 0.022 * walk + air * 0.03;
  }

  const bob = Math.abs(sw) * 0.074 * p.moveAmt * (p.onGround ? 1 : 0) + Math.sin(t * 2.1) * 0.012;
  const squash = p.landT > 0 ? Math.sin(clamp(p.landT / 0.22, 0, 1) * Math.PI) : 0;
  const rec = clamp(game.recoil, 0, 1);
  a.body.position.set(0, bob - squash * 0.095, -0.12 * rec);
  a.body.scale.set(1 + squash * 0.075, 1 - squash * 0.13, 1 + squash * 0.075);
  a.body.rotation.x = clamp(sp * 0.011, 0, 0.075) + air * (p.vy < 0 ? 0.05 : -0.025) - 0.11 * rec;
  a.body.rotation.z = sw * 0.05 * walk + Math.sin(t * 1.6) * 0.012;

  // 火箭筒随视线抬头/低头俯仰，并叠加后坐
  if (a.launcher) {
    const pa = clamp(game.look.pitch + game.kickPitch, -0.95, 1.15);
    a.launcher.position.set(
      a.launcherBase.x + 0.02 * rec,
      a.launcherBase.y + 0.04 * rec + Math.sin(pa) * 0.055,
      a.launcherBase.z - 0.18 * rec + 0.04 * Math.cos(pa)
    );
    a.launcher.rotation.x = -0.06 - pa * 0.5 - 0.16 * rec;
    a.launcher.rotation.y = 0.07;
    a.launcher.rotation.z = 0.035;
  }

  // 眨眼
  if (a.eyes) {
    const ph = t % 4.1;
    const bl = ph < 0.095 ? 0.1 : 1;
    a.eyes[0].scale.y += (bl - a.eyes[0].scale.y) * Math.min(1, dt * 28);
    a.eyes[1].scale.y = a.eyes[0].scale.y;
  }
  // 脸部微微跟随俯仰（幅度很小，防止五官穿模）
  if (a.head) a.head.rotation.x = clamp((game.look.pitch + game.kickPitch) * 0.16, -0.16, 0.18) - clamp(sp * 0.005, 0, 0.045);

  // 地面投影与光圈
  const gy = gameGroundY(p.x, p.z) + GAME_LIFT + 0.035;
  game.ringFx.position.set(p.x, gy, p.z);
  const airH = Math.max(0, p.y - (gameGroundY(p.x, p.z) + GAME_LIFT));
  const f = clamp(1 - airH * 0.13, 0.55, 1);
  game.ringFx.scale.setScalar(f);
  game.ringFx.userData.ring.rotation.z = t * 0.5;
}

/* ------------------------------ 主更新 ------------------------------ */
function updateGameCamera(dt) {
  const g = game, p = g.player;
  if (g.winOpen) {
    // 胜利镜头：绕奶娃缓慢环绕
    g.winOrbit = (g.winOrbit || 0) + dt * 0.35;
    const oa = g.winOrbit + g.look.yaw;
    _gameCamPos.set(p.x + Math.sin(oa) * 7.4, p.y + 3.1, p.z + Math.cos(oa) * 7.4);
    _gameCamTgt.set(p.x, p.y + 1.25, p.z);
    camera.position.copy(_gameCamPos);
    controls.target.copy(_gameCamTgt);
    camera.lookAt(_gameCamTgt);
    return;
  }
  if (g.intro < 1) {
    // 跳伞机位：在奶娃后上方跟拍，把降落伞和校园尽收眼底
    const wob = Math.sin(clock.elapsedTime * 0.85) * 0.5;
    _gameCamPos.set(p.x + wob, p.y + 6.2, p.z - 8.8);
    _gameCamTgt.set(p.x, p.y + 4.3, p.z);
    camera.position.copy(_gameCamPos);
    controls.target.copy(_gameCamTgt);
    camera.lookAt(_gameCamTgt);
    const nf = camera.fov + (66 - camera.fov) * (1 - Math.exp(-dt * 4));
    if (Math.abs(nf - camera.fov) > 0.01) { camera.fov = nf; camera.updateProjectionMatrix(); }
    return;
  }
  getGameCameraPose(_gameCamPos, _gameCamTgt);
  // 行走头部起伏 + 落地缓冲下沉
  const sp = Math.hypot(p.vx, p.vz);
  const moving = p.onGround && sp > 0.4;
  const bob = moving ? Math.sin(p.walkPhase * 2) * 0.034 * clamp(sp / 6.1, 0, 1.25) : 0;
  const landDip = p.landT > 0 ? Math.sin(clamp(p.landT / 0.22, 0, 1) * Math.PI) * 0.13 : 0;
  _gameCamPos.y += bob - landDip;
  _gameCamTgt.y += bob * 0.55 - landDip * 0.4;
  camera.position.copy(_gameCamPos);
  controls.target.copy(_gameCamTgt);
  camera.lookAt(_gameCamTgt);
  // 爆炸/开火震动：同时抖动机位与视线，屏幕方向真实偏转
  if (g.shake > 0.002) {
    const s = g.shake * g.shake;
    camera.position.x += (Math.random() - 0.5) * s * 0.26;
    camera.position.y += (Math.random() - 0.5) * s * 0.2;
    camera.position.z += (Math.random() - 0.5) * s * 0.26;
    _gameCamTgt.x += (Math.random() - 0.5) * s * 2.6;
    _gameCamTgt.y += (Math.random() - 0.5) * s * 2.2;
    _gameCamTgt.z += (Math.random() - 0.5) * s * 2.6;
    camera.lookAt(_gameCamTgt);
  }
  // 冲刺轻微拉宽视野，右键开镜收窄
  const targetFov = g.zoom ? 40 : (p.sprint && sp > 8 ? 61 : 58);
  const nf = camera.fov + (targetFov - camera.fov) * (1 - Math.exp(-dt * 9));
  if (Math.abs(nf - camera.fov) > 0.01) { camera.fov = nf; camera.updateProjectionMatrix(); }
}

function updateGame(dt) {
  if (!game.active) return;
  const g = game, p = g.player, t = clock.elapsedTime;

  if (!g.winOpen && !g.result) {
    // 2) 输入与移动：方向以视线水平朝向为准（与抬头/低头无关）
    const k = g.keys;
    let ix = ((k.KeyD || k.ArrowRight) ? 1 : 0) - ((k.KeyA || k.ArrowLeft) ? 1 : 0) + g.joyX;
    let iy = ((k.KeyW || k.ArrowUp) ? 1 : 0) - ((k.KeyS || k.ArrowDown) ? 1 : 0) + g.joyY;
    const inLen = Math.hypot(ix, iy);
    if (inLen > 1) { ix /= inLen; iy /= inLen; }
    const hasInput = inLen > 0.08;
    const sprint = hasInput && (k.ShiftLeft || k.ShiftRight || g.sprintTouch);
    p.sprint = sprint;
    const viewYaw = g.look.yaw + g.kickYaw;
    const fx = Math.sin(viewYaw), fz = Math.cos(viewYaw);
    const rx = -fz, rz = fx;
    const speed = sprint ? 10.4 : 6.1;
    const dvx = (fx * iy + rx * ix) * speed, dvz = (fz * iy + rz * ix) * speed;
    // 真实惯性：地面有加减速过程，空中操控大幅减弱并保留动量
    const acc = p.onGround ? (hasInput ? 11.5 : 9.2) : (hasInput ? 2.7 : 0.4);
    const a = 1 - Math.exp(-acc * dt);
    p.vx += (dvx - p.vx) * a;
    p.vz += (dvz - p.vz) * a;
    const hsp = Math.hypot(p.vx, p.vz);
    if (hsp > 16.5) { p.vx *= 16.5 / hsp; p.vz *= 16.5 / hsp; }

    // 角色始终朝向视线方向（左右平移时也面向准星）
    let dyw = viewYaw - p.yaw;
    while (dyw > Math.PI) dyw -= TAU;
    while (dyw < -Math.PI) dyw += TAU;
    p.yaw += dyw * (1 - Math.exp(-dt * 16));

    // 土狼时间 + 落地前起跳缓冲
    if (p.onGround) p.coyote = 0.11; else p.coyote = Math.max(0, p.coyote - dt);
    if (g.jumpQueued) {
      if (p.onGround || p.coyote > 0) {
        p.vy = 8.6; p.onGround = false; p.coyote = 0;
        p.vx *= 0.92; p.vz *= 0.92;
        playJumpSound();
      }
      g.jumpQueued = false;
    }

    // 分轴碰撞（贴墙时可沿墙滑动）
    const ox = p.x, oz = p.z;
    const stepX = p.vx * dt, stepZ = p.vz * dt;
    if (Math.abs(stepX) > 1e-5) {
      if (!gameBlocked(p.x + stepX, p.z, GAME_PLAYER_R)) p.x += stepX; else p.vx *= -0.12;
    }
    if (Math.abs(stepZ) > 1e-5) {
      if (!gameBlocked(p.x, p.z + stepZ, GAME_PLAYER_R)) p.z += stepZ; else p.vz *= -0.12;
    }
    const B = GAME_MAP_BOUNDS;
    p.x = clamp(p.x, B.x0 + 2, B.x1 - 2);
    p.z = clamp(p.z, B.z0 + 2, B.z1 - 2);
    g.distance += Math.hypot(p.x - ox, p.z - oz) * 0.82;

    // 竖直物理：重力、落地缓冲与冲击震动
    const groundY = gameGroundY(p.x, p.z) + GAME_LIFT;
    if (p.onGround) {
      if (p.y > groundY + 0.35) p.onGround = false;
      else p.y = groundY;
    }
    if (!p.onGround) {
      p.vy = Math.max(-32, p.vy - 25 * dt);
      p.y += p.vy * dt;
      if (p.y <= groundY) {
        const impact = Math.abs(p.vy);
        p.y = groundY; p.vy = 0; p.onGround = true; p.landT = 0.22;
        if (impact > 3.2) g.shake = Math.min(0.8, Math.max(g.shake, clamp(impact / 24, 0.06, 0.32)));
      }
    }

    // 3) 收集补给点
    if (g.intro >= 1) {
      for (const o of g.orbs) {
        if (o.collected) continue;
        if (Math.hypot(p.x - o.x, p.z - o.z) < 2.35 && Math.abs((p.y + 1.2) - o.baseY) < 3.8) collectGameOrb(o);
      }
    }
    g.time += dt;
  }

  // 后坐力回正（指数衰减，连续开火有累积感）
  const kd = 1 - Math.exp(-dt * 10);
  g.kickPitch += (0 - g.kickPitch) * kd;
  g.kickYaw += (0 - g.kickYaw) * kd;

  // 4) 相机（先更新相机，后续武器射线/准星使用最新机位）
  updateGameCamera(dt);

  // 4.5) 火箭筒瞄准、火箭弹飞行与爆炸 / 建筑受损与倒塌
  updateGameWeapons(dt, t);

  // 4.8) 局部坍塌动画（楼板/墙板坠落、扬尘与废墟）与 HUD
  updateGameBattle(dt, t);

  // 5) 补给徽章漂浮 / 拾取消失 / 30 秒后刷新
  for (const o of g.orbs) {
    const ud = o.obj.userData;
    if (!o.collected) {
      o.obj.position.y = o.baseY + Math.sin(t * 2.1 + o.phase) * 0.16;
      ud.core.rotation.y = t * 1.5 + o.phase;
      ud.inner.rotation.y = -t * 2.2 + o.phase;
      ud.ringA.rotation.y = t * 1.15 + o.phase;
      ud.ringB.rotation.y = -t * 0.95 - o.phase;
      const pulse = 1 + Math.sin(t * 3.2 + o.phase) * 0.07;
      ud.glow.scale.set(2.15 * pulse, 2.15 * pulse, 1);
    } else {
      if (o.anim > 0) {
        o.anim = Math.max(0, o.anim - dt);
        const k = 1 - o.anim / 0.42;
        o.obj.scale.setScalar(1 + k * 1.7);
        o.obj.position.y = o.baseY + k * 1.9;
        if (o.anim <= 0) o.obj.visible = false;
      }
      if (o.respawnT > 0) {
        o.respawnT -= dt;
        if (o.respawnT <= 0) {
          o.collected = false; o.anim = 0; o.obj.visible = true;
          o.obj.scale.setScalar(1); o.obj.position.set(o.x, o.baseY, o.z);
          makeBurst(new THREE.Vector3(o.x, o.baseY, o.z));
          playCollectSound(3);
        }
      }
    }
  }
  for (let i = g.bursts.length - 1; i >= 0; i--) {
    const b = g.bursts[i];
    b.life += dt;
    const k = b.life / b.dur;
    if (k >= 1) {
      g.root.remove(b.pts); b.geo.dispose(); b.mat.dispose();
      g.bursts.splice(i, 1);
      continue;
    }
    const pos = b.geo.attributes.position;
    for (let j = 0; j < b.vel.length; j++) {
      const v = b.vel[j];
      v.y -= (b.grav || 9.2) * dt;
      pos.array[j * 3] += v.x * dt; pos.array[j * 3 + 1] += v.y * dt; pos.array[j * 3 + 2] += v.z * dt;
    }
    pos.needsUpdate = true;
    b.mat.opacity = 1 - k;
    b.mat.size = (b.size || 0.44) * (1 - k * 0.45);
  }

  // 7) 角色动画、最近补给点（用于小地图高亮）与小地图
  updateGameAvatar(dt, t);
  g.questAccum -= dt;
  if (g.questAccum <= 0) {
    g.questAccum = 0.2;
    let best = null, bd = Infinity;
    for (const o of g.orbs) {
      if (o.collected) continue;
      const d = Math.hypot(p.x - o.x, p.z - o.z);
      if (d < bd) { bd = d; best = o; }
    }
    g.nearest = best; g.nearestDist = bd;
  }
  drawGameMap();
}

/* 相机更新后处理：避免镜头钻进建筑或地面以下 */
function cameraInsideGameSolid(x, z, pad) {
  const solids = (campuses.zibo && campuses.zibo.solids) || [];
  for (const e of solids) {
    if (e.destroyed) continue; // 已炸毁的建筑不再推挤镜头
    if (e.gate) { if (northGateBlocks(x, z, pad)) return true; continue; }
    if (e.r) {
      if (Math.hypot(x - e.x, z - e.z) < e.r + pad) return true;
    } else if (Math.abs(x - e.x) < e.w / 2 + pad && Math.abs(z - e.z) < e.d / 2 + pad) {
      if (e.enter) {
        if (enterableBlocked(x, z, pad, e.enter)) return true;
      } else {
        return true;
      }
    }
  }
  return false;
}
function postGameCamera(dt = 0.016) {
  if (!game.active) return;
  // 震动能量衰减；机位与视线的抖动已在 updateGameCamera 中施加
  if (game.shake > 0.002) game.shake = Math.max(0, game.shake - dt * 2.4);
  else game.shake = 0;
}

/* ------------------------------ 事件 ------------------------------ */
function clearGameInputs() {
  game.keys = Object.create(null);
  game.joyX = 0; game.joyY = 0; game.joyId = null; game.sprintTouch = false;
  game.zoom = false;
  if (game.ui) {
    if (game.ui.joyKnob) game.ui.joyKnob.style.transform = '';
    if (game.ui.btnSprint) game.ui.btnSprint.classList.remove('hold');
  }
}

function bindGameEvents() {
  const u = game.ui;

  // 开始 / 顶部按钮
  u.playBtn.addEventListener('click', () => { ensureGameAudio(); startGame(); });
  u.exitBtn.addEventListener('click', () => exitGame());
  u.resetBtn.addEventListener('click', () => {
    if (!game.active) return;
    resetGame(false); clearGameInputs();
    showGameNotice('已重新开始 · 校园已复原', '被轰塌的楼体、局部坍塌剖面、废墟与火箭弹全部重置，从北门外的鲁泰大道重新出发。', 2600);
  });
  u.soundBtn.addEventListener('click', () => {
    game.sound = !game.sound;
    u.soundBtn.textContent = game.sound ? '音效 开' : '音效 关';
    if (game.sound) { ensureGameAudio(); gameTone(659.25, 0, 0.12, 'sine', 0.04); }
  });

  // 键盘
  const GAME_KEYS = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight', 'Space'];
  window.addEventListener('keydown', e => {
    if (!game.active) return;
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (e.code === 'KeyR' && !e.repeat) {
      if (!game.winOpen) {
        resetGame(false); clearGameInputs();
        showGameNotice('已重新开始 · 校园已复原', '被轰塌的楼体、局部坍塌剖面、废墟与火箭弹全部重置，从北门外的鲁泰大道重新出发。', 2600);
      }
      e.preventDefault(); return;
    }
    if (e.code === 'KeyF' && !e.repeat) {
      if (!game.winOpen && !game.result) tryFireRocket();
      e.preventDefault(); return;
    }
    if (!GAME_KEYS.includes(e.code)) return;
    e.preventDefault();
    game.keys[e.code] = true;
    if (e.code === 'Space' && !e.repeat) game.jumpQueued = true;
  });
  window.addEventListener('keyup', e => {
    if (GAME_KEYS.includes(e.code)) game.keys[e.code] = false;
  });
  window.addEventListener('blur', clearGameInputs);

  // FPS 视角：鼠标锁定 + 鼠标/触屏拖动环视
  document.addEventListener('pointerlockchange', () => {
    const locked = document.pointerLockElement === canvas;
    game.look.locked = locked;
    game._lockFailHandled = true;
    if (locked) {
      game.lockFailed = false;
      document.body.classList.add('fps-locked');
      ensureGameAudio();
    } else {
      game.lastUnlockAt = performance.now();
      game.zoom = false;
      document.body.classList.remove('fps-locked');
    }
  });
  document.addEventListener('pointerlockerror', () => failGamePointerLock());
  document.addEventListener('mousemove', e => {
    if (!game.active || game.winOpen || game.intro < 1) return;
    if (document.pointerLockElement !== canvas) return;
    const mx = clamp(e.movementX || 0, -160, 160), my = clamp(e.movementY || 0, -160, 160);
    lookGame(mx, my, 0.0021);
  });
  document.addEventListener('mousedown', e => {
    if (!game.active || game.winOpen || game.intro < 1) return;
    if (document.pointerLockElement !== canvas) return;
    if (e.button === 0) { e.preventDefault(); if (!game.result) tryFireRocket(); }
    else if (e.button === 2) { e.preventDefault(); game.zoom = true; }
  });
  document.addEventListener('mouseup', e => {
    if (e.button === 2) game.zoom = false;
  });
  canvas.addEventListener('contextmenu', e => { if (game.active) e.preventDefault(); });

  // 虚拟摇杆
  const joyBase = u.joyBase, joyKnob = u.joyKnob;
  const updateJoy = e => {
    const r = joyBase.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const max = r.width * 0.34;
    let dx = e.clientX - cx, dy = e.clientY - cy;
    const d = Math.hypot(dx, dy);
    if (d > max) { dx = dx / d * max; dy = dy / d * max; }
    joyKnob.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
    game.joyX = dx / max; game.joyY = -dy / max;
  };
  const endJoy = e => {
    if (game.joyId === null || (e && e.pointerId !== undefined && e.pointerId !== game.joyId)) return;
    game.joyId = null; game.joyX = 0; game.joyY = 0;
    joyKnob.style.transform = '';
  };
  joyBase.addEventListener('pointerdown', e => {
    if (!game.active) return;
    e.preventDefault(); e.stopPropagation();
    game.joyId = e.pointerId;
    try { joyBase.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    updateJoy(e);
  });
  joyBase.addEventListener('pointermove', e => {
    if (game.joyId !== e.pointerId) return;
    e.preventDefault(); updateJoy(e);
  });
  joyBase.addEventListener('pointerup', endJoy);
  joyBase.addEventListener('pointercancel', endJoy);
  joyBase.addEventListener('lostpointercapture', endJoy);

  // 触屏按钮
  const sprintBtn = u.btnSprint, jumpBtn = u.btnJump;
  const endSprint = e => { game.sprintTouch = false; sprintBtn.classList.remove('hold'); };
  sprintBtn.addEventListener('pointerdown', e => {
    if (!game.active) return;
    e.preventDefault(); e.stopPropagation();
    game.sprintTouch = true; sprintBtn.classList.add('hold');
    try { sprintBtn.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  });
  sprintBtn.addEventListener('pointerup', endSprint);
  sprintBtn.addEventListener('pointercancel', endSprint);
  sprintBtn.addEventListener('lostpointercapture', endSprint);
  jumpBtn.addEventListener('pointerdown', e => {
    if (!game.active) return;
    e.preventDefault(); e.stopPropagation();
    if (!game.winOpen && game.intro >= 1) game.jumpQueued = true;
  });

  // 开火按钮（触屏）与画布点击发射（桌面快速点击）
  if (u.btnFire) {
    u.btnFire.addEventListener('pointerdown', e => {
      if (!game.active) return;
      e.preventDefault(); e.stopPropagation();
      if (!game.winOpen && game.intro >= 1) tryFireRocket();
    });
  }
  // 画布：拖动转视角（水平 360°、可抬头/低头）；桌面单击锁定鼠标，触屏轻点或降级模式下直接开火
  let lookDrag = null;
  canvas.addEventListener('pointerdown', e => {
    if (!game.active || game.winOpen) { lookDrag = null; return; }
    if (document.pointerLockElement === canvas) return;
    if (e.pointerType === 'mouse') {
      if (e.button === 2) { game.zoom = true; e.preventDefault(); return; }
      if (e.button !== 0) return;
    }
    lookDrag = { id: e.pointerId, lx: e.clientX, ly: e.clientY, moved: 0, t: performance.now(), touch: e.pointerType !== 'mouse' };
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  });
  canvas.addEventListener('pointermove', e => {
    if (!lookDrag || e.pointerId !== lookDrag.id) return;
    const dx = e.clientX - lookDrag.lx, dy = e.clientY - lookDrag.ly;
    lookDrag.lx = e.clientX; lookDrag.ly = e.clientY;
    lookDrag.moved += Math.hypot(dx, dy);
    if (lookDrag.moved > 4 && game.intro >= 1 && !game.winOpen) {
      lookGame(dx, dy, lookDrag.touch ? 0.0052 : 0.0042);
    }
  });
  const endLook = e => {
    if (game.zoom && e && e.pointerType === 'mouse' && e.button === 2) game.zoom = false;
    if (!lookDrag || !e || e.pointerId !== lookDrag.id) return;
    const d = lookDrag; lookDrag = null;
    const held = performance.now() - d.t;
    if (d.moved < 7 && held < 340 && game.active && !game.winOpen && game.intro >= 1) {
      if (d.touch) tryFireRocket();
      else if (!requestGamePointerLock()) tryFireRocket();
    }
  };
  canvas.addEventListener('pointerup', endLook);
  canvas.addEventListener('pointercancel', e => { if (lookDrag && e.pointerId === lookDrag.id) lookDrag = null; });
  canvas.addEventListener('lostpointercapture', () => { lookDrag = null; });
}

/* ------------------------------ 初始化 ------------------------------ */
function initCampusGame() {
  if (game.ready) return;
  game.ui = {
    hud: $('#gameHud'), playBtn: $('#playBtn'),
    sections: $('#gameSections'), destroyed: $('#gameDestroyed'), time: $('#gameTimer'), questText: $('#gameQuestText'),
    notice: $('#gameNotice'), gnTitle: $('#gnTitle'), gnSub: $('#gnSub'),
    map: $('#gameMap'), hint: $('#gameHint'), touch: $('#gameTouch'),
    joyBase: $('#joyBase'), joyKnob: $('#joyKnob'), btnSprint: $('#btnSprint'), btnJump: $('#btnJump'), btnFire: $('#btnFire'),
    aim: $('#gameAim'), aimText: $('#gameAimText'), crosshair: $('#gameCrosshair'),
    soundBtn: $('#gameSound'), resetBtn: $('#gameReset'), exitBtn: $('#gameExit'),
    hurtFx: $('#gameHurtFx'), feed: $('#gameFeed'), hitMark: $('#gameHitMark'), compass: $('#gameCompassCv'),
    ammo: $('#gameAmmo'), ammoWrap: $('#gameAmmo') ? $('#gameAmmo').parentElement : null
  };
  if (!game.ui.hud || !game.ui.playBtn) return;

  game.glowTex = makeGlowTexture();
  game.root = new THREE.Group();
  game.root.name = '奶娃 · 角色与徽章';
  game.root.visible = false;
  scene.add(game.root);

  // 武器特效层：瞄准标记、火箭弹原型、烟雾贴图与瓦砾网格
  game.fxRoot = new THREE.Group();
  game.fxRoot.name = '奶娃 · 武器与废墟特效';
  game.fxRoot.visible = false;
  scene.add(game.fxRoot);
  game.smokeTex = makeSmokeTexture();
  game.aimTex = makeAimTexture();
  game.aimMarker = new THREE.Sprite(new THREE.SpriteMaterial({
    map: game.aimTex, transparent: true, depthTest: false, depthWrite: false, toneMapped: false, opacity: 0.85
  }));
  game.aimMarker.scale.set(1.6, 1.6, 1); game.aimMarker.visible = false; game.aimMarker.renderOrder = 18;
  game.fxRoot.add(game.aimMarker);
  game.rubbleGeo = new THREE.BoxGeometry(1, 1, 1);
  game.rubbleMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.92, metalness: 0.02 });
  game.rocketProto = buildRocketMesh();
  initGameDestructibles();
  initGameBattleAssets();

  game.ringFx = buildGameRingFx();
  game.ringFx.visible = false;
  scene.add(game.ringFx);

  game.avatar = buildGameAvatar();
  game.root.add(game.avatar.group);

  // 8 枚校园徽章（落在避开建筑、水域与边界的可到达位置）
  game.orbs = GAME_ORB_DEFS.map((d, i) => {
    const spot = findFreeGameSpot(d.x, d.z, 1.0);
    const gy = gameGroundY(spot.x, spot.z) + GAME_LIFT;
    const baseY = gy + 1.55;
    const obj = buildOrbObject();
    obj.position.set(spot.x, baseY, spot.z);
    game.root.add(obj);
    return { ...d, x: spot.x, z: spot.z, gy, baseY, obj, collected: false, anim: 0, phase: i * 0.83 };
  });
  updateGameHudInit();
  resetGameState();
  bindGameEvents();
  game.ready = true;
  game.camera = camera; game.controls = controls;
  game.isBlocked = (x, z) => gameBlocked(x, z, GAME_PLAYER_R);
  window.__campusGame = game;
  window.__campusDebug = {
    camera, controls, scene,
    setView(cam, target) {
      cameraAnim = null;
      controls.target.set(target[0], target[1], target[2]);
      camera.position.set(cam[0], cam[1], cam[2]);
      controls.update();
    }
  };
  game.api = {
    look: (dx, dy, sens) => lookGame(dx, dy, sens),
    setLook: (yaw, pitch) => { game.look.yaw = yaw; game.look.pitch = clamp(pitch, -1.22, 1.42); },
    fire: () => tryFireRocket(),
    viewAngles: () => getGameViewAngles(),
    skipIntro: () => {
      const p = game.player;
      const spot = findFreeGameSpot(p.x, p.z, 0.9);
      p.x = spot.x; p.z = spot.z; p.y = gameGroundY(p.x, p.z) + GAME_LIFT; p.onGround = true; p.vy = 0;
      game.intro = 1;
      if (game.chute) game.chute.visible = false;
      if (game.ringFx) { game.ringFx.visible = true; game.ringFx.position.set(p.x, p.y + 0.035, p.z); }
      game.look.yaw = 0; game.look.pitch = -0.07;
      hideGameNotice();
    },
    damage: (dmg, source) => damagePlayer(dmg, source || 'test'),
    explode: (x, y, z, scale) => spawnExplosion(new THREE.Vector3(x, y, z), scale || 1, { credit: true }),
    hurt: (id, px, py, pz) => {
      const b = game.buildings.find(v => v.id === id || v.name === id);
      if (b) damageBuilding(b, GAME_ROCKET_DMG, new THREE.Vector3(px != null ? px : b.center.x, py != null ? py : b.center.y, pz != null ? pz : b.center.z), new THREE.Vector3(0, 0, 1), { direct: true });
    },
    sections: () => ({ count: game.sectionCount || 0, active: (game.sections || []).filter(s => !s.done).length, list: (game.sections || []).map(s => ({ name: s.b && s.b.name, cut: s.cut, bayW: s.bayW, depth: s.depth, Y0: s.Y0, Y1: s.Y1, done: s.done })) }),
    enterables: () => ENTERABLE_BUILDINGS.map(en => ({
      title: en.title, anchor: en.anchor, hasSolid: !!en.solidRef, destroyed: !!(en.solidRef && en.solidRef.destroyed),
      foot: en.foot, hard: (en.hard || []).length, allowed: (en.allowed || []).length, floorAt: !!en.floorAt
    })),
    probe: (x, z) => ({ blocked: gameBlocked(x, z, GAME_PLAYER_R), ground: gameGroundY(x, z), floor: gameFloorZoneY(x, z) })
  };
}

/* ===== 04_ui.js ===== */
/* ==========================================================================
   04 · 交互界面：导览、标注、详情、视角、自动巡游、昼夜与 GLB 导出
   ========================================================================== */

const CAT_ORDER = ['地标景观', '教学科研', '行政门户', '生活运动'];

const ui = {
  app: $('#app'),
  loader: $('#loader'),
  loaderMsg: $('#loaderMsg'),
  pins: $('#pins'),
  topbar: $('#topbar'),
  menuBtn: $('#menuBtn'),
  dayCtrl: $('#dayCtrl'),
  tourBtn: $('#tourBtn'),
  exportBtn: $('#exportBtn'),
  aboutBtn: $('#aboutBtn'),
  sidebar: $('#sidebar'),
  sidebarClose: $('#sidebarClose'),
  campusTabs: $('#campusTabs'),
  searchInput: $('#searchInput'),
  landmarkList: $('#landmarkList'),
  sideFoot: $('#sideFoot'),
  detailPanel: $('#detailPanel'),
  detailClose: $('#detailClose'),
  detailCover: $('#detailCover'),
  detailCat: $('#detailCat'),
  detailEn: $('#detailEn'),
  detailTitle: $('#detailTitle'),
  detailDesc: $('#detailDesc'),
  detailFacts: $('#detailFacts'),
  detailFly: $('#detailFly'),
  bottomDock: $('#bottomDock'),
  tourHud: $('#tourHud'),
  tourStep: $('#tourStep'),
  tourTitle: $('#tourTitle'),
  tourSub: $('#tourSub'),
  tourDots: $('#tourDots'),
  tourStop: $('#tourStop'),
  compassArrow: $('#compassArrow'),
  toast: $('#toast'),
  aboutModal: $('#aboutModal')
};

const reducedMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
const DOCK_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 18.5h17M5.5 18.5l4.5-7 3 4 2.5-3 3.5 6"/></svg>';
const VIEW_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 18.5h17M5.5 18.5l4.5-7 3 4 2.5-3 3.5 6"/></svg>';

const FOOT_NOTES = {
  zibo: '<b>淄博校区</b> · 约 1016 亩 / 43.7 万㎡<br>“一核、两轴、多组团” · 清华大学建筑设计研究院规划',
  jinan: '<b>济南校区</b> · 济南市历城区农干院路 866 号<br>依据官方手绘示意图作示意性复原'
};

let pins = [];
let toastTimer = 0;
let dockActive = null;
let tourState = { index: 0, phase: null, t: 0, dur: 2.9, hold: 0, fromPos: null, fromTarget: null, toPos: null, toTarget: null, lift: 0 };
const easeInOut = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const nextFrame = () => new Promise(resolve => requestAnimationFrame(() => resolve()));

function esc(s) {
  return String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function showToast(msg, dur = 2400) {
  if (!ui.toast) return;
  ui.toast.textContent = msg;
  ui.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ui.toast.classList.remove('show'), dur);
}

/* ------------------------------ 侧栏：校区切换 / 列表 / 搜索 ------------------------------ */
function renderFoot() {
  if (!ui.sideFoot || !activeCampus) return;
  ui.sideFoot.innerHTML =
    `<div class="foot-row"><span class="foot-tag">MODEL NOTES</span><span>艺术化还原 · 非测绘精度</span></div>` +
    `<div style="margin-top:6px">${FOOT_NOTES[activeCampus.id] || ''}</div>`;
}

function renderList() {
  if (!ui.landmarkList || !activeCampus) return;
  const q = (ui.searchInput.value || '').trim().toLowerCase();
  const groupsHtml = [];
  let total = 0;
  for (const cat of CAT_ORDER) {
    const items = activeCampus.landmarks.filter(lm => {
      if (lm.cat !== cat) return false;
      if (!q) return true;
      const hay = [lm.name, lm.en, lm.desc, lm.cat].concat((lm.facts || []).flat()).join(' ').toLowerCase();
      return hay.includes(q);
    });
    if (!items.length) continue;
    total += items.length;
    const rows = items.map(lm =>
      `<button class="lm-item${state.selected === lm.id ? ' active' : ''}" type="button" data-id="${lm.id}">` +
      `<span class="lm-dot"></span><span class="lm-name">${esc(lm.name)}</span><span class="lm-arrow">↗</span></button>`
    ).join('');
    groupsHtml.push(`<div class="lm-group"><div class="lm-group-title">${esc(cat)}<span>${items.length}</span></div>${rows}</div>`);
  }
  ui.landmarkList.innerHTML = total
    ? groupsHtml.join('')
    : `<div class="lm-empty">没有找到“${esc(q)}”相关的地标<br>试试“图书馆”“流苏”“公寓”“运动场”等关键词</div>`;
}

function renderDock() {
  if (!ui.bottomDock || !activeCampus) return;
  ui.bottomDock.innerHTML = activeCampus.presets.map(p =>
    `<button class="view-btn${dockActive === p.id ? ' active' : ''}" type="button" data-view="${p.id}">${DOCK_ICON}<span>${esc(p.label)}</span></button>`
  ).join('');
}

function setDockActive(id) {
  dockActive = id;
  if (!ui.bottomDock) return;
  let activeBtn = null;
  $$('.view-btn', ui.bottomDock).forEach(b => {
    const on = b.dataset.view === id;
    b.classList.toggle('active', on);
    if (on) activeBtn = b;
  });
  // 窄屏底栏可横向滚动时，把当前视角按钮滚到中间，避免选中项藏在屏幕外
  if (activeBtn && ui.bottomDock.scrollWidth > ui.bottomDock.clientWidth + 2) {
    const dRect = ui.bottomDock.getBoundingClientRect();
    const bRect = activeBtn.getBoundingClientRect();
    const delta = (bRect.left + bRect.width / 2) - (dRect.left + dRect.width / 2);
    if (Math.abs(delta) > 4) ui.bottomDock.scrollTo({ left: ui.bottomDock.scrollLeft + delta, behavior: 'smooth' });
  }
}

/* ------------------------------ 标注（3D → 屏幕） ------------------------------ */
function buildPins() {
  if (!ui.pins || !activeCampus) return;
  ui.pins.innerHTML = '';
  pins = activeCampus.landmarks.map(lm => {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'pin' + (state.selected === lm.id ? ' active' : '') + (lm.r >= 46 ? ' major' : '');
    el.dataset.id = lm.id;
    el.setAttribute('aria-label', lm.name);
    el.innerHTML = `<span class="pin-dot"></span><span class="pin-label">${esc(lm.name)}</span>`;
    el.addEventListener('click', ev => {
      ev.stopPropagation();
      selectLandmark(lm.id, { fly: true, closeSidebar: true });
    });
    ui.pins.appendChild(el);
    const labelW = Math.min(190, lm.name.length * 12 + 26);
    return { el, lm, labelW };
  });
}

const _pinVec = new THREE.Vector3();
function updatePins() {
  if (!pins.length) return;
  const W = window.innerWidth, H = window.innerHeight;
  camera.updateMatrixWorld();
  const screen = [];
  for (let i = 0; i < pins.length; i++) {
    const p = pins[i];
    _pinVec.set(p.lm.x, p.lm.pinY ?? 6, p.lm.z);
    _pinVec.applyMatrix4(camera.matrixWorldInverse);
    if (_pinVec.z > -12) {
      p.el.classList.add('is-hidden');
      screen.push(null);
      continue;
    }
    _pinVec.applyMatrix4(camera.projectionMatrix);
    const sx = (_pinVec.x * 0.5 + 0.5) * W;
    const sy = (-_pinVec.y * 0.5 + 0.5) * H;
    if (sx < -48 || sx > W + 48 || sy < -24 || sy > H + 24) {
      p.el.classList.add('is-hidden');
      screen.push(null);
      continue;
    }
    p.el.classList.remove('is-hidden');
    p.el.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -6.5px)`;
    screen.push({ sx, sy });
  }
  // 贪心避让：选中的最先，其次按数据顺序；被遮挡的隐藏文字只保留圆点
  const order = [];
  for (let i = 0; i < pins.length; i++) if (screen[i]) order.push(i);
  order.sort((a, b) => {
    const sa = pins[a].lm.id === state.selected ? 0 : 1;
    const sb = pins[b].lm.id === state.selected ? 0 : 1;
    return sa - sb || a - b;
  });
  const placed = [];
  for (const i of order) {
    const p = pins[i], s = screen[i];
    const w = p.labelW, h = 25;
    const rect = { x1: s.sx - w / 2, y1: s.sy + 10, x2: s.sx + w / 2, y2: s.sy + 10 + h };
    const isSel = p.lm.id === state.selected;
    // 靠近屏幕边缘或压在顶栏/底栏区域的标注只保留圆点，避免文字被裁切或遮挡
    let overlap = !isSel && (s.sx < 46 || s.sx > W - 46 || s.sy < 64 || s.sy > H - 112);
    if (!isSel && !overlap) {
      for (const r of placed) {
        if (rect.x1 < r.x2 + 5 && rect.x2 > r.x1 - 5 && rect.y1 < r.y2 + 4 && rect.y2 > r.y1 - 4) { overlap = true; break; }
      }
    }
    if (overlap) p.el.classList.add('no-label');
    else { p.el.classList.remove('no-label'); placed.push(rect); }
  }
}

function syncActiveUI() {
  if (ui.pins) $$('.pin', ui.pins).forEach(el => el.classList.toggle('active', el.dataset.id === state.selected));
  if (ui.landmarkList) $$('.lm-item', ui.landmarkList).forEach(el => el.classList.toggle('active', el.dataset.id === state.selected));
}

/* ------------------------------ 详情面板 ------------------------------ */
function renderFallbackCover(lm) {
  ui.detailCover.classList.add('fallback');
  ui.detailCover.innerHTML =
    `<div class="cover-lines"></div><div class="cover-glyph">${esc(lm.name[0] || '校')}</div>` +
    `<span class="cover-tag">${esc(activeCampus.name)} · 3D 模型</span>`;
}

function setCover(lm) {
  const src = (state.mode === 'night' && lm.photoNight) ? lm.photoNight : lm.photo;
  if (!src) { renderFallbackCover(lm); return; }
  ui.detailCover.classList.remove('fallback');
  ui.detailCover.innerHTML = `<img alt="${esc(lm.name)} 实景参考" src="${src}"><span class="cover-tag">${esc(activeCampus.name)} · 实景参考</span>`;
  const img = ui.detailCover.querySelector('img');
  if (img) img.addEventListener('error', () => renderFallbackCover(lm), { once: true });
}

function openDetail(lm) {
  ui.detailCat.textContent = lm.cat;
  ui.detailEn.textContent = lm.en;
  ui.detailTitle.textContent = lm.name;
  ui.detailDesc.textContent = lm.desc;
  ui.detailFacts.innerHTML = (lm.facts || []).map(f => `<div class="fact"><b>${esc(f[1])}</b><span>${esc(f[0])}</span></div>`).join('');
  setCover(lm);
  ui.detailPanel.classList.add('open');
  const body = ui.detailPanel.querySelector('.detail-body');
  if (body) body.scrollTop = 0;
}

function closeDetail() {
  if (ui.detailPanel) ui.detailPanel.classList.remove('open');
}

function clearSelection() {
  state.selected = null;
  closeDetail();
  syncActiveUI();
}

function selectLandmark(id, opt = {}) {
  if (game.active || !activeCampus) return;
  const lm = activeCampus.landmarks.find(l => l.id === id);
  if (!lm) return;
  if (state.touring) stopTour(false, true);
  state.selected = id;
  syncActiveUI();
  openDetail(lm);
  if (opt.fly) {
    cameraAnim = null;
    setDockActive(null);
    flyTo(lm.cam, lm.target, reducedMotion ? 0.6 : 1.65);
  }
  if (opt.closeSidebar) closeSidebar();
}

/* ------------------------------ 相机飞行 ------------------------------ */
function flyTo(camArr, targetArr, dur = 1.7) {
  const toPos = new THREE.Vector3(camArr[0], camArr[1], camArr[2]);
  const toTarget = new THREE.Vector3(targetArr[0], targetArr[1], targetArr[2]);
  cameraAnim = {
    t: 0, dur,
    fromPos: camera.position.clone(), toPos,
    fromTarget: controls.target.clone(), toTarget,
    lift: Math.min(90, camera.position.distanceTo(toPos) * 0.1)
  };
}

function updateCameraAnim(dt) {
  if (!cameraAnim) return;
  cameraAnim.t += dt / cameraAnim.dur;
  const k = clamp(cameraAnim.t, 0, 1);
  const e = easeInOut(k);
  camera.position.lerpVectors(cameraAnim.fromPos, cameraAnim.toPos, e);
  camera.position.y += Math.sin(Math.PI * e) * cameraAnim.lift;
  controls.target.lerpVectors(cameraAnim.fromTarget, cameraAnim.toTarget, e);
  if (k >= 1) cameraAnim = null;
}

/* ------------------------------ 自动巡游 ------------------------------ */
function startTour() {
  if (game.active) exitGame(true);
  if (!activeCampus || !activeCampus.tour.length) return;
  state.touring = true;
  cameraAnim = null;
  closeDetail();
  closeSidebar();
  ui.tourBtn.classList.add('active');
  ui.tourHud.classList.remove('hidden');
  ui.tourDots.innerHTML = activeCampus.tour.map(() => '<i></i>').join('');
  setDockActive(null);
  runTourStop(0, false);
  showToast('自动巡游开始 · 点击画面可随时接管', 2200);
}

function stopTour(finished = false, silent = false) {
  const was = state.touring;
  state.touring = false;
  tourState.phase = null;
  cameraAnim = null;
  if (ui.tourHud) ui.tourHud.classList.add('hidden');
  if (ui.tourBtn) ui.tourBtn.classList.remove('active');
  if (finished && !silent && was) showToast('巡游结束 · 继续自由探索吧', 2400);
}

function runTourStop(i, instant = false) {
  const tour = activeCampus.tour;
  const stop = tour[i];
  if (!stop) { stopTour(true); return; }
  tourState.index = i;
  ui.tourTitle.textContent = stop.title;
  ui.tourSub.textContent = stop.sub;
  ui.tourStep.textContent = `${String(i + 1).padStart(2, '0')} / ${String(tour.length).padStart(2, '0')}`;
  $$('i', ui.tourDots).forEach((d, k) => {
    d.classList.toggle('active', k === i);
    d.classList.toggle('done', k < i);
  });
  closeDetail();
  if (stop.lm && activeCampus.landmarks.some(l => l.id === stop.lm)) state.selected = stop.lm;
  else state.selected = null;
  syncActiveUI();
  const toPos = new THREE.Vector3(stop.cam[0], stop.cam[1], stop.cam[2]);
  const toTgt = new THREE.Vector3(stop.target[0], stop.target[1], stop.target[2]);
  if (instant || reducedMotion) {
    camera.position.copy(toPos);
    controls.target.copy(toTgt);
    tourState.phase = 'hold';
    tourState.hold = 0;
  } else {
    tourState.phase = 'move';
    tourState.t = 0;
    tourState.dur = 2.9;
    tourState.fromPos = camera.position.clone();
    tourState.fromTarget = controls.target.clone();
    tourState.toPos = toPos;
    tourState.toTarget = toTgt;
    tourState.lift = Math.min(115, camera.position.distanceTo(toPos) * 0.14);
  }
}

function updateTour(dt) {
  if (!state.touring) return;
  if (tourState.phase === 'move') {
    tourState.t += dt / tourState.dur;
    const k = clamp(tourState.t, 0, 1);
    const e = easeInOut(k);
    camera.position.lerpVectors(tourState.fromPos, tourState.toPos, e);
    camera.position.y += Math.sin(Math.PI * e) * tourState.lift;
    controls.target.lerpVectors(tourState.fromTarget, tourState.toTarget, e);
    if (k >= 1) { tourState.phase = 'hold'; tourState.hold = 0; }
  } else if (tourState.phase === 'hold') {
    tourState.hold += dt;
    if (!reducedMotion) {
      // 缓慢环绕，带一点“航拍镜头”的呼吸感
      const ang = dt * 0.02;
      const ox = camera.position.x - controls.target.x;
      const oz = camera.position.z - controls.target.z;
      const c = Math.cos(ang), s = Math.sin(ang);
      camera.position.x = controls.target.x + ox * c + oz * s;
      camera.position.z = controls.target.z - ox * s + oz * c;
    }
    if (tourState.hold > 5.6) {
      const next = tourState.index + 1;
      if (next < activeCampus.tour.length) runTourStop(next, false);
      else stopTour(true);
    }
  }
}

/* ------------------------------ 侧栏 / 弹窗 ------------------------------ */
function openSidebar() {
  if (!ui.sidebar) return;
  ui.sidebar.classList.add('open');
  state.sidebarOpen = true;
}
function closeSidebar() {
  if (!ui.sidebar) return;
  ui.sidebar.classList.remove('open');
  state.sidebarOpen = false;
}
function openModal() {
  ui.aboutModal.classList.add('open');
  ui.aboutModal.setAttribute('aria-hidden', 'false');
}
function closeModal() {
  ui.aboutModal.classList.remove('open');
  ui.aboutModal.setAttribute('aria-hidden', 'true');
}

/* ------------------------------ 校区切换 ------------------------------ */
function switchCampus(id, initial = false) {
  if (game.active) exitGame(true);
  const campus = campuses[id];
  if (!campus) return;
  stopTour(false, true);
  cameraAnim = null;
  closeDetail();
  if (activeCampus && activeCampus !== campus) activeCampus.group.visible = false;
  activeCampus = campus;
  campus.group.visible = true;
  state.campus = id;
  state.selected = null;
  $$('#campusTabs button').forEach(b => b.classList.toggle('active', b.dataset.campus === id));
  if (ui.searchInput) ui.searchInput.value = '';
  renderList();
  renderFoot();
  dockActive = null;
  renderDock();
  buildPins();
  if (ui.landmarkList) ui.landmarkList.scrollTop = 0;
  const home = campus.home;
  if (initial) {
    camera.position.set(home.cam[0], home.cam[1], home.cam[2]);
    controls.target.set(home.target[0], home.target[1], home.target[2]);
    controls.update();
    setDockActive(campus.presets[0] ? campus.presets[0].id : null);
  } else {
    setDockActive(campus.presets[0] ? campus.presets[0].id : null);
    flyTo(home.cam, home.target, reducedMotion ? 0.6 : 1.7);
  }
  closeSidebar();
}

/* ------------------------------ 3D 点选 ------------------------------ */
let downX = 0, downY = 0, downT = 0;
function pickAt(clientX, clientY) {
  if (!activeCampus) return;
  const rect = canvas.getBoundingClientRect();
  pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);
  let hits = [];
  try {
    hits = raycaster.intersectObjects(activeCampus.pickables, false);
  } catch (err) {
    hits = [];
  }
  for (let i = 0; i < hits.length; i++) {
    const obj = hits[i].object;
    if (!obj || !obj.parent) continue;
    let vis = true;
    let p = obj;
    while (p) { if (p.visible === false) { vis = false; break; } p = p.parent; }
    if (!vis) continue;
    const id = obj.userData && obj.userData.landmarkId;
    if (id && activeCampus.landmarks.some(l => l.id === id)) {
      selectLandmark(id, { fly: true });
      return;
    }
  }
}

/* ------------------------------ GLB 导出 ------------------------------ */
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(url); if (a.parentNode) a.parentNode.removeChild(a); }, 6000);
}

async function exportActiveCampus() {
  if (!activeCampus || ui.exportBtn.disabled) return;
  if (state.touring) stopTour(false, true);
  cameraAnim = null;
  const campus = activeCampus;
  const group = campus.group;
  const label = ui.exportBtn.querySelector('.lbl');
  const oldLabel = label ? label.textContent : '';
  ui.exportBtn.disabled = true;
  if (label) label.textContent = '导出中…';
  showToast('正在整理当前校区模型与材质，请稍候…', 8000);

  const detached = [], swapped = [], tempMats = [], tempTex = [];
  const avgCache = new Map();
  const getAvgColor = tex => {
    const img = tex && tex.image;
    if (!img) return new THREE.Color('#c9cbc6');
    if (avgCache.has(img)) return avgCache.get(img);
    const c2 = document.createElement('canvas'); c2.width = 1; c2.height = 1;
    const cx = c2.getContext('2d', { willReadFrequently: true });
    let r = 205, g = 205, b = 198;
    try {
      cx.drawImage(img, 0, 0, 1, 1);
      const d = cx.getImageData(0, 0, 1, 1).data;
      r = d[0]; g = d[1]; b = d[2];
    } catch (e) { /* canvas 跨域或异常时退回中性色 */ }
    const col = new THREE.Color().setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);
    avgCache.set(img, col);
    return col;
  };

  try {
    group.traverse(obj => {
      if ((obj.userData && obj.userData.noExport) || obj.isSprite) {
        if (obj.parent) detached.push({ obj, parent: obj.parent });
        return;
      }
      if (!obj.isMesh && !obj.isInstancedMesh) return;
      if (!obj.material) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      const next = mats.map(m => {
        if (!m || !m.isMeshStandardMaterial || !m.map) return m;
        const geo = obj.geometry;
        const isGround = geo && geo.type === 'PlaneGeometry' && geo.parameters && geo.parameters.width >= 500;
        if (isGround) {
          const img = m.map.image;
          const c2 = document.createElement('canvas'); c2.width = 960; c2.height = 760;
          const cx = c2.getContext('2d');
          if (img) cx.drawImage(img, 0, 0, c2.width, c2.height);
          const t = new THREE.CanvasTexture(c2);
          t.colorSpace = THREE.SRGBColorSpace;
          t.flipY = m.map.flipY; t.wrapS = m.map.wrapS; t.wrapT = m.map.wrapT;
          t.anisotropy = 4;
          tempTex.push(t);
          const tm = new THREE.MeshStandardMaterial({ map: t, roughness: 1, metalness: 0 });
          tempMats.push(tm);
          return tm;
        }
        const col = getAvgColor(m.map).clone();
        if (m.color && m.color.getHex() !== 0xffffff) col.multiply(m.color);
        const tm = new THREE.MeshStandardMaterial({
          color: col, roughness: Math.min(1, (m.roughness ?? 0.8) + 0.1), metalness: 0,
          transparent: !!m.transparent, opacity: m.opacity ?? 1
        });
        tempMats.push(tm);
        return tm;
      });
      if (next.some((m, i) => m !== mats[i])) {
        swapped.push({ obj, old: obj.material });
        obj.material = Array.isArray(obj.material) ? next : next[0];
      }
    });

    for (const d of detached) d.parent.remove(d.obj);

    const exporter = new GLTFExporter();
    const result = await new Promise((resolve, reject) => {
      exporter.parse(group, resolve, reject, { binary: true, onlyVisible: true });
    });
    if (!result || !result.byteLength) throw new Error('导出的模型为空');
    downloadBlob(new Blob([result], { type: 'model/gltf-binary' }), `山东农业工程学院-${campus.short}校区.glb`);
    showToast(`已导出 ${campus.name} 模型（.glb），可在 Blender 等软件中打开`, 3600);
  } catch (err) {
    console.error('GLB export failed:', err);
    showToast('导出失败：' + (err && err.message ? err.message : '请稍后重试'), 4200);
  } finally {
    for (const d of detached) { try { d.parent.add(d.obj); } catch (e) { /* ignore */ } }
    for (const s of swapped) { try { s.obj.material = s.old; } catch (e) { /* ignore */ } }
    for (const m of tempMats) { try { m.dispose(); } catch (e) { /* ignore */ } }
    for (const t of tempTex) { try { t.dispose(); } catch (e) { /* ignore */ } }
    ui.exportBtn.disabled = false;
    if (label) label.textContent = oldLabel || '导出 GLB';
  }
}

/* ------------------------------ 事件绑定 ------------------------------ */
function bindEvents() {
  // 校区切换
  ui.campusTabs.addEventListener('click', e => {
    const btn = e.target.closest('button[data-campus]');
    if (!btn) return;
    const id = btn.dataset.campus;
    if (id === state.campus) { closeSidebar(); return; }
    switchCampus(id, false);
    const c = campuses[id];
    if (c) showToast(`已切换至${c.name}`, 1700);
  });

  // 列表点击
  ui.landmarkList.addEventListener('click', e => {
    const item = e.target.closest('.lm-item');
    if (!item) return;
    selectLandmark(item.dataset.id, { fly: true, closeSidebar: true });
  });
  // 搜索
  ui.searchInput.addEventListener('input', renderList);
  ui.searchInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      const first = ui.landmarkList.querySelector('.lm-item');
      if (first) selectLandmark(first.dataset.id, { fly: true, closeSidebar: true });
    }
  });

  // 侧栏开关
  ui.menuBtn.addEventListener('click', () => {
    state.sidebarOpen ? closeSidebar() : openSidebar();
  });
  ui.sidebarClose.addEventListener('click', closeSidebar);

  // 详情
  ui.detailClose.addEventListener('click', clearSelection);
  ui.detailFly.addEventListener('click', () => {
    const lm = activeCampus && activeCampus.landmarks.find(l => l.id === state.selected);
    if (!lm) return;
    if (state.touring) stopTour(false, true);
    setDockActive(null);
    flyTo(lm.cam, lm.target, reducedMotion ? 0.6 : 1.65);
  });

  // 昼夜
  $$('#dayCtrl button').forEach(btn => {
    btn.addEventListener('click', () => {
      setMode(btn.dataset.mode);
      const map = { day: '日间', dusk: '黄昏', night: '夜景' };
      showToast(`${map[btn.dataset.mode] || ''}氛围已切换`, 1500);
      if (state.selected && activeCampus) {
        const lm = activeCampus.landmarks.find(l => l.id === state.selected);
        if (lm && ui.detailPanel.classList.contains('open')) setCover(lm);
      }
    });
  });

  // 自动巡游
  ui.tourBtn.addEventListener('click', () => {
    if (state.touring) stopTour(false);
    else startTour();
  });
  ui.tourStop.addEventListener('click', () => stopTour(false));

  // 视角栏
  ui.bottomDock.addEventListener('click', e => {
    const btn = e.target.closest('.view-btn');
    if (!btn || !activeCampus) return;
    const preset = activeCampus.presets.find(p => p.id === btn.dataset.view);
    if (!preset) return;
    if (state.touring) stopTour(false, true);
    clearSelection();
    setDockActive(preset.id);
    flyTo(preset.cam, preset.target, reducedMotion ? 0.6 : 1.7);
  });

  // 关于弹窗
  ui.aboutBtn.addEventListener('click', openModal);
  $$('[data-close="modal"]').forEach(el => el.addEventListener('click', closeModal));

  // 导出
  ui.exportBtn.addEventListener('click', exportActiveCampus);

  // 画布点选与巡游接管
  canvas.addEventListener('pointerdown', e => {
    if (game.active) return;
    downX = e.clientX; downY = e.clientY; downT = performance.now();
    if (state.touring) {
      stopTour(false);
      showToast('已退出自动巡游 · 自由探索', 1800);
    }
  });
  canvas.addEventListener('pointerup', e => {
    if (game.active) return;
    if (e.button !== 0) return;
    const moved = Math.hypot(e.clientX - downX, e.clientY - downY);
    if (moved < 6 && performance.now() - downT < 650) pickAt(e.clientX, e.clientY);
  });

  // 用户开始拖动/缩放时，取消程序化飞行与视角高亮
  controls.addEventListener('start', () => {
    if (!state.touring) {
      cameraAnim = null;
      setDockActive(null);
    }
  });

  // 键盘
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      if (game.active) {
        // 鼠标锁定时：第一次 Esc 只释放鼠标（浏览器会退出 pointer lock），再按一次才退出小游戏
        if (document.pointerLockElement === canvas || performance.now() - (game.lastUnlockAt || -9999) < 320) {
          releaseGamePointer(); return;
        }
        gameEscape(); return;
      }
      if (ui.aboutModal.classList.contains('open')) closeModal();
      else if (ui.detailPanel.classList.contains('open')) clearSelection();
      else if (state.sidebarOpen) closeSidebar();
      else if (state.touring) stopTour(false);
    }
  });

  // 窗口尺寸
  window.addEventListener('resize', () => {
    const w = window.innerWidth, h = window.innerHeight;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (w > 900 && state.sidebarOpen) { state.sidebarOpen = false; ui.sidebar.classList.remove('open'); }
  });
}

/* ------------------------------ 主循环 ------------------------------ */
let compassSmooth = null;
function updateCompass() {
  if (!ui.compassArrow) return;
  const dx = controls.target.x - camera.position.x;
  const dz = controls.target.z - camera.position.z;
  const heading = Math.atan2(dx, -dz); // 从正北(-z)顺时针
  let target = -heading;
  if (compassSmooth === null) compassSmooth = target;
  // 角度平滑，处理绕圈
  let diff = target - compassSmooth;
  while (diff > Math.PI) diff -= TAU;
  while (diff < -Math.PI) diff += TAU;
  compassSmooth += diff * 0.18;
  ui.compassArrow.style.transform = `rotate(${compassSmooth.toFixed(4)}rad)`;
}

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(0.05, clock.getDelta());
  const t = clock.elapsedTime;
  if (game.active) updateGame(dt);
  else if (state.touring) updateTour(dt);
  else if (cameraAnim) updateCameraAnim(dt);
  // 小游戏使用自研 FPS 越肩相机（可自由抬头/低头），此时不能让 OrbitControls 再夹取极角/距离
  if (!game.active) controls.update();
  if (game.active) postGameCamera(dt);
  updateEnvironment(dt);
  updateFlags(t);
  updateClouds(t, dt);
  updateSelectionRing(t);
  updatePins();
  updateCompass();
  renderer.render(scene, camera);
}

/* ------------------------------ 启动 ------------------------------ */
async function boot() {
  const setMsg = msg => { if (ui.loaderMsg) ui.loaderMsg.textContent = msg; };
  try {
    setMsg('读取公开图文资料 · 绘制淄博校区总图与建筑');
    await nextFrame();
    buildZiboCampus();

    setMsg('搭建济南校区示意模型 · 栽植两校区林木');
    await nextFrame();
    buildJinanCampus();

    setMsg('布置导览标注与交互 · 即将呈现');
    await nextFrame();

    bindEvents();
    switchCampus('zibo', true);
    initCampusGame();
    animate();

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        ui.loader.classList.add('done');
        window.__campusReady = true;
      });
    });
  } catch (err) {
    console.error('Campus build failed:', err);
    setMsg('模型构建出现异常：' + (err && err.message ? err.message : '未知错误'));
    window.__campusError = String(err && err.stack ? err.stack : err);
    // 即使出现部分异常，也尽量把加载幕收起来，避免页面完全无法查看
    setTimeout(() => { ui.loader.classList.add('done'); window.__campusReady = true; }, 2200);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}