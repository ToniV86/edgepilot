# EdgePilot

EdgePilot is a local-first edge device monitoring project. The first implementation slice runs one simulated temperature device through MQTT, PostgreSQL, and a read-only HTTP API.

## Local development

Requirements: Docker Engine and Docker Compose.

Start the backend, PostgreSQL, MQTT broker, and simulator:

```sh
docker compose up --build --wait
```

Open the EdgePilot web app at `http://127.0.0.1:3000`. The API is served from the same origin: view the seeded fleet, each device's latest reading, and online/offline status at `/api/devices`; recent rejected-message records are at `/api/ingestion-issues`. The versioned device seed is shared by the backend and simulator. Each simulator sends a Celsius reading and a separate heartbeat every 10 seconds; set `READING_INTERVAL_MS` in Compose to adjust the interval within the agreed 8-to-15-second range.

Heartbeats use `edgepilot/devices/<deviceId>/heartbeats` with schema version 1 fields `schemaVersion`, `messageId`, `deviceId`, and `observedAt` (UTC). The device API includes `status` and `lastHeartbeatAt`; status is calculated per request from the latest heartbeat receipt time. A device is online through 30 seconds after receipt, then offline. The last temperature reading remains visible while offline.

For one device, `GET /api/devices/<deviceId>/readings` returns its readings observed during the preceding 24 hours, ordered oldest to newest. Each item includes `measurementType`, `value`, `unit`, `observedAt`, and `receivedAt` as UTC timestamps. The window includes its 24-hour lower boundary and excludes observations after the request time. An empty history returns `[]`; an unknown device returns `404`.

Download the same history as CSV from `GET /api/devices/<deviceId>/readings.csv`. It returns `text/csv` with an attachment filename and these columns: `deviceId,measurementType,value,unit,observedAt,receivedAt`. An empty export contains the header row only. The history window does not delete older readings; V1 keeps stored data until the local database is reset.

The database volume keeps readings across container restarts. Stop the services while retaining data with:

```sh
docker compose down
```

Reset the local database and remove its readings with:

```sh
docker compose down -v
```

## Integration test

Run the MQTT-to-HTTP integration test in an isolated Compose project. It starts PostgreSQL, the broker, and API dependencies without starting the regular simulator:

```sh
API_HOST_PORT=3001 docker compose -p edgepilot-test --profile test run --build --rm integration-tests
```

The test publishes a known temperature reading over MQTT and checks that the API returns it with its device identity and timestamps.

## Frontend shell test

Run the browser test against the Compose app and API in an isolated project:

```sh
docker compose -p edgepilot-frontend-check --profile test run --build --rm frontend-shell-tests
```

The test opens the web app, checks that the API remains available at the same origin, and verifies that refreshing a device route serves the frontend shell.

## Ingestion integrity tests

Run the ingestion tests in an isolated Compose project. They cover unsupported schemas and message shapes, exact QoS 1 redelivery, message ID conflicts, and preservation of accepted readings:

```sh
API_HOST_PORT=3005 docker compose -p edgepilot-ingestion-check --profile test run --build --rm ingestion-tests
```

Exercise broker redelivery after PostgreSQL returns and after the backend reconnects to its persistent MQTT session:

```sh
npm run test:ingestion-retry
```

The retry check uses the separate `edgepilot-ingestion-retry-check` Compose project and leaves its data available for inspection. Stop it with `docker compose -p edgepilot-ingestion-retry-check down`.

Verify heartbeat status, validation, redelivery, and the 30-second offline transition in an isolated Compose project:

```sh
API_HOST_PORT=3010 docker compose -p edgepilot-heartbeat-check --profile test run --build --rm heartbeat-tests
```

Verify history ordering and filtering, offline-device history, and matching CSV output:

```sh
API_HOST_PORT=3012 docker compose -p edgepilot-history-check --profile test run --build --rm history-tests
```

## Fleet integration tests

The fleet slice has two MQTT-to-HTTP checks: one verifies that all seeded devices appear before they have readings, and the other verifies that each simulator produces a distinct reading associated with its device. Run them in a dedicated Compose project:

```sh
docker compose -p edgepilot-fleet-check down -v
API_HOST_PORT=3004 docker compose -p edgepilot-fleet-check --profile test run --build --rm fleet-registry-tests
API_HOST_PORT=3004 docker compose -p edgepilot-fleet-check --profile test run --build --rm fleet-tests
docker compose -p edgepilot-fleet-check down -v
```

These commands reset and remove only the `edgepilot-fleet-check` test database volume. They do not affect the normal local development database.

Check that a reading remains available through the API after PostgreSQL restarts:

```sh
npm run test:restart
```

This command uses a separate Compose project and leaves its containers and volume available for inspection. Stop those test containers without deleting the data with:

```sh
docker compose -p edgepilot-db-restart-check down
```

## Local security boundary

This Compose configuration is for local development only. The API binds to the loopback interface; PostgreSQL and MQTT are reachable only inside the Compose network. The local simulator has no per-device MQTT credentials, and the broker allows anonymous clients on that private network. The database bootstrap uses local development credentials and gives the backend a separate, limited database role. Do not expose this setup to another network or reuse its credentials for a deployed environment.
