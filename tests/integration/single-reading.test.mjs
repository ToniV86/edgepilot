import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import mqtt from "mqtt";

const deviceId = "4f67dcef-3d88-4fc6-9fe5-fca7e9e3ca11";
const deviceName = "Demo temperature sensor";
const brokerUrl = process.env.MQTT_URL ?? "mqtt://localhost:1883";
const apiBaseUrl = process.env.API_BASE_URL ?? "http://localhost:3000";

test("a published temperature reading is returned as the device's latest reading", async (context) => {
  const client = mqtt.connect(brokerUrl, { connectTimeout: 3_000, reconnectPeriod: 0 });
  context.after(() => client.end(true));

  await new Promise((resolve, reject) => {
    client.once("connect", resolve);
    client.once("error", reject);
  });

  const observedAt = new Date().toISOString();
  const message = {
    schemaVersion: 1,
    messageId: randomUUID(),
    deviceId,
    observedAt,
    measurementType: "temperature",
    value: 21.75,
    unit: "Celsius",
  };

  await new Promise((resolve, reject) => {
    client.publish(
      `edgepilot/devices/${deviceId}/readings`,
      JSON.stringify(message),
      { qos: 1 },
      (error) => (error ? reject(error) : resolve()),
    );
  });

  let response;
  let devices;
  const deadline = Date.now() + 5_000;
  let latestReading;
  while (Date.now() < deadline) {
    response = await fetch(`${apiBaseUrl}/api/devices`);
    if (response.ok) {
      devices = await response.json();
      const device = devices.find((candidate) => candidate.id === deviceId);
      latestReading = device?.latestReading;
      if (latestReading?.value === message.value) break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  assert.equal(response?.status, 200);
  assert.equal(Array.isArray(devices), true);
  const device = devices.find((candidate) => candidate.id === deviceId);
  assert.ok(device);
  assert.ok(latestReading);
  assert.deepEqual(device, {
    id: deviceId,
    name: deviceName,
    status: "offline",
    lastHeartbeatAt: null,
    latestReading: {
      measurementType: "temperature",
      value: 21.75,
      unit: "Celsius",
      observedAt,
      receivedAt: latestReading.receivedAt,
    },
  });
  assert.equal(Number.isNaN(Date.parse(latestReading.receivedAt)), false);
});
