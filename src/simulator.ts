import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import mqtt from "mqtt";

interface DeviceSeed {
  id: string;
  name: string;
  baseTemperatureCelsius: number;
}

interface DeviceSeedFile {
  version: number;
  devices: DeviceSeed[];
}

const mqttUrl = process.env.MQTT_URL;
const intervalMs = Number(process.env.READING_INTERVAL_MS ?? "10000");

if (!mqttUrl) throw new Error("MQTT_URL must be configured");
if (!Number.isInteger(intervalMs) || intervalMs < 8_000 || intervalMs > 15_000) {
  throw new Error("READING_INTERVAL_MS must be between 8000 and 15000");
}

const seedFile = JSON.parse(
  await readFile(new URL("../config/devices.json", import.meta.url), "utf8"),
) as DeviceSeedFile;

if (
  seedFile.version !== 1 ||
  seedFile.devices.length < 2 ||
  seedFile.devices.some((device) => !Number.isFinite(device.baseTemperatureCelsius))
) {
  throw new Error("The simulator requires version 1 devices with temperature profiles");
}

const client = mqtt.connect(mqttUrl, { clean: true, reconnectPeriod: 1_000 });
client.on("error", (error) => console.error("MQTT simulator error", error));

function publishReading(device: DeviceSeed, temperatureCelsius: number): void {
  const message = {
    schemaVersion: 1,
    messageId: randomUUID(),
    deviceId: device.id,
    observedAt: new Date().toISOString(),
    measurementType: "temperature",
    value: temperatureCelsius,
    unit: "Celsius",
  };

  client.publish(
    `edgepilot/devices/${device.id}/readings`,
    JSON.stringify(message),
    { qos: 1 },
    (error) => {
      if (error) console.error(`Could not publish reading for ${device.name}`, error);
    },
  );
}

function publishHeartbeat(device: DeviceSeed): void {
  const message = {
    schemaVersion: 1,
    messageId: randomUUID(),
    deviceId: device.id,
    observedAt: new Date().toISOString(),
  };

  client.publish(
    `edgepilot/devices/${device.id}/heartbeats`,
    JSON.stringify(message),
    { qos: 1 },
    (error) => {
      if (error) console.error(`Could not publish heartbeat for ${device.name}`, error);
    },
  );
}

client.once("connect", () => {
  const samples = new Map<string, number>();
  const send = () => {
    for (const device of seedFile.devices) {
      const sample = samples.get(device.id) ?? 0;
      const variation = [0, 0.2, 0.1, -0.1][sample % 4];
      publishReading(device, device.baseTemperatureCelsius + variation);
      publishHeartbeat(device);
      samples.set(device.id, sample + 1);
    }
  };

  send();
  setInterval(send, intervalMs);
  console.log(`Simulating ${seedFile.devices.length} devices every ${intervalMs}ms`);
});

process.once("SIGINT", () => client.end(true));
process.once("SIGTERM", () => client.end(true));
