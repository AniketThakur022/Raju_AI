import { test } from 'node:test';
import assert from 'node:assert/strict';

import { normalize, transliterate, phoneticKey, matchFriend } from '../src/brain/text.js';
import { parseDue, removeSpans, describeTime, zonedToEpoch, zonedParts } from '../src/brain/timeparse.js';
import { parseRules, parseChoice } from '../src/brain/rules.js';

const tz = 'Asia/Kolkata';
// Wednesday 2 Dec 2026, 11:30 IST
const now = zonedToEpoch({ year: 2026, month: 12, day: 2, hour: 11, minute: 30 }, tz);
const local = (ms) => {
  const p = zonedParts(ms, tz);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')} ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
};

test('normalize unifies Devanagari variants and digits', () => {
  assert.equal(normalize('Hey Raju! कल ५:३० बजे तक।'), 'hey raju कल 5:30 बजे तक');
  assert.equal(normalize('हाँ'), normalize('हां'));
  assert.equal(normalize('ज़रा'), 'जरा');
});

test('transliterate and phoneticKey line up Roman and Devanagari names', () => {
  assert.equal(transliterate('राहुल'), 'raahul');
  assert.equal(transliterate('आदित्य'), 'aaditya');
  for (const [roman, deva] of [['Rahul', 'राहुल'], ['Pooja', 'पूजा'], ['Aditya', 'आदित्य'], ['Kunal', 'कुणाल'], ['Vicky', 'विक्की'], ['Golu', 'गोलू']]) {
    assert.equal(phoneticKey(roman), phoneticKey(deva), `${roman} vs ${deva}`);
  }
});

test('matchFriend handles script, nicknames, honorifics and ambiguity', () => {
  const friends = [
    { id: '1', name: 'Rahul Sharma' },
    { id: '2', name: 'Rahul Verma', nickname: 'Golu' },
    { id: '3', name: 'Priya' },
    { id: '4', name: 'Sneha' },
  ];
  assert.equal(matchFriend('राहुल', friends).status, 'ambiguous');
  assert.equal(matchFriend('राहुल शर्मा', friends).friend.id, '1');
  assert.equal(matchFriend('golu bhai', friends).friend.id, '2');
  assert.equal(matchFriend('गोलू', friends).friend.id, '2');
  assert.equal(matchFriend('mere dost Priya ji', friends).friend.id, '3');
  assert.equal(matchFriend('Neha', friends).status, 'none', 'Neha must not fuzzy-match Sneha');
  assert.equal(matchFriend('Amit', friends).status, 'none');
});

test('parseDue understands Hinglish deadlines (Roman and Devanagari)', () => {
  const cases = [
    ['kal shaam 5 baje tak', '2026-12-03 17:00'],
    ['कल शाम पाँच बजे तक', '2026-12-03 17:00'],
    ['2 ghante mein', '2026-12-02 13:30'],
    ['aadhe ghante mein', '2026-12-02 12:00'],
    ['parso subah 10 baje tak', '2026-12-04 10:00'],
    ['शुक्रवार तक', '2026-12-04 21:00'],
    ['5 baje tak', '2026-12-02 17:00'],
    ['9 baje tak', '2026-12-02 21:00'],
    ['kal 9 baje', '2026-12-03 09:00'],
    ['raat 2 baje', '2026-12-03 02:00'],
    ['saade 4 baje tak', '2026-12-02 16:30'],
    ['paune 6 baje', '2026-12-02 17:45'],
    ['dedh baje', '2026-12-02 13:30'],
    ['15 december tak', '2026-12-15 21:00'],
    ['20 tarikh tak', '2026-12-20 21:00'],
    ['agle hafte tak', '2026-12-09 21:00'],
    ['3 din mein', '2026-12-05 21:00'],
    ['tomorrow 5 pm', '2026-12-03 17:00'],
    ['by 6:30 pm', '2026-12-02 18:30'],
    ['shaam ke 7 baje tak', '2026-12-02 19:00'],
    ['aaj raat tak', '2026-12-02 21:00'],
    ['कल सुबह 8:30 बजे', '2026-12-03 08:30'],
    ['3 बजकर 20 मिनट पर', '2026-12-02 15:20'],
    ['1 january tak', '2027-01-01 21:00'],
  ];
  for (const [phrase, expected] of cases) {
    const r = parseDue(phrase, { now, tz });
    assert.ok(r, `no deadline found in "${phrase}"`);
    assert.equal(local(r.dueAt), expected, phrase);
  }
  assert.equal(parseDue('project complete karo', { now, tz }), null);
});

test('parseDue spans let the time phrase be cut out of the task', () => {
  const r = parseDue('rahul ko bolo kal shaam 5 baje tak project complete kare', { now, tz });
  assert.equal(r.phrase, 'kal shaam 5 baje tak');
  assert.equal(removeSpans(r.text, r.spans), 'rahul ko bolo project complete kare');
});

test('"aaj" with a time that already passed stays in the past (dialog asks again)', () => {
  const r = parseDue('aaj subah 9 baje tak', { now, tz });
  assert.ok(r.dueAt < now);
});

test('describeTime speaks Hinglish relative days and clock words', () => {
  const at = (d, h, m) => zonedToEpoch({ year: 2026, month: 12, day: d, hour: h, minute: m }, tz);
  assert.deepEqual(describeTime(at(3, 17, 0), { now, tz }), { text: 'kal shaam 5 baje', speech: 'कल शाम पाँच बजे' });
  assert.deepEqual(describeTime(at(2, 16, 30), { now, tz }), { text: 'aaj shaam saade 4 baje', speech: 'आज शाम साढ़े चार बजे' });
  assert.equal(describeTime(at(4, 13, 30), { now, tz }).text, 'parso dopahar dedh baje');
  assert.equal(describeTime(at(6, 9, 15), { now, tz }).text, 'Ravivar subah sava 9 baje');
  assert.equal(describeTime(at(20, 21, 0), { now, tz }).text, '20 Dec raat 9 baje');
});

const friends = [{ id: '1', name: 'Rahul Sharma' }, { id: '2', name: 'Priya' }, { id: '3', name: 'Amit', nickname: 'Golu' }];
const parse = (text, awaiting = null) => parseRules(text, { now, tz, friends, awaiting });

test('rules: assigning a task to a friend', () => {
  let r = parse('Hey Raju, Rahul ko bolo ki kal shaam 5 baje tak project complete kare');
  assert.equal(r.intent, 'assign_task');
  assert.equal(r.friendName, 'rahul');
  assert.equal(r.taskText, 'project complete kare');
  assert.equal(local(r.dueAt), '2026-12-03 17:00');

  r = parse('हे राजू, राहुल को बोलो कि कल शाम पाँच बजे तक प्रोजेक्ट पूरा करे');
  assert.equal(r.intent, 'assign_task');
  assert.equal(r.friendName, 'राहुल');
  assert.equal(r.taskText, 'प्रोजेक्ट पूरा करे');

  r = parse('Golu ko kal tak assignment submit karne ko bolo');
  assert.equal(r.friendName, 'golu');
  assert.equal(r.taskText, 'assignment submit karna');

  r = parse('mummy ko call karne ko Rahul ko bolo aaj raat tak');
  assert.equal(r.friendName, 'rahul');
  assert.equal(r.taskText, 'mummy ko call karna');

  r = parse('priya se kaho report bhej de 2 ghante mein');
  assert.equal(r.friendName, 'priya');
  assert.equal(r.taskText, 'report bhej de');

  r = parse('tell Amit to call me tonight');
  assert.equal(r.friendName, 'amit');
  assert.equal(r.taskText, 'call me');

  r = parse('bolo ki kal tak kaam karo');
  assert.equal(r.intent, 'assign_task');
  assert.equal(r.friendName, null);

  r = parse('Raju ko bolo kal tak project kare');
  assert.equal(r.friendName, 'raju', 'a friend named Raju is not stripped as a wake word');
});

test('rules: reminders for yourself', () => {
  let r = parse('mujhe yaad dilana ki parso bill bharna hai');
  assert.equal(r.intent, 'remind_me');
  assert.equal(r.taskText, 'bill bharna hai');
  assert.equal(local(r.dueAt), '2026-12-04 21:00');
  r = parse('मुझे याद दिलाना कि कल सुबह दवाई लेनी है');
  assert.equal(r.intent, 'remind_me');
  assert.equal(r.taskText, 'दवाई लेनी है');
  r = parse('kal 5 baje dawai leni hai yaad dilana');
  assert.equal(r.intent, 'remind_me');
  assert.equal(r.taskText, 'dawai leni hai');
});

test('rules: questions, completion, small talk', () => {
  assert.equal(parse('mere kaam batao').intent, 'list_my_tasks');
  assert.equal(parse('मेरे काम क्या हैं').intent, 'list_my_tasks');
  assert.equal(parse('mujhe kya karna hai aaj').intent, 'list_my_tasks');
  assert.equal(parse('maine kya kaam diye hain').intent, 'list_assigned');
  const status = parse('rahul ne project kiya kya');
  assert.equal(status.intent, 'list_assigned');
  assert.equal(status.friendName, 'rahul');
  const done = parse('project wala kaam ho gaya');
  assert.equal(done.intent, 'complete_task');
  assert.equal(done.taskQuery, 'project');
  assert.equal(parse('हो गया').intent, 'complete_task');
  assert.equal(parse('mere dost kaun hain').intent, 'list_friends');
  assert.equal(parse('namaste raju').intent, 'greeting');
  assert.equal(parse('raju tum kya kar sakte ho').intent, 'help');
  assert.equal(parse('thank you raju').intent, 'thanks');
  assert.equal(parse('haan bhej do').intent, 'confirm_yes');
  assert.equal(parse('नहीं').intent, 'confirm_no');
  assert.equal(parse('asdf qwerty').intent, 'unknown');
});

test('rules: answers to Raju\'s follow-up questions', () => {
  let r = parse('kal shaam 5 baje tak', 'due');
  assert.equal(r.intent, 'provide_info');
  assert.equal(local(r.dueAt), '2026-12-03 17:00');
  r = parse('nahi parso tak', 'confirm');
  assert.equal(r.intent, 'provide_info');
  assert.equal(r.correction, true);
  assert.equal(parse('doosra wala', 'which_friend').choice, 2);
  assert.equal(parse('Rahul', 'friend').friendName, 'rahul');
  assert.equal(parse('project report banana', 'task').taskText, 'project report banana');
  assert.equal(parse('haan ji', 'confirm').intent, 'confirm_yes');
  assert.equal(parseChoice('number 3'), 3);
  assert.equal(parseChoice('पहला'), 1);
});
