import assert from "node:assert/strict";
import { test } from "node:test";

const apiBaseUrl = process.env.API_BASE_URL ?? "http://localhost:3000";
const expectedDevices = [
  { id: "a58f5e54-c1c8-4bc4-aea2-61b02758bb42", name: "Cold storage temperature sensor" },
  { id: "4f67dcef-3d88-4fc6-9fe5-fca7e9e3ca11", name: "Demo temperature sensor" },
  { id: "2c0f7f08-9975-4528-9d4c-962fc9380210", name: "Workshop temperature sensor" },
];

test("the fixed fleet is listed before readings arrive", async () => {
  const response = await fetch(`${apiBaseUrl}/api/devices`);

  assert.equal(response.status, 200);
  const devices = await response.json();
  assert.deepEqual(
    devices.map(({ id, name }) => ({ id, name })),
    expectedDevices,
  );
  assert.ok(devices.every((device) => device.latestReading === null));
});
