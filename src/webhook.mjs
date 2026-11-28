import { createHmac, timingSafeEqual } from "node:crypto";
import { digest } from "./flagsmith.mjs";

export function equalsSecret(value, expected) {
  if (typeof value !== "string") return false;
  const a = Buffer.from(value);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function validSignature(body, signature, secret) {
  return equalsSecret(signature, createHmac("sha256", secret).update(body).digest("hex"));
}

export function flagEvent({ event_type: type, data }) {
  const next = data?.new_state;
  const previous = data?.previous_state;
  if (type !== "FLAG_UPDATED" || !next || next.identity != null ||
    next.identity_identifier != null || next.feature_segment != null ||
    next.feature?.type !== "STANDARD" ||
    (next.feature_state_value != null && next.feature_state_value !== "") ||
    !Number.isInteger(next.feature.id) || !Number.isInteger(next.environment?.id) ||
    typeof next.feature.name !== "string" || typeof next.enabled !== "boolean" ||
    (previous?.feature_state_value != null && previous.feature_state_value !== "") ||
    previous?.enabled === next.enabled) return null;

  const timestamp = data.timestamp;
  if (typeof timestamp !== "string" || Number.isNaN(Date.parse(timestamp))) return null;
  const event = {
    environmentId: next.environment.id,
    featureId: next.feature.id,
    flag: next.feature.name,
    before: typeof previous?.enabled === "boolean" ? previous.enabled : null,
    after: next.enabled,
    timestamp,
  };
  return { ...event, key: digest(event) };
}
