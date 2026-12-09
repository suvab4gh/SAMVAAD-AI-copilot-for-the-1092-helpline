import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyReply, hasDistressSignal } from './text';
import { parseAnalysis, type Analysis } from './analysis';
import { MAX_FAILURES, newCall, transition, type Call } from './callStateMachine';

// ---------- reply parsing (the old code read "sari illa" / "no, not correct" as YES) ----------
test('classifyReply: Bengali, Hindi, English, romanised', () => {
  for (const yes of ['হ্যাঁ', 'হ্যাঁ, ঠিক আছে', 'thik ache', 'haan ji', 'Yes correct']) assert.equal(classifyReply(yes), 'yes', yes);
  for (const no of ['না', 'না, ঠিক না', 'ভুল', 'nahi', 'no, not correct', 'thik na']) assert.equal(classifyReply(no), 'no', no);
  for (const x of ['', 'উম্‌', 'hello?']) assert.equal(classifyReply(x), 'unclear', x);
});

test('classifyReply: NFC-normalises so both encodings of য় match', () => {
  const precomposed = 'নয়'; // য় as one code point
  const decomposed = 'নয়'; // য + nukta
  assert.equal(classifyReply(precomposed), 'no');
  assert.equal(classifyReply(decomposed), 'no');
});

test('hasDistressSignal: inflected Bengali, phrases, and no false alarm on a water complaint', () => {
  assert.ok(hasDistressSignal('বাড়িতে আগুন লেগেছে'));
  assert.ok(hasDistressSignal('ঘরে আগুনে সব পুড়ছে')); // inflected form
  assert.ok(hasDistressSignal('please help me, he will kill me'));
  assert.ok(hasDistressSignal('bachao!'));
  assert.ok(!hasDistressSignal('আমাদের পাড়ায় দুই মাস ধরে জল আসছে না'));
});

// ---------- LLM output validation ----------
const good: Analysis = {
  intent: 'water_issue',
  entities: { location: 'Behala', issue_type: 'no_water_supply', duration: '2 months' },
  sentiment: 'frustrated',
  urgency: 'high',
  confidence: 92,
  language_detected: 'bengali',
  verification_question: 'বেহালায় জল আসছে না, তাই তো?',
};

test('parseAnalysis: accepts fenced JSON, clamps confidence, rejects junk', () => {
  assert.deepEqual(parseAnalysis('```json\n' + JSON.stringify(good) + '\n```'), good);
  assert.equal(parseAnalysis(JSON.stringify({ ...good, confidence: 140 }))?.confidence, 100);
  assert.equal(parseAnalysis(JSON.stringify({ ...good, urgency: 'whatever' })), null);
  assert.equal(parseAnalysis(JSON.stringify({ ...good, confidence: '90' })), null);
  assert.equal(parseAnalysis(JSON.stringify({ ...good, verification_question: '' })), null);
  assert.equal(parseAnalysis('I cannot help with that'), null);
});

// ---------- state machine ----------
const analyzed = (c: Call, a: Analysis | null, distress = false) => transition(c, { type: 'ANALYZED', transcript: 't', analysis: a, distress });

test('happy path: high-urgency water complaint is VERIFIED, not escalated (old bug)', () => {
  const t1 = analyzed(newCall('c'), good);
  assert.equal(t1.call.state, 'VERIFYING');
  assert.equal(t1.action, 'ask_citizen');
  const t2 = transition(t1.call, { type: 'REPLIED', reply: 'yes', distress: false });
  assert.equal(t2.call.state, 'CONFIRMED');
});

test('escalation rules', () => {
  assert.equal(analyzed(newCall('c'), good, true).reason, 'distress_signal');
  assert.equal(analyzed(newCall('c'), null).reason, 'analysis_unavailable');
  assert.equal(analyzed(newCall('c'), { ...good, sentiment: 'distressed' }).reason, 'caller_distressed');
  assert.equal(analyzed(newCall('c'), { ...good, confidence: 20 }).reason, 'low_confidence');
});

test('"no" asks again, second "no" escalates', () => {
  const verifying = analyzed(newCall('c'), good).call;
  const t1 = transition(verifying, { type: 'REPLIED', reply: 'no', distress: false });
  assert.equal(t1.call.state, 'UNVERIFIED');
  assert.equal(t1.action, 'ask_again');
  const again = analyzed(t1.call, good).call;
  const t2 = transition(again, { type: 'REPLIED', reply: 'unclear', distress: false });
  assert.equal(t2.call.state, 'ESCALATED');
  assert.equal(t2.call.failures, MAX_FAILURES);
  assert.equal(t2.reason, 'verification_failed');
});

test('invalid events are rejected and change nothing (no "yes" before a read-back)', () => {
  const c = newCall('c');
  const t = transition(c, { type: 'REPLIED', reply: 'yes', distress: false });
  assert.equal(t.action, 'rejected');
  assert.equal(t.call, c);
  const confirmed: Call = { ...c, state: 'CONFIRMED' };
  assert.equal(analyzed(confirmed, good).action, 'rejected');
});

// ---------- regressions from the 2026-12-09 review ----------
test('Bengali negatives that contain ঠিক are NO; "জানি" (I know) is not a negative', () => {
  for (const no of ['ঠিক বুঝিনি', 'ঠিক হয়নি', 'ঠিক নেই', 'আমি ঠিক বুঝতে পারিনি', 'thik nei', 'thik hoyni']) assert.equal(classifyReply(no), 'no', no);
  assert.equal(classifyReply('হ্যাঁ, আমি জানি'), 'yes');
});

test('distress: spelling variants caught, common look-alikes ignored', () => {
  for (const d of ['বাচাও', 'জলে ডুবছি', 'आग लगी है', 'the house is on fire', 'fire!']) assert.ok(hasDistressSignal(d), d);
  for (const ok of ['आगे वाली सड़क टूटी है', 'I was fired from my job']) assert.ok(!hasDistressSignal(ok), ok);
});

test('distress inside a yes/no answer escalates instead of asking again', () => {
  const verifying = analyzed(newCall('c'), good).call;
  const t = transition(verifying, { type: 'REPLIED', reply: 'no', distress: true });
  assert.equal(t.call.state, 'ESCALATED');
  assert.equal(t.reason, 'distress_signal');
});
