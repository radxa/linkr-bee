import assert from "node:assert/strict";
import test from "node:test";
import { randomUuid } from "../../web/random_uuid.js";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

test("randomUuid returns a valid RFC 4122 v4 UUID using native randomUUID", () => {
  const id = randomUuid();
  assert.match(id, UUID_V4);
  assert.notEqual(id, randomUuid());
});

test("randomUuid falls back cleanly when crypto.randomUUID is absent", () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis.crypto, "randomUUID");
  Object.defineProperty(globalThis.crypto, "randomUUID", {
    configurable: true,
    value: undefined,
  });
  try {
    const id = randomUuid();
    assert.match(id, UUID_V4);
    assert.notEqual(id, randomUuid());
  } finally {
    if (descriptor) Object.defineProperty(globalThis.crypto, "randomUUID", descriptor);
    else delete globalThis.crypto.randomUUID;
  }
});

test("randomUuid rejects missing secure randomness", () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  Object.defineProperty(globalThis, "crypto", { configurable: true, value: undefined });
  try {
    assert.throws(randomUuid, /Web Crypto/);
  } finally {
    Object.defineProperty(globalThis, "crypto", descriptor);
  }
});
