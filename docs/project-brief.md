# EdgePilot — Project Brief

This brief is the starting product and engineering reference for EdgePilot. Use it to guide MQTT ingestion, backend behavior, database storage and queries, and the frontend. Decisions marked as deferred remain open and should be revisited before the related work begins.

## Purpose

EdgePilot is an open-source, local-first platform for understanding and eventually managing distributed edge devices. It is intended for developers and small teams who want to learn IoT engineering and monitor a small fleet from one place.

The first release should be a practical, demoable application as well as a learning project. Keep the system cohesive in one repository and avoid premature microservices or operational complexity. Reuse stable contracts and behavior when doing so prevents drift or duplication; keep abstractions proportional to current needs.

## V1 outcome

V1 demonstrates a complete local path from simulated devices to a human-readable view of their data. Build the backend path first, then add the frontend as a separate V1 phase:

1. A fixed fleet of simulated temperature devices sends readings and heartbeats over MQTT.
2. The TypeScript/Node.js backend validates incoming messages and recognizes configured devices.
3. Valid temperature readings are stored in PostgreSQL in Celsius.
4. Invalid messages and messages from unknown devices do not become readings. The backend records them as ingestion issues and logs enough detail to diagnose them.
5. A read-only backend API serves device status, current readings, history, and ingestion issues; the frontend displays current readings and history.

Use Docker Compose for reproducible local development with the application, MQTT broker, and PostgreSQL. Keep synthetic device data and project code original.

## V1 backend slice

### Device and message contract

- PostgreSQL stores the fixed V1 device registry. A versioned seed list initializes it, and the simulator uses the same device IDs.
- Readings and heartbeats are JSON messages on separate per-device MQTT topics. Both carry a schema version, globally unique UUID message ID, device ID, and UTC event time. Reading messages also carry measurement type, value, and unit.
- The device ID in the topic must match the one in the message. V1 accepts only schema version 1 and its explicitly defined fields. Unknown devices, unsupported versions, extra fields, malformed messages, and topic/ID mismatches are rejected.
- Temperature readings must have a finite numeric value and use Celsius. V1 rejects event timestamps in the future. It stores valid out-of-order readings and orders their history by event time.
- The backend records message receipt time separately from the event time.

### Delivery and persistence

- Use MQTT QoS 1 with a persistent backend session while the broker is running. Acknowledge a message only after its database work succeeds.
- Keep a compact identity record for every accepted message, including heartbeats. It records the message ID, topic, payload fingerprint, and receipt time. An exact redelivery has no additional effect. Reuse of an ID with different content or topic is rejected as an ingestion issue; the original accepted message remains.
- Store readings as the history source of truth; derive the current reading from that history. Keep only the latest heartbeat time per device for status, while the identity records support duplicate detection.
- Calculate online/offline status from the latest heartbeat receipt time. Mark a device offline after 30 seconds without a heartbeat.
- Persist readings, message identity records, and ingestion issues until the local database is reset. V1 has no automatic retention policy.
- Recovery of messages published while the broker itself is unavailable is deferred beyond V1.

### Ingestion issues and API

- Persist an ingestion issue for each rejected message and conflicting message ID. Include a stable reason code, human-readable explanation, topic and available message/device IDs, receipt time, and a bounded payload snapshot. Also write an application log entry.
- Treat all MQTT payloads as untrusted. Validate before processing, use parameterized SQL, and give the application database user only the permissions it needs.
- Provide a read-only REST API returning JSON for the device list with current status/readings, a device's fixed 24-hour history, and queryable ingestion issues. The backend generates the matching CSV download.
- The API supports a later activity page, but the V1 frontend scope does not require that page.

## V1 device behavior

- The simulated fleet is fixed for V1 and has stable device IDs plus human-readable names. Use the name in the main web view; make the ID available in device details.
- Simulators send a temperature reading and heartbeat every 10 seconds as a starting point. The interval can be adjusted between 8 and 15 seconds if needed during implementation.
- Show device status dynamically. Mark a device offline after 30 seconds without a heartbeat.
- Keep prior readings visible with their timestamps when a device goes offline.
- Keep readings in the local database until it is reset. V1 has no automatic deletion or archival policy.
- The local simulator does not require per-device credentials. Revisit device authentication before connecting real hardware or allowing network access.

## V1 frontend behavior

- Provide a view of current readings and a history graph.
- Show the history for one selected device at a time, covering the most recent 24 hours.
- Provide a CSV download of the readings shown for the selected device.
- Keep an offline device's last reading visible and show its age/status clearly.
- V1 is local-only and single-user; it does not require sign-in.

## Deferred beyond V1

These are intentional follow-up areas, not implied V1 requirements:

- Connecting real devices and deciding their identity, provisioning, and authentication model.
- Adding and removing devices, renaming them, creating device groups/lists, and moving devices between lists.
- Comparing multiple devices in one graph.
- Supporting measurements beyond temperature, such as humidity or pressure.
- Multiple user accounts and sign-in.
- History windows longer than 24 hours, and a policy to delete or archive older readings. A week is a possible starting point for that later policy.
- PDF reports after the application has a stable version.
- Remote device updates, which depend on real device support.
- AI-assisted diagnostics.
- A measurement schema catalog that can compare unknown message structures with known definitions using structural matching and configurable hints. It may suggest a measurement type or propose a new schema for review, but it remains separate from validation; unknown messages are never trusted automatically.
- Recovery of readings published while the MQTT broker itself is unavailable.

## Starting technology direction

- TypeScript and Node.js for the core application and backend.
- PostgreSQL for persistent readings and related application data.
- MQTT for device communication and telemetry ingestion.
- Docker Compose for local development.
- One cohesive application and repository, with modules organized around clear responsibilities.

## Open questions to revisit

- What real device identity and provisioning model fits the devices selected after V1?
- What security controls are needed before the app or broker is reachable beyond the local computer?
- Should older readings be automatically deleted or archived, and after what retention period?
- What device lifecycle and group-management capabilities are needed after V1?
- Which additional measurements, longer history views, and report formats solve real user needs?
- What rules and review workflow should govern the future measurement schema catalog?
- What is the right scope for remote updates and AI-assisted diagnostics?
