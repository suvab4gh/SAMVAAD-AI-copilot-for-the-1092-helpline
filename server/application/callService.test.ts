import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CallService, EmptyInputError } from './callService';
import type { CallAnalyzer, Logger, SpeechToText } from './ports';
import { SqliteCallRepository } from '../adapters/sqliteCallRepository';
import { mockAnalyzer, noTTS } from '../adapters/mock';

const silent: Logger = { info() {}, warn() {}, error() {} };

async function setup(over: { analyzer?: CallAnalyzer; stt?: SpeechToText } = {}) {
  const repo = await SqliteCallRepository.open(':memory:'); // also exercises the migrations
  const stt: SpeechToText = over.stt ?? { transcribe: async () => 'আমাদের পাড়ায় জল আসছে না' };
  const svc = new CallService({ stt, tts: noTTS, analyzer: over.analyzer ?? mockAnalyzer, repo, log: silent, metrics: { inc() {} }, language: 'bn-IN' });
  return { svc, repo };
}

const audio = { audio: { data: Buffer.from('x'), mimeType: 'audio/webm' } };

test('full flow: audio -> read-back -> spoken yes -> CONFIRMED, persisted', async () => {
  let n = 0;
  const { svc, repo } = await setup({
    stt: { transcribe: async () => (n++ === 0 ? 'আমাদের পাড়ায় জল আসছে না' : 'হ্যাঁ ঠিক') },
  });
  await svc.start('c1');
  const o1 = await svc.handleUtterance('c1', audio);
  assert.equal(o1.call.state, 'VERIFYING');
  assert.match(o1.speech!.text, /জল/);
  const o2 = await svc.handleReply('c1', audio);
  assert.equal(o2.call.state, 'CONFIRMED');
  assert.equal((await repo.load('c1'))?.state, 'CONFIRMED');
  // every step is in the audit trail, in order
  assert.deepEqual((await svc.history('c1')).map((e) => e.to), ['UNVERIFIED', 'VERIFYING', 'CONFIRMED']);
});

test('distress skips the LLM entirely and escalates', async () => {
  let llmCalled = false;
  const { svc } = await setup({ analyzer: { analyze: async () => ((llmCalled = true), null) } });
  await svc.start('c2');
  const o = await svc.handleUtterance('c2', { text: 'বাঁচাও! আগুন!' });
  assert.equal(o.call.state, 'ESCALATED');
  assert.equal(o.reason, 'distress_signal');
  assert.equal(llmCalled, false);
});

test('LLM outage escalates to a human instead of guessing', async () => {
  const { svc } = await setup({ analyzer: { analyze: async () => null } });
  await svc.start('c3');
  assert.equal((await svc.handleUtterance('c3', { text: 'জল নেই' })).reason, 'analysis_unavailable');
});

test('reply before read-back is rejected; empty speech is an error, not a state change', async () => {
  const { svc } = await setup({ stt: { transcribe: async () => '   ' } });
  await svc.start('c4');
  assert.equal((await svc.handleReply('c4', { text: 'হ্যাঁ' })).action, 'rejected');
  await assert.rejects(svc.handleUtterance('c4', audio), EmptyInputError);
  assert.equal((await svc.get('c4')).state, 'UNVERIFIED');
});

test('concurrent messages for one call are serialised (no double analysis)', async () => {
  let calls = 0;
  const slow: CallAnalyzer = {
    analyze: async (t, l) => {
      calls++;
      await new Promise((r) => setTimeout(r, 20));
      return mockAnalyzer.analyze(t, l);
    },
  };
  const { svc } = await setup({ analyzer: slow });
  await svc.start('c5');
  const [a, b] = await Promise.all([svc.handleUtterance('c5', { text: 'জল নেই' }), svc.handleUtterance('c5', { text: 'জল নেই' })]);
  assert.equal(calls, 1);
  assert.deepEqual([a.action, b.action].sort(), ['ask_citizen', 'rejected']);
});
