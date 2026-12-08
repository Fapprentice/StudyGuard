import * as THREE from '/vendor/three/three.module.js';
import { GLTFLoader } from '/vendor/three/loaders/GLTFLoader.js';
import { RoomEnvironment } from '/vendor/three/environments/RoomEnvironment.js';

export const VALID_SEAL_LABELS = Object.freeze(['破壁', '已证', '契成']);

export const SEAL_CEREMONY_CONFIG = Object.freeze({
  modelUrl: '/assets/dragon_seal.glb?v=7',
  targetHeight: 2.66,
  targetFps: 60,
  totalDurationMs: 3250,
  timeline: Object.freeze({
    skeletonStart: 0.0,
    skeletonEnd: 0.68,
    ornamentStart: 0.50,
    ornamentEnd: 1.24,
    solidStart: 1.02,
    solidEnd: 1.66,
    anticipationStart: 1.32,
    anticipationEnd: 1.70,
    slamStart: 1.70,
    slamEnd: 1.84,
    holdEnd: 2.18,
    liftEnd: 2.86,
    deconstructStart: 2.42,
    deconstructEnd: 3.16,
    imprintRevealAt: 1.86,
    imprintFadeStart: 2.68,
  }),
  camera: Object.freeze({
    fov: 40,
    near: 0.1,
    far: 50,
    startPos: Object.freeze([1.45, 3.15, 8.60]),
    impactPos: Object.freeze([0.0, 2.55, 7.65]),
    lookAt: Object.freeze([0.0, 1.48, 0.0]),
  }),
  stage: Object.freeze({
    maxWidthPx: 1120,
    maxHeightPx: 920,
    widthRatio: 0.96,
    heightRatio: 0.94,
  }),
  colors: Object.freeze({
    gold: 0xe8be6c,
    brightGold: 0xffe49e,
    crimson: 0xd93829,
    obsidian: 0x161922,
    crystalTint: 0x261d14,
    rimCool: 0x7aa4d6,
  }),
  qualityTiers: Object.freeze({
    high: Object.freeze({
      dprCap: 2.0,
      gatherParticles: 640,
      auraParticles: 280,
      sparkParticles: 320,
      raymarchSteps: 22,
      transmission: true,
      antialias: true,
    }),
    medium: Object.freeze({
      dprCap: 1.5,
      gatherParticles: 360,
      auraParticles: 160,
      sparkParticles: 180,
      raymarchSteps: 14,
      transmission: true,
      antialias: true,
    }),
    low: Object.freeze({
      dprCap: 1.0,
      gatherParticles: 180,
      auraParticles: 80,
      sparkParticles: 90,
      raymarchSteps: 8,
      transmission: false,
      antialias: false,
    }),
  }),
});

const SKELETON_MESHES = new Set([
  'Seal_Gold_Rims',
  'Seal_Corner_Gilding',
  'Seal_Ancient_Key_Inlay',
  'Seal_Upper_Gold_Edge',
  'Cinnabar_Inner_Heart',
  'Dragon_Cinnabar_Vein',
]);

const ORNAMENT_MESHES = new Set([
  'Relief_Panel_0',
  'Relief_Panel_1',
  'Relief_Panel_2',
  'Relief_Panel_3',
  'Dragon_Gilded_Scales',
  'Dragon_Sculpted_Crystal_Scales',
  'Dragon_Flame_Crest',
  'Dragon_Crystal_Flame_Mane',
  'Dragon_Mane_Gold_Edges',
  'Dragon_Swept_Horns',
  'Dragon_Sculpted_Brows',
  'Dragon_Cheek_Relief',
  'Dragon_Amber_Eyes',
  'Dragon_Carved_Lip_Inlay',
  'Dragon_Fangs',
  'Dragon_Whiskers',
  'Dragon_Golden_Claws',
  'Cloud_Sculpted_Scrolls',
  'Cloud_Spiral_Gilding',
]);

const CRIMSON_MESHES = new Set([
  'Cinnabar_Inner_Heart',
  'Dragon_Cinnabar_Vein',
  'Stamp_Face',
  'Dragon_Amber_Eyes',
]);

function clamp01(v) {
  return v < 0 ? 0 : (v > 1 ? 1 : v);
}

function smoothstep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function detectQualityTier(override) {
  if (override && SEAL_CEREMONY_CONFIG.qualityTiers[override]) {
    return SEAL_CEREMONY_CONFIG.qualityTiers[override];
  }
  const cores = typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 4;
  const mem = typeof navigator !== 'undefined' && navigator.deviceMemory ? navigator.deviceMemory : 4;
  if (cores >= 8 && mem >= 8) return SEAL_CEREMONY_CONFIG.qualityTiers.high;
  if (cores >= 4 && mem >= 4) return SEAL_CEREMONY_CONFIG.qualityTiers.medium;
  return SEAL_CEREMONY_CONFIG.qualityTiers.low;
}

// ---------------------------------------------------------------------------
// 1. Custom GLSL Forging + Reverse Deconstruction Injection for PBR Materials
// ---------------------------------------------------------------------------
function applyForgeShader(material, sharedUniforms, layerIndex, isCrimson, modelBounds) {
  const layerUniform = { value: layerIndex };
  const edgeColorUniform = { value: new THREE.Color(isCrimson ? 0xff5a3c : 0xffdf8a) };
  const minYUniform = { value: modelBounds.minY };
  const heightUniform = { value: Math.max(0.001, modelBounds.height) };
  const noiseScaleUniform = { value: 4.2 * (2.66 / Math.max(0.001, modelBounds.height)) };

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uForgeSkeleton = sharedUniforms.uForgeSkeleton;
    shader.uniforms.uForgeOrnament = sharedUniforms.uForgeOrnament;
    shader.uniforms.uForgeSolid = sharedUniforms.uForgeSolid;
    shader.uniforms.uDeconstruct = sharedUniforms.uDeconstruct;
    shader.uniforms.uTime = sharedUniforms.uTime;
    shader.uniforms.uLayerIndex = layerUniform;
    shader.uniforms.uEdgeColor = edgeColorUniform;
    shader.uniforms.uModelMinY = minYUniform;
    shader.uniforms.uModelHeight = heightUniform;
    shader.uniforms.uNoiseScale = noiseScaleUniform;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vSealLocalPos;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vSealLocalPos = position;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uForgeSkeleton;
        uniform float uForgeOrnament;
        uniform float uForgeSolid;
        uniform float uDeconstruct;
        uniform float uTime;
        uniform float uLayerIndex;
        uniform vec3 uEdgeColor;
        uniform float uModelMinY;
        uniform float uModelHeight;
        uniform float uNoiseScale;
        varying vec3 vSealLocalPos;

        float sealHash(vec3 p) {
          p = fract(p * 0.3183099 + 0.1);
          p *= 17.0;
          return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
        }

        float sealNoise(vec3 x) {
          vec3 i = floor(x);
          vec3 f = fract(x);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(mix(sealHash(i + vec3(0,0,0)), sealHash(i + vec3(1,0,0)), f.x),
                mix(sealHash(i + vec3(0,1,0)), sealHash(i + vec3(1,1,0)), f.x), f.y),
            mix(mix(sealHash(i + vec3(0,0,1)), sealHash(i + vec3(1,0,1)), f.x),
                mix(sealHash(i + vec3(0,1,1)), sealHash(i + vec3(1,1,1)), f.x), f.y),
            f.z
          );
        }`,
      )
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>
        float layerProg = uLayerIndex < 0.5 ? uForgeSkeleton : (uLayerIndex < 1.5 ? uForgeOrnament : uForgeSolid);
        float normY = clamp((vSealLocalPos.y - uModelMinY) / uModelHeight, 0.0, 1.0);
        float nVal = sealNoise(vSealLocalPos * uNoiseScale + vec3(0.0, uTime * 1.1, 0.0)) * 0.18;
        float forgeField = normY * 0.82 + nVal;
        float forgeFront = layerProg * 1.18 - 0.06;
        if (layerProg <= 0.001 || forgeField > forgeFront) discard;

        float deconFront = uDeconstruct * 1.24;
        float deconField = (1.0 - normY) * 0.78 + nVal * 1.25;
        if (uDeconstruct > 0.001 && deconField < deconFront) discard;

        float forgeEdge = smoothstep(0.14, 0.0, abs(forgeFront - forgeField)) * (1.0 - smoothstep(0.92, 1.0, layerProg));
        float deconEdge = uDeconstruct > 0.001 ? smoothstep(0.15, 0.0, abs(deconField - deconFront)) : 0.0;
        float totalForgeGlow = max(forgeEdge, deconEdge);`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        totalEmissiveRadiance += uEdgeColor * (totalForgeGlow * 3.2);`,
      );
  };
  const matType = material.type || 'mat';
  const hasMap = material.map ? 1 : 0;
  material.customProgramCacheKey = () => `seal-v7-${matType}-m${hasMap}-l${layerIndex}-c${isCrimson ? 1 : 0}`;
}

// ---------------------------------------------------------------------------
// 2. Procedural Geometry 3D Curves (Sci-Fi Skeleton + Dragon Spine + Clouds)
// ---------------------------------------------------------------------------
function createProceduralCurvesGroup(sharedUniforms) {
  const group = new THREE.Group();
  const geometries = [];
  const materials = [];

  const createCurveMaterial = (stageUniform, primaryHex, tipHex) => {
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uGrow: stageUniform,
        uDeconstruct: sharedUniforms.uDeconstruct,
        uTime: sharedUniforms.uTime,
        uColorA: { value: new THREE.Color(primaryHex) },
        uColorB: { value: new THREE.Color(tipHex) },
      },
      vertexShader: `
        varying vec2 vUv;
        varying vec3 vNormalDir;
        varying vec3 vViewDir;
        void main() {
          vUv = uv;
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          vNormalDir = normalize(normalMatrix * normal);
          vViewDir = normalize(-mvPos.xyz);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: `
        uniform float uGrow;
        uniform float uDeconstruct;
        uniform float uTime;
        uniform vec3 uColorA;
        uniform vec3 uColorB;
        varying vec2 vUv;
        varying vec3 vNormalDir;
        varying vec3 vViewDir;
        void main() {
          float head = clamp(uGrow, 0.0, 1.0);
          float tail = clamp(uDeconstruct * 1.25, 0.0, 1.0);
          if (head <= 0.001 || vUv.x > head || vUv.x < tail) discard;

          float leadFlash = smoothstep(0.16, 0.0, head - vUv.x);
          float veinPulse = 0.65 + 0.35 * sin(vUv.x * 24.0 - uTime * 7.5);
          float fresnel = pow(1.0 - abs(dot(vNormalDir, vViewDir)), 1.6);
          vec3 col = mix(uColorA, uColorB, clamp(leadFlash + fresnel * 0.5, 0.0, 1.0));
          float alpha = (0.38 + 0.55 * veinPulse + 0.7 * leadFlash) * (1.0 - uDeconstruct * 0.85);
          gl_FragColor = vec4(col * (1.1 + leadFlash * 1.8), clamp(alpha, 0.0, 1.0));
        }
      `,
    });
    materials.push(mat);
    return mat;
  };

  const addTube = (points, radius, tubularSegments, mat) => {
    const curve = new THREE.CatmullRomCurve3(points);
    const geom = new THREE.TubeGeometry(curve, tubularSegments, radius, 6, false);
    geometries.push(geom);
    const mesh = new THREE.Mesh(geom, mat);
    group.add(mesh);
  };

  // Stage A: Sci-fi architectural beveled skeleton conduits around the seal base
  const skelMat = createCurveMaterial(sharedUniforms.uForgeSkeleton, 0xd8a84e, 0xfff0c4);
  const b = 1.24;
  const hLow = 0.06;
  const hHigh = 0.94;
  const corners = [
    [-b, -b],
    [b, -b],
    [b, b],
    [-b, b],
  ];
  for (let i = 0; i < 4; i++) {
    const [x1, z1] = corners[i];
    const [x2, z2] = corners[(i + 1) % 4];
    const mx = (x1 + x2) * 0.5;
    const mz = (z1 + z2) * 0.5;
    // Vertical corner pillar conduit + top edge return
    addTube([
      new THREE.Vector3(x1, hLow, z1),
      new THREE.Vector3(x1, (hLow + hHigh) * 0.5, z1),
      new THREE.Vector3(x1, hHigh, z1),
      new THREE.Vector3(mx, hHigh, mz),
      new THREE.Vector3(x2, hHigh, z2),
    ], 0.016, 36, skelMat);
    // Lower chamfered sci-fi circuit trace
    addTube([
      new THREE.Vector3(x1 * 0.96, hLow + 0.08, z1 * 0.96),
      new THREE.Vector3(mx * 0.99, hLow + 0.24, mz * 0.99),
      new THREE.Vector3(x2 * 0.96, hLow + 0.08, z2 * 0.96),
    ], 0.011, 24, skelMat);
  }

  // Stage B: Coiled 3D dragon energy helices + auspicious cloud scroll filaments
  const ornMat = createCurveMaterial(sharedUniforms.uForgeOrnament, 0xe8be6c, 0xff6e4a);
  for (let s = 0; s < 3; s++) {
    const pts = [];
    const baseAngle = (s * Math.PI * 2) / 3;
    for (let k = 0; k <= 28; k++) {
      const f = k / 28;
      const angle = baseAngle + f * Math.PI * 2.6;
      const rad = 1.08 * (1.0 - f * 0.42) + Math.sin(f * Math.PI * 3.0) * 0.12;
      const y = 0.92 + f * 1.65;
      pts.push(new THREE.Vector3(Math.cos(angle) * rad, y, Math.sin(angle) * rad));
    }
    addTube(pts, 0.014, 48, ornMat);
  }

  // 6 procedural 3D cloud scrolls hugging the crown shoulder
  for (let c = 0; c < 6; c++) {
    const a0 = (c * Math.PI * 2) / 6;
    const pts = [];
    for (let k = 0; k <= 16; k++) {
      const f = k / 16;
      const swirl = a0 + f * 1.15;
      const r = 1.05 + Math.sin(f * Math.PI * 2.0) * 0.16;
      const y = 0.92 + Math.sin(f * Math.PI) * 0.28 + f * 0.08;
      pts.push(new THREE.Vector3(Math.cos(swirl) * r, y, Math.sin(swirl) * r));
    }
    addTube(pts, 0.012, 24, ornMat);
  }

  return { group, geometries, materials };
}

// ---------------------------------------------------------------------------
// 3. Local Raymarching Internal Flowing Energy Core (Bounded to Crystal Block)
// ---------------------------------------------------------------------------
function createLocalRaymarchCore(sharedUniforms, raymarchSteps) {
  const geom = new THREE.BoxGeometry(1.94, 0.72, 1.94);
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.BackSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: sharedUniforms.uTime,
      uIntensity: sharedUniforms.uCoreEnergy,
      uImpactFlash: sharedUniforms.uImpactFlash,
      uSteps: { value: raymarchSteps },
    },
    vertexShader: `
      varying vec3 vLocalPos;
      varying vec3 vLocalCam;
      void main() {
        vLocalPos = position;
        vLocalCam = (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uIntensity;
      uniform float uImpactFlash;
      uniform float uSteps;
      varying vec3 vLocalPos;
      varying vec3 vLocalCam;

      vec2 intersectBox(vec3 ro, vec3 rd, vec3 boxHalf) {
        vec3 invD = 1.0 / rd;
        vec3 t0 = (-boxHalf - ro) * invD;
        vec3 t1 = (boxHalf - ro) * invD;
        vec3 tMin = min(t0, t1);
        vec3 tMax = max(t0, t1);
        float nearT = max(max(tMin.x, tMin.y), tMin.z);
        float farT = min(min(tMax.x, tMax.y), tMax.z);
        return vec2(max(nearT, 0.0), farT);
      }

      float gyroid(vec3 p) {
        return dot(sin(p), cos(p.yzx));
      }

      void main() {
        if (uIntensity <= 0.005) discard;
        vec3 ro = vLocalCam;
        vec3 rd = normalize(vLocalPos - vLocalCam);
        vec3 boxHalf = vec3(0.97, 0.36, 0.97);
        vec2 hit = intersectBox(ro, rd, boxHalf);
        if (hit.y <= hit.x) discard;

        int maxSteps = int(uSteps);
        float stepLen = (hit.y - hit.x) / float(maxSteps);
        float t = hit.x + stepLen * 0.5;
        vec3 accum = vec3(0.0);

        for (int i = 0; i < 24; i++) {
          if (i >= maxSteps) break;
          vec3 p = ro + rd * t;
          vec3 q = p * 3.1 + vec3(0.0, -uTime * 1.9, 0.0);
          float g1 = abs(gyroid(q));
          float g2 = abs(gyroid(q * 1.85 + vec3(uTime * 0.9, -uTime * 1.2, 0.5)));
          float vein = smoothstep(0.32, 0.02, g1) * 0.65 + smoothstep(0.28, 0.02, g2) * 0.45;
          float radial = smoothstep(1.05, 0.15, length(p.xz));
          vec3 energyCol = mix(vec3(0.92, 0.24, 0.16), vec3(1.0, 0.82, 0.44), clamp(p.y * 1.4 + 0.55, 0.0, 1.0));
          accum += energyCol * vein * radial * stepLen * 1.35;
          t += stepLen;
        }

        accum *= uIntensity * (1.0 + uImpactFlash * 1.6);
        float alpha = clamp(length(accum) * 0.72, 0.0, 0.88);
        gl_FragColor = vec4(accum, alpha);
      }
    `,
  });
  const mesh = new THREE.Mesh(geom, mat);
  mesh.position.set(0, 0.49, 0);
  return { mesh, geom, mat };
}

// ---------------------------------------------------------------------------
// 4. GPU Particle Systems (Gather + Dragon Aura + Ballistic Impact Stardust)
// ---------------------------------------------------------------------------
function createGpuParticles(sharedUniforms, tier) {
  const group = new THREE.Group();
  const geometries = [];
  const materials = [];

  // 4A. Eight-Direction Spirit Convergence (八方聚灵)
  {
    const count = tier.gatherParticles;
    const pos = new Float32Array(count * 3);
    const seed = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      const dirIdx = i % 8;
      const baseAngle = (dirIdx * Math.PI) / 4 + (Math.random() - 0.5) * 0.24;
      const dist = 2.8 + Math.random() * 3.2;
      const y = 0.2 + Math.random() * 2.8;
      pos[i * 3] = Math.cos(baseAngle) * dist;
      pos[i * 3 + 1] = y;
      pos[i * 3 + 2] = Math.sin(baseAngle) * dist;
      seed[i * 4] = Math.random(); // delay
      seed[i * 4 + 1] = 0.65 + Math.random() * 0.7; // speed
      seed[i * 4 + 2] = 0.8 + Math.random() * 1.6; // size
      seed[i * 4 + 3] = (i % 6 === 0) ? 1.0 : 0.0; // crimson accent
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geom.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
    geometries.push(geom);

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: sharedUniforms.uTime,
        uGather: sharedUniforms.uGatherProgress,
        uPixelRatio: sharedUniforms.uPixelRatio,
      },
      vertexShader: `
        attribute vec4 aSeed;
        uniform float uTime;
        uniform float uGather;
        uniform float uPixelRatio;
        varying float vAlpha;
        varying float vCrimson;
        void main() {
          float p = clamp((uGather * 1.35 - aSeed.x * 0.35) * aSeed.y, 0.0, 1.0);
          float ease = 1.0 - pow(1.0 - p, 3.0);
          float spin = ease * 3.2;
          float cs = cos(spin);
          float sn = sin(spin);
          vec3 target = vec3(0.0, 0.95 + aSeed.x * 1.15, 0.0);
          vec3 rel = position - target;
          vec3 rotated = vec3(rel.x * cs - rel.z * sn, rel.y, rel.x * sn + rel.z * cs);
          vec3 cur = target + rotated * (1.0 - ease);

          vec4 mvPos = modelViewMatrix * vec4(cur, 1.0);
          gl_Position = projectionMatrix * mvPos;
          gl_PointSize = (18.0 * aSeed.z * uPixelRatio) / max(1.0, -mvPos.z);
          vAlpha = sin(p * 3.1415926) * (1.0 - smoothstep(0.92, 1.0, uGather));
          vCrimson = aSeed.w;
        }
      `,
      fragmentShader: `
        varying float vAlpha;
        varying float vCrimson;
        void main() {
          float d = length(gl_PointCoord - vec2(0.5));
          if (d > 0.5 || vAlpha <= 0.01) discard;
          float core = smoothstep(0.5, 0.04, d);
          vec3 col = mix(vec3(1.0, 0.84, 0.48), vec3(0.96, 0.30, 0.22), vCrimson);
          gl_FragColor = vec4(col, core * core * vAlpha * 0.92);
        }
      `,
    });
    materials.push(mat);
    group.add(new THREE.Points(geom, mat));
  }

  // 4B. Coiled Dragon Aura (龙气环绕)
  {
    const count = tier.auraParticles;
    const pos = new Float32Array(count * 3);
    const seed = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      pos[i * 3] = 0;
      pos[i * 3 + 1] = 1.0 + Math.random() * 1.6;
      pos[i * 3 + 2] = 0;
      seed[i * 4] = Math.random() * Math.PI * 2; // angle
      seed[i * 4 + 1] = 0.72 + Math.random() * 0.65; // radius
      seed[i * 4 + 2] = 0.7 + Math.random() * 1.4; // size
      seed[i * 4 + 3] = 0.6 + Math.random() * 0.9; // angular velocity
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geom.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
    geometries.push(geom);

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: sharedUniforms.uTime,
        uAuraAlpha: sharedUniforms.uAuraAlpha,
        uSealY: sharedUniforms.uSealY,
        uPixelRatio: sharedUniforms.uPixelRatio,
      },
      vertexShader: `
        attribute vec4 aSeed;
        uniform float uTime;
        uniform float uAuraAlpha;
        uniform float uSealY;
        uniform float uPixelRatio;
        varying float vAlpha;
        void main() {
          float ang = aSeed.x + uTime * aSeed.w * 1.65;
          float yFloat = fract((position.y - 0.9) / 1.7 + uTime * 0.24) * 1.7 + 0.9;
          float r = aSeed.y * (1.0 - (yFloat - 0.9) * 0.18);
          vec3 cur = vec3(cos(ang) * r, yFloat + uSealY, sin(ang) * r);
          vec4 mvPos = modelViewMatrix * vec4(cur, 1.0);
          gl_Position = projectionMatrix * mvPos;
          gl_PointSize = (14.0 * aSeed.z * uPixelRatio) / max(1.0, -mvPos.z);
          vAlpha = uAuraAlpha * sin(((yFloat - 0.9) / 1.7) * 3.1415926);
        }
      `,
      fragmentShader: `
        varying float vAlpha;
        void main() {
          float d = length(gl_PointCoord - vec2(0.5));
          if (d > 0.5 || vAlpha <= 0.01) discard;
          float core = smoothstep(0.5, 0.05, d);
          gl_FragColor = vec4(1.0, 0.85, 0.50, core * core * vAlpha * 0.82);
        }
      `,
    });
    materials.push(mat);
    group.add(new THREE.Points(geom, mat));
  }

  // 4C. Ballistic Impact Stardust (冲击星尘)
  {
    const count = tier.sparkParticles;
    const pos = new Float32Array(count * 3);
    const vel = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      // Emit along the square contact perimeter
      const side = i % 4;
      const along = (Math.random() - 0.5) * 2.2;
      let x = 0;
      let z = 0;
      if (side === 0) { x = along; z = 1.15; }
      else if (side === 1) { x = along; z = -1.15; }
      else if (side === 2) { x = 1.15; z = along; }
      else { x = -1.15; z = along; }
      pos[i * 3] = x;
      pos[i * 3 + 1] = 0.03;
      pos[i * 3 + 2] = z;

      const outLen = Math.hypot(x, z) || 1;
      const speed = 1.8 + Math.random() * 3.8;
      vel[i * 4] = (x / outLen) * speed + (Math.random() - 0.5) * 0.8;
      vel[i * 4 + 1] = 1.2 + Math.random() * 2.6;
      vel[i * 4 + 2] = (z / outLen) * speed + (Math.random() - 0.5) * 0.8;
      vel[i * 4 + 3] = (i % 4 === 0) ? 1.0 : 0.0; // crimson spark flag
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geom.setAttribute('aVel', new THREE.BufferAttribute(vel, 4));
    geometries.push(geom);

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uImpactTime: sharedUniforms.uImpactTime,
        uPixelRatio: sharedUniforms.uPixelRatio,
      },
      vertexShader: `
        attribute vec4 aVel;
        uniform float uImpactTime;
        uniform float uPixelRatio;
        varying float vAlpha;
        varying float vCrimson;
        void main() {
          float t = max(0.0, uImpactTime);
          vec3 cur = position + vec3(aVel.x * t, aVel.y * t - 4.8 * t * t, aVel.z * t);
          cur.y = max(0.02, cur.y);
          vec4 mvPos = modelViewMatrix * vec4(cur, 1.0);
          gl_Position = projectionMatrix * mvPos;
          float fade = step(0.001, uImpactTime) * (1.0 - smoothstep(0.25, 1.05, t));
          gl_PointSize = (16.0 * fade * uPixelRatio) / max(1.0, -mvPos.z);
          vAlpha = fade;
          vCrimson = aVel.w;
        }
      `,
      fragmentShader: `
        varying float vAlpha;
        varying float vCrimson;
        void main() {
          float d = length(gl_PointCoord - vec2(0.5));
          if (d > 0.5 || vAlpha <= 0.01) discard;
          float core = smoothstep(0.5, 0.02, d);
          vec3 col = mix(vec3(1.0, 0.88, 0.58), vec3(0.95, 0.28, 0.20), vCrimson);
          gl_FragColor = vec4(col, core * core * vAlpha);
        }
      `,
    });
    materials.push(mat);
    group.add(new THREE.Points(geom, mat));
  }

  return { group, geometries, materials };
}

// ---------------------------------------------------------------------------
// 5. SDF Shader Twin Concentric Square Shockwaves (两圈同心方形震波)
// ---------------------------------------------------------------------------
function createSdfSquareShockwave(sharedUniforms) {
  const geom = new THREE.PlaneGeometry(9.0, 9.0);
  geom.rotateX(-Math.PI / 2);
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uImpactTime: sharedUniforms.uImpactTime,
    },
    vertexShader: `
      varying vec2 vWorldXZ;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldXZ = wp.xz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uImpactTime;
      varying vec2 vWorldXZ;

      float sdRoundedBox(vec2 p, vec2 b, float r) {
        vec2 q = abs(p) - b + r;
        return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
      }

      void main() {
        if (uImpactTime <= 0.001 || uImpactTime > 1.25) discard;

        // Wave 1: Primary molten-gold square shockwave
        float p1 = clamp(uImpactTime / 0.86, 0.0, 1.0);
        float e1 = 1.0 - pow(1.0 - p1, 3.0);
        float size1 = 1.08 + e1 * 2.85;
        float d1 = abs(sdRoundedBox(vWorldXZ, vec2(size1), 0.14));
        float ring1 = smoothstep(0.11, 0.0, d1) * (1.0 - p1);

        // Wave 2: Secondary inner cinnabar-crimson concentric square shockwave
        float t2 = max(0.0, uImpactTime - 0.10);
        float p2 = clamp(t2 / 0.88, 0.0, 1.0);
        float e2 = 1.0 - pow(1.0 - p2, 3.0);
        float size2 = 0.96 + e2 * 2.32;
        float d2 = abs(sdRoundedBox(vWorldXZ, vec2(size2), 0.10));
        float ring2 = step(0.001, t2) * smoothstep(0.09, 0.0, d2) * (1.0 - p2);

        // Subtle contact floor crimson glow right under the seal square
        float baseD = sdRoundedBox(vWorldXZ, vec2(1.16), 0.08);
        float baseGlow = smoothstep(0.28, -0.1, baseD) * (1.0 - smoothstep(0.0, 0.72, uImpactTime)) * 0.45;

        vec3 col = vec3(1.0, 0.84, 0.46) * ring1 * 1.4
                 + vec3(0.92, 0.24, 0.18) * (ring2 * 1.3 + baseGlow);
        float alpha = clamp(ring1 * 0.92 + ring2 * 0.85 + baseGlow, 0.0, 1.0);
        if (alpha <= 0.005) discard;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
  const mesh = new THREE.Mesh(geom, mat);
  mesh.position.set(0, 0.015, 0);
  return { mesh, geom, mat };
}

// ---------------------------------------------------------------------------
// 6. Vermilion Carved Square Seal Imprint (SVG 显影)
// ---------------------------------------------------------------------------
function createVermilionSealSvg(label) {
  const ns = 'http://www.w3.org/2000/svg';
  const chars = Array.from(String(label || '破壁').trim()).slice(0, 2);
  const c1 = chars[0] || '破';
  const c2 = chars[1] || '壁';

  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 180 180');
  svg.setAttribute('class', 'seal-3d-svg-imprint');
  svg.setAttribute('aria-hidden', 'true');

  const defs = document.createElementNS(ns, 'defs');
  const grad = document.createElementNS(ns, 'linearGradient');
  grad.setAttribute('id', 'sg-vermilion-grad');
  grad.setAttribute('x1', '0%');
  grad.setAttribute('y1', '0%');
  grad.setAttribute('x2', '100%');
  grad.setAttribute('y2', '100%');
  const s1 = document.createElementNS(ns, 'stop');
  s1.setAttribute('offset', '0%');
  s1.setAttribute('stop-color', '#e84430');
  const s2 = document.createElementNS(ns, 'stop');
  s2.setAttribute('offset', '100%');
  s2.setAttribute('stop-color', '#b31f16');
  grad.append(s1, s2);
  defs.appendChild(grad);
  svg.appendChild(defs);

  // Outer carved square frame + inner fret corners
  const outer = document.createElementNS(ns, 'rect');
  outer.setAttribute('x', '10');
  outer.setAttribute('y', '10');
  outer.setAttribute('width', '160');
  outer.setAttribute('height', '160');
  outer.setAttribute('rx', '8');
  outer.setAttribute('fill', 'rgba(145, 22, 16, 0.22)');
  outer.setAttribute('stroke', 'url(#sg-vermilion-grad)');
  outer.setAttribute('stroke-width', '5');
  svg.appendChild(outer);

  const inner = document.createElementNS(ns, 'rect');
  inner.setAttribute('x', '22');
  inner.setAttribute('y', '22');
  inner.setAttribute('width', '136');
  inner.setAttribute('height', '136');
  inner.setAttribute('rx', '4');
  inner.setAttribute('fill', 'none');
  inner.setAttribute('stroke', 'url(#sg-vermilion-grad)');
  inner.setAttribute('stroke-width', '2');
  inner.setAttribute('stroke-dasharray', '22 6 8 6');
  svg.appendChild(inner);

  // Carved seal-script style vertical pair (right-to-left traditional balance)
  const makeChar = (ch, x, y) => {
    const t = document.createElementNS(ns, 'text');
    t.setAttribute('x', String(x));
    t.setAttribute('y', String(y));
    t.setAttribute('text-anchor', 'middle');
    t.setAttribute('dominant-baseline', 'central');
    t.setAttribute('fill', 'url(#sg-vermilion-grad)');
    t.setAttribute('font-size', '58');
    t.setAttribute('font-weight', '800');
    t.setAttribute('font-family', '"Noto Serif SC", "Songti SC", "STSong", "KaiTi", serif');
    t.textContent = ch;
    return t;
  };
  svg.appendChild(makeChar(c1, 118, 92));
  svg.appendChild(makeChar(c2, 62, 92));

  return svg;
}

// ---------------------------------------------------------------------------
// 7. GLB Asset Cache & Material Enhancement
// ---------------------------------------------------------------------------
let cachedGltfPromise = null;

function loadSealGltfTemplate() {
  if (!cachedGltfPromise) {
    const loader = new GLTFLoader();
    cachedGltfPromise = new Promise((resolve, reject) => {
      loader.load(
        SEAL_CEREMONY_CONFIG.modelUrl,
        (gltf) => resolve(gltf.scene),
        undefined,
        (err) => {
          cachedGltfPromise = null;
          reject(err instanceof Error ? err : new Error(String(err)));
        },
      );
    });
  }
  return cachedGltfPromise;
}

function buildSealMeshInstance(templateScene, sharedUniforms, tier) {
  const sealRoot = new THREE.Group();
  const cloned = templateScene.clone(true);
  const ownedMaterials = [];

  // Measure native GLB bounds and normalize to ceremony stage height (2.66 units, grounded at y=0)
  const rawBox = new THREE.Box3().setFromObject(cloned);
  const rawSize = new THREE.Vector3();
  const rawCenter = new THREE.Vector3();
  rawBox.getSize(rawSize);
  rawBox.getCenter(rawCenter);
  const modelHeight = Math.max(0.001, rawSize.y);
  const scaleFactor = SEAL_CEREMONY_CONFIG.targetHeight / modelHeight;

  cloned.scale.setScalar(scaleFactor);
  cloned.position.set(
    -rawCenter.x * scaleFactor,
    -rawBox.min.y * scaleFactor,
    -rawCenter.z * scaleFactor,
  );
  sealRoot.add(cloned);

  const modelBounds = { minY: rawBox.min.y, height: modelHeight };

  cloned.traverse((obj) => {
    if (!obj.isMesh) return;
    const name = obj.name || '';
    let layerIndex = 2; // solid default
    if (SKELETON_MESHES.has(name)) layerIndex = 0;
    else if (ORNAMENT_MESHES.has(name)) layerIndex = 1;

    const isCrimson = CRIMSON_MESHES.has(name);
    // Preserve native GLB PBR materials (transmission, volume, IOR, embedded relief & stamp textures)
    const mat = obj.material && typeof obj.material.clone === 'function'
      ? obj.material.clone()
      : new THREE.MeshStandardMaterial({ color: SEAL_CEREMONY_CONFIG.colors.gold, metalness: 0.85, roughness: 0.24 });

    // Adapt expensive transmission on low-tier GPUs while keeping translucent crystal look
    if (!tier.transmission && 'transmission' in mat && mat.transmission > 0) {
      mat.transmission = 0;
      mat.transparent = true;
      mat.opacity = 0.72;
    }

    applyForgeShader(mat, sharedUniforms, layerIndex, isCrimson, modelBounds);
    obj.material = mat;
    obj.frustumCulled = false;
    ownedMaterials.push(mat);
  });

  return { sealGroup: sealRoot, ownedMaterials };
}

// ---------------------------------------------------------------------------
// 8. Standalone Ceremony Controller (Zero Leaks, Cancelable, Re-triggerable)
// ---------------------------------------------------------------------------
export function createDragonSealCeremony() {
  let activeSession = null;

  function cleanupSession(session) {
    if (!session || session.disposed) return;
    session.disposed = true;
    if (session.rafId !== null) {
      cancelAnimationFrame(session.rafId);
      session.rafId = null;
    }
    if (session.resizeObserver) {
      session.resizeObserver.disconnect();
      session.resizeObserver = null;
    }
    for (const g of session.disposableGeometries) {
      g.dispose();
    }
    for (const m of session.disposableMaterials) {
      m.dispose();
    }
    if (session.envRenderTarget) {
      session.envRenderTarget.dispose();
      session.envRenderTarget = null;
    }
    if (session.pmremGenerator) {
      session.pmremGenerator.dispose();
      session.pmremGenerator = null;
    }
    if (session.renderer) {
      session.renderer.dispose();
      session.renderer = null;
    }
    if (session.rootEl && session.rootEl.parentNode) {
      session.rootEl.parentNode.removeChild(session.rootEl);
    }
    if (activeSession === session) {
      activeSession = null;
    }
  }

  function cancel() {
    if (activeSession) {
      cleanupSession(activeSession);
    }
  }

  async function play(options = {}) {
    if (typeof window === 'undefined' || typeof document === 'undefined') return false;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return false;
    }

    // Cancel any previous in-flight run cleanly before starting a new one
    cancel();

    const label = VALID_SEAL_LABELS.includes(options.label) ? options.label : (options.label || '破壁');
    const tier = detectQualityTier(options.quality);

    const session = {
      disposed: false,
      rafId: null,
      rootEl: null,
      renderer: null,
      pmremGenerator: null,
      envRenderTarget: null,
      resizeObserver: null,
      disposableGeometries: [],
      disposableMaterials: [],
    };
    activeSession = session;

    let templateScene;
    try {
      templateScene = await loadSealGltfTemplate();
    } catch (err) {
      console.error('[DragonSealCeremony] Failed to load dragon_seal.glb:', err);
      cleanupSession(session);
      return false;
    }
    if (session.disposed) return false;

    // Build localized overlay stage (avoids fullscreen high-cost shader fill)
    const rootEl = document.createElement('div');
    rootEl.className = 'seal-3d-stage-backdrop';
    const stageBox = document.createElement('div');
    stageBox.className = 'seal-3d-stage-box';
    rootEl.appendChild(stageBox);

    const svgImprint = createVermilionSealSvg(label);
    stageBox.appendChild(svgImprint);
    document.body.appendChild(rootEl);
    session.rootEl = rootEl;

    const getStageDims = () => {
      const w = Math.min(SEAL_CEREMONY_CONFIG.stage.maxWidthPx, Math.round(window.innerWidth * SEAL_CEREMONY_CONFIG.stage.widthRatio));
      const h = Math.min(SEAL_CEREMONY_CONFIG.stage.maxHeightPx, Math.round(window.innerHeight * SEAL_CEREMONY_CONFIG.stage.heightRatio));
      return { w: Math.max(320, w), h: Math.max(320, h) };
    };
    const initDims = getStageDims();
    stageBox.style.width = `${initDims.w}px`;
    stageBox.style.height = `${initDims.h}px`;

    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({
        alpha: true,
        antialias: tier.antialias,
        powerPreference: 'high-performance',
      });
    } catch (err) {
      console.error('[DragonSealCeremony] WebGLRenderer init failed:', err);
      cleanupSession(session);
      return false;
    }

    const dpr = Math.min(tier.dprCap, window.devicePixelRatio || 1);
    renderer.setPixelRatio(dpr);
    renderer.setSize(initDims.w, initDims.h, false);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.18;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.className = 'seal-3d-webgl-canvas';
    stageBox.insertBefore(renderer.domElement, svgImprint);
    session.renderer = renderer;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(
      SEAL_CEREMONY_CONFIG.camera.fov,
      initDims.w / initDims.h,
      SEAL_CEREMONY_CONFIG.camera.near,
      SEAL_CEREMONY_CONFIG.camera.far,
    );

    // PMREM studio environment for crisp crystal & metallic reflections
    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envRenderTarget = pmremGenerator.fromScene(roomEnv, 0.04);
    scene.environment = envRenderTarget.texture;
    roomEnv.dispose();
    session.pmremGenerator = pmremGenerator;
    session.envRenderTarget = envRenderTarget;

    // Dramatic 3-point ceremonial lighting
    const ambient = new THREE.AmbientLight(0x282018, 0.9);
    const keyLight = new THREE.DirectionalLight(0xffe1a8, 2.8);
    keyLight.position.set(3.2, 5.4, 4.2);
    const rimLight = new THREE.DirectionalLight(SEAL_CEREMONY_CONFIG.colors.rimCool, 1.8);
    rimLight.position.set(-4.0, 3.6, -3.2);
    const underCrimson = new THREE.PointLight(SEAL_CEREMONY_CONFIG.colors.crimson, 0.0, 7.5, 1.8);
    underCrimson.position.set(0, 0.32, 0.65);
    const forgeLight = new THREE.PointLight(SEAL_CEREMONY_CONFIG.colors.brightGold, 2.6, 8.0, 1.6);
    forgeLight.position.set(0, 1.4, 2.2);
    scene.add(ambient, keyLight, rimLight, underCrimson, forgeLight);

    // Shared real-time shader uniforms
    const sharedUniforms = {
      uTime: { value: 0 },
      uForgeSkeleton: { value: 0 },
      uForgeOrnament: { value: 0 },
      uForgeSolid: { value: 0 },
      uDeconstruct: { value: 0 },
      uCoreEnergy: { value: 0 },
      uImpactFlash: { value: 0 },
      uGatherProgress: { value: 0 },
      uAuraAlpha: { value: 0 },
      uSealY: { value: 0 },
      uImpactTime: { value: 0 },
      uPixelRatio: { value: dpr },
    };

    // Assemble hybrid 3D scene layers
    const sealRig = new THREE.Group();
    const { sealGroup, ownedMaterials } = buildSealMeshInstance(templateScene, sharedUniforms, tier);
    session.disposableMaterials.push(...ownedMaterials);
    sealRig.add(sealGroup);

    const curves = createProceduralCurvesGroup(sharedUniforms);
    session.disposableGeometries.push(...curves.geometries);
    session.disposableMaterials.push(...curves.materials);
    sealRig.add(curves.group);

    const raymarchCore = createLocalRaymarchCore(sharedUniforms, tier.raymarchSteps);
    session.disposableGeometries.push(raymarchCore.geom);
    session.disposableMaterials.push(raymarchCore.mat);
    sealRig.add(raymarchCore.mesh);

    scene.add(sealRig);

    const particles = createGpuParticles(sharedUniforms, tier);
    session.disposableGeometries.push(...particles.geometries);
    session.disposableMaterials.push(...particles.materials);
    scene.add(particles.group);

    const shockwave = createSdfSquareShockwave(sharedUniforms);
    session.disposableGeometries.push(shockwave.geom);
    session.disposableMaterials.push(shockwave.mat);
    scene.add(shockwave.mesh);

    // Responsive stage sizing without leaking window listeners
    const resizeObserver = new ResizeObserver(() => {
      if (session.disposed) return;
      const dims = getStageDims();
      stageBox.style.width = `${dims.w}px`;
      stageBox.style.height = `${dims.h}px`;
      camera.aspect = dims.w / dims.h;
      camera.updateProjectionMatrix();
      renderer.setSize(dims.w, dims.h, false);
    });
    resizeObserver.observe(document.documentElement);
    session.resizeObserver = resizeObserver;

    const tl = SEAL_CEREMONY_CONFIG.timeline;
    const totalSec = SEAL_CEREMONY_CONFIG.totalDurationMs / 1000;
    const startMs = performance.now();
    let impactTriggered = false;

    const tick = (now) => {
      if (session.disposed) return;
      const t = (now - startMs) / 1000;
      if (t >= totalSec) {
        cleanupSession(session);
        return;
      }

      sharedUniforms.uTime.value = t;
      sharedUniforms.uForgeSkeleton.value = smoothstep(tl.skeletonStart, tl.skeletonEnd, t);
      sharedUniforms.uForgeOrnament.value = smoothstep(tl.ornamentStart, tl.ornamentEnd, t);
      sharedUniforms.uForgeSolid.value = smoothstep(tl.solidStart, tl.solidEnd, t);
      sharedUniforms.uDeconstruct.value = smoothstep(tl.deconstructStart, tl.deconstructEnd, t);
      sharedUniforms.uGatherProgress.value = clamp01(t / 1.18);
      sharedUniforms.uAuraAlpha.value = smoothstep(0.55, 1.15, t) * (1.0 - smoothstep(2.35, 2.95, t));
      sharedUniforms.uCoreEnergy.value = smoothstep(1.05, 1.62, t) * (1.0 - smoothstep(2.35, 2.90, t));

      // Backdrop fade-in / fade-out
      const backdropAlpha = smoothstep(0.0, 0.28, t) * (1.0 - smoothstep(2.68, totalSec, t));
      rootEl.style.opacity = backdropAlpha.toFixed(3);

      // Seal vertical motion & authoritative 3D rotation (NO cartoon bounce!)
      let sealY = 0.40;
      let rotY = 0.0;
      let rotX = 0.0;

      if (t < tl.anticipationStart) {
        const k = t / tl.anticipationStart;
        sealY = 0.44 - 0.10 * smoothstep(0.0, 1.0, k);
        rotY = (1.0 - smoothstep(0.0, 1.0, k)) * 0.62;
        rotX = -0.05 * (1.0 - k);
      } else if (t < tl.anticipationEnd) {
        // Heavy upward gather before strike
        const k = (t - tl.anticipationStart) / (tl.anticipationEnd - tl.anticipationStart);
        const ease = smoothstep(0.0, 1.0, k);
        sealY = 0.34 + ease * 0.40;
        rotY = 0.0;
        rotX = -0.04 * ease;
      } else if (t < tl.slamEnd) {
        // Short, heavy cubic-in drop (140ms) — zero bounce!
        const k = (t - tl.slamStart) / (tl.slamEnd - tl.slamStart);
        const heavyDrop = k * k * k;
        sealY = 0.74 * (1.0 - heavyDrop);
        rotX = -0.04 * (1.0 - heavyDrop);
      } else if (t < tl.holdEnd) {
        // Locked dead-weight contact on the stamp plane
        sealY = 0.0;
        rotX = 0.0;
      } else {
        // Dignified vertical lift revealing the vermilion seal imprint
        const k = clamp01((t - tl.holdEnd) / (tl.liftEnd - tl.holdEnd));
        const ease = 1.0 - ((1.0 - k) ** 2);
        sealY = ease * 0.68;
        rotY = ease * 0.16;
      }

      sealRig.position.y = sealY;
      sealRig.rotation.set(rotX, rotY, 0);
      sharedUniforms.uSealY.value = sealY;

      // Impact moment (t >= slamEnd)
      if (t >= tl.slamEnd) {
        const dt = t - tl.slamEnd;
        sharedUniforms.uImpactTime.value = dt;
        sharedUniforms.uImpactFlash.value = Math.max(0, 1.0 - dt / 0.24);
        underCrimson.intensity = 2.4 + Math.max(0, 1.0 - dt / 0.35) * 4.5;

        if (!impactTriggered) {
          impactTriggered = true;
          const shell = document.querySelector('.shell');
          if (shell && typeof shell.animate === 'function') {
            shell.animate([
              { transform: 'translate3d(0, 0, 0)' },
              { transform: 'translate3d(0, 3.5px, 0)' },
              { transform: 'translate3d(0, 0.8px, 0)' },
              { transform: 'translate3d(0, 0, 0)' },
            ], { duration: 180, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
          }
        }
      } else {
        underCrimson.intensity = smoothstep(0.9, 1.7, t) * 1.8;
      }

      // Dynamic key light orbit for living metallic & dragon-scale highlights
      forgeLight.position.x = Math.sin(t * 2.2) * 2.1;
      forgeLight.position.y = 0.4 + smoothstep(0.0, 1.5, t) * 2.1;
      forgeLight.intensity = 2.2 + (1.0 - smoothstep(1.5, 2.2, t)) * 2.4;

      // Camera subtle orbital convergence + aspect-ratio distance compensation + damped impact impulse
      const camEase = smoothstep(0.0, 1.65, t);
      const sp = SEAL_CEREMONY_CONFIG.camera.startPos;
      const ip = SEAL_CEREMONY_CONFIG.camera.impactPos;
      const aspectComp = camera.aspect < 1.15 ? (1.15 / Math.max(0.55, camera.aspect)) : 1.0;
      const impactShake = t >= tl.slamEnd ? Math.exp(-(t - tl.slamEnd) * 18.0) * 0.08 : 0.0;
      camera.position.set(
        (sp[0] + (ip[0] - sp[0]) * camEase) * aspectComp,
        sp[1] + (ip[1] - sp[1]) * camEase - impactShake,
        (sp[2] + (ip[2] - sp[2]) * camEase) * aspectComp,
      );
      camera.lookAt(
        SEAL_CEREMONY_CONFIG.camera.lookAt[0],
        SEAL_CEREMONY_CONFIG.camera.lookAt[1] - impactShake * 0.4,
        SEAL_CEREMONY_CONFIG.camera.lookAt[2],
      );

      // SVG Vermilion Seal Imprint reveal right as the seal lifts off
      if (t >= tl.imprintRevealAt) {
        const rev = smoothstep(tl.imprintRevealAt, tl.imprintRevealAt + 0.30, t);
        const fade = 1.0 - smoothstep(tl.imprintFadeStart, totalSec - 0.06, t);
        const op = rev * fade;
        const scale = 1.08 - rev * 0.08;
        svgImprint.style.opacity = op.toFixed(3);
        svgImprint.style.transform = `translate(-50%, -50%) scale(${scale.toFixed(3)})`;
      }

      renderer.render(scene, camera);
      session.rafId = requestAnimationFrame(tick);
    };

    session.rafId = requestAnimationFrame(tick);
    return true;
  }

  return {
    play,
    cancel,
    preload: () => loadSealGltfTemplate(),
    isRunning: () => Boolean(activeSession && !activeSession.disposed),
    destroy: () => {
      cancel();
      cachedGltfPromise = null;
    },
  };
}

// Mount non-invasive global bridge for host3-app.js
if (typeof window !== 'undefined') {
  const controller = createDragonSealCeremony();
  window.StudyGuardSealCeremony = controller;
  setTimeout(() => {
    controller.preload().catch((err) => {
      console.warn('[DragonSealCeremony] Background preload skipped:', err.message);
    });
  }, 2200);
}
