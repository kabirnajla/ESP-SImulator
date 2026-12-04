import * as THREE from 'three';

const VERTEX_SHADER = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const FRAGMENT_SHADER = `
  uniform sampler2D tColor;
  uniform sampler2D tNormal;
  uniform sampler2D tDepth;
  uniform vec2 texel;
  uniform float thickness;
  uniform float depthRange;
  uniform float depthThreshold;
  uniform float normalThreshold;
  uniform vec3 lineColor;
  uniform float lineOpacity;
  varying vec2 vUv;

  float depthAt(vec2 uv) {
    return texture2D(tDepth, uv).r * depthRange;
  }

  float edgePair(vec2 uv, vec2 off, float d0, vec4 n0) {
    vec4 na = texture2D(tNormal, uv + off);
    vec4 nb = texture2D(tNormal, uv - off);
    float da = depthAt(uv + off);
    float db = depthAt(uv - off);

    float e = max(abs(na.a - n0.a), abs(nb.a - n0.a));

    if (n0.a > 0.5) {
      float lap = abs(da + db - 2.0 * d0);
      float stepA = (na.a > 0.5) ? abs(da - d0) : 0.0;
      float stepB = (nb.a > 0.5) ? abs(db - d0) : 0.0;
      float dEdge = smoothstep(depthThreshold, depthThreshold * 2.0, min(lap, max(stepA, stepB) * 2.0));
      e = max(e, dEdge);

      vec3 c = n0.xyz * 2.0 - 1.0;
      float ca = na.a > 0.5 ? 1.0 - dot(c, na.xyz * 2.0 - 1.0) : 0.0;
      float cb = nb.a > 0.5 ? 1.0 - dot(c, nb.xyz * 2.0 - 1.0) : 0.0;
      e = max(e, 0.9 * smoothstep(normalThreshold, normalThreshold * 2.2, max(ca, cb)));
    }
    return e;
  }

  void main() {
    vec4 col = texture2D(tColor, vUv);
    vec4 n0 = texture2D(tNormal, vUv);
    float d0 = depthAt(vUv);

    vec2 o = texel * thickness;
    float e = 0.0;
    e = max(e, edgePair(vUv, vec2(o.x, 0.0), d0, n0));
    e = max(e, edgePair(vUv, vec2(0.0, o.y), d0, n0));
    e = max(e, edgePair(vUv, vec2(o.x, o.y) * 0.7071, d0, n0));
    e = max(e, edgePair(vUv, vec2(o.x, -o.y) * 0.7071, d0, n0));

    float e2 = 0.0;
    vec2 o2 = o * 1.45;
    e2 = max(e2, edgePair(vUv, vec2(o2.x, 0.0), d0, n0));
    e2 = max(e2, edgePair(vUv, vec2(0.0, o2.y), d0, n0));
    e = max(e, e2 * 0.35);
    e *= lineOpacity;

    vec3 outRgb = mix(col.rgb, lineColor, e);
    gl_FragColor = vec4(outRgb, 1.0);
    #include <colorspace_fragment>
  }
`;

export class CadOutlinePass {
  private renderer: THREE.WebGLRenderer;
  private colorTarget: THREE.WebGLRenderTarget;
  private normalTarget: THREE.WebGLRenderTarget;
  private normalMaterial: THREE.MeshNormalMaterial;
  private material: THREE.ShaderMaterial;
  private quadScene: THREE.Scene;
  private quadCamera: THREE.OrthographicCamera;
  private quadMesh: THREE.Mesh;
  private quadGeo: THREE.BufferGeometry;
  private clearColor = new THREE.Color();
  private thickness: number;

  constructor(
    renderer: THREE.WebGLRenderer,
    isSoftwareGl: boolean,
    opts?: { lineColor?: string; thickness?: number; opacity?: number },
  ) {
    this.renderer = renderer;
    this.thickness = opts?.thickness ?? 1.05;

    this.colorTarget = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.UnsignedByteType,
      samples: isSoftwareGl ? 0 : 4,
    });
    const depthTex = new THREE.DepthTexture(1, 1);
    depthTex.type = THREE.UnsignedIntType;
    this.normalTarget = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.UnsignedByteType,
      depthTexture: depthTex,
    });

    this.normalMaterial = new THREE.MeshNormalMaterial();
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      uniforms: {
        tColor: { value: this.colorTarget.texture },
        tNormal: { value: this.normalTarget.texture },
        tDepth: { value: this.normalTarget.depthTexture },
        texel: { value: new THREE.Vector2(1, 1) },
        thickness: { value: this.thickness },
        depthRange: { value: 1 },
        depthThreshold: { value: 0.55 },
        normalThreshold: { value: 0.24 },
        lineColor: { value: new THREE.Color(opts?.lineColor ?? '#151a2c') },
        lineOpacity: { value: opts?.opacity ?? 0.92 },
      },
      depthTest: false,
      depthWrite: false,
    });

    this.quadGeo = new THREE.BufferGeometry();
    this.quadGeo.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([-1, 3, 0, -1, -1, 0, 3, -1, 0], 3),
    );
    this.quadGeo.setAttribute(
      'uv',
      new THREE.Float32BufferAttribute([0, 2, 0, 0, 2, 0], 2),
    );
    this.quadMesh = new THREE.Mesh(this.quadGeo, this.material);
    this.quadScene = new THREE.Scene();
    this.quadScene.add(this.quadMesh);
    this.quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  }

  setSize(width: number, height: number, pixelRatio: number) {
    const w = Math.max(1, Math.round(width * pixelRatio));
    const h = Math.max(1, Math.round(height * pixelRatio));
    this.colorTarget.setSize(w, h);
    this.normalTarget.setSize(w, h);
    this.material.uniforms.texel.value.set(1 / w, 1 / h);
    this.material.uniforms.thickness.value = this.thickness * pixelRatio;
  }

  render(scene: THREE.Scene, camera: THREE.Camera) {
    const r = this.renderer;
    const prevAlpha = r.getClearAlpha();
    r.getClearColor(this.clearColor);
    const prevMask = camera.layers.mask;
    const prevBg = scene.background;
    const prevFog = scene.fog;

    if (camera instanceof THREE.PerspectiveCamera || camera instanceof THREE.OrthographicCamera) {
      this.material.uniforms.depthRange.value = camera.far - camera.near;
    }

    // 1. Render Normal + Depth ONLY for layer 0 (hardware & enclosure meshes)
    r.setClearColor(0x000000, 0);
    scene.background = null;
    scene.fog = null;
    camera.layers.set(0);
    scene.overrideMaterial = this.normalMaterial;
    r.setRenderTarget(this.normalTarget);
    r.clear();
    r.render(scene, camera);
    scene.overrideMaterial = null;

    // 2. Render full colored scene across all layers
    scene.background = prevBg;
    scene.fog = prevFog;
    r.setClearColor(this.clearColor, prevAlpha);
    camera.layers.enableAll();
    r.setRenderTarget(this.colorTarget);
    r.clear();
    r.render(scene, camera);

    // 3. Composite ink outlines onto screen
    camera.layers.mask = prevMask;
    r.setRenderTarget(null);
    r.clear();
    r.render(this.quadScene, this.quadCamera);
  }

  dispose() {
    this.colorTarget.dispose();
    this.normalTarget.dispose();
    this.normalMaterial.dispose();
    this.material.dispose();
    this.quadGeo.dispose();
  }
}
