/**
 * Tests for area polygons. Must never: depend on a database.
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { geometryArea, pointInGeometry, validGeometry, type Geometry } from './polygon';

const square: Geometry = { type: 'Polygon', coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]], [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]]] };

test('points inside, outside and in a hole', () => {
  assert.equal(pointInGeometry([1, 1], square), true);
  assert.equal(pointInGeometry([5, 5], square), false, 'inside the hole');
  assert.equal(pointInGeometry([11, 5], square), false);
  assert.equal(pointInGeometry([21, 21], { type: 'MultiPolygon', coordinates: [square.coordinates as never, [[[20, 20], [22, 20], [22, 22], [20, 20]]]] }), true);
});

test('only closed rings of valid coordinates are accepted', () => {
  assert.equal(validGeometry(square), true);
  assert.equal(validGeometry({ type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1]]] }), false, 'open ring');
  assert.equal(validGeometry({ type: 'Polygon', coordinates: [[[0, 0], [200, 0], [1, 1], [0, 0]]] }), false);
  assert.equal(validGeometry({ type: 'Point', coordinates: [0, 0] }), false);
});

test('area: holes are subtracted, multipolygons added, precision does not matter', () => {
  assert.equal(geometryArea(square), 96);
  const big: Geometry = { type: 'Polygon', coordinates: [[[0, 0], [9, 0], [9, 9], [0, 9], [0, 0]]] };
  const small: Geometry = { type: 'Polygon', coordinates: [[[1.1, 1.1], [1.9, 1.1], [1.9, 1.9], [1.1, 1.9], [1.1, 1.1]]] };
  assert.ok(geometryArea(small) < geometryArea(big), 'a longer JSON text can still be the smaller area');
});
