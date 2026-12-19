import { MathUtils, PerspectiveCamera } from 'three';
import { describe, expect, it } from 'vitest';
import { CameraRig, homeShot, zoomLimits, type Framing } from '../src/stage/CameraRig';

// Roughly the attached model: 21 units tall, standing on the floor.
const framing: Framing = { height: 21, floor: 0, faceY: 19.2, kneeY: 5.8, centerX: 0, centerZ: 0 };
const halfTan = Math.tan(MathUtils.degToRad(15));

function visibleSpan(distance: number): number {
  return 2 * distance * halfTan;
}

describe('camera framing', () => {
  it('shows the whole figure in portrait', () => {
    const shot = homeShot(framing, 0.7);
    const span = visibleSpan(shot.distance);
    expect(shot.targetY - span / 2).toBeLessThanOrEqual(framing.floor);
    expect(shot.targetY + span / 2).toBeGreaterThanOrEqual(framing.height);
  });

  it('frames knees-up in landscape, closer than portrait', () => {
    const landscape = homeShot(framing, 1.45);
    const span = visibleSpan(landscape.distance);
    expect(landscape.targetY - span / 2).toBeGreaterThan(framing.floor + 3);
    expect(landscape.targetY - span / 2).toBeLessThan(framing.kneeY);
    expect(landscape.targetY + span / 2).toBeGreaterThan(framing.height);
    expect(landscape.distance).toBeLessThan(homeShot(framing, 0.7).distance);
  });

  it('allows zooming from the whole body to the face', () => {
    const { min, max } = zoomLimits(framing, 0.75);
    expect(visibleSpan(min)).toBeLessThan(framing.height * 0.3);
    expect(visibleSpan(max)).toBeGreaterThan(framing.height);
  });
});

describe('CameraRig', () => {
  const settle = (rig: CameraRig, seconds: number): void => {
    for (let t = 0; t < seconds; t += 1 / 60) rig.update(1 / 60);
  };

  it('coasts after a fling and comes to rest', () => {
    const rig = new CameraRig(new PerspectiveCamera());
    rig.frame(framing, 0.75, true);
    rig.fling(1200, 0);
    settle(rig, 0.1);
    const early = rig.state().yaw;
    settle(rig, 2);
    const late = rig.state().yaw;
    settle(rig, 0.5);
    expect(early).toBeLessThan(0);
    expect(late).toBeLessThan(early);
    expect(MathUtils.radToDeg(late)).toBeGreaterThan(-100);
    expect(rig.state().yaw).toBeCloseTo(late, 4);
  });

  it('clamps pitch and eases back home on reset', () => {
    const rig = new CameraRig(new PerspectiveCamera());
    rig.frame(framing, 0.75, true);
    const home = rig.state();
    rig.orbit(300, 5000);
    settle(rig, 1);
    expect(rig.state().pitch).toBeCloseTo(MathUtils.degToRad(35), 2);
    rig.resetView();
    rig.update(0.1);
    const mid = rig.state();
    expect(mid.pitch).toBeLessThan(MathUtils.degToRad(35));
    expect(mid.pitch).toBeGreaterThan(home.pitch);
    settle(rig, 1);
    expect(rig.state().yaw).toBeCloseTo(home.yaw, 5);
    expect(rig.state().pitch).toBeCloseTo(home.pitch, 5);
    expect(rig.isAtHome).toBe(true);
  });

  it('drifts the target toward the face when zoomed in', () => {
    const rig = new CameraRig(new PerspectiveCamera());
    rig.frame(framing, 0.75, true);
    rig.zoom(20);
    settle(rig, 1.5);
    expect(rig.state().targetY).toBeCloseTo(framing.faceY, 1);
  });

  it('keeps the camera looking at her after a resize across orientations', () => {
    const camera = new PerspectiveCamera();
    const rig = new CameraRig(camera);
    rig.frame(framing, 0.75, true);
    const portrait = rig.state().distance;
    rig.resize(1.4);
    settle(rig, 1);
    expect(rig.state().distance).toBeLessThan(portrait);
    expect(camera.aspect).toBeCloseTo(1.4);
  });
});
