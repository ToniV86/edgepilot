import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";

const projectName = "edgepilot-ingestion-retry-check";
const apiPort = process.env.EDGE_PILOT_INGESTION_TEST_PORT ?? "3306";
const deviceId = "4f67dcef-3d88-4fc6-9fe5-fca7e9e3ca11";
const databaseHeartbeatDeviceId = "a58f5e54-c1c8-4bc4-aea2-61b02758bb42";
const offlineHeartbeatDeviceId = "2c0f7f08-9975-4528-9d4c-962fc9380210";
const composeEnvironment = { ...process.env, API_HOST_PORT: apiPort };

function compose(args) {
  const result = spawnSync(
    "docker",
    ["compose", "-p", projectName, "--profile", "test", ...args],
    { stdio: "inherit", env: composeEnvironment },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`docker compose ${args.join(" ")} failed`);
}

function publish(messageId, value) {
  const message = JSON.stringify({
    schemaVersion: 1,
    messageId,
    deviceId,
    observedAt: new Date().toISOString(),
    measurementType: "temperature",
    value,
    unit: "Celsius",
  });
  const result = spawnSync("docker", [
    "compose", "-p", projectName, "exec", "-T", "mqtt",
    "mosquitto_pub", "-h", "127.0.0.1", "-q", "1",
    "-t", `edgepilot/devices/${deviceId}/readings`, "-m", message,
  ], { stdio: "inherit", env: composeEnvironment });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error("mosquitto_pub failed");
  return JSON.parse(message);
}

function publishHeartbeat(heartbeatDeviceId) {
  const message = JSON.stringify({
    schemaVersion: 1,
    messageId: randomUUID(),
    deviceId: heartbeatDeviceId,
    observedAt: new Date().toISOString(),
  });
  const result = spawnSync("docker", [
    "compose", "-p", projectName, "exec", "-T", "mqtt",
    "mosquitto_pub", "-h", "127.0.0.1", "-q", "1",
    "-t", `edgepilot/devices/${heartbeatDeviceId}/heartbeats`, "-m", message,
  ], { stdio: "inherit", env: composeEnvironment });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error("mosquitto_pub heartbeat failed");
}

async function waitForReading(expectedValue) {
  const deadline = Date.now() + 20_000;
  let lastResponse;
  while (Date.now() < deadline) {
    try {
      lastResponse = await fetch(`http://127.0.0.1:${apiPort}/api/devices`);
      if (lastResponse.ok) {
        const devices = await lastResponse.json();
        const reading = devices.find((device) => device.id === deviceId)?.latestReading;
        if (reading?.value === expectedValue) return reading;
      }
    } catch {
      // The API can be unavailable while PostgreSQL or the backend restarts.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`API did not return reading ${expectedValue}; last status: ${lastResponse?.status}`);
}

async function waitForStatus(expectedDeviceId, expectedStatus) {
  const deadline = Date.now() + 20_000;
  let lastResponse;
  while (Date.now() < deadline) {
    try {
      lastResponse = await fetch(`http://127.0.0.1:${apiPort}/api/devices`);
      if (lastResponse.ok) {
        const devices = await lastResponse.json();
        const device = devices.find((candidate) => candidate.id === expectedDeviceId);
        if (device?.status === expectedStatus) return device;
      }
    } catch {
      // The API can be unavailable while PostgreSQL or the backend restarts.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`API did not report ${expectedStatus} for ${expectedDeviceId}; last status: ${lastResponse?.status}`);
}

compose(["up", "-d", "--build", "--wait", "--wait-timeout", "60", "postgres", "mqtt", "api"]);

const databaseRetry = { value: 12.34, messageId: randomUUID() };
compose(["stop", "postgres"]);
try {
  publish(databaseRetry.messageId, databaseRetry.value);
} finally {
  compose(["up", "-d", "--wait", "--wait-timeout", "60", "postgres"]);
}
await waitForReading(databaseRetry.value);
console.log("QoS 1 delivery was persisted after PostgreSQL returned.");

compose(["stop", "postgres"]);
try {
  publishHeartbeat(databaseHeartbeatDeviceId);
} finally {
  compose(["up", "-d", "--wait", "--wait-timeout", "60", "postgres"]);
}
await waitForStatus(databaseHeartbeatDeviceId, "online");
console.log("QoS 1 heartbeat delivery was persisted after PostgreSQL returned.");

const offlineDelivery = { value: 14.56, messageId: randomUUID() };
compose(["stop", "api"]);
publish(offlineDelivery.messageId, offlineDelivery.value);
compose(["up", "-d", "--wait", "--wait-timeout", "60", "api"]);
await waitForReading(offlineDelivery.value);
console.log("The backend resumed its persistent MQTT session and processed the queued reading.");

compose(["stop", "api"]);
publishHeartbeat(offlineHeartbeatDeviceId);
compose(["up", "-d", "--wait", "--wait-timeout", "60", "api"]);
await waitForStatus(offlineHeartbeatDeviceId, "online");
console.log("The backend resumed its persistent MQTT session and processed the queued heartbeat.");
