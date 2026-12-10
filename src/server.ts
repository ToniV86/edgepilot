import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import { createHash } from "node:crypto";
import mqtt from "mqtt";
import { resolve } from "node:path";
import { Pool, type PoolClient } from "pg";

interface ReadingMessage {
  schemaVersion: number;
  messageId: string;
  deviceId: string;
  observedAt: string;
  measurementType: string;
  value: number;
  unit: string;
}

interface HistoryReading {
  measurementType: string;
  value: number;
  unit: string;
  observedAt: Date;
  receivedAt: Date;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const databaseUrl = process.env.DATABASE_URL;
const mqttUrl = process.env.MQTT_URL;
const port = Number(process.env.PORT ?? "3000");

if (!databaseUrl || !mqttUrl) {
  throw new Error("DATABASE_URL and MQTT_URL must be configured");
}

const app = Fastify({ logger: true });
await app.register(fastifyStatic, { root: resolve(process.cwd(), "dist"), prefix: "/" });
const database = new Pool({ connectionString: databaseUrl });
const mqttClient = mqtt.connect(mqttUrl, {
  clientId: "edgepilot-api-v1",
  clean: false,
  protocolVersion: 5,
  properties: { sessionExpiryInterval: 86_400 },
  reconnectPeriod: 1_000,
  customHandleAcks: (topic, payload, _packet, acknowledge) => {
    void persistTelemetry(topic, payload).then(
      () => acknowledge(0),
      (error: unknown) => {
        app.log.error({ error, topic }, "Could not persist MQTT message before acknowledgement");
        acknowledge(error instanceof Error ? error : new Error(String(error)));
        setTimeout(() => mqttClient.reconnect(), 100);
      },
    );
  },
});

database.on("error", (error) => {
  app.log.error({ error }, "Unexpected idle PostgreSQL client error");
});

app.get("/health", async (_request, reply) => {
  try {
    await database.query("SELECT 1");
    return { status: "ok" };
  } catch {
    return reply.code(503).send({ status: "unavailable" });
  }
});

app.get("/api/devices", async () => {
  const result = await database.query(`
    SELECT
      d.id::text AS id,
      d.name AS name,
      latest.measurement_type AS "measurementType",
      latest.value AS "readingValue",
      latest.unit AS unit,
      latest.observed_at AS "observedAt",
      latest.received_at AS "receivedAt",
      heartbeat.last_received_at AS "lastHeartbeatAt",
      CASE
        WHEN heartbeat.last_received_at >= now() - interval '30 seconds' THEN 'online'
        ELSE 'offline'
      END AS status
    FROM devices d
    LEFT JOIN LATERAL (
      SELECT measurement_type, value, unit, observed_at, received_at
      FROM readings
      WHERE device_id = d.id
      ORDER BY observed_at DESC, received_at DESC
      LIMIT 1
    ) latest ON true
    LEFT JOIN heartbeat_state heartbeat ON heartbeat.device_id = d.id
    ORDER BY d.name, d.id
  `);

  return result.rows.map((row) => ({
    id: row.id as string,
    name: row.name as string,
    status: row.status as "online" | "offline",
    lastHeartbeatAt: row.lastHeartbeatAt === null ? null : (row.lastHeartbeatAt as Date).toISOString(),
    latestReading:
      row.measurementType === null
        ? null
        : {
            measurementType: row.measurementType as string,
            value: row.readingValue as number,
            unit: row.unit as string,
            observedAt: (row.observedAt as Date).toISOString(),
            receivedAt: (row.receivedAt as Date).toISOString(),
          },
  }));
});

app.get<{ Params: { deviceId: string } }>("/api/devices/:deviceId/readings", async (request, reply) => {
  const readings = await loadDeviceHistory(request.params.deviceId);
  if (readings === null) return reply.code(404).send({ error: "Device not found" });

  return readings.map((reading) => ({
    measurementType: reading.measurementType,
    value: reading.value,
    unit: reading.unit,
    observedAt: reading.observedAt.toISOString(),
    receivedAt: reading.receivedAt.toISOString(),
  }));
});

app.get<{ Params: { deviceId: string } }>("/api/devices/:deviceId/readings.csv", async (request, reply) => {
  const readings = await loadDeviceHistory(request.params.deviceId);
  if (readings === null) return reply.code(404).send({ error: "Device not found" });

  const header = ["deviceId", "measurementType", "value", "unit", "observedAt", "receivedAt"];
  const lines = readings.map((reading) => [
    request.params.deviceId,
    reading.measurementType,
    String(reading.value),
    reading.unit,
    reading.observedAt.toISOString(),
    reading.receivedAt.toISOString(),
  ].map(escapeCsvField).join(","));

  return reply
    .type("text/csv; charset=utf-8")
    .header("Content-Disposition", `attachment; filename="edgepilot-${request.params.deviceId}-history.csv"`)
    .send([header.join(","), ...lines, ""].join("\r\n"));
});

app.get("/api/ingestion-issues", async () => {
  const result = await database.query(`
    SELECT id, reason_code AS "reasonCode", explanation, topic,
      message_id::text AS "messageId", device_id::text AS "deviceId",
      received_at AS "receivedAt", payload_snapshot AS "payloadSnapshot"
    FROM ingestion_issues
    ORDER BY received_at DESC, id DESC
    LIMIT 100
  `);
  return result.rows.map((row) => ({
    id: row.id,
    reasonCode: row.reasonCode,
    explanation: row.explanation,
    topic: row.topic,
    messageId: row.messageId,
    deviceId: row.deviceId,
    receivedAt: (row.receivedAt as Date).toISOString(),
    payloadSnapshot: row.payloadSnapshot,
  }));
});

app.setNotFoundHandler((request, reply) => {
  const isAppNavigation =
    (request.method === "GET" || request.method === "HEAD") &&
    request.headers.accept?.includes("text/html") === true &&
    request.url !== "/health" &&
    !request.url.startsWith("/api/");

  if (isAppNavigation) return reply.sendFile("index.html");
  return reply.code(404).send({ error: "Not Found" });
});

async function loadDeviceHistory(deviceId: string): Promise<HistoryReading[] | null> {
  if (!UUID_PATTERN.test(deviceId)) return null;

  const device = await database.query("SELECT 1 FROM devices WHERE id = $1::uuid", [deviceId]);
  if (device.rowCount === 0) return null;

  const result = await database.query(
    `SELECT measurement_type AS "measurementType", value, unit,
      observed_at AS "observedAt", received_at AS "receivedAt"
     FROM readings
     WHERE device_id = $1::uuid
       AND observed_at >= now() - interval '24 hours'
       AND observed_at <= now()
     ORDER BY observed_at ASC, id ASC`,
    [deviceId],
  );

  return result.rows.map((row) => ({
    measurementType: row.measurementType as string,
    value: row.value as number,
    unit: row.unit as string,
    observedAt: row.observedAt as Date,
    receivedAt: row.receivedAt as Date,
  }));
}

function escapeCsvField(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replaceAll('"', '""')}"`;
  return value;
}

mqttClient.on("error", (error) => app.log.error({ error }, "MQTT client error"));

async function persistTelemetry(topic: string, payload: Buffer): Promise<void> {
  if (/^edgepilot\/devices\/[^/]+\/heartbeats$/.test(topic)) {
    await persistHeartbeat(topic, payload);
    return;
  }
  await persistReading(topic, payload);
}

async function persistAcceptedMessage(
  topic: string,
  payload: Buffer,
  messageId: string,
  deviceId: string,
  persistData: (connection: PoolClient, receivedAt: Date) => Promise<void>,
): Promise<void> {
  const connection = await database.connect();
  const fingerprint = createHash("sha256").update(payload).digest("hex");
  try {
    await connection.query("BEGIN");
    const accepted = await connection.query(
      `INSERT INTO accepted_messages (message_id, topic, payload_fingerprint)
       VALUES ($1::uuid, $2, $3)
       ON CONFLICT (message_id) DO NOTHING
       RETURNING received_at AS "receivedAt"`,
      [messageId, topic, fingerprint],
    );

    if (accepted.rowCount === 0) {
      const original = await connection.query(
        `SELECT topic, payload_fingerprint AS "payloadFingerprint"
         FROM accepted_messages WHERE message_id = $1::uuid`,
        [messageId],
      );
      const prior = original.rows[0];
      if (prior.topic === topic && prior.payloadFingerprint === fingerprint) {
        await connection.query("COMMIT");
        return;
      }
      await recordIssue(
        "message_id_conflict",
        "Message ID was previously accepted with different content or topic",
        topic,
        payload,
        messageId,
        deviceId,
        connection,
      );
      await connection.query("COMMIT");
      return;
    }

    await persistData(connection, accepted.rows[0].receivedAt as Date);
    await connection.query("COMMIT");
  } catch (error) {
    await connection.query("ROLLBACK");
    throw error;
  } finally {
    connection.release();
  }
}

async function persistHeartbeat(topic: string, payload: Buffer): Promise<void> {
  const topicMatch = /^edgepilot\/devices\/([^/]+)\/heartbeats$/.exec(topic);
  if (!topicMatch) return;

  let decoded: unknown;
  try {
    decoded = JSON.parse(payload.toString("utf8")) as unknown;
  } catch {
    await recordIssue("malformed_json", "Payload is not valid JSON", topic, payload);
    return;
  }

  if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
    await recordIssue("invalid_message_shape", "Heartbeat must be a JSON object", topic, payload);
    return;
  }

  const body = decoded as Record<string, unknown>;
  const fields = Object.keys(body);
  const expectedFields = ["schemaVersion", "messageId", "deviceId", "observedAt"];
  const messageId = typeof body.messageId === "string" && UUID_PATTERN.test(body.messageId) ? body.messageId : null;
  const deviceId = typeof body.deviceId === "string" && UUID_PATTERN.test(body.deviceId) ? body.deviceId : null;

  if (fields.length !== expectedFields.length || expectedFields.some((field) => !fields.includes(field))) {
    await recordIssue("invalid_message_shape", "Heartbeat must contain exactly the supported version 1 fields", topic, payload, messageId, deviceId);
    return;
  }
  if (body.schemaVersion !== 1) {
    await recordIssue("unsupported_schema_version", "Only heartbeat schema version 1 is supported", topic, payload, messageId, deviceId);
    return;
  }
  if (!messageId) {
    await recordIssue("invalid_message_id", "Message ID must be a UUID", topic, payload, null, deviceId);
    return;
  }
  if (!deviceId || deviceId !== topicMatch[1]) {
    await recordIssue("device_id_mismatch", "Topic device ID must match the UUID device ID in the payload", topic, payload, messageId, deviceId);
    return;
  }
  const device = await database.query("SELECT 1 FROM devices WHERE id = $1::uuid", [deviceId]);
  if (device.rowCount === 0) {
    await recordIssue("unknown_device", "Device ID is not present in the configured device registry", topic, payload, messageId, deviceId);
    return;
  }
  const observedAt = typeof body.observedAt === "string" ? parseUtcTimestamp(body.observedAt) : null;
  if (!observedAt) {
    await recordIssue("invalid_observed_at", "Heartbeat event time must be a valid UTC timestamp", topic, payload, messageId, deviceId);
    return;
  }
  if (observedAt.getTime() > Date.now()) {
    await recordIssue("future_observed_at", "Heartbeat event time cannot be in the future", topic, payload, messageId, deviceId);
    return;
  }

  await persistAcceptedMessage(topic, payload, messageId, deviceId, async (connection, receivedAt) => {
    await connection.query(
      `INSERT INTO heartbeat_state (device_id, last_received_at)
       VALUES ($1::uuid, $2)
       ON CONFLICT (device_id) DO UPDATE SET last_received_at = EXCLUDED.last_received_at`,
      [deviceId, receivedAt],
    );
  });
}

async function persistReading(topic: string, payload: Buffer): Promise<void> {
  const topicMatch = /^edgepilot\/devices\/([^/]+)\/readings$/.exec(topic);
  if (!topicMatch) {
    app.log.warn({ topic }, "Ignored MQTT message on unsupported topic");
    return;
  }

  let decoded: unknown;
  try {
    decoded = JSON.parse(payload.toString("utf8")) as unknown;
  } catch {
    await recordIssue("malformed_json", "Payload is not valid JSON", topic, payload);
    return;
  }

  if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
    await recordIssue("invalid_message_shape", "Message must be a JSON object", topic, payload);
    return;
  }

  const fields = Object.keys(decoded);
  const expectedFields = ["schemaVersion", "messageId", "deviceId", "observedAt", "measurementType", "value", "unit"];
  const body = decoded as Record<string, unknown>;
  const messageId = typeof body.messageId === "string" && UUID_PATTERN.test(body.messageId) ? body.messageId : null;
  const deviceId = typeof body.deviceId === "string" && UUID_PATTERN.test(body.deviceId) ? body.deviceId : null;
  if (fields.length !== expectedFields.length || expectedFields.some((field) => !fields.includes(field))) {
    await recordIssue("invalid_message_shape", "Message must contain exactly the supported version 1 fields", topic, payload, messageId, deviceId);
    return;
  }
  if (body.schemaVersion !== 1) {
    await recordIssue("unsupported_schema_version", "Only schema version 1 is supported", topic, payload, messageId, deviceId);
    return;
  }
  if (!messageId) {
    await recordIssue("invalid_message_id", "Message ID must be a UUID", topic, payload, null, deviceId);
    return;
  }
  if (!deviceId || deviceId !== topicMatch[1]) {
    await recordIssue("device_id_mismatch", "Topic device ID must match the UUID device ID in the payload", topic, payload, messageId, deviceId);
    return;
  }
  const device = await database.query("SELECT 1 FROM devices WHERE id = $1::uuid", [deviceId]);
  if (device.rowCount === 0) {
    await recordIssue("unknown_device", "Device ID is not present in the configured device registry", topic, payload, messageId, deviceId);
    return;
  }
  const observedAt = typeof body.observedAt === "string" ? parseUtcTimestamp(body.observedAt) : null;
  if (!observedAt) {
    await recordIssue("invalid_observed_at", "Observation time must be a valid UTC timestamp", topic, payload, messageId, deviceId);
    return;
  }
  if (observedAt.getTime() > Date.now()) {
    await recordIssue("future_observed_at", "Observation time cannot be in the future", topic, payload, messageId, deviceId);
    return;
  }
  if (body.measurementType !== "temperature" || typeof body.value !== "number" || !Number.isFinite(body.value) || body.unit !== "Celsius") {
    await recordIssue("invalid_temperature_reading", "Measurement must be a finite Celsius temperature", topic, payload, messageId, deviceId);
    return;
  }
  const reading = decoded as ReadingMessage;

  await persistAcceptedMessage(topic, payload, reading.messageId, reading.deviceId, async (connection, receivedAt) => {
    await connection.query(
      `INSERT INTO readings
        (message_id, device_id, measurement_type, value, unit, observed_at, received_at)
       VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7)`,
      [
        reading.messageId,
        reading.deviceId,
        reading.measurementType,
        reading.value,
        reading.unit,
        observedAt,
        receivedAt,
      ],
    );
  });
}

async function recordIssue(
  reasonCode: string,
  explanation: string,
  topic: string,
  payload: Buffer,
  messageId: string | null = null,
  deviceId: string | null = null,
  executor: Pick<Pool, "query"> = database,
): Promise<void> {
  const payloadSnapshot = payload.toString("utf8").slice(0, 2048);
  await executor.query(
    `INSERT INTO ingestion_issues
      (reason_code, explanation, topic, message_id, device_id, payload_snapshot)
     VALUES ($1, $2, $3, $4::uuid, $5::uuid, $6)`,
    [reasonCode, explanation, topic, messageId, deviceId, payloadSnapshot],
  );
  app.log.warn({ reasonCode, topic, messageId, deviceId, payloadSnapshot }, explanation);
}

function parseUtcTimestamp(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?Z$/.exec(value);
  if (!match) return null;

  const [, yearText, monthText, dayText, hourText, minuteText, secondText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysPerMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

  if (
    month < 1 || month > 12 || day < 1 || day > daysPerMonth[month - 1] ||
    hour > 23 || minute > 59 || second > 59
  ) {
    return null;
  }

  const timestamp = new Date(value);
  return Number.isNaN(timestamp.getTime()) ? null : timestamp;
}

await new Promise<void>((resolve, reject) => {
  mqttClient.once("error", reject);
  mqttClient.once("connect", () => {
    mqttClient.subscribe(
      {
        "edgepilot/devices/+/readings": { qos: 1 },
        "edgepilot/devices/+/heartbeats": { qos: 1 },
      },
      (error) => {
        if (error) reject(error);
        else resolve();
      },
    );
  });
});

try {
  await app.listen({ host: "0.0.0.0", port });
} catch (error) {
  app.log.error(error);
  await database.end();
  mqttClient.end(true);
  process.exitCode = 1;
}

const shutdown = async () => {
  await app.close();
  mqttClient.end(true);
  await database.end();
};

process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
