import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CHILD_VISIT_ORDER,
  ORDER_COUNT,
  nearestCornerOf,
  orderForViewDirection,
} from "../src/core/orders.ts";
import { OrderSystem } from "../src/core/reference.ts";
import { seededRandom } from "./helpers.ts";

const system3d = new OrderSystem(3);

test("there are 48 orders in 3D and 8 in 2D", () => {
  assert.equal(system3d.orderCount, ORDER_COUNT);
  assert.equal(new OrderSystem(2).orderCount, 8);
});

test("the order tables match the reference definition", () => {
  for (let order = 0; order < ORDER_COUNT; order++) {
    assert.deepEqual(
      [...CHILD_VISIT_ORDER.subarray(order * 8, order * 8 + 8)],
      system3d.childVisitOrder(order),
    );
  }
});

test("every order visits each child once, nearest corner first", () => {
  for (let order = 0; order < ORDER_COUNT; order++) {
    const visit = [...CHILD_VISIT_ORDER.subarray(order * 8, order * 8 + 8)];
    assert.deepEqual([...visit].sort(), [0, 1, 2, 3, 4, 5, 6, 7]);
    assert.equal(visit[0], nearestCornerOf(order));
  }
});

test("every order is front to back: of two children split by one mid-plane, the one on the viewer's side comes first", () => {
  for (let order = 0; order < ORDER_COUNT; order++) {
    const visit = [...CHILD_VISIT_ORDER.subarray(order * 8, order * 8 + 8)];
    const corner = nearestCornerOf(order);
    for (let octant = 0; octant < 8; octant++)
      for (let axis = 0; axis < 3; axis++) {
        const neighbour = octant ^ (1 << axis);
        const octantIsNearSide = ((octant ^ corner) >> axis) & 1 ? false : true;
        if (octantIsNearSide) assert.ok(visit.indexOf(octant) < visit.indexOf(neighbour));
      }
  }
});

test("order for a view direction matches the reference for random directions", () => {
  const random = seededRandom(7);
  for (let sample = 0; sample < 2000; sample++) {
    const direction = [random() * 2 - 1, random() * 2 - 1, random() * 2 - 1];
    assert.equal(orderForViewDirection(direction), system3d.orderForViewDirection(direction));
  }
});
