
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
