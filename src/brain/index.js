// Chooses how an utterance is understood: Claude when an API key is
// configured, the offline rule parser otherwise (or whenever Claude fails).

import { parseRules } from './rules.js';

export function createBrain({ claude = null, logger = console } = {}) {
  return {
    mode: claude ? 'claude' : 'rules',
    async understand(text, ctx) {
      if (claude) {
        try {
          const it = await claude.interpret(text, ctx);
          if (it) return it;
        } catch (err) {
          logger.error?.(`[brain] Claude interpreter crashed, using rules: ${err?.stack ?? err}`);
        }
      }
      return parseRules(text, ctx);
    },
  };
}
