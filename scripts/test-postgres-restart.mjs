import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const projectName = "edgepilot-db-restart-check";
const apiPort = process.env.EDGE_PILOT_RESTART_TEST_PORT ?? "3303";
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

async function getDevice() {
  const deadline = Date.now() + 15_000;
  let lastError;

  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${apiPort}/api/devices`);
      if (response.ok) {
        const devices = await response.json();
        const device = devices.find((candidate) => candidate.id === "4f67dcef-3d88-4fc6-9fe5-fca7e9e3ca11");
        if (device?.latestReading) return device;
      }
      lastError = new Error(`API returned ${response.status} or no latest reading`);
    } catch (error) {
      lastError = error;
    }

    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  throw lastError ?? new Error("API did not return the seeded device reading");
}

compose(["up", "-d", "--build", "--wait", "--wait-timeout", "60", "postgres", "mqtt", "api"]);
compose(["run", "--build", "--rm", "integration-tests"]);

const beforeReseed = await getDevice();
compose(["run", "--build", "--rm", "bootstrap"]);
const afterReseed = await getDevice();
assert.deepEqual(afterReseed, beforeReseed);
console.log("Latest reading remained available through the HTTP API after the device seed was rerun.");

compose(["restart", "postgres"]);
const afterRestart = await getDevice();

assert.deepEqual(afterRestart, afterReseed);
console.log("Latest reading remained available through the HTTP API after PostgreSQL restarted.");
