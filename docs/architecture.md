
# EdgePilot Architecture

## Current V1 design

EdgePilot uses a single cohesive application with a TypeScript/Node.js
backend, MQTT messaging, and PostgreSQL persistence.

The first milestone proves the telemetry path using simulated devices.
The frontend is a later phase within V1.

## Telemetry flow

```mermaid
flowchart TD
    subgraph Devices["Simulated Device Fleet"]
        D1["Temperature Sensor 1"]
        D2["Temperature Sensor 2"]
        DN["Temperature Sensor N"]
    end

    subgraph Messaging["MQTT"]
        B["Mosquitto Broker"]
    end

    subgraph Backend["EdgePilot Backend"]
        I["TypeScript Ingestion"]
        V["Message Validation"]
        P["Persistence"]
    end

    DB[("PostgreSQL")]
    L["Structured Logs"]

    D1 --> B
    D2 --> B
    DN --> B
    B --> I
    I --> V
    V -->|Valid reading| P
    P --> DB
    V -->|Invalid message| L
    P -->|Persistence failure| L
```

## V1 boundaries

- Simulated temperature devices only.
- Separate reading and heartbeat messages.
- Validate messages and recognize configured device identities.
- Store valid readings in PostgreSQL.
- Show current readings, history, and CSV export in a later frontend phase.
- Real hardware, multi-user access, device management, and remote updates are deferred.

## Heartbeat and device status

Each simulated device publishes a separate heartbeat to
`edgepilot/devices/<deviceId>/heartbeats`. Version 1 heartbeat JSON contains
`schemaVersion`, `messageId`, `deviceId`, and UTC `observedAt`. The backend
records only the latest accepted heartbeat receipt time for each device and
reuses the accepted-message identity ledger for QoS 1 deduplication.

`GET /api/devices` derives `status` on each request. A device is `online` when
its latest heartbeat receipt is at most 30 seconds old and `offline` when it is
older than 30 seconds or absent. The response includes `lastHeartbeatAt`; the
device's last temperature reading remains available regardless of status.

## Reading history and CSV

`GET /api/devices/<deviceId>/readings` returns the selected device's readings
whose observation time falls within the preceding 24 hours. Results are ordered
by observation time ascending, with reading ID as a deterministic tie-breaker.
Each item includes the measurement type, value, unit, observation time, and
receipt time. Empty history is an empty array, and an unknown device returns
404.

`GET /api/devices/<deviceId>/readings.csv` exports the same query as a CSV
attachment with the columns `deviceId`, `measurementType`, `value`, `unit`,
`observedAt`, and `receivedAt`. The 24-hour window is a query limit, not a
retention policy; stored readings remain until the local database is reset.
