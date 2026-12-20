import { disposeMmdModel } from '@yohawing/three-mmd-loader';
import { Quaternion, Raycaster, Vector2, Vector3, type Intersection, type Object3D, type SkinnedMesh } from 'three';
import { attachPointerInput } from '../input/pointerInput';
import { Attention } from '../life/attention';
import { Life, type LifeCapabilities } from '../life/Life';
import type { LookPose } from '../life/lookAt';
import type { ReactionId } from '../life/reactions';
import { classifyHit, dominantBone, type HitFacts, type Region, type RegionRig } from '../life/regions';
import { openUpload, type OpenedUpload, type UploadFile } from '../loading/archive';
import { asKokoroError, KokoroError } from '../loading/errors';
import { LoadCancelled, loadCharacter, phaseProgress, type LoadedCharacter } from '../loading/loadModel';
import { alignPanels, resolvePanels } from '../loading/morphPanels';
import { basename } from '../loading/paths';
import { clearSession, loadSession, rememberEnabled, saveSession, setRememberEnabled } from '../loading/persistence';
import { openZip } from '../loading/zip/zipSource';
import { CharacterRig } from '../rig/CharacterRig';
import { CameraRig } from '../stage/CameraRig';
import { eyeCenter, measureFraming } from '../stage/framing';
import { Rng } from '../motion/rng';
import { Stage } from '../stage/Stage';
import { mountDebugOverlay } from '../ui/debug';
import { Ui, type CapabilityRow, type ExpressionRow } from '../ui/Ui';
import { clamp } from '../motion/damp';
import { LipSync, type SpeechFrame } from '../voice/lipSync';
import { MIC_MESSAGES, MicError, Microphone } from '../voice/microphone';

export type AppPhase = 'empty' | 'loading' | 'ready' | 'error';

interface Current {
  readonly character: LoadedCharacter;
  readonly rig: CharacterRig;
  readonly life: Life;
  readonly eyes: Vector3;
  readonly files: readonly UploadFile[];
  readonly regions: RegionRig;
  /** Rest-pose head bone position and brow height (world), for tap regions. */
  readonly headRest: Vector3;
  readonly browY: number;
  readonly height: number;
  remembered: boolean;
  settled: boolean;
}

const RAD = 180 / Math.PI;
const PHYSICS_KEY = 'kokoro.physics';

/** Life-engine state for tests and the debug overlay; angles in degrees. */
export interface LifeProbe {
  readonly blinks: number;
  readonly doubles: number;
  readonly blinkValue: number;
  readonly breathBpm: number;
  readonly side: number;
  readonly attention: string;
  readonly aim: { yaw: number; pitch: number };
  readonly look: LookPose;
  readonly capabilities: LifeCapabilities;
  readonly springs: number;
  readonly physics: boolean;
  readonly engine: 'bullet' | 'none';
}

/** The last tap on her, for tests and the debug overlay. */
export interface TapProbe {
  readonly region: Region;
  readonly reaction: ReactionId | null;
  readonly bone: string;
  readonly facing: number;
  readonly side: number;
}

/** Reaction and expression state, for tests. Angles in degrees. */
export interface FaceProbe {
  readonly active: ReactionId | null;
  readonly lastTap: TapProbe | null;
  readonly taps: number;
  readonly head: { yaw: number; pitch: number; roll: number };
  readonly smileEyes: number;
  /** Non-zero morph weights by name. */
  readonly morphs: Record<string, number>;
  readonly pinned: string[];
  readonly blinkSuspended: boolean;
  readonly panels: Record<string, number>;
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
  life: () => LifeProbe | null;
  /** World-space position and facing (+Z of the bone) of a mapped bone. */
  bone: (channel: string) => { position: [number, number, number]; forward: [number, number, number] } | null;
  /** Test hook: start a weight shift now. */
  shiftWeight: () => void;
  face: () => FaceProbe | null;
  /** Screen position (CSS px) of a mapped bone, or 'eyes'. */
  project: (channel: string) => [number, number] | null;
  speech: () => SpeechFrame | null;
  mic: () => 'off' | 'starting' | 'live';
}

function isSkinned(object: Object3D): object is SkinnedMesh {
  return (object as { isSkinnedMesh?: boolean }).isSkinnedMesh === true;
}

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

function physicsHint(current: Current): string {
  const physics = current.character.physics;
  if (physics.engine === 'bullet') return `Real physics on ${physics.summary?.dynamicBodies ?? 0} bodies, plus springs where it has none.`;
  const chains = current.life.springs.chains.length;
  if (chains > 0) return `Spring motion on ${chains} hair and ribbon chain${chains === 1 ? '' : 's'}.`;
  return 'This model has no hair or cloth bones to move.';
}

function describeCapabilities(current: Current): CapabilityRow[] {
  const caps = current.life.capabilities;
  const physics = current.character.physics;
  const rows: CapabilityRow[] = [];
  rows.push(
    caps.blink === 'blink'
      ? { label: 'Blinking', detail: 'Uses the まばたき morph.', ok: true }
      : caps.blink
        ? { label: 'Blinking', detail: `No まばたき morph; blinks with the ${caps.blink === 'blink-pair' ? 'left and right blink' : 'wink'} morphs.`, ok: true }
        : { label: 'Blinking', detail: 'No blink or wink morphs, so she can’t blink.', ok: false },
  );
  rows.push(
    caps.eyes
      ? { label: 'Eye movement', detail: caps.eyes === 'both' ? 'Both eyes move together through 両目.' : 'Each eye bone turns on its own.', ok: true }
      : { label: 'Eye movement', detail: 'No eye bones; her head does all the looking.', ok: false },
  );
  rows.push(
    caps.head
      ? { label: 'Looking at you', detail: caps.neck ? 'Head, neck and upper body share the turn.' : 'Head only; no neck bone.', ok: true }
      : { label: 'Looking at you', detail: 'No head bone found.', ok: false },
  );
  rows.push(caps.breathing ? { label: 'Breathing', detail: 'Chest and shoulders.', ok: true } : { label: 'Breathing', detail: 'No upper-body bone.', ok: false });
  rows.push(
    caps.weightShift === 'ik'
      ? { label: 'Weight shifts', detail: 'Leg IK keeps her feet planted.', ok: true }
      : caps.weightShift === 'sway'
        ? { label: 'Weight shifts', detail: 'No leg IK, so a gentle sway instead.', ok: false }
        : { label: 'Weight shifts', detail: 'No hip or spine bones.', ok: false },
  );
  if (physics.engine === 'bullet') {
    rows.push({ label: 'Hair and cloth', detail: `Bullet physics on ${physics.summary?.dynamicBodies ?? 0} bodies.`, ok: true });
  } else if (caps.secondaryChains > 0) {
    rows.push({
      label: 'Hair and cloth',
      detail: physics.problem
        ? `Physics couldn’t start (${physics.problem}); spring motion on ${caps.secondaryChains} chains instead.`
        : `No physics bodies; spring motion on ${caps.secondaryChains} hair and ribbon chains.`,
      ok: physics.problem === null,
    });
  } else {
    rows.push({ label: 'Hair and cloth', detail: 'No physics bodies or hair bones found.', ok: false });
  }
  return rows;
}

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
  private physicsOn = localStorage.getItem(PHYSICS_KEY) !== 'off';
  private readonly attention = new Attention(new Rng());
  private readonly mic = new Microphone();
  private micState: 'off' | 'starting' | 'live' = 'off';
  private lipSync = new LipSync();
  private lastTap: TapProbe | null = null;
  private taps = 0;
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
      onPhysicsChange: (on) => {
        this.setPhysics(on);
      },
      onDismissError: () => {
        this.backToCurrent();
      },
    });
    this.ui.onModelButton = () => {
      this.openModelSheet();
    };
    this.ui.onSettingsButton = () => {
      this.openSettingsSheet();
    };
    this.ui.onExpressionsButton = () => {
      this.toggleExpressions();
    };
    this.ui.onMicButton = () => {
      void this.toggleMic();
    };
    this.mic.onEnded = () => {
      this.stopMic();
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
      life: () => this.lifeProbe(),
      bone: (channel) => this.boneProbe(channel),
      shiftWeight: () => {
        this.current?.life.weight.shiftNow();
      },
      face: () => this.faceProbe(),
      project: (channel) => this.project(channel),
      speech: () => this.current?.life.speech ?? null,
      mic: () => this.micState,
    };

    attachPointerInput(this.stage.renderer.domElement, {
      hitTest: (x, y) => this.hitTest(x, y),
      onGesture: (event, onCharacter) => {
        this.handleGesture(event, onCharacter);
      },
      onWheel: (deltaY) => {
        this.cameraRig.zoom(Math.exp(-deltaY * 0.0015));
      },
      onHover: (x, y) => {
        if (this.phase === 'ready') this.lookAtScreen(x, y);
      },
      onHoverEnd: () => {
        this.attention.release();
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
      } else if (this.micState !== 'off') {
        // Never listen from a background tab.
        this.stopMic();
      }
    });
    window.addEventListener('keydown', (event) => {
      this.onKey(event);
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
    const root = character.model.root;
    this.stage.add(root);

    const framing = measureFraming(root, character.model.mesh, rig.boneMap);
    const eyes = eyeCenter(character.model.mesh, rig.boneMap, framing);
    const bullet = character.physics.engine === 'bullet';
    const physicsBones = new Set(bullet ? character.model.rigidBodies.filter((b) => b.mode === 'dynamic' || b.mode === 'dynamicBone').map((b) => b.boneIndex) : []);
    const morphPanels = resolvePanels(alignPanels(character.morphPanels, rig.morphs), rig.morphMap.indices, rig.morphs.length);
    const height = framing.height - framing.floor;
    const life = new Life(rig, { eyeOrigin: eyes, height, physicsBones, morphPanels });
    life.springs.enabled = this.physicsOn;
    rig.physicsEnabled = this.physicsOn;
    const b = rig.boneMap.indices;
    const regions: RegionRig = {
      parents: Array.from({ length: rig.boneCount }, (_, i) => rig.parentOf(i)),
      head: b.head,
      // A wrist's twist bone (手捩) skins the wrist itself, so it counts as the hand too.
      wrists: [b.wristL, b.wristR]
        .filter((i): i is number => i !== undefined)
        .flatMap((w) => {
          const parent = rig.parentOf(w);
          const name = character.model.bones[parent]?.name ?? '';
          return /捩|twist/i.test(name) ? [w, parent] : [w];
        }),
      hair: new Set(life.capabilities.secondaryBones),
    };
    const headBone = b.head === undefined ? undefined : character.model.mesh.skeleton.bones[b.head];
    const headRest = headBone ? headBone.getWorldPosition(new Vector3()) : eyes.clone();
    // Brows sit about a quarter of the way from the eyes to the top of the head.
    const browY = eyes.y + 0.25 * Math.max(framing.height - eyes.y, 0);
    this.current = { character, rig, life, eyes, files, regions, headRest, browY, height, remembered: false, settled: false };
    if (this.ui.openSheetKind === 'expressions') this.ui.closeSheet();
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
      capabilities: describeCapabilities(current),
      chains: current.life.springs.chains.map((c) => {
        const bones = character.model.bones;
        const first = bones[c.bones[0] ?? -1]?.name ?? '?';
        const last = bones[c.bones.at(-1) ?? -1]?.name ?? '?';
        return `${first} → ${last} (${c.bones.length} bones)`;
      }),
    });
  }

  private openSettingsSheet(): void {
    const current = this.current;
    this.ui.showSettingsSheet({
      physicsOn: this.physicsOn,
      physicsHint: current ? physicsHint(current) : 'Hair and ribbons sway as she moves.',
      remembered: current?.remembered ?? false,
      rememberOn: rememberEnabled(),
    });
  }

  private setPhysics(on: boolean): void {
    this.physicsOn = on;
    localStorage.setItem(PHYSICS_KEY, on ? 'on' : 'off');
    const current = this.current;
    if (!current) return;
    current.rig.physicsEnabled = on;
    current.life.springs.enabled = on;
    if (on) current.life.springs.reset();
  }

  // ── Input ────────────────────────────────────────────────────────────────

  private hitTest(x: number, y: number): boolean {
    return this.pick(x, y) !== null;
  }

  /** The nearest point on her under a canvas point (CSS px), skinned pose included. */
  private pick(x: number, y: number): Intersection | null {
    const current = this.current;
    if (!current || this.phase !== 'ready') return null;
    const el = this.stage.renderer.domElement;
    this.ndc.set((x / el.clientWidth) * 2 - 1, -(y / el.clientHeight) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, this.stage.camera);
    const targets: Object3D[] = [];
    current.character.model.root.traverseVisible((o) => {
      if ((o as { isSkinnedMesh?: boolean }).isSkinnedMesh && o.userData.mmdOutlineProxy !== true) targets.push(o);
    });
    const hits: Intersection[] = this.raycaster.intersectObjects(targets, false);
    return hits[0] ?? null;
  }

  /**
   * What a tap touched (D-015): the bone carrying most skin weight under the hit
   * triangle, whether that surface faces the way her head does, and whether it is
   * above her brows. Measured on the posed mesh, so a turned head still reads right.
   */
  private hitFacts(current: Current, hit: Intersection): HitFacts {
    const mesh = hit.object;
    let bone = -1;
    let facing = 0;
    if (hit.face && isSkinned(mesh)) {
      const face = hit.face;
      const skinIndex = mesh.geometry.getAttribute('skinIndex');
      const skinWeight = mesh.geometry.getAttribute('skinWeight');
      const indices: number[] = [];
      const weights: number[] = [];
      for (const v of [face.a, face.b, face.c]) {
        for (let k = 0; k < skinIndex.itemSize; k++) {
          indices.push(skinIndex.getComponent(v, k));
          weights.push(skinWeight.getComponent(v, k));
        }
      }
      bone = dominantBone(indices, weights);
      const a = mesh.getVertexPosition(face.a, new Vector3()).applyMatrix4(mesh.matrixWorld);
      const b = mesh.getVertexPosition(face.b, new Vector3()).applyMatrix4(mesh.matrixWorld);
      const c = mesh.getVertexPosition(face.c, new Vector3()).applyMatrix4(mesh.matrixWorld);
      const normal = b.sub(a).cross(c.sub(a)).normalize();
      // Whatever the winding, the surface we hit faces the viewer.
      if (normal.dot(this.raycaster.ray.direction) > 0) normal.negate();
      facing = normal.dot(this.headForward(current));
    }
    // Undo the head's current turn, so the brow line stays on her brows.
    const head = current.rig.boneMap.indices.head;
    const headBone = head === undefined ? undefined : current.character.model.mesh.skeleton.bones[head];
    const rest = hit.point.clone();
    if (headBone) {
      const pos = headBone.getWorldPosition(new Vector3());
      const q = headBone.getWorldQuaternion(new Quaternion()).invert();
      rest.sub(pos).applyQuaternion(q).add(current.headRest);
    }
    const inFace = rest.y < current.browY && rest.y > current.headRest.y && Math.abs(rest.x - current.headRest.x) < current.height * 0.045;
    return { bone, facing, aboveBrows: rest.y > current.browY, inFace };
  }

  private headForward(current: Current): Vector3 {
    const head = current.rig.boneMap.indices.head;
    const bone = head === undefined ? undefined : current.character.model.mesh.skeleton.bones[head];
    const forward = new Vector3(0, 0, 1);
    return bone ? forward.applyQuaternion(bone.getWorldQuaternion(new Quaternion())) : forward;
  }

  /** A tap on her: find the region and side, and let her react. */
  private tapCharacter(x: number, y: number): void {
    const current = this.current;
    const hit = this.pick(x, y);
    if (!current || !hit) return;
    const facts = this.hitFacts(current, hit);
    const region = classifyHit(current.regions, facts);
    // Side in her own frame: she faces +Z, so +X is her left.
    const nearHead = region === 'head' || region === 'face';
    const ref = nearHead ? current.headRest.x : current.eyes.x;
    const side = clamp((hit.point.x - ref) / (current.height * (nearHead ? 0.05 : 0.12)), -1, 1);
    const reaction = current.life.react(region, hit.point, side);
    this.taps++;
    this.lastTap = {
      region,
      reaction,
      bone: current.character.model.bones[facts.bone]?.name ?? String(facts.bone),
      facing: facts.facing,
      side,
    };
  }

  /** Turns her attention to a canvas point (CSS pixels). */
  private lookAtScreen(x: number, y: number): void {
    const current = this.current;
    if (!current) return;
    const el = this.stage.renderer.domElement;
    const width = Math.max(el.clientWidth, 1);
    const height = Math.max(el.clientHeight, 1);
    this.attention.pointAt((x / width) * 2 - 1, -(y / height) * 2 + 1, this.stage.camera, current.eyes);
    current.life.gaze.noteActivity();
  }

  private handleGesture(event: Parameters<Parameters<typeof attachPointerInput>[1]['onGesture']>[0], onCharacter: boolean): void {
    if (this.phase !== 'ready') return;
    this.current?.life.gaze.noteActivity();
    switch (event.type) {
      case 'press':
        // The finger is a gaze target from the moment it lands, even while orbiting (D-014).
        if (!this.pinching) this.lookAtScreen(event.x, event.y);
        break;
      case 'drag':
        if (!this.pinching) this.lookAtScreen(event.x, event.y);
        if (!onCharacter && !this.pinching) this.cameraRig.orbit(event.dx, event.dy);
        break;
      case 'dragend':
        if (!onCharacter && !this.pinching) this.cameraRig.fling(event.vx, event.vy);
        break;
      case 'pinchstart':
        this.pinching = true;
        this.attention.release();
        break;
      case 'pinch':
        this.cameraRig.zoom(event.scale);
        this.cameraRig.pan(event.dy, this.stage.viewportHeight);
        break;
      case 'release':
        this.pinching = false;
        this.attention.release();
        break;
      case 'tap':
        if (onCharacter) this.tapCharacter(event.x, event.y);
        else this.ui.pokeTray();
        break;
      case 'longpress':
        if (onCharacter) this.openExpressions();
        break;
      case 'doubletap':
        if (!onCharacter) this.cameraRig.resetView();
        break;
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
    this.cameraRig.update(dt);
    const camera = this.stage.camera.position;
    if (!current.settled) {
      current.life.settle(camera);
      current.settled = true;
    }
    const target = this.attention.update(dt, camera);
    const audio = this.mic.read();
    if (audio) {
      const speech = this.lipSync.update(audio, dt);
      current.life.speech = speech;
      this.ui.setMicLevel(speech.open);
    } else {
      current.life.speech = null;
    }
    current.rig.beginFrame();
    current.life.step(dt, { target, engaged: this.attention.engaged, camera });
    current.rig.commit(this.clock);
    this.stage.render(frameMs);
    this.probe.frames++;
  }

  // ── Expressions and voice ───────────────────────────────────────────────

  private toggleExpressions(): void {
    if (this.ui.openSheetKind === 'expressions') this.ui.closeSheet();
    else this.openExpressions();
  }

  private openExpressions(): void {
    const current = this.current;
    if (!current) return;
    const { rig, life } = current;
    const m = rig.morphMap.indices;
    const roles = new Map<number, string>();
    for (const recipe of life.recipes.values()) for (const c of recipe.channels) roles.set(c.morph, 'Reactions');
    for (const ch of ['a', 'i', 'u', 'e', 'o', 'n'] as const) {
      const i = m[ch];
      if (i !== undefined) roles.set(i, 'Lip sync');
    }
    const blink = life.capabilities.blink;
    const blinkChannels = blink === 'blink' ? (['blink'] as const) : blink === 'blink-pair' ? (['blinkL', 'blinkR'] as const) : blink === 'wink-pair' ? (['winkL', 'winkR'] as const) : [];
    for (const ch of blinkChannels) {
      const i = m[ch];
      if (i !== undefined) roles.set(i, 'Blinking');
    }
    // Only material morphs get a tag: they recolour rather than reshape, which can surprise.
    const kinds: Partial<Record<string, string>> = { material: 'material' };
    const rows: ExpressionRow[] = rig.morphs
      .filter((morph) => morph.kind !== 'base')
      .map((morph) => ({
        index: morph.index,
        name: morph.name,
        englishName: morph.englishName,
        panel: life.panels[morph.index] ?? 'other',
        kind: kinds[morph.kind] ?? null,
        role: roles.get(morph.index) ?? null,
        pinned: life.expressions.pinned(morph.index),
      }));
    this.ui.showExpressionSheet(rows, {
      preview: (index) => {
        this.current?.life.expressions.preview(index);
      },
      pin: (index, weight) => {
        this.current?.life.expressions.pin(index, weight);
      },
      clear: () => {
        this.current?.life.expressions.clear();
      },
      close: () => undefined,
    });
  }

  private async toggleMic(): Promise<void> {
    if (this.micState === 'live') {
      this.stopMic();
      return;
    }
    if (this.micState === 'starting') return;
    this.micState = 'starting';
    this.ui.setMicState('starting');
    try {
      await this.mic.start();
      this.lipSync = new LipSync();
      this.micState = 'live';
      this.ui.setMicState('live');
      this.ui.toast('Listening. Your voice stays on this device and is never recorded.', 'info', 3600);
    } catch (error) {
      this.micState = 'off';
      this.ui.setMicState('off');
      this.ui.toast(error instanceof MicError ? error.message : MIC_MESSAGES.failed, 'warn');
    }
  }

  private stopMic(): void {
    this.mic.stop();
    this.micState = 'off';
    this.ui.setMicState('off');
    if (this.current) this.current.life.speech = null;
  }

  private onKey(event: KeyboardEvent): void {
    if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
    const target = event.target;
    if (target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
    if (this.phase !== 'ready') return;
    const key = event.key.toLowerCase();
    if (key === 'e') this.toggleExpressions();
    else if (key === 'm') void this.toggleMic();
  }

  private project(channel: string): [number, number] | null {
    const current = this.current;
    if (!current) return null;
    let point: Vector3;
    if (channel === 'eyes') point = current.eyes.clone();
    else {
      const bone = this.boneProbe(channel);
      if (!bone) return null;
      point = new Vector3(...bone.position);
    }
    point.project(this.stage.camera);
    const el = this.stage.renderer.domElement;
    return [((point.x + 1) / 2) * el.clientWidth, ((1 - point.y) / 2) * el.clientHeight];
  }

  private faceProbe(): FaceProbe | null {
    const current = this.current;
    if (!current) return null;
    const { life, rig } = current;
    const morphs: Record<string, number> = {};
    rig.morphs.forEach((m) => {
      const w = rig.morphWeight(m.index);
      if (w > 0.001) morphs[m.name] = Math.round(w * 1000) / 1000;
    });
    const panels: Record<string, number> = {};
    for (const p of life.panels) panels[p] = (panels[p] ?? 0) + 1;
    const r = life.reactionMotion;
    return {
      active: life.reactions.active,
      lastTap: this.lastTap,
      taps: this.taps,
      head: { yaw: r.headYaw * RAD, pitch: r.headPitch * RAD, roll: r.headRoll * RAD },
      smileEyes: life.smileEyes,
      morphs,
      pinned: life.expressions.pinnedMorphs.map((i) => rig.morphs[i]?.name ?? String(i)),
      blinkSuspended: life.blinkSuspended,
      panels,
    };
  }

  private lifeProbe(): LifeProbe | null {
    const life = this.current?.life;
    if (!life) return null;
    const p = life.lookPose;
    const look: LookPose = {
      eyeYaw: p.eyeYaw * RAD,
      eyePitch: p.eyePitch * RAD,
      headYaw: p.headYaw * RAD,
      headPitch: p.headPitch * RAD,
      headRoll: p.headRoll * RAD,
      neckYaw: p.neckYaw * RAD,
      neckPitch: p.neckPitch * RAD,
      bodyYaw: p.bodyYaw * RAD,
    };
    return {
      blinks: life.blink.blinks,
      doubles: life.blink.doubles,
      blinkValue: life.blink.value,
      breathBpm: life.breath.bpm,
      side: life.weight.side,
      attention: this.attention.state,
      aim: { yaw: life.aimAngles.yaw * RAD, pitch: life.aimAngles.pitch * RAD },
      look,
      capabilities: life.capabilities,
      springs: life.springs.segmentCount,
      physics: life.springs.enabled,
      engine: this.current?.character.physics.engine ?? 'none',
    };
  }

  private boneProbe(channel: string): ReturnType<KokoroProbe['bone']> {
    const current = this.current;
    if (!current) return null;
    const index = (current.rig.boneMap.indices as Record<string, number | undefined>)[channel] ?? (/^\d+$/.test(channel) ? Number(channel) : undefined);
    const bone = index === undefined ? undefined : current.character.model.mesh.skeleton.bones[index];
    if (!bone) return null;
    const p = bone.getWorldPosition(new Vector3());
    const f = new Vector3(0, 0, 1).applyQuaternion(bone.getWorldQuaternion(new Quaternion()));
    return { position: [p.x, p.y, p.z], forward: [f.x, f.y, f.z] };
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
      blinks: this.current?.life.blink.blinks ?? 0,
      breath: `${(this.current?.life.breath.bpm ?? 0).toFixed(1)} /min`,
      gaze: this.attention.state,
      reaction: this.lastTap ? `${this.lastTap.region} → ${this.lastTap.reaction ?? 'ignored'}` : '-',
      voice: this.current?.life.speech ? `${this.current.life.speech.db.toFixed(0)} dB (floor ${this.current.life.speech.floor.toFixed(0)})${this.current.life.speech.active ? ' speaking' : ''}` : 'off',
      physics: this.current ? `${this.current.character.physics.engine}${this.physicsOn ? '' : ' (off)'}` : '-',
      yaw: (cam.yaw * 180) / Math.PI,
      pitch: (cam.pitch * 180) / Math.PI,
      distance: cam.distance,
    };
  }
}
