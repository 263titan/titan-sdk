const test = require("node:test");
const assert = require("node:assert/strict");
const { parseSensorFeed } = require("../dist/index.js");

test("normalizes JSON records and epoch-second timestamps", () => {
  const result = parseSensorFeed(JSON.stringify({ readings: [
    { sensor_id: "press-1", metric: "temperature", value: "21.5", ts: 1760000000, unit: "C" }
  ] }));
  assert.equal(result.accepted, 1);
  assert.equal(result.rejected, 0);
  assert.equal(result.readings[0].sensorId, "press-1");
  assert.equal(result.readings[0].value, 21.5);
  assert.equal(result.readings[0].timestamp, new Date(1760000000 * 1000).toISOString());
});

test("parses NDJSON and reports invalid records without losing valid ones", () => {
  const feed = [
    JSON.stringify({ sensorId: "s1", metric: "rpm", value: 1200, timestamp: "2026-01-01T00:00:00Z" }),
    JSON.stringify({ sensorId: "s1", metric: "rpm", value: "not-a-number", timestamp: "2026-01-01T00:00:00Z" })
  ].join("\n");
  const result = parseSensorFeed(feed);
  assert.equal(result.received, 2);
  assert.equal(result.accepted, 1);
  assert.equal(result.rejected, 1);
  assert.match(result.errors[0].message, /finite number/);
});

test("parses CSV with quoted fields and default identifiers", () => {
  const result = parseSensorFeed(
    'metric,value,timestamp,unit\n"room, temperature",19.25,2026-02-03T10:00:00Z,C',
    { defaultSensorId: "ambient-1" }
  );
  assert.equal(result.accepted, 1);
  assert.equal(result.readings[0].metric, "room, temperature");
  assert.equal(result.readings[0].sensorId, "ambient-1");
});

test("rejects unsupported input and malformed CSV quoting", () => {
  assert.throws(() => parseSensorFeed(42), /must be a string/);
  assert.throws(() => parseSensorFeed('sensor_id,value\ns1,"broken'), /unterminated/);
});

test("rejects non-finite values and invalid timestamps", () => {
  const result = parseSensorFeed([
    { sensorId: "s1", metric: "voltage", value: Infinity, timestamp: "2026-01-01" },
    { sensorId: "s1", metric: "voltage", value: 12, timestamp: "not-a-date" }
  ]);
  assert.equal(result.accepted, 0);
  assert.equal(result.rejected, 2);
});

test("bounds input size and record count", () => {
  assert.throws(() => parseSensorFeed("12345", { maxInputLength: 4 }), /input limit/);
  assert.throws(() => parseSensorFeed([{}, {}], { maxRecords: 1 }), /record limit/);
  assert.throws(() => parseSensorFeed([], { maxRecords: 0 }), /positive safe integer/);
});

test("rejects non-decimal numeric strings", () => {
  const result = parseSensorFeed([
    { sensorId: "s1", metric: "voltage", value: "0x10", timestamp: "2026-01-01T00:00:00Z" }
  ]);
  assert.equal(result.accepted, 0);
  assert.match(result.errors[0].message, /finite number/);
});
