import Fastify from "fastify";
import mqtt from "mqtt";
import { Pool } from "pg";

interface ReadingMessage {
  schemaVersion: number;
  messageId: string;
  deviceId: string;
  observedAt: string;
  measurementType: string;
  value: number;
  unit: string;
}

const databaseUrl = process.env.DATABASE_URL;
const mqttUrl = process.env.MQTT_URL;
const port = Number(process.env.PORT ?? "3000");

if (!databaseUrl || !mqttUrl) {
  throw new Error("DATABASE_URL and MQTT_URL must be configured");
}

const app = Fastify({ logger: true });
const database = new Pool({ connectionString: databaseUrl });
const mqttClient = mqtt.connect(mqttUrl, { clean: true, reconnectPeriod: 1_000 });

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
      latest.received_at AS "receivedAt"
    FROM devices d
    LEFT JOIN LATERAL (
      SELECT measurement_type, value, unit, observed_at, received_at
      FROM readings
      WHERE device_id = d.id
      ORDER BY observed_at DESC, received_at DESC
      LIMIT 1
    ) latest ON true
    ORDER BY d.name, d.id
  `);

  return result.rows.map((row) => ({
    id: row.id as string,
    name: row.name as string,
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

mqttClient.on("error", (error) => app.log.error({ error }, "MQTT client error"));
mqttClient.on("message", (topic, payload) => {
  void persistReading(topic, payload).catch((error: unknown) => {
    app.log.error({ error, topic }, "Could not persist MQTT reading");
  });
});

async function persistReading(topic: string, payload: Buffer): Promise<void> {
  const topicMatch = /^edgepilot\/devices\/([^/]+)\/readings$/.exec(topic);
  if (!topicMatch) {
    app.log.warn({ topic }, "Ignored MQTT message on unsupported topic");
    return;
  }

  let reading: ReadingMessage;
  try {
    reading = JSON.parse(payload.toString("utf8")) as ReadingMessage;
  } catch {
    app.log.warn({ topic }, "Ignored malformed MQTT JSON");
    return;
  }

  const observedAt = new Date(reading.observedAt);
  if (
    reading.schemaVersion !== 1 ||
    reading.deviceId !== topicMatch[1] ||
    typeof reading.messageId !== "string" ||
    reading.measurementType !== "temperature" ||
    typeof reading.value !== "number" ||
    !Number.isFinite(reading.value) ||
    reading.unit !== "Celsius" ||
    Number.isNaN(observedAt.getTime())
  ) {
    app.log.warn({ topic, deviceId: reading.deviceId }, "Ignored unsupported temperature message");
    return;
  }

  await database.query(
    `INSERT INTO readings
      (message_id, device_id, measurement_type, value, unit, observed_at, received_at)
     VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, now())`,
    [
      reading.messageId,
      reading.deviceId,
      reading.measurementType,
      reading.value,
      reading.unit,
      observedAt,
    ],
  );
}

await new Promise<void>((resolve, reject) => {
  mqttClient.once("error", reject);
  mqttClient.once("connect", () => {
    mqttClient.subscribe("edgepilot/devices/+/readings", { qos: 0 }, (error) => {
      if (error) reject(error);
      else resolve();
    });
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
