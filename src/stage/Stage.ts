import {
  AmbientLight,
  CanvasTexture,
  Color,
  DirectionalLight,
  HemisphereLight,
  Mesh,
  MeshBasicMaterial,
  NoToneMapping,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  SRGBColorSpace,
  WebGLRenderer,
  type Object3D,
} from 'three';
import { loadErrors } from '../loading/errors';
import { QualityManager } from './quality';

/** Warm brown for the floor shadow; a grey shadow would look dirty on peach paper. */
const SHADOW_INK = new Color('#5a3a26');

function makeShadowTexture(): CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.45, 'rgba(255,255,255,0.55)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

export interface StageEvents {
  onContextLost(): void;
  onContextRestored(): void;
}

/**
 * Renderer, scene, interim lighting and the soft floor shadow (DESIGN §6). The
 * backdrop is CSS behind a transparent canvas until the studio arrives in M4.
 */
export class Stage {
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(30, 1, 0.1, 1000);
  readonly quality: QualityManager;
  readonly maxTextureSize: number;

  private readonly key: DirectionalLight;
  private readonly shadow: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private width = 1;
  private height = 1;
  private contextLost = false;

  constructor(
    private readonly container: HTMLElement,
    events: StageEvents,
  ) {
    try {
      this.renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    } catch (error) {
      throw loadErrors.webglUnavailable(error instanceof Error ? error.message : String(error));
    }
    const r = this.renderer;
    r.outputColorSpace = SRGBColorSpace;
    r.toneMapping = NoToneMapping;
    r.setClearColor(0x000000, 0);
    r.domElement.classList.add('stage-canvas');
    r.domElement.setAttribute('aria-label', 'Your companion');
    r.domElement.setAttribute('role', 'img');
    container.append(r.domElement);
    this.maxTextureSize = Math.min(r.capabilities.maxTextureSize, 4096);

    this.quality = new QualityManager(Math.min(window.devicePixelRatio || 1, 2), (dpr) => {
      r.setPixelRatio(dpr);
      r.setSize(this.width, this.height, false);
    });

    // Interim warm light (the golden-hour studio is M4). Tuned so a flat-lit texel
    // renders close to its texture value: MMD materials expect a ~0.6 grey key plus
    // ambient, and over-driving either is what makes PMX models look washed out.
    this.key = new DirectionalLight(new Color('#fff1e2'), 2.9);
    this.key.position.set(-0.55, 1, 0.9);
    const fill = new HemisphereLight(new Color('#fff3e8'), new Color('#e9d8c8'), 0.35);
    const ambient = new AmbientLight(new Color('#fffaf4'), 0.42);
    this.scene.add(this.key, this.key.target, fill, ambient);

    this.shadow = new Mesh(
      new PlaneGeometry(1, 1),
      new MeshBasicMaterial({ map: makeShadowTexture(), color: SHADOW_INK, transparent: true, opacity: 0.28, depthWrite: false }),
    );
    this.shadow.rotation.x = -Math.PI / 2;
    this.shadow.renderOrder = -1;
    this.shadow.visible = false;
    this.scene.add(this.shadow);

    r.domElement.addEventListener('webglcontextlost', (event) => {
      event.preventDefault();
      this.contextLost = true;
      events.onContextLost();
    });
    r.domElement.addEventListener('webglcontextrestored', () => {
      this.contextLost = false;
      events.onContextRestored();
    });

    this.resize();
  }

  get isContextLost(): boolean {
    return this.contextLost;
  }

  get aspect(): number {
    return this.width / Math.max(1, this.height);
  }

  get viewportHeight(): number {
    return this.height;
  }

  resize(): void {
    const rect = this.container.getBoundingClientRect();
    this.width = Math.max(1, Math.round(rect.width));
    this.height = Math.max(1, Math.round(rect.height));
    this.renderer.setPixelRatio(this.quality.dpr);
    this.renderer.setSize(this.width, this.height, false);
    this.camera.aspect = this.aspect;
    this.camera.updateProjectionMatrix();
  }

  add(object: Object3D): void {
    this.scene.add(object);
  }

  remove(object: Object3D): void {
    this.scene.remove(object);
  }

  /** Places the soft shadow under her: an ellipse sized to her stance. */
  placeShadow(x: number, z: number, floorY: number, width: number, depth: number): void {
    this.shadow.position.set(x, floorY + Math.max(0.002, width * 0.002), z);
    this.shadow.scale.set(width, depth, 1);
    this.shadow.visible = true;
  }

  hideShadow(): void {
    this.shadow.visible = false;
  }

  /** Compiles every material before the first visible frame, so she doesn't stutter in. */
  async warmUp(): Promise<void> {
    await this.renderer.compileAsync(this.scene, this.camera);
  }

  render(frameMs: number): void {
    if (this.contextLost) return;
    this.renderer.render(this.scene, this.camera);
    this.quality.sample(frameMs);
  }

  /** PNG of the current view (used by e2e checks now, photo mode later). */
  snapshot(): string {
    this.renderer.render(this.scene, this.camera);
    return this.renderer.domElement.toDataURL('image/png');
  }

  dispose(): void {
    this.shadow.geometry.dispose();
    this.shadow.material.map?.dispose();
    this.shadow.material.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
