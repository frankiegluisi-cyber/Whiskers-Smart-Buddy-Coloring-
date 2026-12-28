import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CLOSE_COVERAGE_THRESHOLD,
  COMPLETE_COVERAGE_THRESHOLD,
  DEFAULT_FORGIVING_RADIUS,
  evaluateTraceCoverage,
  getActiveStrokeIndex,
  getNextTraceIndex,
  sampleTraceTargets,
  TRACE_LETTERS,
  TRACE_SHAPES,
} from './traceShapes.ts';

test('TRACE_LETTERS defines all 26 uppercase A-Z letters within 0..1000 box', () => {
  const expected = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
  assert.equal(TRACE_LETTERS.length, 26);
  assert.deepEqual(
    TRACE_LETTERS.map((item) => item.id),
    expected
  );
  assert.deepEqual(
    TRACE_LETTERS.map((item) => item.label),
    expected
  );

  for (const item of TRACE_LETTERS) {
    assert.equal(item.category, 'abc');
    assert.ok(item.strokes.length >= 1, `${item.id} should have at least 1 stroke`);
    for (const stroke of item.strokes) {
      assert.ok(stroke.points.length >= 2, `${item.id} stroke needs >= 2 points`);
      for (const p of stroke.points) {
        assert.ok(
          p.x >= 0 && p.x <= 1000 && p.y >= 0 && p.y <= 1000,
          `${item.id} point out of bounds: (${p.x}, ${p.y})`
        );
      }
    }
  }
});

test('TRACE_SHAPES defines all 8 whimsical shapes within 0..1000 box', () => {
  const expectedLabels = [
    'Circle',
    'Square',
    'Triangle',
    'Star',
    'Heart',
    'Diamond',
    'Cloud',
    'Moon',
  ];
  assert.equal(TRACE_SHAPES.length, 8);
  assert.deepEqual(
    TRACE_SHAPES.map((item) => item.label),
    expectedLabels
  );

  for (const item of TRACE_SHAPES) {
    assert.equal(item.category, 'shapes');
    assert.ok(item.strokes.length >= 1, `${item.label} should have at least 1 stroke`);
    for (const stroke of item.strokes) {
      assert.ok(stroke.points.length >= 3, `${item.label} stroke needs >= 3 points`);
      for (const p of stroke.points) {
        assert.ok(
          p.x >= 0 && p.x <= 1000 && p.y >= 0 && p.y <= 1000,
          `${item.label} point out of bounds: (${p.x}, ${p.y})`
        );
      }
    }
  }
});

test('sampleTraceTargets samples evenly along multi-stroke letters and closed shapes', () => {
  const letterA = TRACE_LETTERS.find((item) => item.id === 'A')!;
  const targetsCoarse = sampleTraceTargets(letterA, 120);
  const targetsFine = sampleTraceTargets(letterA, 30);
  assert.ok(targetsCoarse.length >= 6);
  assert.ok(targetsFine.length > targetsCoarse.length);

  // Confirm start and end vertices of strokes are preserved
  assert.deepEqual(targetsFine[0], letterA.strokes[0].points[0]);
  const lastStrokePts = letterA.strokes[letterA.strokes.length - 1].points;
  assert.deepEqual(
    targetsFine[targetsFine.length - 1],
    lastStrokePts[lastStrokePts.length - 1]
  );

  const circle = TRACE_SHAPES.find((item) => item.id === 'circle')!;
  const circleTargets = sampleTraceTargets(circle, 40);
  assert.ok(circleTargets.length >= 30);
});

test('evaluateTraceCoverage scores complete, close, and miss forgivingly without mutating ink', () => {
  const letterL = TRACE_LETTERS.find((item) => item.id === 'L')!;
  const guide = sampleTraceTargets(letterL, 40);

  // Empty drawing -> miss
  const emptyRes = evaluateTraceCoverage([], guide, DEFAULT_FORGIVING_RADIUS);
  assert.equal(emptyRes.coverage, 0);
  assert.equal(emptyRes.isComplete, false);
  assert.equal(emptyRes.isClose, false);

  // Far-away scribble -> miss
  const farRes = evaluateTraceCoverage(
    [
      { x: 960, y: 80 },
      { x: 970, y: 120 },
    ],
    guide,
    DEFAULT_FORGIVING_RADIUS
  );
  assert.equal(farRes.coverage, 0);
  assert.equal(farRes.isComplete, false);
  assert.equal(farRes.isClose, false);

  // Wobbly toddler trace offset by ~55px (well within forgivingRadius 115) -> complete
  const toddlerDrawn = guide.map((p, idx) => ({
    x: p.x + (idx % 2 === 0 ? 55 : -45),
    y: p.y + (idx % 3 === 0 ? -40 : 40),
  }));
  const snapshot = toddlerDrawn.map((p) => ({ ...p }));
  const completeRes = evaluateTraceCoverage(
    toddlerDrawn,
    guide,
    DEFAULT_FORGIVING_RADIUS
  );
  assert.ok(completeRes.coverage >= COMPLETE_COVERAGE_THRESHOLD);
  assert.equal(completeRes.isComplete, true);
  assert.equal(completeRes.isClose, false);
  assert.deepEqual(toddlerDrawn, snapshot);

  // Partial trace covering ~50% of guide targets -> isClose
  const halfCount = Math.floor(guide.length * 0.5);
  const partialDrawn = guide.slice(0, halfCount);
  const closeRes = evaluateTraceCoverage(partialDrawn, guide, 20);
  assert.ok(
    closeRes.coverage >= CLOSE_COVERAGE_THRESHOLD &&
      closeRes.coverage < COMPLETE_COVERAGE_THRESHOLD
  );
  assert.equal(closeRes.isComplete, false);
  assert.equal(closeRes.isClose, true);
});

test('getNextTraceIndex wraps around cleanly in both directions and handles empty arrays', () => {
  assert.equal(getNextTraceIndex(0, 26, 1), 1);
  assert.equal(getNextTraceIndex(25, 26, 1), 0);
  assert.equal(getNextTraceIndex(0, 26, -1), 25);
  assert.equal(getNextTraceIndex(0, 8, -1), 7);
  assert.equal(getNextTraceIndex(7, 8, 1), 0);
  assert.equal(getNextTraceIndex(3, 0, 1), 0);
});

test('getActiveStrokeIndex advances to next incomplete stroke on multi-stroke letters', () => {
  const letterA = TRACE_LETTERS.find((item) => item.id === 'A')!;
  assert.equal(getActiveStrokeIndex([], letterA), 0);

  const firstStrokeDrawn = sampleTraceTargets(
    { ...letterA, strokes: [letterA.strokes[0]] },
    38
  );
  assert.equal(getActiveStrokeIndex(firstStrokeDrawn, letterA), 1);
});
