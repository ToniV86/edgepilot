import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import mqtt from "mqtt";

const deviceId = "4f67dcef-3d88-4fc6-9fe5-fca7e9e3ca11";
const brokerUrl = process.env.MQTT_URL ?? "mqtt://localhost:1883";
const apiBaseUrl = process.env.API_BASE_URL ?? "http://localhost:3000";

test("a device history returns recent readings in observation-time order", async (context) => {
  const client = mqtt.connect(brokerUrl, { connectTimeout: 3_000, reconnectPeriod: 0 });
  context.after(() => client.end(true));

  await new Promise((resolve, reject) => {
    client.once("connect", resolve);
    client.once("error", reject);
  });

  const now = Date.now();
  const messages = [
    { observedAt: new Date(now - 2 * 60 * 60 * 1000).toISOString(), value: 12.234 },
    { observedAt: new Date(now - 4 * 60 * 60 * 1000).toISOString(), value: 11.123 },
  ];

  for (const reading of messages) {
    const message = {
      schemaVersion: 1,
      messageId: randomUUID(),
      deviceId,
      observedAt: reading.observedAt,
      measurementType: "temperature",
      value: reading.value,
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
  }

  const deadline = Date.now() + 5_000;
  let response;
  let readings = [];
  while (Date.now() < deadline) {
    response = await fetch(`${apiBaseUrl}/api/devices/${deviceId}/readings`);
    if (response.ok) {
      readings = await response.json();
      const observedValues = readings.map((reading) => reading.value);
      if (observedValues.includes(11.123) && observedValues.includes(12.234)) break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  assert.equal(response?.status, 200);
  const earlier = readings.find((reading) => reading.value === 11.123);
  const later = readings.find((reading) => reading.value === 12.234);
  assert.ok(earlier);
  assert.ok(later);
  assert.ok(Date.parse(earlier.observedAt) < Date.parse(later.observedAt));
  assert.equal(earlier.measurementType, "temperature");
  assert.equal(earlier.unit, "Celsius");
  assert.equal(Number.isNaN(Date.parse(earlier.receivedAt)), false);
  assert.equal(Number.isNaN(Date.parse(later.receivedAt)), false);

  const devicesResponse = await fetch(`${apiBaseUrl}/api/devices`);
  const devices = await devicesResponse.json();
  assert.equal(devices.find((device) => device.id === deviceId)?.status, "offline");
});

test("a device history can be downloaded as a CSV of the same readings", async (context) => {
  const client = mqtt.connect(brokerUrl, { connectTimeout: 3_000, reconnectPeriod: 0 });
  context.after(() => client.end(true));

  await new Promise((resolve, reject) => {
    client.once("connect", resolve);
    client.once("error", reject);
  });

  const reading = {
    schemaVersion: 1,
    messageId: randomUUID(),
    deviceId,
    observedAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    measurementType: "temperature",
    value: 18.765,
    unit: "Celsius",
  };
  await new Promise((resolve, reject) => {
    client.publish(
      `edgepilot/devices/${deviceId}/readings`,
      JSON.stringify(reading),
      { qos: 1 },
      (error) => (error ? reject(error) : resolve()),
    );
  });

  const deadline = Date.now() + 5_000;
  let historyResponse;
  let history = [];
  while (Date.now() < deadline) {
    historyResponse = await fetch(`${apiBaseUrl}/api/devices/${deviceId}/readings`);
    if (historyResponse.ok) {
      history = await historyResponse.json();
      if (history.some((item) => item.value === reading.value && item.observedAt === reading.observedAt)) break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(historyResponse?.status, 200);
  assert.ok(history.some((item) => item.value === reading.value && item.observedAt === reading.observedAt));

  const csvResponse = await fetch(`${apiBaseUrl}/api/devices/${deviceId}/readings.csv`);
  assert.equal(csvResponse.status, 200);
  assert.match(csvResponse.headers.get("content-type"), /^text\/csv(?:;|$)/);
  assert.match(csvResponse.headers.get("content-disposition"), /attachment;\s*filename=/);
  const csv = await csvResponse.text();
  const [header, ...lines] = csv.trimEnd().split("\r\n");
  assert.equal(header, "deviceId,measurementType,value,unit,observedAt,receivedAt");
  assert.deepEqual(
    lines.map((line) => line.split(",")),
    history.map((item) => [
      deviceId,
      item.measurementType,
      String(item.value),
      item.unit,
      item.observedAt,
      item.receivedAt,
    ]),
  );

  const exportedReading = lines
    .map((line) => line.split(","))
    .find(([, , value, , observedAt]) => Number(value) === reading.value && observedAt === reading.observedAt);
  assert.ok(exportedReading);
  assert.deepEqual(exportedReading, [
    deviceId,
    reading.measurementType,
    String(reading.value),
    reading.unit,
    reading.observedAt,
    history.find((item) => item.value === reading.value && item.observedAt === reading.observedAt).receivedAt,
  ]);
});

test("a device history includes only readings observed within the preceding 24 hours", async (context) => {
  const client = mqtt.connect(brokerUrl, { connectTimeout: 3_000, reconnectPeriod: 0 });
  context.after(() => client.end(true));

  await new Promise((resolve, reject) => {
    client.once("connect", resolve);
    client.once("error", reject);
  });

  const now = Date.now();
  const readingsToPublish = [
    { observedAt: new Date(now - 23 * 60 * 60 * 1000 - 50 * 60 * 1000).toISOString(), value: 13.456 },
    { observedAt: new Date(now - 24 * 60 * 60 * 1000 - 10 * 60 * 1000).toISOString(), value: 14.567 },
  ];
  for (const reading of readingsToPublish) {
    const message = {
      schemaVersion: 1,
      messageId: randomUUID(),
      deviceId,
      ...reading,
      measurementType: "temperature",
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
  }

  const deadline = Date.now() + 5_000;
  let response;
  let history = [];
  while (Date.now() < deadline) {
    response = await fetch(`${apiBaseUrl}/api/devices/${deviceId}/readings`);
    if (response.ok) {
      history = await response.json();
      if (history.some((reading) => reading.value === 13.456)) break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(response?.status, 200);
  assert.ok(history.some((reading) => reading.value === 13.456));
  assert.equal(history.some((reading) => reading.value === 14.567), false);
});

test("an empty device history is a valid response and unknown devices are not found", async () => {
  const emptyDeviceId = "2c0f7f08-9975-4528-9d4c-962fc9380210";
  const historyResponse = await fetch(`${apiBaseUrl}/api/devices/${emptyDeviceId}/readings`);
  assert.equal(historyResponse.status, 200);
  assert.deepEqual(await historyResponse.json(), []);

  const csvResponse = await fetch(`${apiBaseUrl}/api/devices/${emptyDeviceId}/readings.csv`);
  assert.equal(csvResponse.status, 200);
  assert.equal(
    (await csvResponse.text()).trimEnd(),
    "deviceId,measurementType,value,unit,observedAt,receivedAt",
  );

  const unknownDeviceResponse = await fetch(`${apiBaseUrl}/api/devices/${randomUUID()}/readings`);
  assert.equal(unknownDeviceResponse.status, 404);
});
