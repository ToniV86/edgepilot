import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import mqtt from "mqtt";

const deviceId = "a58f5e54-c1c8-4bc4-aea2-61b02758bb42";
const brokerUrl = process.env.MQTT_URL ?? "mqtt://localhost:1883";
const apiBaseUrl = process.env.API_BASE_URL ?? "http://localhost:3000";

test("an unsupported schema version is recorded as an issue and not a reading", async (context) => {
  const client = mqtt.connect(brokerUrl, { connectTimeout: 3_000, reconnectPeriod: 0 });
  context.after(() => client.end(true));

  await new Promise((resolve, reject) => {
    client.once("connect", resolve);
    client.once("error", reject);
  });

  const message = {
    schemaVersion: 2,
    messageId: randomUUID(),
    deviceId,
    observedAt: new Date().toISOString(),
    measurementType: "temperature",
    value: 99,
    unit: "Celsius",
  };

  await new Promise((resolve, reject) => {
    client.publish(`edgepilot/devices/${deviceId}/readings`, JSON.stringify(message), { qos: 1 }, (error) =>
      error ? reject(error) : resolve(),
    );
  });

  let issues = [];
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const response = await fetch(`${apiBaseUrl}/api/ingestion-issues`);
    if (response.ok) {
      issues = await response.json();
      if (issues.some((issue) => issue.messageId === message.messageId)) break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  assert.ok(issues.some((issue) =>
    issue.messageId === message.messageId &&
    issue.deviceId === deviceId &&
    issue.reasonCode === "unsupported_schema_version" &&
    issue.topic === `edgepilot/devices/${deviceId}/readings`,
  ));

  const devicesResponse = await fetch(`${apiBaseUrl}/api/devices`);
  assert.equal(devicesResponse.status, 200);
  const devices = await devicesResponse.json();
  assert.notEqual(devices.find((device) => device.id === deviceId)?.latestReading?.value, 99);
});

test("an exact redelivery does not change the reading or create an issue", async (context) => {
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
    measurementType: "temperature",
    value: 5.25,
    unit: "Celsius",
  };
  const topic = `edgepilot/devices/${deviceId}/readings`;
  const publish = () => new Promise((resolve, reject) => {
    client.publish(topic, JSON.stringify(message), { qos: 1 }, (error) => error ? reject(error) : resolve());
  });
  const getDevice = async () => {
    const response = await fetch(`${apiBaseUrl}/api/devices`);
    assert.equal(response.status, 200);
    return (await response.json()).find((device) => device.id === deviceId);
  };
  const getIssues = async () => {
    const response = await fetch(`${apiBaseUrl}/api/ingestion-issues`);
    assert.equal(response.status, 200);
    return response.json();
  };

  await publish();
  const deadline = Date.now() + 5_000;
  let firstReading;
  while (Date.now() < deadline) {
    firstReading = (await getDevice())?.latestReading;
    if (firstReading?.value === message.value) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(firstReading);
  const issueCount = (await getIssues()).length;

  await publish();
  await new Promise((resolve) => setTimeout(resolve, 300));
  const redeliveredReading = (await getDevice())?.latestReading;
  assert.deepEqual(redeliveredReading, firstReading);
  assert.equal((await getIssues()).length, issueCount);
});

test("reusing an accepted message ID with changed content records a conflict and preserves the reading", async (context) => {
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
    measurementType: "temperature",
    value: 6.5,
    unit: "Celsius",
  };
  const topic = `edgepilot/devices/${deviceId}/readings`;
  const publish = (reading, destination = topic) => new Promise((resolve, reject) => {
    client.publish(destination, JSON.stringify(reading), { qos: 1 }, (error) => error ? reject(error) : resolve());
  });
  const waitForDevice = async (predicate) => {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const response = await fetch(`${apiBaseUrl}/api/devices`);
      assert.equal(response.status, 200);
      const device = (await response.json()).find((candidate) => candidate.id === deviceId);
      if (predicate(device)) return device;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return undefined;
  };

  await publish(message);
  const originalDevice = await waitForDevice((device) => device?.latestReading?.value === message.value);
  assert.ok(originalDevice);
  await publish({ ...message, value: 7.5 });

  let issues = [];
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const response = await fetch(`${apiBaseUrl}/api/ingestion-issues`);
    assert.equal(response.status, 200);
    issues = await response.json();
    if (issues.some((issue) => issue.messageId === message.messageId)) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  assert.equal(issues.filter((issue) => issue.messageId === message.messageId && issue.reasonCode === "message_id_conflict").length, 1);
  const afterConflict = await waitForDevice((device) => device?.latestReading?.observedAt === message.observedAt);
  assert.deepEqual(afterConflict?.latestReading, originalDevice.latestReading);

  const otherDeviceId = "2c0f7f08-9975-4528-9d4c-962fc9380210";
  await publish({ ...message, deviceId: otherDeviceId }, `edgepilot/devices/${otherDeviceId}/readings`);
  const conflictDeadline = Date.now() + 5_000;
  while (Date.now() < conflictDeadline) {
    const response = await fetch(`${apiBaseUrl}/api/ingestion-issues`);
    issues = await response.json();
    if (issues.filter((issue) => issue.messageId === message.messageId && issue.reasonCode === "message_id_conflict").length === 2) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(issues.filter((issue) => issue.messageId === message.messageId && issue.reasonCode === "message_id_conflict").length, 2);
  const stillOriginal = await waitForDevice((device) => device?.latestReading?.observedAt === message.observedAt);
  assert.deepEqual(stillOriginal?.latestReading, originalDevice.latestReading);
});

test("a reading with an unknown field is rejected as an unsupported message shape", async (context) => {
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
    measurementType: "temperature",
    value: 8.75,
    unit: "Celsius",
    pressure: 1013,
    padding: "x".repeat(3_000),
  };
  const topic = `edgepilot/devices/${deviceId}/readings`;
  await new Promise((resolve, reject) => {
    client.publish(topic, JSON.stringify(message), { qos: 1 }, (error) => error ? reject(error) : resolve());
  });

  let issue;
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const response = await fetch(`${apiBaseUrl}/api/ingestion-issues`);
    assert.equal(response.status, 200);
    issue = (await response.json()).find((candidate) => candidate.messageId === message.messageId);
    if (issue) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(issue?.reasonCode, "invalid_message_shape");
  assert.ok(issue.payloadSnapshot.length <= 2_048);

  const response = await fetch(`${apiBaseUrl}/api/devices`);
  const devices = await response.json();
  assert.notEqual(devices.find((candidate) => candidate.id === deviceId)?.latestReading?.value, message.value);
});

test("malformed and unsupported readings are recorded with stable rejection reasons", async (context) => {
  const client = mqtt.connect(brokerUrl, { connectTimeout: 3_000, reconnectPeriod: 0 });
  context.after(() => client.end(true));
  await new Promise((resolve, reject) => {
    client.once("connect", resolve);
    client.once("error", reject);
  });

  const valid = () => ({
    schemaVersion: 1,
    messageId: randomUUID(),
    deviceId,
    observedAt: new Date().toISOString(),
    measurementType: "temperature",
    value: 9.5,
    unit: "Celsius",
  });
  const unknownDeviceId = randomUUID();
  const mismatchTopicDeviceId = "2c0f7f08-9975-4528-9d4c-962fc9380210";
  const cases = [
    { payload: "{malformed", topicDeviceId: deviceId, reasonCode: "malformed_json" },
    { payload: JSON.stringify({ ...valid(), deviceId: unknownDeviceId }), topicDeviceId: unknownDeviceId, reasonCode: "unknown_device" },
    { payload: JSON.stringify(valid()), topicDeviceId: mismatchTopicDeviceId, reasonCode: "device_id_mismatch" },
    { payload: JSON.stringify({ ...valid(), value: "warm" }), topicDeviceId: deviceId, reasonCode: "invalid_temperature_reading" },
    { payload: JSON.stringify({ ...valid(), value: 1e309 }), topicDeviceId: deviceId, reasonCode: "invalid_temperature_reading" },
    { payload: JSON.stringify({ ...valid(), observedAt: "yesterday" }), topicDeviceId: deviceId, reasonCode: "invalid_observed_at" },
    { payload: JSON.stringify({ ...valid(), observedAt: "2026-02-30T12:00:00Z" }), topicDeviceId: deviceId, reasonCode: "invalid_observed_at" },
    { payload: JSON.stringify({ ...valid(), observedAt: new Date(Date.now() + 60_000).toISOString() }), topicDeviceId: deviceId, reasonCode: "future_observed_at" },
    { payload: JSON.stringify({ ...valid(), unit: "Fahrenheit" }), topicDeviceId: deviceId, reasonCode: "invalid_temperature_reading" },
    { payload: JSON.stringify(Object.fromEntries(Object.entries(valid()).filter(([key]) => key !== "unit"))), topicDeviceId: deviceId, reasonCode: "invalid_message_shape" },
  ];

  for (const scenario of cases) {
    const topic = `edgepilot/devices/${scenario.topicDeviceId}/readings`;
    await new Promise((resolve, reject) => {
      client.publish(topic, scenario.payload, { qos: 1 }, (error) => error ? reject(error) : resolve());
    });
    const parsed = (() => {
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
        (parsed?.messageId ? candidate.messageId === parsed.messageId : candidate.payloadSnapshot === scenario.payload),
      );
      if (issue) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(issue, `expected ${scenario.reasonCode} for ${topic}`);
  }
});
