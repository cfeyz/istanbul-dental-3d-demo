import * as THREE from 'three';

/**
 * DentalScene3D — Istanbul Dental Center
 * OOP Three.js Scene Manager
 *
 * PERFORMANCE TARGETS:
 * - Draw calls < 100
 * - InstancedMesh for particle sparkles
 * - Procedural tooth geometry (no external assets)
 * - Custom ShaderMaterial for Fresnel rim light + glow
 *
 * 3-Act Scroll Architecture:
 * - Act 1 (0–28%):  Hero — tooth floats, sparkle halo
 * - Act 2 (30–68%): Services — tooth morphs/explodes
 * - Act 3 (72–100%): CTA — tooth gleams, big pulse
 */

// ─── Fresnel Rim Light Shader ──────────────────────────────────────────────
const toothVertexShader = `
  varying vec3 vNormal;
  varying vec3 vViewDir;
  varying vec3 vWorldPos;
  uniform float uTime;
  uniform float uPulse;

  void main() {
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    vNormal = normalize(normalMatrix * normal);
    vViewDir = normalize(cameraPosition - worldPos.xyz);

    // subtle breathe
    vec3 pos = position + normal * sin(uTime * 1.5 + position.y * 3.0) * 0.012 * uPulse;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
  }
`;

const toothFragmentShader = `
  varying vec3 vNormal;
  varying vec3 vViewDir;
  varying vec3 vWorldPos;
  uniform float uTime;
  uniform float uPulse;
  uniform vec3  uBaseColor;
  uniform vec3  uRimColor;
  uniform float uRimPower;

  void main() {
    // Fresnel rim
    float fresnel = pow(1.0 - clamp(dot(vNormal, vViewDir), 0.0, 1.0), uRimPower);

    // Subsurface scatter fake — warm ivory base
    vec3 base = mix(uBaseColor, vec3(1.0, 0.97, 0.92), 0.5);

    // Pulse glow on rim
    float pulseFactor = 0.5 + 0.5 * sin(uTime * 2.0);
    vec3 rim = uRimColor * fresnel * (1.0 + pulseFactor * uPulse * 0.6);

    // Specular highlight
    vec3 lightDir = normalize(vec3(1.0, 1.5, 1.0));
    float spec = pow(max(dot(reflect(-lightDir, vNormal), vViewDir), 0.0), 64.0);

    vec3 color = base + rim + vec3(spec * 0.6);

    // Gradient fade toward base of tooth
    float yFade = clamp(vWorldPos.y * 0.5 + 0.5, 0.0, 1.0);
    color = mix(color * 0.7, color, yFade);

    gl_FragColor = vec4(color, 1.0);
  }
`;

// ─── Sparkle Particle Shader ────────────────────────────────────────────────
const sparkleVertexShader = `
  attribute float aSize;
  attribute float aPhase;
  uniform float uTime;
  varying float vAlpha;

  void main() {
    float t = mod(uTime * 0.8 + aPhase, 1.0);
    vAlpha = sin(t * 3.14159) * 0.9;

    vec3 pos = position;
    // drift outward over lifetime
    pos += normalize(position) * t * 0.6;
    // gentle spiral
    float angle = t * 6.28 + aPhase * 6.28;
    pos.x += cos(angle) * 0.15 * t;
    pos.z += sin(angle) * 0.15 * t;

    vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
    gl_PointSize = aSize * (1.0 - t * 0.5) * (300.0 / -mvPos.z);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const sparkleFragmentShader = `
  varying float vAlpha;
  uniform vec3 uColor;

  void main() {
    vec2 uv = gl_PointCoord - 0.5;
    float d = length(uv);
    float disc = 1.0 - smoothstep(0.3, 0.5, d);
    float glow = exp(-d * 8.0) * 0.5;
    gl_FragColor = vec4(uColor, (disc + glow) * vAlpha);
  }
`;

// ─── Main Scene Class ───────────────────────────────────────────────────────
class DentalScene3D {
  constructor(canvasId = 'scene-canvas') {
    this.canvas    = document.getElementById(canvasId);
    this.scene     = null;
    this.camera    = null;
    this.renderer  = null;
    this.clock     = new THREE.Clock();
    this.scrollProgress = 0;
    this.isVisible  = true;
    this.animationId = null;
    this.isMobile   = window.innerWidth < 768;

    // Brand colors
    this.colors = {
      primary:   new THREE.Color(0x1a6bb5),
      secondary: new THREE.Color(0x2ecc71),
      bg:        new THREE.Color(0x0a0a1a),
      rimBlue:   new THREE.Color(0x4db8ff),
      rimGreen:  new THREE.Color(0x2ecc71),
      ivory:     new THREE.Color(0xf8f4ee),
    };

    // 3-Act boundaries
    this.acts = {
      1: { start: 0.00, end: 0.28 },
      2: { start: 0.30, end: 0.68 },
      3: { start: 0.72, end: 1.00 },
    };

    this._init();
    this._buildScene();
    this._bindEvents();
    this._animate();
  }

  // ── Renderer + Camera ──────────────────────────────────────────────────────
  _init() {
    this.scene = new THREE.Scene();
    this.scene.background = this.colors.bg;
    this.scene.fog = new THREE.FogExp2(0x0a0a1a, 0.035);

    this.camera = new THREE.PerspectiveCamera(
      55,
      window.innerWidth / window.innerHeight,
      0.1,
      200
    );
    this.camera.position.set(0, 0.3, 6);

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: !this.isMobile,
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping      = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.3;
  }

  // ── Scene Objects ──────────────────────────────────────────────────────────
  _buildScene() {
    this._buildLights();
    this._buildTooth();
    this._buildSparkles();
    this._buildAmbientParticles();
    this._buildServiceOrbs();
    this._buildGridPlane();
  }

  _buildLights() {
    const ambient = new THREE.AmbientLight(0xffffff, 0.35);
    this.scene.add(ambient);

    // Key light — warm
    const key = new THREE.DirectionalLight(0xfff4e0, 1.4);
    key.position.set(4, 6, 4);
    this.scene.add(key);

    // Rim light — brand blue
    this.rimLight = new THREE.PointLight(0x1a6bb5, 3.0, 20);
    this.rimLight.position.set(-4, 2, -3);
    this.scene.add(this.rimLight);

    // Fill light — green
    const fill = new THREE.PointLight(0x2ecc71, 1.2, 15);
    fill.position.set(3, -2, 3);
    this.scene.add(fill);

    // Top spot
    const top = new THREE.SpotLight(0xffffff, 2.5, 30, Math.PI / 6, 0.3);
    top.position.set(0, 10, 2);
    this.scene.add(top);
  }

  // Procedural tooth: tapered cylinder body + dome crown + root tip
  _buildTooth() {
    this.toothGroup = new THREE.Group();

    // Shared shader uniforms
    this.toothUniforms = {
      uTime:      { value: 0 },
      uPulse:     { value: 0 },
      uBaseColor: { value: this.colors.ivory },
      uRimColor:  { value: this.colors.rimBlue },
      uRimPower:  { value: 2.8 },
    };

    const toothMat = new THREE.ShaderMaterial({
      vertexShader:   toothVertexShader,
      fragmentShader: toothFragmentShader,
      uniforms:       this.toothUniforms,
      side: THREE.FrontSide,
    });

    // Crown — flattened sphere
    const crownGeo = new THREE.SphereGeometry(0.85, 32, 24);
    // Squash Y
    crownGeo.attributes.position.array.forEach((_, i) => {
      if (i % 3 === 1) crownGeo.attributes.position.array[i] *= 0.72;
    });
    crownGeo.attributes.position.needsUpdate = true;
    crownGeo.computeVertexNormals();
    const crown = new THREE.Mesh(crownGeo, toothMat);
    crown.position.y = 0.5;
    this.toothGroup.add(crown);

    // Body — tapered cylinder
    const bodyGeo = new THREE.CylinderGeometry(0.68, 0.52, 1.1, 32, 4, false);
    const body = new THREE.Mesh(bodyGeo, toothMat);
    body.position.y = -0.35;
    this.toothGroup.add(body);

    // Roots — 2 tapered cones
    const rootMat = toothMat.clone();
    rootMat.uniforms = {
      ...this.toothUniforms,
      uRimColor: { value: new THREE.Color(0x2ecc71) },
    };

    const rootGeo = new THREE.ConeGeometry(0.22, 0.85, 16);
    const root1 = new THREE.Mesh(rootGeo, rootMat);
    root1.position.set(-0.3, -1.28, 0);
    this.toothGroup.add(root1);

    const root2 = new THREE.Mesh(rootGeo, rootMat);
    root2.position.set(0.3, -1.28, 0);
    this.toothGroup.add(root2);

    // Cusp bumps on crown top (4 bumps)
    const cuspGeo = new THREE.SphereGeometry(0.18, 12, 8);
    const cuspMat = toothMat.clone();
    const cuspPositions = [
      [-0.28, 0.95, 0.28], [0.28, 0.95, 0.28],
      [-0.28, 0.95, -0.28], [0.28, 0.95, -0.28],
    ];
    cuspPositions.forEach(([x, y, z]) => {
      const cusp = new THREE.Mesh(cuspGeo, cuspMat);
      cusp.position.set(x, y, z);
      this.toothGroup.add(cusp);
    });

    // Glow halo — AdditiveBlending ring
    const haloGeo = new THREE.TorusGeometry(1.4, 0.06, 12, 64);
    const haloMat = new THREE.MeshBasicMaterial({
      color: 0x1a6bb5,
      transparent: true,
      opacity: 0.35,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.haloMesh = new THREE.Mesh(haloGeo, haloMat);
    this.haloMesh.rotation.x = Math.PI / 2;
    this.haloMesh.position.y = -0.1;
    this.toothGroup.add(this.haloMesh);

    // Second halo — green tint
    const halo2Geo = new THREE.TorusGeometry(1.7, 0.03, 8, 64);
    const halo2Mat = new THREE.MeshBasicMaterial({
      color: 0x2ecc71,
      transparent: true,
      opacity: 0.2,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.halo2Mesh = new THREE.Mesh(halo2Geo, halo2Mat);
    this.halo2Mesh.rotation.x = Math.PI / 2.4;
    this.halo2Mesh.position.y = 0;
    this.toothGroup.add(this.halo2Mesh);

    this.toothGroup.position.set(1.2, 0, 0);
    this.scene.add(this.toothGroup);

    // Save references for disposal
    this._toothMeshes = this.toothGroup.children;
  }

  // Dental sparkle — InstancedMesh points spawning around tooth
  _buildSparkles() {
    const count = this.isMobile ? 120 : 280;
    const geo   = new THREE.BufferGeometry();

    const positions = new Float32Array(count * 3);
    const sizes     = new Float32Array(count);
    const phases    = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      // Spawn on sphere around tooth
      const phi   = Math.random() * Math.PI * 2;
      const theta = Math.acos(2 * Math.random() - 1);
      const r     = 1.2 + Math.random() * 0.8;
      positions[i * 3]     = r * Math.sin(theta) * Math.cos(phi);
      positions[i * 3 + 1] = r * Math.cos(theta);
      positions[i * 3 + 2] = r * Math.sin(theta) * Math.sin(phi);
      sizes[i]  = 3 + Math.random() * 6;
      phases[i] = Math.random();
    }

    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aSize',    new THREE.BufferAttribute(sizes, 1));
    geo.setAttribute('aPhase',   new THREE.BufferAttribute(phases, 1));

    this.sparkleUniforms = {
      uTime:  { value: 0 },
      uColor: { value: new THREE.Color(0x7dd3fc) },
    };

    const mat = new THREE.ShaderMaterial({
      vertexShader:   sparkleVertexShader,
      fragmentShader: sparkleFragmentShader,
      uniforms:       this.sparkleUniforms,
      transparent:    true,
      depthWrite:     false,
      blending:       THREE.AdditiveBlending,
    });

    this.sparkles = new THREE.Points(geo, mat);
    this.sparkles.position.copy(this.toothGroup.position);
    this.scene.add(this.sparkles);
  }

  // Ambient background particles — wide field
  _buildAmbientParticles() {
    const count = this.isMobile ? 400 : 900;
    const geo   = new THREE.BufferGeometry();
    const pos   = new Float32Array(count * 3);

    for (let i = 0; i < count * 3; i += 3) {
      pos[i]     = (Math.random() - 0.5) * 30;
      pos[i + 1] = (Math.random() - 0.5) * 25;
      pos[i + 2] = (Math.random() - 0.5) * 20;
    }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));

    const mat = new THREE.PointsMaterial({
      color:          0x1a6bb5,
      size:           0.04,
      transparent:    true,
      opacity:        0.45,
      sizeAttenuation: true,
      blending:       THREE.AdditiveBlending,
      depthWrite:     false,
    });

    this.ambientParticles = new THREE.Points(geo, mat);
    this.scene.add(this.ambientParticles);
  }

  // Service section — 3 glowing orbs representing treatments
  _buildServiceOrbs() {
    this.serviceOrbs = new THREE.Group();
    const orbColors = [0x1a6bb5, 0x2ecc71, 0x7dd3fc];
    const positions = [[-2.5, 0, -2], [0, 0, -3], [2.5, 0, -2]];

    orbColors.forEach((color, i) => {
      const geo = new THREE.IcosahedronGeometry(0.38, 3);
      const mat = new THREE.MeshStandardMaterial({
        color,
        emissive: new THREE.Color(color),
        emissiveIntensity: 0.6,
        metalness: 0.3,
        roughness: 0.15,
        transparent: true,
        opacity: 0,
      });
      const orb = new THREE.Mesh(geo, mat);
      orb.position.set(...positions[i]);
      orb.userData.basePos = { ...orb.position };
      orb.userData.phase   = i * (Math.PI * 2 / 3);
      this.serviceOrbs.add(orb);
    });

    this.scene.add(this.serviceOrbs);
  }

  // Subtle grid floor
  _buildGridPlane() {
    const grid = new THREE.GridHelper(40, 40, 0x1a6bb5, 0x0d2a4a);
    grid.material.transparent = true;
    grid.material.opacity = 0.18;
    grid.position.y = -3.5;
    this.scene.add(grid);
  }

  // ── Event Binding ──────────────────────────────────────────────────────────
  _bindEvents() {
    this._onScroll = () => {
      const max = document.body.scrollHeight - window.innerHeight;
      this.scrollProgress = max > 0 ? Math.min(window.scrollY / max, 1) : 0;
    };
    window.addEventListener('scroll', this._onScroll, { passive: true });

    this._onResize = () => this._resize();
    window.addEventListener('resize', this._onResize);

    // Pause render when canvas off-screen
    const obs = new IntersectionObserver(
      e => { this.isVisible = e[0].isIntersecting; },
      { threshold: 0.01 }
    );
    obs.observe(this.canvas);

    // Nav scroll effect
    window.addEventListener('scroll', () => {
      const nav = document.getElementById('main-nav');
      if (nav) nav.classList.toggle('scrolled', window.scrollY > 60);
    }, { passive: true });
  }

  // ── Act Helpers ────────────────────────────────────────────────────────────
  _currentAct() {
    for (const [act, r] of Object.entries(this.acts)) {
      if (this.scrollProgress >= r.start && this.scrollProgress <= r.end)
        return parseInt(act);
    }
    return this.scrollProgress < 0.30 ? 1 : 3;
  }

  _actProgress(act) {
    const r = this.acts[act];
    if (!r) return 0;
    return Math.max(0, Math.min(1,
      (this.scrollProgress - r.start) / (r.end - r.start)
    ));
  }

  // ── Per-Frame Update ───────────────────────────────────────────────────────
  _update() {
    const t    = this.clock.getElapsedTime();
    const act  = this._currentAct();
    const prog = this._actProgress(act);

    // Update shader time
    this.toothUniforms.uTime.value    = t;
    this.sparkleUniforms.uTime.value  = t;

    // Rim light pulse
    this.rimLight.intensity = 2.5 + Math.sin(t * 1.8) * 0.8;

    // ── ACT 1: HERO ──────────────────────────────────────────────────────────
    if (act === 1) {
      this.toothUniforms.uPulse.value = 0.4 + Math.sin(t * 1.2) * 0.2;

      // Gentle float + rotate
      this.toothGroup.rotation.y = t * 0.35;
      this.toothGroup.rotation.z = Math.sin(t * 0.6) * 0.06;
      this.toothGroup.position.y = Math.sin(t * 0.9) * 0.18;
      this.toothGroup.position.x = 1.2 + Math.sin(t * 0.4) * 0.05;
      this.toothGroup.scale.setScalar(1);

      // Halo breathe
      const haloScale = 1 + Math.sin(t * 1.4) * 0.07;
      this.haloMesh.scale.setScalar(haloScale);
      this.halo2Mesh.rotation.z = t * 0.2;
      this.haloMesh.material.opacity  = 0.3 + Math.sin(t * 1.4) * 0.1;
      this.halo2Mesh.material.opacity = 0.15 + Math.sin(t * 1.1) * 0.07;

      // Sparkles visible
      this.sparkles.material.uniforms.uColor.value.set(0x7dd3fc);
      this.sparkles.visible = true;

      // Camera default
      this.camera.position.z = THREE.MathUtils.lerp(this.camera.position.z, 6, 0.04);
      this.camera.position.y = THREE.MathUtils.lerp(this.camera.position.y, 0.3, 0.04);

      // Service orbs hidden
      this.serviceOrbs.children.forEach(o => {
        o.material.opacity = THREE.MathUtils.lerp(o.material.opacity, 0, 0.08);
      });
    }

    // ── ACT 2: SERVICES ──────────────────────────────────────────────────────
    if (act === 2) {
      this.toothUniforms.uPulse.value = 0.8 + prog * 0.4;

      // Tooth spins fast then slows to left side
      const spinSpeed = THREE.MathUtils.lerp(0.35, 0.15, prog);
      this.toothGroup.rotation.y = t * spinSpeed;
      this.toothGroup.position.x = THREE.MathUtils.lerp(1.2, -1.8, prog);
      this.toothGroup.position.y = Math.sin(t * 0.9) * 0.12;

      // Scale pulse
      const s = 1 + Math.sin(t * 2.0) * 0.04 * (1 - prog) + prog * 0.15;
      this.toothGroup.scale.setScalar(s);

      // Camera pull back
      this.camera.position.z = THREE.MathUtils.lerp(6, 7.5, prog);

      // Service orbs fade in staggered
      this.serviceOrbs.children.forEach((o, i) => {
        const delay = i * 0.12;
        const targetOpacity = Math.max(0, prog - delay) * 1.2;
        o.material.opacity = THREE.MathUtils.lerp(
          o.material.opacity, Math.min(targetOpacity, 0.85), 0.06
        );
        // Bob
        o.position.y = o.userData.basePos.y + Math.sin(t * 0.8 + o.userData.phase) * 0.18;
        o.rotation.y = t * 0.5 + o.userData.phase;
      });

      // Sparkles colour shift to green
      this.sparkles.material.uniforms.uColor.value.lerp(
        new THREE.Color(0x2ecc71), 0.03
      );

      // Rim light shift
      this.rimLight.color.lerp(new THREE.Color(0x2ecc71), 0.02);
    }

    // ── ACT 3: CTA ───────────────────────────────────────────────────────────
    if (act === 3) {
      this.toothUniforms.uPulse.value = 1.5 + Math.sin(t * 2.5) * 0.5;

      // Tooth centres, big glamour spin
      this.toothGroup.rotation.y = t * 0.22;
      this.toothGroup.position.x = THREE.MathUtils.lerp(this.toothGroup.position.x, 0, 0.05);
      this.toothGroup.position.y = Math.sin(t * 1.0) * 0.22;
      this.toothGroup.scale.setScalar(
        THREE.MathUtils.lerp(this.toothGroup.scale.x, 1.35, 0.04)
      );

      // Halos blazing
      this.haloMesh.material.opacity  = 0.55 + Math.sin(t * 2.5) * 0.2;
      this.halo2Mesh.material.opacity = 0.35 + Math.sin(t * 1.8) * 0.15;
      const bigScale = 1.3 + Math.sin(t * 2.5) * 0.12;
      this.haloMesh.scale.setScalar(bigScale);

      // Camera close for impact
      this.camera.position.z = THREE.MathUtils.lerp(this.camera.position.z, 5.2, 0.04);
      this.camera.position.y = THREE.MathUtils.lerp(this.camera.position.y, 0.1, 0.04);

      // Rim back to blue
      this.rimLight.color.lerp(new THREE.Color(0x1a6bb5), 0.04);

      // Sparkles high intensity white-blue
      this.sparkles.material.uniforms.uColor.value.lerp(
        new THREE.Color(0xffffff), 0.03
      );

      // Service orbs fade out
      this.serviceOrbs.children.forEach(o => {
        o.material.opacity = THREE.MathUtils.lerp(o.material.opacity, 0, 0.06);
      });
    }

    // ── Always ────────────────────────────────────────────────────────────────
    this.ambientParticles.rotation.y = t * 0.022;
    this.ambientParticles.rotation.x = t * 0.009;

    this.sparkles.position.copy(this.toothGroup.position);

    this.camera.lookAt(
      this.toothGroup.position.x * 0.3,
      this.toothGroup.position.y * 0.2,
      0
    );
  }

  // ── Render Loop ────────────────────────────────────────────────────────────
  _animate() {
    this.animationId = requestAnimationFrame(() => this._animate());
    if (!this.isVisible) return;
    this._update();
    this.renderer.render(this.scene, this.camera);
  }

  // ── Resize ─────────────────────────────────────────────────────────────────
  _resize() {
    this.isMobile = window.innerWidth < 768;
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  }

  // ── Dispose ────────────────────────────────────────────────────────────────
  dispose() {
    cancelAnimationFrame(this.animationId);
    window.removeEventListener('scroll', this._onScroll);
    window.removeEventListener('resize', this._onResize);

    this.scene.traverse(child => {
      if (!child.isMesh && !child.isPoints) return;
      child.geometry?.dispose();
      const mats = Array.isArray(child.material)
        ? child.material : [child.material];
      mats.forEach(m => m?.dispose());
    });

    this.renderer.dispose();
    console.log('DentalScene3D disposed ✓');
  }
}

// ── Bootstrap ─────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  const scene = new DentalScene3D('scene-canvas');

  // Lead form
  const form    = document.getElementById('lead-form');
  const success = document.getElementById('form-success');

  if (form) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      data.source   = 'istanbul-dental-center-3d-site';
      data.timestamp = new Date().toISOString();

      console.log('Lead captured:', data);

      // POST to webhook if available, silently fail
      try {
        await fetch('/api/lead', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data),
        });
      } catch (_) { /* offline / no backend — still show success */ }

      form.style.display = 'none';
      if (success) success.style.display = 'flex';
    });
  }

  // Smooth scroll for nav links
  document.querySelectorAll('a[href^="#"]').forEach(a => {
    a.addEventListener('click', e => {
      const target = document.querySelector(a.getAttribute('href'));
      if (target) {
        e.preventDefault();
        target.scrollIntoView({ behavior: 'smooth' });
      }
    });
  });

  // Expose for debug
  window.__dentalScene = scene;
});

export { DentalScene3D };
