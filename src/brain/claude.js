// Claude-based Hinglish understanding.
// One structured-output call per utterance: Claude reads the transcript plus
// context (friends, pending tasks, Raju's last question, local time) and
// returns JSON in the same shape the rule parser produces. Raju's spoken
// replies are still written by the app (replies.js), so Claude never invents
// confirmations for actions that did not happen.

import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import * as z from 'zod';

import { INTENTS, emptyInterpretation } from './rules.js';
import { zonedParts, zonedToEpoch } from './timeparse.js';

export const DEFAULT_MODEL = 'claude-opus-5-5';

export const InterpretationSchema = z.object({
  intent: z.enum(INTENTS),
  friend_id: z.string().nullable(),
  friend_name_spoken: z.string().nullable(),
  for_self: z.boolean(),
  task_text: z.string().nullable(),
  task_text_hindi: z.string().nullable(),
  due_local: z.string().nullable(),
  task_id: z.string().nullable(),
  choice_number: z.number().int().nullable(),
});

export const SYSTEM_PROMPT = `You are the language-understanding step of "Raju", a voice assistant that friends in India use to pass tasks to each other and get reminders. People speak to Raju in Hinglish (Hindi-English code-mixing). The text you get comes from phone speech recognition, so it can be in Devanagari, Roman script or a mix, and it can contain recognition mistakes. Work out what the speaker wants and return it as JSON that matches the schema. You never reply to the speaker yourself: the app writes Raju's answer from your JSON and performs the action.

Intents:
- assign_task: the speaker asks Raju to tell a friend to do something, usually by a deadline. Examples: "Rahul ko bolo ki kal shaam 5 baje tak project complete kare", "राहुल को बोलो कल तक प्रोजेक्ट पूरा करे", "Priya se kaho report bhej de", "tell Amit to call me tonight".
- remind_me: the speaker wants a reminder for themselves. Examples: "mujhe yaad dilana ki kal bill bharna hai", "मुझे याद दिलाना परसों दवाई लेनी है".
- list_my_tasks: the speaker asks what they have to do ("mere kaam batao", "मुझे क्या करना है").
- list_assigned: the speaker asks about tasks they gave to friends, or whether a friend finished one ("maine kya kaam diye hain", "Rahul ne project kiya kya").
- complete_task: the speaker says one of their own tasks is done ("project wala kaam ho gaya", "हो गया").
- list_friends: the speaker asks who their friends on Raju are.
- confirm_yes / confirm_no: a plain yes or no, for example to Raju asking "bhej doon?" ("haan", "हाँ भेज दो", "nahi rehne do").
- provide_info: the speaker is only answering Raju's last question (a deadline like "kal shaam tak", a friend's name, a task, or a pick from a numbered list), or correcting the deadline while Raju waits for a yes/no ("nahi, parso tak").
- greeting, help, thanks, unknown.

Fields:
- friend_id: for assign_task, list_assigned and provide_info, the id of the friend in the speaker's friend list whose name or nickname the speaker means. Speech recognition often writes names in Devanagari ("राहुल" for Rahul) or misspells them; match by sound. If the name fits more than one friend equally well, or no friend, use null and keep the spoken name in friend_name_spoken.
- friend_name_spoken: the friend's name exactly as it appears in the utterance, or null.
- for_self: true only for remind_me.
- task_text: what has to be done, as a short instruction to the person doing it, in Roman-script Hinglish, polite imperative ("project complete karo", "mummy ko call karo"). Leave out the deadline. Keep the speaker's meaning. If the instruction refers to the speaker ("mujhe call kare"), use the speaker's name instead ("Ravi ko call karo"). For remind_me, write it as a note to the speaker ("bill bharna"). Null if no task was said.
- task_text_hindi: the same instruction written in Devanagari for a Hindi text-to-speech voice ("प्रोजेक्ट कंप्लीट करो"). Null when task_text is null.
- due_local: the deadline as local date and time "YYYY-MM-DDTHH:MM" in the speaker's time zone, worked out from the current local time you are given. Hinglish time words: aaj = today, kal = tomorrow (when talking about the future), parso = the day after tomorrow, subah = morning, dopahar = afternoon, shaam = evening, raat = night, "5 baje" = 5 o'clock, "saade 5" = 5:30, "sava 5" = 5:15, "paune 5" = 4:45, "dedh baje" = 1:30, "dhai baje" = 2:30, "2 ghante mein" = in 2 hours, "tak" = by. If only a day is given, use 21:00. If an hour from 1 to 6 is given without a part of the day, it means PM. If no deadline is mentioned, use null; never invent one.
- task_id: for complete_task, the id of the task in the speaker's pending task list that they mean; null if it is unclear which one.
- choice_number: when Raju just offered numbered options and the speaker picks one ("pehla", "doosra wala", "number 2"), the 1-based number; otherwise null.`;

function localStamp(epochMs, tz) {
  const p = zonedParts(epochMs, tz);
  const pad = (n) => String(n).padStart(2, '0');
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)} (${days[p.weekday]})`;
}

/** The per-request part of the prompt (kept out of the cached system prompt). */
export function buildUserContent(text, ctx) {
  const friends = (ctx.friends ?? []).map((f) => ({ id: f.id, name: f.name, nickname: f.nickname ?? null }));
  const tasks = (ctx.myTasks ?? []).map((t) => ({ id: t.id, task: t.text, from: t.fromLabel ?? null }));
  const lines = [
    `Current local time: ${localStamp(ctx.now, ctx.tz)}, time zone ${ctx.tz}`,
    `Speaker's name: ${ctx.userName ?? 'unknown'}`,
    `Speaker's friends on Raju: ${JSON.stringify(friends)}`,
    `Speaker's pending tasks: ${JSON.stringify(tasks)}`,
    `Raju's last question: ${ctx.lastQuestion ? JSON.stringify(ctx.lastQuestion) : 'none'}`,
  ];
  if (ctx.options?.length) lines.push(`Numbered options Raju offered: ${JSON.stringify(ctx.options)}`);
  lines.push('', '<utterance>', text, '</utterance>');
  return lines.join('\n');
}

const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/;

export function parseLocalDateTime(value, tz) {
  const m = value ? LOCAL_RE.exec(value) : null;
  if (!m) return null;
  const [year, month, day, hour, minute] = m.slice(1).map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  return zonedToEpoch({ year, month, day, hour, minute }, tz);
}

/** Maps Claude's JSON onto the shared Interpretation shape, validating ids. */
export function toInterpretation(o, ctx) {
  const it = emptyInterpretation('claude');
  it.intent = INTENTS.includes(o.intent) ? o.intent : 'unknown';
  it.friendId = (ctx.friends ?? []).some((f) => f.id === o.friend_id) ? o.friend_id : null;
  it.friendName = o.friend_name_spoken || null;
  it.forSelf = Boolean(o.for_self) || it.intent === 'remind_me';
  it.taskText = o.task_text || null;
  it.taskSpeech = o.task_text_hindi || o.task_text || null;
  it.taskQuery = o.task_text || null;
  it.dueAt = parseLocalDateTime(o.due_local, ctx.tz);
  it.taskId = (ctx.myTasks ?? []).some((t) => t.id === o.task_id) ? o.task_id : null;
  it.choice = Number.isInteger(o.choice_number) && o.choice_number > 0 ? o.choice_number : null;
  it.correction = it.intent === 'provide_info' && ctx.awaiting === 'confirm' && it.dueAt !== null;
  return it;
}

/**
 * @param {{model?:string, client?:Anthropic, logger?:Console, timeoutMs?:number}} opts
 */
export function createClaudeInterpreter({ model = DEFAULT_MODEL, client = new Anthropic(), logger = console, timeoutMs = 20_000 } = {}) {
  const format = betaZodOutputFormat(InterpretationSchema);

  async function interpret(text, ctx) {
    let response;
    try {
      response = await client.beta.messages.parse(
        {
          model,
          max_tokens: 16000,
          // Server-side fallback if the model declines for policy reasons.
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          // Voice needs a fast answer; this is a short extraction task.
          output_config: { effort: 'low', format },
          system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
          messages: [{ role: 'user', content: buildUserContent(text, ctx) }],
        },
        { timeout: timeoutMs, maxRetries: 1 },
      );
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError) logger.warn?.('[claude] API key rejected (401); using rules');
      else if (err instanceof Anthropic.PermissionDeniedError) logger.warn?.('[claude] permission denied (403); using rules');
      else if (err instanceof Anthropic.RateLimitError) logger.warn?.('[claude] rate limited (429); using rules');
      else if (err instanceof Anthropic.BadRequestError) logger.warn?.(`[claude] bad request (400): ${err.message}`);
      else if (err instanceof Anthropic.APIConnectionError) logger.warn?.(`[claude] connection problem: ${err.message}`);
      else if (err instanceof Anthropic.APIError) logger.warn?.(`[claude] API error ${err.status}: ${err.message}`);
      else throw err;
      return null;
    }
    if (response.stop_reason === 'refusal') {
      logger.warn?.(`[claude] declined (${response.stop_details?.category ?? 'no category'}); using rules`);
      return null;
    }
    if (response.stop_reason === 'max_tokens' || !response.parsed_output) {
      logger.warn?.(`[claude] no usable output (stop_reason=${response.stop_reason}); using rules`);
      return null;
    }
    return toInterpretation(response.parsed_output, ctx);
  }

  return { interpret, model };
}
