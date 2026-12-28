const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const USER_A = 'a'.repeat(24);
const USER_B = 'b'.repeat(24);
const users = {
  [USER_A]: { name: 'Ana', level: 3, xp: 900, title: 'SECRET-TASK-A' },
  [USER_B]: { name: 'Bia', level: 3, xp: 900, title: 'SECRET-TASK-B' }
};

// Replace the database and Gemini: no network or real data in these tests
let modelCalls = 0;
const stub = (id, exports) => {
  const file = require.resolve(id);
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
};

stub('@google/generative-ai', {
  GoogleGenerativeAI: class {
    getGenerativeModel() {
      return {
        generateContent: async () => {
          modelCalls += 1;
          const text = `SECRET-ANSWER-${modelCalls}`;
          return { response: { text: () => text } };
        }
      };
    }
  }
});

const cursor = (items) => ({
  sort: () => cursor(items),
  limit: () => cursor(items),
  toArray: async () => items
});
stub(path.join(__dirname, '../db'), {
  connectToDatabase: async () => ({
    collection: () => ({
      findOne: async ({ _id }) => {
        const user = users[_id.toString()];
        return (
          user && {
            ...user,
            completedTasks: [{ title: user.title, completedAt: 0 }]
          }
        );
      },
      find: () => cursor([]),
      aggregate: () => cursor([])
    })
  })
});

process.env.GEMINI_API_KEY = 'test';
const express = require('express');
const app = express();
app.use(express.json());
app.use((req, res, next) => {
  const id = req.headers['x-test-user'];
  req.isAuthenticated = () => Boolean(id);
  if (id) req.user = { _id: id };
  next();
});
app.use('/api/ai', require('../routes/ai/ai.routes'));

let server;
let base;
const logs = [];
const original = { log: console.log, error: console.error };

test.before(async () => {
  for (const name of ['log', 'error']) {
    console[name] = (...args) => logs.push(JSON.stringify(args));
  }
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${server.address().port}/api/ai`;
});

test.after(() => {
  Object.assign(console, original);
  server.closeAllConnections();
  server.close();
});

const chat = async (user, message) => {
  const res = await fetch(`${base}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-user': user },
    body: JSON.stringify({ message })
  });
  assert.equal(res.status, 200);
  return (await res.json()).response;
};
const insights = async (user) => {
  const res = await fetch(`${base}/insights`, {
    headers: { 'x-test-user': user }
  });
  assert.equal(res.status, 200);
  return (await res.json()).insights;
};

const QUESTION = 'How can I improve my productivity at work this week?';

test('chat never reuses the answer of another user', async () => {
  const answer = await chat(USER_A, QUESTION);
  assert.notEqual(await chat(USER_B, QUESTION), answer);
  assert.equal(await chat(USER_A, QUESTION), answer);
});

test('questions with the same beginning get their own answers', async () => {
  const answer = await chat(USER_A, `${QUESTION} And today?`);
  assert.notEqual(await chat(USER_A, `${QUESTION} And tomorrow?`), answer);
});

test('insights never reuse the answer of another user', async () => {
  const answer = await insights(USER_A);
  assert.notEqual(await insights(USER_B), answer);
});

test('health requires login and does not call the model without it', async () => {
  const before = modelCalls;
  assert.equal((await fetch(`${base}/health`)).status, 401);
  assert.equal(modelCalls, before);
  const res = await fetch(`${base}/health`, {
    headers: { 'x-test-user': USER_A }
  });
  assert.equal(res.status, 200);
});

test('logs contain no tasks, questions or answers', () => {
  const text = logs.join('\n');
  assert.doesNotMatch(text, /SECRET-|improve my productivity/);
});
