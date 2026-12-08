import assert from "node:assert/strict";
import { test } from "node:test";

const apiBaseUrl = process.env.API_BASE_URL ?? "http://localhost:3000";
const expectedProfiles = new Map([
  ["a58f5e54-c1c8-4bc4-aea2-61b02758bb42", { name: "Cold storage temperature sensor", min: 3.8, max: 4.2 }],
  ["4f67dcef-3d88-4fc6-9fe5-fca7e9e3ca11", { name: "Demo temperature sensor", min: 21.3, max: 21.8 }],
  ["2c0f7f08-9975-4528-9d4c-962fc9380210", { name: "Workshop temperature sensor", min: 27.3, max: 27.8 }],
]);

test("each simulated device has its own current temperature reading", async () => {
  const deadline = Date.now() + 15_000;
  let devices = [];

  while (Date.now() < deadline) {
    const response = await fetch(`${apiBaseUrl}/api/devices`);
    assert.equal(response.status, 200);
    devices = await response.json();
    if (devices.length === expectedProfiles.size && devices.every((device) => device.latestReading)) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  assert.deepEqual(
    devices.map(({ id, name }) => ({ id, name })),
    [...expectedProfiles].map(([id, profile]) => ({ id, name: profile.name })).sort((a, b) => a.name.localeCompare(b.name)),
  );

  const values = [];
  for (const device of devices) {
    const profile = expectedProfiles.get(device.id);
    const reading = device.latestReading;
    assert.ok(reading);
    assert.equal(device.status, "online");
    assert.equal(Number.isNaN(Date.parse(device.lastHeartbeatAt)), false);
    assert.equal(reading.measurementType, "temperature");
    assert.equal(reading.unit, "Celsius");
    assert.ok(reading.value >= profile.min && reading.value <= profile.max);
    assert.equal(Number.isNaN(Date.parse(reading.observedAt)), false);
    assert.equal(Number.isNaN(Date.parse(reading.receivedAt)), false);
    values.push(reading.value);
  }

  assert.equal(new Set(values).size, expectedProfiles.size);
});
