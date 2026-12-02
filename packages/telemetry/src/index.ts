/**
 * Parse Titan sensor feeds from JSON, NDJSON, CSV, or decoded records.
 * Acquisition and source trust remain the caller's responsibility.
 */
export interface SensorReading {
  sensorId: string;
  metric: string;
  value: number;
  timestamp: string;
  unit?: string;
}
export interface SensorFeedParseError { index: number; message: string }
export interface SensorFeedParseResult {
  readings: SensorReading[];
  errors: SensorFeedParseError[];
  received: number;
  accepted: number;
  rejected: number;
}
export interface ParseSensorFeedOptions {
  defaultSensorId?: string;
  defaultMetric?: string;
  /** Maximum input string length, guarding against unbounded payloads. Defaults to 5 MiB of UTF-16 code units. */
  maxInputLength?: number;
  /** Maximum number of records accepted for processing. Defaults to 100,000. */
  maxRecords?: number;
}
type UnknownRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is UnknownRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const first = (record: UnknownRecord, keys: string[]): unknown => {
  for (const key of keys) {
    if (record[key] !== undefined && record[key] !== null && record[key] !== "") return record[key];
  }
  return undefined;
};

const toTimestamp = (value: unknown): string | undefined => {
  if (typeof value === "number" && Number.isFinite(value)) {
    const date = new Date(Math.abs(value) < 1e11 ? value * 1000 : value);
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
  }
  if (typeof value === "string" && value.trim()) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
  }
  return undefined;
};

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === '"') {
      if (quoted && line[i + 1] === '"') { cell += '"'; i += 1; }
      else quoted = !quoted;
    } else if (char === "," && !quoted) {
      cells.push(cell.trim()); cell = "";
    } else cell += char;
  }
  if (quoted) throw new Error("CSV contains an unterminated quoted field");
  cells.push(cell.trim());
  return cells;
}

function decodeFeed(input: unknown): unknown[] {
  if (Array.isArray(input)) return input;
  if (isRecord(input)) {
    const nested = first(input, ["readings", "data", "records", "samples"]);
    return Array.isArray(nested) ? nested : [input];
  }
  if (typeof input !== "string") throw new TypeError("Sensor feed must be a string, record, or array");
  const source = input.replace(/^\uFEFF/, "").trim();
  if (!source) return [];

  try {
    const decoded: unknown = JSON.parse(source);
    if (Array.isArray(decoded)) return decoded;
    if (isRecord(decoded)) return decodeFeed(decoded);
    throw new TypeError("JSON sensor feed must contain an object or array");
  } catch (jsonError) {
    const lines = source.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (lines.length > 1) {
      try { return lines.map((line) => JSON.parse(line) as unknown); }
      catch { /* Try CSV below. */ }
    }
    const csvLines = source.split(/\r?\n/).filter((line) => line.trim());
    if (csvLines.length < 2) {
      throw new SyntaxError("Unable to parse sensor feed as JSON, NDJSON, or CSV");
    }
    const headers = parseCsvLine(csvLines[0]).map((header) => header.toLowerCase());
    if (headers.some((header) => !header)) throw new SyntaxError("CSV headers must not be empty");
    return csvLines.slice(1).map((line) => {
      const cells = parseCsvLine(line);
      return Object.fromEntries(headers.map((header, index) => [header, cells[index] ?? ""]));
    });
  }
}

/** Normalize a feed into validated readings; malformed records are returned as errors. */
export function parseSensorFeed(
  input: unknown,
  options: ParseSensorFeedOptions = {},
): SensorFeedParseResult {
  const maxInputLength = options.maxInputLength ?? 5 * 1024 * 1024;
  const maxRecords = options.maxRecords ?? 100_000;
  if (!Number.isSafeInteger(maxInputLength) || maxInputLength < 1) {
    throw new RangeError("maxInputLength must be a positive safe integer");
  }
  if (!Number.isSafeInteger(maxRecords) || maxRecords < 1) {
    throw new RangeError("maxRecords must be a positive safe integer");
  }
  if (typeof input === "string" && input.length > maxInputLength) {
    throw new RangeError(`Sensor feed exceeds the configured input limit of ${maxInputLength} characters`);
  }
  if (Array.isArray(input) && input.length > maxRecords) {
    throw new RangeError(`Sensor feed exceeds the configured record limit of ${maxRecords}`);
  }
  const records = decodeFeed(input);
  if (records.length > maxRecords) {
    throw new RangeError(`Sensor feed exceeds the configured record limit of ${maxRecords}`);
  }
  const readings: SensorReading[] = [];
  const errors: SensorFeedParseError[] = [];

  records.forEach((item, index) => {
    if (!isRecord(item)) {
      errors.push({ index, message: "Record must be an object" });
      return;
    }
    const rawValue = first(item, ["value", "reading", "measurement"]);
    const numericText = typeof rawValue === "string" ? rawValue.trim() : "";
    const value = typeof rawValue === "number" ? rawValue :
      /^[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[+-]?\\d+)?$/i.test(numericText)
        ? Number(numericText) : Number.NaN;
    const timestamp = toTimestamp(first(item, ["timestamp", "time", "ts", "created_at"]));
    const sensorId = first(item, ["sensorId", "sensor_id", "deviceId", "device_id", "id"]) ?? options.defaultSensorId;
    const metric = first(item, ["metric", "name", "type", "channel"]) ?? options.defaultMetric;

    if (typeof sensorId !== "string" || !sensorId.trim()) errors.push({ index, message: "Missing sensor identifier" });
    else if (typeof metric !== "string" || !metric.trim()) errors.push({ index, message: "Missing metric name" });
    else if (!Number.isFinite(value)) errors.push({ index, message: "Reading value must be a finite number" });
    else if (!timestamp) errors.push({ index, message: "Missing or invalid timestamp" });
    else {
      const rawUnit = first(item, ["unit", "units"]);
      readings.push({
        sensorId: sensorId.trim(),
        metric: metric.trim(),
        value,
        timestamp,
        ...(typeof rawUnit === "string" && rawUnit.trim() ? { unit: rawUnit.trim() } : {}),
      });
    }
  });

  return { readings, errors, received: records.length, accepted: readings.length, rejected: errors.length };
}
