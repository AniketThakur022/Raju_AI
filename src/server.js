// Entry point: wires the pieces together and starts the HTTP server and
// the reminder scheduler. `buildRaju` is also used by the tests.

import { pathToFileURL } from 'node:url';

import { loadConfig } from './config.js';
import { openStore } from './store.js';
import { createPush, createNotifier } from './push.js';
import { createMessageRenderer } from './messages.js';
import { createTaskService, startScheduler } from './tasks.js';
import { createBrain } from './brain/index.js';
import { createClaudeInterpreter } from './brain/claude.js';
import { createAssistant } from './assistant.js';
import { createApp } from './app.js';

/**
 * @param {ReturnType<typeof loadConfig>} config
 * @param {{clock?:()=>number, sendNotification?:Function, claude?:object|null, logger?:Console, store?:object}} [overrides]
 */
export function buildRaju(config, overrides = {}) {
  const logger = overrides.logger ?? console;
  const clock = overrides.clock ?? (() => Date.now());
  const store = overrides.store ?? openStore(config.databasePath);
  const push = createPush({ store, config, sendNotification: overrides.sendNotification, logger });
  const renderMessage = createMessageRenderer({ store });
  const notify = createNotifier({ store, push, render: renderMessage, clock, logger });
  const taskService = createTaskService({ store, notify, clock, logger });
  let claude = overrides.claude;
  if (claude === undefined) claude = config.useClaude ? createClaudeInterpreter({ model: config.claudeModel, logger }) : null;
  const brain = createBrain({ claude, logger });
  const assistant = createAssistant({ store, brain, tasks: taskService, clock });
  const app = createApp({ store, assistant, taskService, push, notify, renderMessage, brain, config, clock });
  return { app, store, push, notify, taskService, brain, assistant };
}

async function main() {
  const config = loadConfig();
  const raju = buildRaju(config);
  if (config.vapidSubjectIsDefault) {
    console.warn('[push] VAPID_SUBJECT is not set; using a placeholder. Set it to your email (mailto:...) or site URL.');
  }
  console.info(
    `[raju] understanding commands with: ${raju.brain.mode === 'claude' ? `Claude (${config.claudeModel})` : 'built-in Hinglish rules'}`,
  );
  const stopScheduler = startScheduler(raju.taskService, { intervalMs: config.schedulerIntervalMs });
  const server = raju.app.listen(config.port, config.host, () => {
    console.info(`[raju] listening on http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}`);
  });
  const shutdown = () => {
    stopScheduler();
    server.close(() => {
      raju.store.close();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
