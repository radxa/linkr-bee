import assert from "node:assert/strict";
import test from "node:test";
import {
  SESSION_DEVICES,
  SESSION_DISPLAY,
  SESSION_ENTRY_CHARS,
  SESSION_KEY,
  SESSION_MESSAGES,
  clearSession,
  loadSession,
  saveSession,
} from "../../web/agent_session.js";

function storage() {
  const values = new Map();
  return { getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key) };
}
const message = (index) => ({ role: "user", content: [{ type: "text", text: `message ${index}` }], timestamp: index });

test("stored questions retain only submitted text and a settled state", () => {
  const store = storage();
  const common = {role: "ask_user", text: "Which log?", options: ["first", "second"]};
  saveSession(store, "board", {display: [
    {...common, status: "answered", reply: "x".repeat(SESSION_ENTRY_CHARS + 5)},
    {...common, status: "skipped", reply: "discarded draft"},
    {...common, status: "pending", reply: "unsubmitted"},
  ]});
  assert.deepEqual(loadSession(store, "board").display, [
    {role: "ask_user", text: "Which log?", status: "answered", reply: "x".repeat(SESSION_ENTRY_CHARS)},
    {role: "ask_user", text: "Which log?", status: "skipped"},
  ]);
});

test("a session round-trips the display and the model messages", () => {
  const store = storage();
  saveSession(store, "target:abc", {
    display: [{ role: "user", text: "why did boot fail?" }, { role: "assistant", text: "root fs missing" }],
    messages: [message(1), message(2)],
  });
  const session = loadSession(store, "target:abc");
  assert.deepEqual(session.display, [{ role: "user", text: "why did boot fail?" }, { role: "assistant", text: "root fs missing" }]);
  assert.equal(session.messages.length, 2);
  assert.equal(loadSession(store, "target:other"), null);
  assert.equal(loadSession(store, ""), null);
});

test("storage stays bounded in entries, in entry length and in total size", () => {
  const store = storage();
  saveSession(store, "target:abc", {
    display: Array.from({ length: SESSION_DISPLAY + 10 }, (_, index) => ({ role: "user", text: `line ${index}` })),
    messages: Array.from({ length: SESSION_MESSAGES + 10 }, (_, index) => message(index)),
  });
  let session = loadSession(store, "target:abc");
  assert.equal(session.display.length, SESSION_DISPLAY);
  assert.equal(session.display.at(-1).text, `line ${SESSION_DISPLAY + 9}`);
  assert.equal(session.messages.length, SESSION_MESSAGES);

  // A long excerpt is cut at the entry cap, and the oldest turns are dropped
  // until the record fits the byte budget.
  saveSession(store, "target:abc", {
    display: [{ role: "assistant", text: "x".repeat(SESSION_ENTRY_CHARS + 500) }],
    messages: Array.from({ length: SESSION_MESSAGES }, (_, index) => ({
      role: "toolResult", content: [{ type: "text", text: `${index}:` + "y".repeat(8000) }],
    })),
  });
  session = loadSession(store, "target:abc");
  assert.equal(session.display[0].text.length, SESSION_ENTRY_CHARS);
  assert.ok(JSON.stringify(session.messages).length <= 96000, String(JSON.stringify(session.messages).length));
  // The newest turn survives the trimming.
  assert.match(JSON.stringify(session.messages.at(-1)), /39:/);
});

test("only the most recently used devices are remembered", () => {
  const store = storage();
  const realNow = Date.now;
  try {
    // The loop would otherwise finish inside one millisecond, leaving the order
    // of "most recent" to chance.
    for (let index = 0; index < SESSION_DEVICES + 3; index++) {
      Date.now = () => 1000 + index;
      saveSession(store, `target:${index}`, {
        display: [{ role: "user", text: `board ${index}` }], messages: [message(index)],
      });
    }
  } finally { Date.now = realNow; }
  const kept = Object.keys(JSON.parse(store.getItem(SESSION_KEY)));
  assert.equal(kept.length, SESSION_DEVICES);
  assert.ok(!kept.includes("target:0"), kept.join(","));
  // The board used last is the one that must survive.
  assert.ok(loadSession(store, `target:${SESSION_DEVICES + 2}`));
});

test("an empty session removes the record instead of storing a stub", () => {
  const store = storage();
  saveSession(store, "target:abc", { display: [{ role: "user", text: "hi" }], messages: [message(1)] });
  saveSession(store, "target:abc", { display: [], messages: [] });
  assert.equal(loadSession(store, "target:abc"), null);
  assert.equal(JSON.parse(store.getItem(SESSION_KEY))["target:abc"], undefined);
});

test("clearing one device leaves the others alone, and corrupt storage is ignored", () => {
  const store = storage();
  saveSession(store, "target:abc", { display: [{ role: "user", text: "a" }], messages: [message(1)] });
  saveSession(store, "target:other", { display: [{ role: "user", text: "b" }], messages: [message(2)] });
  clearSession(store, "target:abc");
  assert.equal(loadSession(store, "target:abc"), null);
  assert.equal(loadSession(store, "target:other").display[0].text, "b");

  store.setItem(SESSION_KEY, "{not json");
  assert.equal(loadSession(store, "target:other"), null);
  assert.doesNotThrow(() => saveSession(store, "target:abc", { display: [{ role: "user", text: "c" }], messages: [] }));
  assert.equal(loadSession(store, "target:abc").display[0].text, "c");
});

test("display entries are filtered to what the panel can render", () => {
  const store = storage();
  saveSession(store, "target:abc", {
    display: [{ role: "system", text: "internal" }, { role: "user", text: "   " }, { role: "assistant", text: "kept" }, null],
    messages: [message(1)],
  });
  assert.deepEqual(loadSession(store, "target:abc").display, [{ role: "assistant", text: "kept" }]);
});

test('intermediate commentary retains its presentation marker without accepting other kinds', () => {
  const store = storage();
  saveSession(store, 'target:activity', {display:[
    {role:'assistant',text:'Checking the device.',kind:'activity'},
    {role:'assistant',text:'The result.',kind:'arbitrary'},
  ]});
  assert.deepEqual(loadSession(store,'target:activity').display,[
    {role:'assistant',text:'Checking the device.',kind:'activity'},
    {role:'assistant',text:'The result.'},
  ]);
});

test('session trimming preserves toolCall/toolResult pairs and redacts secrets', () => {
  const store = storage();
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'Authorization: Bearer secret-tok-123' }], timestamp: 0 },
    { role: 'assistant', content: [{ type: 'toolCall', id: 'c1', name: 'read_serial_log', arguments: { api_key: 'sk-abc' } }], timestamp: 1 },
    { role: 'toolResult', toolCallId: 'c1', toolName: 'read_serial_log', content: [{ type: 'text', text: 'password=hunter2' }], timestamp: 2 },
  ];
  for (let i = 0; i < 42; i++) {
    messages.push({ role: 'user', content: [{ type: 'text', text: `turn ${i}` }], timestamp: i + 3 });
  }
  saveSession(store, 'target:pairs', {
    display: [{ role: 'user', text: 'token=my-secret-value' }],
    messages,
  });
  const loaded = loadSession(store, 'target:pairs');
  assert.notEqual(loaded.messages[0].role, 'toolResult');
  assert.ok(!JSON.stringify(loaded.display).includes('my-secret-value'));
  const smallStore = storage();
  saveSession(smallStore, 'target:redact', { display: [], messages: messages.slice(0, 3) });
  const redacted = JSON.stringify(loadSession(smallStore, 'target:redact').messages);
  assert.ok(!redacted.includes('secret-tok-123'));
  assert.ok(!redacted.includes('sk-abc'));
  assert.ok(!redacted.includes('hunter2'));
});
