// All call/session logic for the officer console. App.tsx only renders what this hook returns.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Analysis, CallEventRecord, CallState, ClientMessage, EscalationReason, ServerMessage, StartCallResponse } from '../shared/protocol';

export type UiState = CallState | 'CONNECTING' | 'RECORDING' | 'PROCESSING';
type Speech = NonNullable<Extract<ServerMessage, { type: 'STATE' }>['speech']>;

const MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
const MAX_RECONNECTS = 5;

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

function speak(speech: Speech, language: string) {
  if (speech.audio) {
    void new Audio(`data:${speech.audio.mimeType};base64,${speech.audio.base64}`).play().catch(() => undefined);
    return;
  }
  if (!('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(speech.text);
  u.lang = language;
  const base = language.split('-')[0];
  u.voice = window.speechSynthesis.getVoices().find((v) => v.lang.startsWith(base)) ?? null;
  window.speechSynthesis.speak(u);
}

export function useCall() {
  const [session, setSession] = useState<StartCallResponse | null>(null);
  const [callState, setCallState] = useState<CallState>('UNVERIFIED');
  const [busy, setBusy] = useState<'RECORDING' | 'PROCESSING' | null>(null);
  const [connected, setConnected] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [reason, setReason] = useState<EscalationReason | undefined>();
  const [events, setEvents] = useState<CallEventRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0); // bump to start a fresh call

  const ws = useRef<WebSocket | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const starting = useRef(false);
  // recorder.onstop fires after render; read the current state through a ref
  const callStateRef = useRef(callState);
  callStateRef.current = callState;

  // 1) start a call, 2) open the socket, reconnecting with backoff if it drops mid-call
  useEffect(() => {
    let cancelled = false; // React StrictMode runs effects twice in dev
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let terminal = false;

    const connect = (s: StartCallResponse) => {
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const sock = new WebSocket(`${proto}//${location.host}/ws?token=${encodeURIComponent(s.token)}`);
      ws.current = sock;
      sock.onopen = () => {
        attempts = 0;
        setConnected(true);
      };
      sock.onmessage = (ev) => {
        let m: ServerMessage;
        try {
          m = JSON.parse(ev.data);
        } catch {
          return;
        }
        setBusy((b) => (b === 'RECORDING' ? b : null)); // a reconnect STATE must not end a live recording
        if (m.type === 'ERROR') return setError(m.message);
        setError(null);
        setCallState(m.state);
        setTranscript(m.transcript);
        setAnalysis(m.analysis);
        setReason(m.reason);
        setEvents(m.events);
        terminal = m.state === 'CONFIRMED' || m.state === 'ESCALATED';
        if (m.speech) speak(m.speech, s.language);
      };
      sock.onclose = () => {
        setConnected(false);
        if (cancelled || terminal) return;
        if (attempts++ >= MAX_RECONNECTS) return setError('connection lost: start a new call');
        timer = setTimeout(() => connect(s), 500 * 2 ** attempts);
      };
    };

    setSession(null);
    setCallState('UNVERIFIED');
    setTranscript('');
    setAnalysis(null);
    setReason(undefined);
    setEvents([]);
    setError(null);

    fetch('/api/calls', { method: 'POST' })
      .then(async (r) => {
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? `HTTP ${r.status}`);
        return (await r.json()) as StartCallResponse;
      })
      .then((s) => {
        if (cancelled) return;
        setSession(s);
        connect(s);
      })
      .catch((e: Error) => {
        if (!cancelled) setError(`could not start call: ${e.message}`);
      });

    return () => {
      cancelled = true;
      clearTimeout(timer);
      ws.current?.close();
      // New call or unmount: release the mic and drop audio meant for the old call.
      const rec = recorder.current;
      if (rec) {
        rec.onstop = null;
        if (rec.state === 'recording') rec.stop();
        rec.stream.getTracks().forEach((t) => t.stop());
        recorder.current = null;
      }
      setBusy(null);
    };
  }, [generation]);

  const send = useCallback((m: ClientMessage) => {
    if (ws.current?.readyState !== WebSocket.OPEN) return setError('not connected');
    setBusy('PROCESSING');
    ws.current.send(JSON.stringify(m));
  }, []);

  /** The same mic button records the complaint (UNVERIFIED) or the yes/no answer (VERIFYING). */
  const startRecording = useCallback(async () => {
    if (recorder.current || starting.current) return; // double click while the mic prompt is open
    starting.current = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MIME_CANDIDATES.find((t) => MediaRecorder.isTypeSupported(t)) ?? '';
      const rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data);
      };
      // Send ONE complete file on stop: chunked webm pieces are not decodable on their own.
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        recorder.current = null;
        setBusy(null);
        blobToBase64(new Blob(chunks, { type: rec.mimeType }))
          .then((audio) => send({ type: callStateRef.current === 'VERIFYING' ? 'reply' : 'utterance', audio, mimeType: rec.mimeType }))
          .catch(() => setError('could not read the recording, please try again'));
      };
      recorder.current = rec;
      rec.start();
      setError(null);
      setBusy('RECORDING');
    } catch {
      setError('microphone unavailable: check browser permissions');
    } finally {
      starting.current = false;
    }
  }, [send]);

  const stopRecording = useCallback(() => {
    if (recorder.current?.state === 'recording') recorder.current.stop();
  }, []);

  const sendText = useCallback(
    (text: string) => send({ type: callStateRef.current === 'VERIFYING' ? 'reply' : 'utterance', text }),
    [send],
  );

  const ui: UiState = !session || !connected ? 'CONNECTING' : (busy ?? callState);

  return {
    ui,
    callState,
    session,
    transcript,
    analysis,
    reason,
    events,
    connected,
    error,
    startRecording,
    stopRecording,
    sendText,
    newCall: () => setGeneration((g) => g + 1),
  };
}
