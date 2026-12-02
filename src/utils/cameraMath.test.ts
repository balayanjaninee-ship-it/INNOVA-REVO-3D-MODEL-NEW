import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeAzimuthDegrees,
  computeFitDistance,
  computeOrthoFrustum,
  computeQuadViewports,
  dampValue,
  getCameraPresetPose,
  hitTestQuadPane,
  inferMarkSideFromHit,
  ndcToQuadPercent,
} from './cameraMath';

test('computeQuadViewports splits full-bleed 1440x900 into 4 non-overlapping quadrants', () => {
  const rects = computeQuadViewports(1440, 900, 0, 0);
  assert.equal(rects.length, 4);

  const [right, left, front, rear] = rects;
  assert.equal(right.id, 'right');
  assert.equal(left.id, 'left');
  assert.equal(front.id, 'front');
  assert.equal(rear.id, 'rear');

  assert.equal(right.width + left.width, 1440);
  assert.equal(front.width + rear.width, 1440);
  assert.equal(right.height + front.height, 900);

  assert.equal(front.glY, 0);
  assert.equal(rear.glY, 0);
  assert.equal(right.glY, front.height);
  assert.equal(left.glY, rear.height);
});

test('computeOrthoFrustum guarantees required world bounds fit cleanly across aspect ratios', () => {
  const wide = computeOrthoFrustum(720, 450, 6.05, 2.62, 1, 0, 0);
  assert.ok(wide.right - wide.left >= 6.05 - 1e-6);
  assert.ok(wide.top - wide.bottom >= 2.62 - 1e-6);

  const narrow = computeOrthoFrustum(195, 422, 6.05, 2.62, 1, 0, 0);
  assert.ok(narrow.right - narrow.left >= 6.05 - 1e-6);
  assert.ok(narrow.top - narrow.bottom >= 2.62 - 1e-6);

  const zoomed = computeOrthoFrustum(720, 450, 6.05, 2.62, 2, 0.5, -0.25);
  assert.ok(Math.abs((zoomed.right - zoomed.left) * 2 - (wide.right - wide.left)) < 1e-9);
  assert.ok(Math.abs((zoomed.left + zoomed.right) / 2 - 0.5) < 1e-9);
  assert.ok(Math.abs((zoomed.top + zoomed.bottom) / 2 - -0.25) < 1e-9);
});

test('hitTestQuadPane identifies all 4 quadrants accurately', () => {
  const rects = computeQuadViewports(1440, 900, 0, 0);
  assert.equal(hitTestQuadPane(200, 200, rects), 'right');
  assert.equal(hitTestQuadPane(1100, 200, rects), 'left');
  assert.equal(hitTestQuadPane(200, 700, rects), 'front');
  assert.equal(hitTestQuadPane(1100, 700, rects), 'rear');
});

test('computeAzimuthDegrees normalizes camera angles into 0..359 degrees', () => {
  assert.equal(computeAzimuthDegrees(0, 5), 0);
  assert.equal(computeAzimuthDegrees(5, 0), 90);
  assert.equal(computeAzimuthDegrees(0, -5), 180);
  assert.equal(computeAzimuthDegrees(-5, 0), 270);
  assert.equal(computeAzimuthDegrees(4.45, 4.72), 43);
});

test('getCameraPresetPose places hero and cockpit cameras accurately', () => {
  const hero = getCameraPresetPose('hero', 16 / 9);
  assert.ok(hero.position.x > 0 && hero.position.z > 0);

  const cockpit = getCameraPresetPose('cockpit', 16 / 9);
  assert.ok(
    Math.abs(cockpit.position.x) < 0.8 && cockpit.position.y > 1.0 && cockpit.position.z > 0,
    'Cockpit camera sits inside the cabin forward of driver backrest',
  );
});

test('computeFitDistance increases distance on portrait viewports', () => {
  const landscapeDist = computeFitDistance(4.74, 1.8, 30, 16 / 9, 1.3);
  const portraitDist = computeFitDistance(4.74, 1.8, 30, 390 / 844, 1.3);
  assert.ok(portraitDist > landscapeDist * 2.2);
});

test('dampValue approaches target monotonically without overshoot', () => {
  let val = 0;
  for (let i = 0; i < 60; i++) {
    const next = dampValue(val, 10, 8, 1 / 60);
    assert.ok(next >= val && next <= 10);
    val = next;
  }
  assert.ok(val > 9.9);
});

test('inferMarkSideFromHit routes Single View clicks and 360 surface normals accurately', () => {
  assert.equal(
    inferMarkSideFromHit({ x: 0.9, y: 0.8, z: 0.1 }, { x: 1, y: 0, z: 0 }, 'single', 'front'),
    'front',
  );
  assert.equal(
    inferMarkSideFromHit({ x: 0.9, y: 0.8, z: 0.1 }, { x: 1, y: 0, z: 0 }, '360', 'front'),
    'left',
  );
  assert.equal(
    inferMarkSideFromHit({ x: -0.9, y: 0.8, z: 0.1 }, { x: -1, y: 0, z: 0 }, '360', 'front'),
    'right',
  );
  assert.equal(
    inferMarkSideFromHit({ x: 0, y: 0.8, z: -2.2 }, { x: 0, y: 0, z: -1 }, '360', 'front'),
    'rear',
  );
});

test('ndcToQuadPercent maps centered and clamped coordinates into 0..1 space', () => {
  const center = ndcToQuadPercent(0, 0);
  assert.equal(center.quadX, 0.5);
  assert.equal(center.quadY, 0.5);

  const clamped = ndcToQuadPercent(-1.5, 1.5);
  assert.equal(clamped.quadX, 0.02);
  assert.equal(clamped.quadY, 0.02);
});
