# EdgePilot

EdgePilot is a local-first platform for monitoring and eventually managing edge devices. This glossary defines the domain language shared across the backend, MQTT messages, database, and frontend.

## Devices and data

**Device**:
An identifiable edge unit whose identity, availability, and readings are represented in EdgePilot.

**Device ID**:
A stable identifier for a device, used to associate incoming messages and readings with that device.

**Device name**:
A human-readable name for a device, intended for display in the web view.

**Reading**:
A measured value reported by a device at a point in time. A reading has a measurement type, value, unit, and observation time.

**Observation time**:
The time a device observed or produced a reading.

**Receipt time**:
The time EdgePilot first received a telemetry message.

**Heartbeat**:
A periodic signal from a device that indicates it is still communicating, independent of whether it has a new reading to report.

**Device status**:
The device's current availability as shown in EdgePilot. A device is **online** when recent heartbeats confirm communication, and **offline** when expected heartbeats have stopped.

**Telemetry**:
Data sent by devices to EdgePilot, including readings and heartbeats.

**Message ID**:
A globally unique identifier for one telemetry message that remains the same when that message is delivered again.

**Ingestion issue**:
A record describing a telemetry message EdgePilot rejected or could not safely process, including the reason.

**Measurement schema catalog**:
A curated set of supported measurement types, message shapes, and validation rules. Future structural matching may suggest a measurement type or propose a schema for review, but does not make unknown messages valid.
