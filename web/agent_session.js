import { redactSecretText } from "./agent_tasks.js";

/* Conversation continuity across a reload.
 *
 * Only the panel's own transcript is stored, keyed by device identity: the
 * display lines the user saw, and the model messages the runtime needs to
 * continue. Restored history is history, not evidence — the panel marks it as
 * such and the runtime compacts it like an interrupted run, so the assistant
 * still has to re-read the device before acting.
 *
 * Storage is bounded three times: a cap on messages per device, a cap on the
 * serialized size of one record, and a cap on how many devices are remembered.
 * A diagnostic conversation can otherwise grow without limit, and localStorage
 * is a shared, small quota.
 */
export const SESSION_KEY = "linkr-agent-session-v1";
export const SESSION_MESSAGES = 40;
export const SESSION_DISPLAY = 60;
export const SESSION_ENTRY_CHARS = 2000;
export const SESSION_MAX_BYTES = 96000;
export const SESSION_DEVICES = 8;

const SECRET_KEY = /(?:password|passwd|secret|token|api[_-]?key|authorization|credential)/i;

function redactValue(value, key = "") {
  if (typeof value === "string") {
    return SECRET_KEY.test(key) && value ? "[redacted]" : redactSecretText(value);
  }
  if (Array.isArray(value)) return value.map((item) => redactValue(item));
  if (value && typeof value === "object") {
    const out = {};
    for (const [entryKey, entry] of Object.entries(value)) {
      out[entryKey] = redactValue(entry, entryKey);
    }
    return out;
  }
  return value;
}

function redactMessage(message) {
  if (!message || typeof message !== "object") return message;
  const copy = { ...message };
  if (typeof copy.content === "string") {
    copy.content = redactSecretText(copy.content);
  } else if (Array.isArray(copy.content)) {
    copy.content = copy.content.map((part) => {
      if (!part || typeof part !== "object") return part;
      const next = { ...part };
      if (typeof next.text === "string") next.text = redactSecretText(next.text);
      if (typeof next.thinking === "string") next.thinking = redactSecretText(next.thinking);
      if (next.arguments && typeof next.arguments === "object") next.arguments = redactValue(next.arguments);
      return next;
    });
  }
  return copy;
}

function trimDisplay(display) {
  return (Array.isArray(display) ? display : []).flatMap(entry => {
    if (typeof entry?.text !== "string" || !entry.text.trim()) return [];
    const text = redactSecretText(entry.text).slice(0, SESSION_ENTRY_CHARS);
    if (entry.role === "ask_user") {
      if (entry.status === "answered" && typeof entry.reply === "string" && entry.reply.trim()) {
        return [{role: "ask_user", text, status: "answered", reply: redactSecretText(entry.reply).slice(0, SESSION_ENTRY_CHARS)}];
      }
      if (entry.status === "skipped") return [{role: "ask_user", text, status: "skipped"}];
      return [];
    }
    if (entry.role !== "user" && entry.role !== "assistant") return [];
    return [{role: entry.role, text, ...(entry.kind === "activity" ? {kind: "activity"} : {})}];
  }).slice(-SESSION_DISPLAY);
}

function size(messages) {
  try { return JSON.stringify(messages).length; } catch { return Infinity; }
}

function trimMessages(messages) {
  let kept = Array.isArray(messages) ? messages.map(redactMessage) : [];
  const hasConversation = kept.some((m) => m?.role === "user" || m?.role === "assistant");
  if (hasConversation) {
    while (kept[0]?.role === "toolResult") kept.shift();
  }
  const dropOldestUnit = () => {
    if (hasConversation && kept[0]?.role === "assistant") {
      let end = 1;
      while (kept[end]?.role === "toolResult") end += 1;
      kept.splice(0, end);
      while (kept[0]?.role === "toolResult") kept.shift();
    } else {
      kept.shift();
    }
  };
  while (kept.length > SESSION_MESSAGES) dropOldestUnit();
  // Drop the oldest turns until the record fits, so a long log excerpt cannot
  // make the session unstorable.
  while (kept.length > 1 && size(kept) > SESSION_MAX_BYTES) dropOldestUnit();
  return kept;
}

export function saveSession(storage, deviceKey, { display = [], messages = [] } = {}) {
  if (!deviceKey) return null;
  const kept = trimMessages(messages);
  const session = size(kept) > SESSION_MAX_BYTES || !kept.length && !display.length
    ? null
    : { display: trimDisplay(display), messages: kept, updatedAt: Date.now() };
  let data = {};
  try { data = JSON.parse(storage.getItem(SESSION_KEY) || "{}") || {}; } catch { data = {}; }
  if (session) data[deviceKey] = session;
  else delete data[deviceKey];
  // One record per board seen, oldest first: a bench that cycles through boards
  // must not fill the origin's quota with conversations nobody will reopen.
  const keys = Object.keys(data);
  if (keys.length > SESSION_DEVICES) {
    keys.map((key) => [key, Number(data[key]?.updatedAt) || 0])
      .sort((a, b) => a[1] - b[1])
      .slice(0, keys.length - SESSION_DEVICES)
      .forEach(([key]) => { delete data[key]; });
  }
  try { storage.setItem(SESSION_KEY, JSON.stringify(data)); } catch { return null; }
  return session;
}

export function loadSession(storage, deviceKey) {
  if (!deviceKey) return null;
  let data;
  try { data = JSON.parse(storage.getItem(SESSION_KEY) || "{}"); } catch { return null; }
  const session = data && typeof data === "object" ? data[deviceKey] : null;
  if (!session || typeof session !== "object") return null;
  const messages = Array.isArray(session.messages) ? session.messages.slice(-SESSION_MESSAGES) : [];
  const display = trimDisplay(session.display);
  if (!messages.length && !display.length) return null;
  return { display, messages, updatedAt: Number(session.updatedAt) || 0 };
}

export function clearSession(storage, deviceKey) {
  if (!deviceKey) return;
  let data;
  try { data = JSON.parse(storage.getItem(SESSION_KEY) || "{}"); } catch { return; }
  if (!data || typeof data !== "object") return;
  delete data[deviceKey];
  try { storage.setItem(SESSION_KEY, JSON.stringify(data)); } catch { /* nothing to free */ }
}
