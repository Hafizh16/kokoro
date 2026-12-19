import { disposeMmdModel } from '@yohawing/three-mmd-loader';
import { Raycaster, Vector2, type Intersection, type Object3D } from 'three';
import { attachPointerInput } from '../input/pointerInput';
import { openUpload, type OpenedUpload, type UploadFile } from '../loading/archive';
import { asKokoroError, KokoroError } from '../loading/errors';
import { LoadCancelled, loadCharacter, phaseProgress, type LoadedCharacter } from '../loading/loadModel';
import { basename } from '../loading/paths';
import { clearSession, loadSession, rememberEnabled, saveSession, setRememberEnabled } from '../loading/persistence';
import { openZip } from '../loading/zip/zipSource';
import { CharacterRig } from '../rig/CharacterRig';
import { CameraRig } from '../stage/CameraRig';
import { measureFraming } from '../stage/framing';
import { Stage } from '../stage/Stage';
import { mountDebugOverlay } from '../ui/debug';
import { Ui } from '../ui/Ui';

export type AppPhase = 'empty' | 'loading' | 'ready' | 'error';

interface Current {
  readonly character: LoadedCharacter;
  readonly rig: CharacterRig;
  readonly files: readonly UploadFile[];
  remembered: boolean;
}

/** State exposed to end-to-end tests and the debug overlay. */
export interface KokoroProbe {
  phase: AppPhase;
  errorCode: string | null;
  modelName: string | null;
  modelPath: string | null;
  loadMs: number | null;
  textures: LoadedCharacter['textures'] | null;
  driver: string | null;
  stanceBones: number;
  morphCount: number;
  restored: boolean;
  /** The upload is saved in IndexedDB. */
  remembered: boolean;
  frames: number;
  camera: () => ReturnType<CameraRig['state']>;
  snapshot: () => string;
  quality: () => { dpr: number; tier: string; frameMs: number };
}

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

export class App {
  private readonly stage: Stage;
  private readonly cameraRig: CameraRig;
  private readonly ui: Ui;
  private current: Current | null = null;
  private phase: AppPhase = 'empty';
  private loadToken = 0;
  private running = false;
  private lastTime = 0;
  private clock = 0;
  private readonly raycaster = new Raycaster();
  private readonly ndc = new Vector2();
  private pinching = false;
  readonly probe: KokoroProbe;

  constructor(stageEl: HTMLElement, uiEl: HTMLElement) {
    this.ui = new Ui(uiEl, {
      onFiles: (files) => {
        void this.load(files, { restored: false });
      },
      onForget: () => {
        void this.forget();
      },
      onRememberChange: (on) => {
        void this.setRemember(on);
      },
      onDismissError: () => {
        this.backToCurrent();
      },
    });
    this.ui.onModelButton = () => {
      this.openModelSheet();
    };

    this.stage = new Stage(stageEl, {
      onContextLost: () => {
        this.ui.toast('The graphics driver reset. Restoring her…', 'warn');
      },
      onContextRestored: () => {
        this.stage.quality.settle();
      },
    });
    this.cameraRig = new CameraRig(this.stage.camera, { reducedMotion: () => reducedMotion.matches });

    this.probe = {
      phase: 'empty',
      errorCode: null,
      modelName: null,
      modelPath: null,
      loadMs: null,
      textures: null,
      driver: null,
      stanceBones: 0,
      morphCount: 0,
      restored: false,
      remembered: false,
      frames: 0,
      camera: () => this.cameraRig.state(),
      snapshot: () => this.stage.snapshot(),
      quality: () => ({ dpr: this.stage.quality.dpr, tier: this.stage.quality.tier, frameMs: this.stage.quality.frameMs }),
    };

    attachPointerInput(this.stage.renderer.domElement, {
      hitTest: (x, y) => this.hitTest(x, y),
      onGesture: (event, onCharacter) => {
        this.handleGesture(event, onCharacter);
      },
      onWheel: (deltaY) => {
        this.cameraRig.zoom(Math.exp(-deltaY * 0.0015));
      },
    });

    const onResize = (): void => {
      this.stage.resize();
      this.cameraRig.resize(this.stage.aspect);
      this.stage.quality.settle();
    };
    window.addEventListener('resize', onResize);
    window.visualViewport?.addEventListener('resize', onResize);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        this.lastTime = performance.now();
        this.stage.quality.settle();
      }
    });

    if (new URLSearchParams(location.search).has('debug')) {
      mountDebugOverlay(uiEl, { stats: () => this.debugStats() });
    }
  }

  /** Restores the remembered model, or shows the welcome card. */
  async start(): Promise<void> {
    const session = rememberEnabled() ? await loadSession() : null;
    if (!session) {
      this.setPhase('empty');
      this.ui.showEmpty();
      return;
    }
    const ok = await this.load(
      session.files.map((f) => ({ path: f.path, blob: f.blob })),
      { restored: true, preferredPath: session.modelPath, title: `Welcome back${session.modelName ? `, ${session.modelName}` : ''}` },
    );
    if (!ok && !this.current) {
      await clearSession();
    }
  }

  private setPhase(phase: AppPhase, errorCode: string | null = null): void {
    this.phase = phase;
    this.probe.phase = phase;
    this.probe.errorCode = errorCode;
    document.documentElement.dataset.phase = phase;
  }

  // ── Loading ──────────────────────────────────────────────────────────────

  private async load(files: readonly UploadFile[], options: { restored: boolean; preferredPath?: string; title?: string }): Promise<boolean> {
    const token = ++this.loadToken;
    this.ui.closeSheet();
    this.setPhase('loading');
    this.ui.showLoading(options.title ?? (files.length === 1 && files[0] ? `Opening ${basename(files[0].path)}` : `Opening ${files.length} files`));
    let opened: OpenedUpload | null = null;
    try {
      this.ui.setProgress(0.02, 'Unpacking');
      opened = await openUpload(files, openZip);
      if (token !== this.loadToken) return false;
      this.ui.setProgress(phaseProgress('unpacking', 1, '').fraction, 'Reading model');

      const character = await loadCharacter(opened.vfs, {
        onProgress: (p) => {
          if (token === this.loadToken) this.ui.setProgress(p.fraction, p.label);
        },
        pickModel: (candidates) => this.ui.pickModel(candidates),
        preferredPath: options.preferredPath,
        maxTextureSize: this.stage.maxTextureSize,
      });
      if (token !== this.loadToken) {
        disposeMmdModel(character.model);
        return false;
      }
      for (const note of opened.notes) {
        if (note.kind !== 'nested-zip') this.ui.toast(note.message, 'warn');
      }

      await this.present(character, files, token);
      if (token !== this.loadToken) return false;
      this.probe.restored = options.restored;
      if (options.restored && this.current) this.current.remembered = true;
      this.probe.remembered = this.current?.remembered ?? false;

      if (character.textures.missing.length > 0) {
        const list = character.textures.missing.slice(0, 3).join(', ');
        const more = character.textures.missing.length > 3 ? ` and ${character.textures.missing.length - 3} more` : '';
        const n = character.textures.missing.length;
        this.ui.toast(`${n} texture${n === 1 ? ' wasn’t' : 's weren’t'} in the upload: ${list}${more}. She’ll look slightly flat in those spots.`, 'warn');
      }
      if (options.restored) this.ui.toast('Welcome back. She remembered you.', 'info', 3200);
      else if (rememberEnabled()) void this.remember();
      return true;
    } catch (error) {
      if (token !== this.loadToken) return false;
      if (error instanceof LoadCancelled) {
        this.backToCurrent();
        return false;
      }
      const kokoro = error instanceof KokoroError ? error : asKokoroError(error);
      console.error('[kokoro] load failed', error);
      this.setPhase('error', kokoro.code);
      this.ui.showError(kokoro, this.current !== null);
      return false;
    } finally {
      opened?.close();
    }
  }

  /** Swaps the new character in: stance, framing, shader warm-up, then a soft reveal. */
  private async present(character: LoadedCharacter, files: readonly UploadFile[], token: number): Promise<void> {
    const rig = new CharacterRig(character.model);
    rig.beginFrame();
    rig.commit(0);

    const previous = this.current;
    if (previous) {
      this.stage.remove(previous.character.model.root);
      disposeMmdModel(previous.character.model);
    }
    this.current = { character, rig, files, remembered: false };
    const root = character.model.root;
    this.stage.add(root);

    const framing = measureFraming(root, character.model.mesh, rig.boneMap);
    this.cameraRig.frame(framing, this.stage.aspect, true);
    const width = Math.max(framing.height - framing.floor, 1) * 0.3;
    this.stage.placeShadow(framing.centerX, framing.centerZ, framing.floor, width, width * 0.55);

    this.ui.setProgress(phaseProgress('warmup', 0.1, '').fraction, 'Warming up');
    try {
      await this.stage.warmUp();
    } catch {
      // Not fatal: shaders compile on first draw instead.
    }
    if (token !== this.loadToken) return;
    this.ui.setProgress(1, 'Ready');

    const header = character.header;
    this.probe.modelName = header.name || basename(character.modelPath);
    this.probe.modelPath = character.modelPath;
    this.probe.loadMs = Math.round(character.loadMs);
    this.probe.textures = character.textures;
    this.probe.driver = rig.driverKind;
    this.probe.stanceBones = rig.stanceBones;
    this.probe.morphCount = rig.morphs.length;

    this.stage.renderer.domElement.dataset.reveal = 'start';
    this.ensureLoop();
    this.setPhase('ready');
    this.ui.hideCard();
    this.ui.setTrayAvailable(true);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        this.stage.renderer.domElement.dataset.reveal = 'done';
      });
    });
    this.stage.quality.settle(60);
  }

  private backToCurrent(): void {
    if (this.current) {
      this.setPhase('ready');
      this.ui.hideCard();
      this.ui.setTrayAvailable(true);
    } else {
      this.setPhase('empty');
      this.ui.showEmpty();
    }
  }

  // ── Persistence ──────────────────────────────────────────────────────────

  private async remember(): Promise<void> {
    const current = this.current;
    if (!current) return;
    const name = current.character.header.name || basename(current.character.modelPath);
    current.remembered = await saveSession(current.files, current.character.modelPath, name);
    this.probe.remembered = current.remembered;
  }

  private async forget(): Promise<void> {
    setRememberEnabled(false);
    await clearSession();
    if (this.current) this.current.remembered = false;
    this.probe.remembered = false;
    this.ui.toast('Forgotten. She won’t be here next visit unless you turn Remember back on.', 'info');
  }

  private async setRemember(on: boolean): Promise<void> {
    setRememberEnabled(on);
    if (on) {
      await this.remember();
      if (this.current?.remembered) this.ui.toast('She’ll be here next time you visit.', 'info', 3000);
    } else {
      await clearSession();
      if (this.current) this.current.remembered = false;
      this.probe.remembered = false;
    }
  }

  private openModelSheet(): void {
    const current = this.current;
    if (!current) return;
    const { character, rig } = current;
    const header = character.header;
    this.ui.showModelSheet({
      name: header.name || basename(character.modelPath),
      englishName: header.englishName,
      comment: header.comment || header.englishComment,
      file: character.modelPath,
      vertices: header.vertexCount,
      textures: { resolved: character.textures.resolved, missing: character.textures.missing },
      driver: rig.driverKind,
      diagnostics: character.diagnostics,
      remembered: current.remembered,
      rememberOn: rememberEnabled(),
    });
  }

  // ── Input ────────────────────────────────────────────────────────────────

  private hitTest(x: number, y: number): boolean {
    const current = this.current;
    if (!current || this.phase !== 'ready') return false;
    const el = this.stage.renderer.domElement;
    this.ndc.set((x / el.clientWidth) * 2 - 1, -(y / el.clientHeight) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, this.stage.camera);
    const targets: Object3D[] = [];
    current.character.model.root.traverseVisible((o) => {
      if ((o as { isSkinnedMesh?: boolean }).isSkinnedMesh && o.userData.mmdOutlineProxy !== true) targets.push(o);
    });
    const hits: Intersection[] = this.raycaster.intersectObjects(targets, false);
    return hits.length > 0;
  }

  private handleGesture(event: Parameters<Parameters<typeof attachPointerInput>[1]['onGesture']>[0], onCharacter: boolean): void {
    if (this.phase !== 'ready') return;
    switch (event.type) {
      case 'drag':
        if (!onCharacter && !this.pinching) this.cameraRig.orbit(event.dx, event.dy);
        break;
      case 'dragend':
        if (!onCharacter && !this.pinching) this.cameraRig.fling(event.vx, event.vy);
        break;
      case 'pinchstart':
        this.pinching = true;
        break;
      case 'pinch':
        this.cameraRig.zoom(event.scale);
        this.cameraRig.pan(event.dy, this.stage.viewportHeight);
        break;
      case 'release':
        this.pinching = false;
        break;
      case 'tap':
        if (!onCharacter) this.ui.pokeTray();
        break;
      case 'doubletap':
        if (!onCharacter) this.cameraRig.resetView();
        break;
      case 'press':
      case 'dragstart':
      case 'pinchend':
        break;
    }
  }

  // ── Frame loop ───────────────────────────────────────────────────────────

  private ensureLoop(): void {
    if (this.running) return;
    this.running = true;
    this.lastTime = performance.now();
    const frame = (now: number): void => {
      if (!this.running) return;
      requestAnimationFrame(frame);
      const frameMs = now - this.lastTime;
      this.lastTime = now;
      const dt = Math.min(Math.max(frameMs / 1000, 0), 1 / 15);
      this.clock += dt;
      this.tick(dt, frameMs);
    };
    requestAnimationFrame(frame);
  }

  private tick(dt: number, frameMs: number): void {
    const current = this.current;
    if (!current || this.stage.isContextLost) return;
    current.rig.beginFrame();
    current.rig.commit(this.clock);
    this.cameraRig.update(dt);
    this.stage.render(frameMs);
    this.probe.frames++;
  }

  private debugStats(): Record<string, string | number> {
    const info = this.stage.renderer.info;
    const cam = this.cameraRig.state();
    return {
      phase: this.phase,
      frame: `${this.stage.quality.frameMs.toFixed(1)} ms`,
      dpr: this.stage.quality.dpr,
      tier: this.stage.quality.tier,
      calls: info.render.calls,
      triangles: info.render.triangles,
      textures: info.memory.textures,
      driver: this.current?.rig.driverKind ?? '-',
      stance: this.current?.rig.stanceBones ?? 0,
      yaw: (cam.yaw * 180) / Math.PI,
      pitch: (cam.pitch * 180) / Math.PI,
      distance: cam.distance,
    };
  }
}
