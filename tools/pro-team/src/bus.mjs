// bus.mjs (owner: speed)
//
// The message bus is how agents "talk": every message (task, result, vote,
// rework, final answer...) is posted here, kept in order, and can be saved as
// JSONL (one JSON object per line) for the transcript and the PDF.
//
// Choices made where SPEC.md section 8 is silent (simplest reading):
//   - from / to / kind that are not non-empty strings -> TypeError.
//     A non-empty kind that is not in MESSAGE_KINDS -> RangeError.
//   - meta: undefined or null means "not given" (no meta field is stored).
//     Anything else must be a plain object that JSON can store; it is copied
//     and deep-frozen, so changing the caller's object later cannot change history.
//   - history({ to }) matches `to` exactly; it does not add '*' broadcasts.
//   - Subscribers run synchronously after each post, in subscribe order. Their
//     errors (thrown or rejected promises) are caught and ignored. A subscriber
//     that keeps posting from inside its own callback is stopped after
//     MAX_NESTED_POSTS levels, so it cannot recurse forever.
//   - parseJSONL accepts '\n' and '\r\n' line endings; every line must be a
//     JSON object (not an array or a plain value).

// Every kind of message the team may send.
export const MESSAGE_KINDS = Object.freeze([
  'system', 'task', 'result', 'review', 'approve', 'reject', 'rework', 'final', 'error',
]);

const MAX_NESTED_POSTS = 32;

// True for {} or Object.create(null), false for arrays, dates, class instances.
function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// Freeze an object and everything inside it.
function deepFreeze(value) {
  if (value && typeof value === 'object') {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
}

// Check that a field is a non-empty string.
function requireName(value, field) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new TypeError('bus: ' + field + ' must be a non-empty string');
  }
}

// Create a new, empty bus. `now` is injectable so tests get fixed timestamps.
export function createBus({ now = () => new Date() } = {}) {
  if (typeof now !== 'function') {
    throw new TypeError('bus: now must be a function that returns a Date');
  }

  const messages = [];
  const subscribers = new Set();
  let nextId = 1;
  let depth = 0; // how many posts are running inside subscriber callbacks

  // Validate, store and broadcast one message. Returns the frozen stored message.
  function post({ from, to, kind, text, meta } = {}) {
    requireName(from, 'from');
    requireName(to, 'to');
    requireName(kind, 'kind');
    if (!MESSAGE_KINDS.includes(kind)) {
      throw new RangeError('bus: unknown kind \'' + kind + '\' (use one of ' + MESSAGE_KINDS.join(', ') + ')');
    }
    if (typeof text !== 'string') {
      throw new TypeError('bus: text must be a string');
    }

    let metaCopy;
    if (meta !== undefined && meta !== null) {
      if (!isPlainObject(meta)) {
        throw new TypeError('bus: meta must be a plain object');
      }
      try {
        metaCopy = JSON.parse(JSON.stringify(meta));
      } catch (err) {
        throw new TypeError('bus: meta must be JSON-serializable: ' + err.message);
      }
    }

    if (depth >= MAX_NESTED_POSTS) {
      throw new Error('bus: posts nested too deep (a subscriber keeps posting from its callback)');
    }

    const stamp = now();
    const ts = (stamp instanceof Date ? stamp : new Date(stamp)).toISOString();

    const message = { id: nextId, ts, from, to, kind, text };
    if (metaCopy !== undefined) message.meta = metaCopy;
    deepFreeze(message);
    nextId += 1;
    messages.push(message);

    // Tell subscribers. Copy the set first so (un)subscribing inside a
    // callback does not change who hears about this message.
    depth += 1;
    try {
      for (const fn of [...subscribers]) {
        try {
          const maybePromise = fn(message);
          if (maybePromise && typeof maybePromise.catch === 'function') {
            maybePromise.catch(() => {}); // async subscriber errors are ignored too
          }
        } catch {
          // A broken subscriber must never break the team's run.
        }
      }
    } finally {
      depth -= 1;
    }
    return message;
  }

  // A copy of the messages, optionally filtered by from / to / kind.
  function history(filter = {}) {
    const f = filter || {};
    if (typeof f !== 'object') {
      throw new TypeError('bus: history filter must be an object');
    }
    return messages.filter((m) =>
      (f.from === undefined || m.from === f.from) &&
      (f.to === undefined || m.to === f.to) &&
      (f.kind === undefined || m.kind === f.kind));
  }

  // Call fn(message) after each post. Returns a function that stops it.
  function subscribe(fn) {
    if (typeof fn !== 'function') {
      throw new TypeError('bus: subscribe needs a function');
    }
    // Wrap so the same function can be subscribed twice and removed separately.
    const entry = (message) => fn(message);
    subscribers.add(entry);
    return function unsubscribe() {
      subscribers.delete(entry);
    };
  }

  // One JSON line per message, each ending in '\n'. Empty bus -> ''.
  function toJSONL() {
    return messages.map((m) => JSON.stringify(m) + '\n').join('');
  }

  return {
    post,
    history,
    subscribe,
    toJSONL,
    get size() {
      return messages.length;
    },
  };
}

// Read JSONL text back into an array of message objects.
export function parseJSONL(text) {
  if (typeof text !== 'string') {
    throw new TypeError('bus: parseJSONL needs a string');
  }
  const out = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (line === '') continue;
    let value;
    try {
      value = JSON.parse(line);
    } catch {
      throw new Error('bus: bad JSONL at line ' + (i + 1));
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('bus: bad JSONL at line ' + (i + 1));
    }
    out.push(value);
  }
  return out;
}
