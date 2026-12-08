import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import mqtt from "mqtt";

const deviceId = "a58f5e54-c1c8-4bc4-aea2-61b02758bb42";
const brokerUrl = process.env.MQTT_URL ?? "mqtt://localhost:1883";
const apiBaseUrl = process.env.API_BASE_URL ?? "http://localhost:3000";

test("a valid heartbeat brings its device online without changing its latest reading", async (context) => {
  const client = mqtt.connect(brokerUrl, { connectTimeout: 3_000, reconnectPeriod: 0 });
  context.after(() => client.end(true));
  await new Promise((resolve, reject) => {
    client.once("connect", resolve);
    client.once("error", reject);
  });

  const beforeResponse = await fetch(`${apiBaseUrl}/api/devices`);
  assert.equal(beforeResponse.status, 200);
  const before = (await beforeResponse.json()).find((device) => device.id === deviceId);
  assert.ok(before);

  const heartbeat = {
    schemaVersion: 1,
    messageId: randomUUID(),
    deviceId,
    observedAt: new Date(Date.now() - 120_000).toISOString(),
  };
  await new Promise((resolve, reject) => {
    client.publish(
      `edgepilot/devices/${deviceId}/heartbeats`,
      JSON.stringify(heartbeat),
      { qos: 1 },
      (error) => error ? reject(error) : resolve(),
    );
  });

  const deadline = Date.now() + 5_000;
  let after;
  while (Date.now() < deadline) {
    const response = await fetch(`${apiBaseUrl}/api/devices`);
    assert.equal(response.status, 200);
    after = (await response.json()).find((device) => device.id === deviceId);
    if (after?.status === "online") break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  assert.equal(after?.status, "online");
  assert.equal(Number.isNaN(Date.parse(after.lastHeartbeatAt)), false);
  assert.deepEqual(after.latestReading, before.latestReading);
});

test("a device with no heartbeat is offline", async () => {
  const response = await fetch(`${apiBaseUrl}/api/devices`);
  assert.equal(response.status, 200);
  const devices = await response.json();
  const device = devices.find((candidate) => candidate.id === "4f67dcef-3d88-4fc6-9fe5-fca7e9e3ca11");

  assert.equal(device?.status, "offline");
  assert.equal(device?.lastHeartbeatAt, null);
});

test("an unsupported heartbeat schema is recorded and does not change device status", async (context) => {
  const offlineDeviceId = "4f67dcef-3d88-4fc6-9fe5-fca7e9e3ca11";
  const client = mqtt.connect(brokerUrl, { connectTimeout: 3_000, reconnectPeriod: 0 });
  context.after(() => client.end(true));
  await new Promise((resolve, reject) => {
    client.once("connect", resolve);
    client.once("error", reject);
  });

  const message = {
    schemaVersion: 2,
    messageId: randomUUID(),
    deviceId: offlineDeviceId,
    observedAt: new Date().toISOString(),
  };
  const topic = `edgepilot/devices/${offlineDeviceId}/heartbeats`;
  await new Promise((resolve, reject) => {
    client.publish(topic, JSON.stringify(message), { qos: 1 }, (error) => error ? reject(error) : resolve());
  });

  const deadline = Date.now() + 5_000;
  let issue;
  while (Date.now() < deadline) {
    const response = await fetch(`${apiBaseUrl}/api/ingestion-issues`);
    assert.equal(response.status, 200);
    issue = (await response.json()).find((candidate) => candidate.messageId === message.messageId);
    if (issue) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(issue?.reasonCode, "unsupported_schema_version");
  assert.equal(issue?.topic, topic);

  const devicesResponse = await fetch(`${apiBaseUrl}/api/devices`);
  const devices = await devicesResponse.json();
  const device = devices.find((candidate) => candidate.id === offlineDeviceId);
  assert.equal(device?.status, "offline");
  assert.equal(device?.lastHeartbeatAt, null);
});

test("malformed, mismatched, unknown, and invalid-time heartbeats are recorded", async (context) => {
  const knownDeviceId = "4f67dcef-3d88-4fc6-9fe5-fca7e9e3ca11";
  const otherKnownDeviceId = "2c0f7f08-9975-4528-9d4c-962fc9380210";
  const unknownDeviceId = randomUUID();
  const client = mqtt.connect(brokerUrl, { connectTimeout: 3_000, reconnectPeriod: 0 });
  context.after(() => client.end(true));
  await new Promise((resolve, reject) => {
    client.once("connect", resolve);
    client.once("error", reject);
  });

  const valid = (targetDeviceId = knownDeviceId) => ({
    schemaVersion: 1,
    messageId: randomUUID(),
    deviceId: targetDeviceId,
    observedAt: new Date().toISOString(),
  });
  const scenarios = [
    { payload: "{broken", topicDeviceId: knownDeviceId, reasonCode: "malformed_json" },
    { payload: JSON.stringify({ ...valid(), extra: true }), topicDeviceId: knownDeviceId, reasonCode: "invalid_message_shape" },
    { payload: JSON.stringify(valid(unknownDeviceId)), topicDeviceId: unknownDeviceId, reasonCode: "unknown_device" },
    { payload: JSON.stringify(valid(knownDeviceId)), topicDeviceId: otherKnownDeviceId, reasonCode: "device_id_mismatch" },
    { payload: JSON.stringify({ ...valid(), observedAt: "tomorrow" }), topicDeviceId: knownDeviceId, reasonCode: "invalid_observed_at" },
    { payload: JSON.stringify({ ...valid(), observedAt: new Date(Date.now() + 60_000).toISOString() }), topicDeviceId: knownDeviceId, reasonCode: "future_observed_at" },
  ];

  for (const scenario of scenarios) {
    const topic = `edgepilot/devices/${scenario.topicDeviceId}/heartbeats`;
    await new Promise((resolve, reject) => {
      client.publish(topic, scenario.payload, { qos: 1 }, (error) => error ? reject(error) : resolve());
    });

    const payloadMessage = (() => {
      try { return JSON.parse(scenario.payload); } catch { return undefined; }
    })();
    const deadline = Date.now() + 5_000;
    let issue;
    while (Date.now() < deadline) {
      const response = await fetch(`${apiBaseUrl}/api/ingestion-issues`);
      assert.equal(response.status, 200);
      const issues = await response.json();
      issue = issues.find((candidate) =>
        candidate.reasonCode === scenario.reasonCode &&
        candidate.topic === topic &&
        (payloadMessage?.messageId
          ? candidate.messageId === payloadMessage.messageId
          : candidate.payloadSnapshot === scenario.payload),
      );
      if (issue) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(issue, `expected ${scenario.reasonCode} for ${topic}`);
  }

  const devicesResponse = await fetch(`${apiBaseUrl}/api/devices`);
  const devices = await devicesResponse.json();
  assert.equal(devices.find((device) => device.id === knownDeviceId)?.status, "offline");
  assert.equal(devices.find((device) => device.id === otherKnownDeviceId)?.status, "offline");
});

test("a heartbeat message ID conflict is recorded without changing the original device state", async (context) => {
  const secondDeviceId = "4f67dcef-3d88-4fc6-9fe5-fca7e9e3ca11";
  const client = mqtt.connect(brokerUrl, { connectTimeout: 3_000, reconnectPeriod: 0 });
  context.after(() => client.end(true));
  await new Promise((resolve, reject) => {
    client.once("connect", resolve);
    client.once("error", reject);
  });

  const message = {
    schemaVersion: 1,
    messageId: randomUUID(),
    deviceId,
    observedAt: new Date().toISOString(),
  };
  const publish = (heartbeat) => new Promise((resolve, reject) => {
    client.publish(
      `edgepilot/devices/${heartbeat.deviceId}/heartbeats`,
      JSON.stringify(heartbeat),
      { qos: 1 },
      (error) => error ? reject(error) : resolve(),
    );
  });

  await publish(message);
  const onlineDeadline = Date.now() + 5_000;
  let devices;
  while (Date.now() < onlineDeadline) {
    const response = await fetch(`${apiBaseUrl}/api/devices`);
    devices = await response.json();
    if (devices.find((candidate) => candidate.id === deviceId)?.status === "online") break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(devices.find((candidate) => candidate.id === deviceId)?.status, "online");

  await publish({ ...message, deviceId: secondDeviceId });
  const conflictDeadline = Date.now() + 5_000;
  let issue;
  while (Date.now() < conflictDeadline) {
    const response = await fetch(`${apiBaseUrl}/api/ingestion-issues`);
    issue = (await response.json()).find((candidate) => candidate.messageId === message.messageId);
    if (issue) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(issue?.reasonCode, "message_id_conflict");

  const finalResponse = await fetch(`${apiBaseUrl}/api/devices`);
  const finalDevices = await finalResponse.json();
  assert.equal(finalDevices.find((candidate) => candidate.id === deviceId)?.status, "online");
  assert.equal(finalDevices.find((candidate) => candidate.id === secondDeviceId)?.status, "offline");
});

test("status expires after 30 seconds and an exact redelivery does not refresh it", async (context) => {
  const expiringDeviceId = "2c0f7f08-9975-4528-9d4c-962fc9380210";
  const client = mqtt.connect(brokerUrl, { connectTimeout: 3_000, reconnectPeriod: 0 });
  context.after(() => client.end(true));
  await new Promise((resolve, reject) => {
    client.once("connect", resolve);
    client.once("error", reject);
  });

  const beforeResponse = await fetch(`${apiBaseUrl}/api/devices`);
  assert.equal(beforeResponse.status, 200);
  const reading = {
    schemaVersion: 1,
    messageId: randomUUID(),
    deviceId: expiringDeviceId,
    observedAt: new Date().toISOString(),
    measurementType: "temperature",
    value: 18.25,
    unit: "Celsius",
  };
  await new Promise((resolve, reject) => {
    client.publish(
      `edgepilot/devices/${expiringDeviceId}/readings`,
      JSON.stringify(reading),
      { qos: 1 },
      (error) => error ? reject(error) : resolve(),
    );
  });
  const readingDeadline = Date.now() + 5_000;
  let beforeReading;
  while (Date.now() < readingDeadline) {
    const response = await fetch(`${apiBaseUrl}/api/devices`);
    const devices = await response.json();
    beforeReading = devices.find((device) => device.id === expiringDeviceId)?.latestReading;
    if (beforeReading?.value === reading.value) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(beforeReading?.value, reading.value);
  const heartbeat = {
    schemaVersion: 1,
    messageId: randomUUID(),
    deviceId: expiringDeviceId,
    observedAt: new Date().toISOString(),
  };
  const topic = `edgepilot/devices/${expiringDeviceId}/heartbeats`;
  const publish = () => new Promise((resolve, reject) => {
    client.publish(topic, JSON.stringify(heartbeat), { qos: 1 }, (error) => error ? reject(error) : resolve());
  });
  const getDevice = async () => {
    const response = await fetch(`${apiBaseUrl}/api/devices`);
    assert.equal(response.status, 200);
    return (await response.json()).find((device) => device.id === expiringDeviceId);
  };

  await publish();
  const onlineDeadline = Date.now() + 5_000;
  let onlineDevice;
  while (Date.now() < onlineDeadline) {
    onlineDevice = await getDevice();
    if (onlineDevice?.status === "online") break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(onlineDevice?.status, "online");
  const receiptTime = onlineDevice.lastHeartbeatAt;
  const issueResponse = await fetch(`${apiBaseUrl}/api/ingestion-issues`);
  const initialIssueCount = (await issueResponse.json()).length;

  await new Promise((resolve) => setTimeout(resolve, 31_000));
  const expiredDevice = await getDevice();
  assert.equal(expiredDevice?.status, "offline");

  await publish();
  await new Promise((resolve) => setTimeout(resolve, 250));
  const redeliveredDevice = await getDevice();
  assert.equal(redeliveredDevice?.status, "offline");
  assert.equal(redeliveredDevice?.lastHeartbeatAt, receiptTime);
  assert.deepEqual(redeliveredDevice?.latestReading, beforeReading);
  const finalIssuesResponse = await fetch(`${apiBaseUrl}/api/ingestion-issues`);
  assert.equal((await finalIssuesResponse.json()).length, initialIssueCount);
});
