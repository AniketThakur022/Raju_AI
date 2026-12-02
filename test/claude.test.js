// Tests for the Claude-based interpreter WITHOUT calling the real API:
// a stub stands in for the Anthropic client. They check the request Raju
// builds and how it handles Claude's answers, refusals and errors. They do
// not (and cannot) show how well Claude itself understands Hinglish.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import Anthropic from '@anthropic-ai/sdk';

import { createClaudeInterpreter, parseLocalDateTime, InterpretationSchema } from '../src/brain/claude.js';
import { createBrain } from '../src/brain/index.js';
import { createAssistant } from '../src/assistant.js';
import { createTaskService } from '../src/tasks.js';
import { openStore } from '../src/store.js';
import { zonedToEpoch, zonedParts } from '../src/brain/timeparse.js';

const tz = 'Asia/Kolkata';
const now = zonedToEpoch({ year: 2026, month: 12, day: 2, hour: 11, minute: 30 }, tz);
const silent = { info() {}, warn() {}, error() {} };
const friends = [{ id: 'u_rahul', name: 'Rahul Sharma', nickname: 'Golu' }];
const ctx = { now, tz, userName: 'Ravi', friends, myTasks: [{ id: 't_1', text: 'notes bhejo', fromLabel: 'Priya' }], awaiting: null };

function stubClient(respond) {
  const calls = [];
  return {
    calls,
    beta: {
      messages: {
        parse: async (params, options) => {
          calls.push({ params, options });
          return respond(params);
        },
      },
    },
  };
}

const output = (o) => ({
  stop_reason: 'end_turn',
  parsed_output: {
    intent: 'unknown', friend_id: null, friend_name_spoken: null, for_self: false, task_text: null,
    task_text_hindi: null, due_local: null, task_id: null, choice_number: null, ...o,
  },
});

test('request: model, low effort, structured output, fallbacks, cached system prompt, context', async () => {
  const client = stubClient(() => output({ intent: 'greeting' }));
  const claude = createClaudeInterpreter({ client, logger: silent });
  await claude.interpret('गोलू को बोलो कल तक नोट्स भेज दे', ctx);
  const { params, options } = client.calls[0];
  assert.equal(params.model, 'claude-opus-5-5');
  assert.deepEqual(params.betas, ['server-side-fallback-2026-07-01']);
  assert.equal(params.fallbacks, 'default');
  assert.equal(params.output_config.effort, 'low');
  assert.equal(params.output_config.format.type, 'json_schema');
  assert.equal(params.output_config.format.schema.additionalProperties, false);
  assert.ok(!('thinking' in params), 'thinking stays at the model default');
  assert.deepEqual(params.system[0].cache_control, { type: 'ephemeral' });
  const content = params.messages[0].content;
  assert.match(content, /Current local time: 2026-12-02 11:30 \(Wednesday\), time zone Asia\/Kolkata/);
  assert.match(content, /"id":"u_rahul","name":"Rahul Sharma","nickname":"Golu"/);
  assert.match(content, /<utterance>\nगोलू को बोलो कल तक नोट्स भेज दे\n<\/utterance>/);
  assert.equal(options.maxRetries, 1);
  assert.ok(options.timeout > 0);
});

test('model can be changed by configuration', async () => {
  const client = stubClient(() => output({ intent: 'greeting' }));
  await createClaudeInterpreter({ client, model: 'claude-haiku-5-5', logger: silent }).interpret('hi', ctx);
  assert.equal(client.calls[0].params.model, 'claude-haiku-5-5');
});

test('response mapping validates ids and converts local deadlines', async () => {
  const client = stubClient(() =>
    output({
      intent: 'assign_task',
      friend_id: 'u_rahul',
      friend_name_spoken: 'गोलू',
      task_text: 'notes bhej do',
      task_text_hindi: 'नोट्स भेज दो',
      due_local: '2026-12-03T21:00',
    }),
  );
  const it = await createClaudeInterpreter({ client, logger: silent }).interpret('x', ctx);
  assert.equal(it.source, 'claude');
  assert.equal(it.intent, 'assign_task');
  assert.equal(it.friendId, 'u_rahul');
  assert.equal(it.taskText, 'notes bhej do');
  assert.equal(it.taskSpeech, 'नोट्स भेज दो');
  const p = zonedParts(it.dueAt, tz);
  assert.deepEqual([p.day, p.hour, p.minute], [3, 21, 0]);

  const bogus = stubClient(() => output({ intent: 'complete_task', friend_id: 'u_someone_else', task_id: 't_unknown' }));
  const it2 = await createClaudeInterpreter({ client: bogus, logger: silent }).interpret('x', ctx);
  assert.equal(it2.friendId, null, 'ids not in the friend list are dropped');
  assert.equal(it2.taskId, null, 'ids not in the task list are dropped');
  assert.equal(parseLocalDateTime('kal shaam', tz), null);
  assert.equal(parseLocalDateTime('2026-13-01T10:00', tz), null);
});

test('refusal, truncation and API errors fall back to the rule parser', async () => {
  const cases = [
    () => ({ stop_reason: 'refusal', stop_details: { category: null }, parsed_output: null }),
    () => ({ stop_reason: 'max_tokens', parsed_output: null }),
    () => {
      throw Anthropic.APIError.generate(429, { type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } }, 'slow down', new Headers());
    },
    () => {
      throw Anthropic.APIError.generate(401, { type: 'error', error: { type: 'authentication_error', message: 'bad key' } }, 'bad key', new Headers());
    },
    () => {
      throw new Anthropic.APIConnectionError({ message: 'offline' });
    },
  ];
  for (const respond of cases) {
    const brain = createBrain({ claude: createClaudeInterpreter({ client: stubClient(respond), logger: silent }), logger: silent });
    const it = await brain.understand('Golu ko bolo kal tak notes bhej de', { ...ctx, friends });
    assert.equal(it.source, 'rules');
    assert.equal(it.intent, 'assign_task');
    assert.equal(it.friendName, 'golu');
  }
});

test('Claude\'s JSON schema matches what the interpreter reads', () => {
  const shape = Object.keys(InterpretationSchema.shape).sort();
  assert.deepEqual(shape, ['choice_number', 'due_local', 'for_self', 'friend_id', 'friend_name_spoken', 'intent', 'task_id', 'task_text', 'task_text_hindi']);
});

test('assistant uses Claude\'s rewritten task and Devanagari speech in replies', async () => {
  const store = openStore(':memory:');
  const a = store.createUser({ name: 'Ravi', timezone: tz, now }).user;
  const r = store.createUser({ name: 'Rahul Sharma', timezone: tz, now }).user;
  store.connectFriends(a.id, r.id, now);
  store.setNickname(a.id, r.id, 'Golu');
  const answers = [
    (params) => {
      const friendsLine = params.messages[0].content.split('\n').find((l) => l.startsWith("Speaker's friends"));
      const id = JSON.parse(friendsLine.slice(friendsLine.indexOf('['))).find((f) => f.nickname === 'Golu').id;
      return output({
        intent: 'assign_task', friend_id: id, friend_name_spoken: 'गोलू', task_text: 'Ravi ko call karo',
        task_text_hindi: 'रवि को कॉल करो', due_local: '2026-12-02T18:00',
      });
    },
    () => output({ intent: 'confirm_yes' }),
  ];
  let i = 0;
  const client = stubClient((params) => answers[i++](params));
  const brain = createBrain({ claude: createClaudeInterpreter({ client, logger: silent }), logger: silent });
  const tasks = createTaskService({ store, notify: async () => ({}), clock: () => now, logger: silent });
  const assistant = createAssistant({ store, brain, tasks, clock: () => now });

  let res = await assistant.handle(a, 'गोलू को बोलो शाम 6 बजे मुझे कॉल करे');
  assert.equal(res.understood.source, 'claude');
  assert.equal(res.reply.text, 'Golu ko bolun: "Ravi ko call karo" — aaj shaam 6 baje tak? Haan ya na?');
  assert.equal(res.reply.speech, 'Golu को बोलूँ: रवि को कॉल करो, आज शाम छह बजे तक? हाँ या ना?');
  // The second call must tell Claude what Raju just asked.
  res = await assistant.handle(a, 'हाँ');
  assert.match(client.calls[1].params.messages[0].content, /Raju's last question: "Golu ko bolun:/);
  assert.ok(res.taskId);
  assert.equal(store.getTask(res.taskId).speech, 'रवि को कॉल करो');
  store.close();
});
