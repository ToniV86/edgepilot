# Use at-least-once MQTT delivery with idempotent ingestion

V1 uses MQTT QoS 1 and a persistent backend session, acknowledging messages only after database work succeeds, so a backend interruption does not lose messages while the broker remains available. Because QoS 1 can redeliver messages, every accepted message is recorded in a compact identity ledger: exact redeliveries have no additional effect, while reuse of an ID with different content becomes an ingestion issue and does not replace the original message. Recovery across broker restarts is outside V1.
