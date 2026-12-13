'use strict';

const { contextBridge } = require('electron');

const TRACK_IDS = [
  'track.drums',
  'track.bass',
  'track.guitar',
  'track.keys',
  'track.strings',
  'track.winds',
];

const TOTAL_TICKS = 15360; // 4 bars @ 960 PPQ, 4/4
const PPQ = 960;

// Minimal valid Format 1 Standard MIDI file (tempo 112 BPM, 1 note, 4 bars @ 960 PPQ)
const buildMinimalMidiBytes = () => {
  const header = [
    0x4d,
    0x54,
    0x68,
    0x64, // MThd
    0x00,
    0x00,
    0x00,
    0x06, // length 6
    0x00,
    0x01, // format 1
    0x00,
    0x01, // 1 track
    (PPQ >> 8) & 0xff,
    PPQ & 0xff, // PPQ = 960
  ];
  const trackEvents = [
    0x00,
    0xff,
    0x51,
    0x03,
    0x08,
    0x2a,
    0xc3, // Tempo ~112 BPM
    0x00,
    0x90,
    0x3c,
    0x50, // Note On C4 vel 80
    0x8f,
    0x00,
    0x80,
    0x3c,
    0x00, // Note Off after 1920 ticks
    0x00,
    0xff,
    0x2f,
    0x00, // End of track
  ];
  const len = trackEvents.length;
  const trackHeader = [
    0x4d,
    0x54,
    0x72,
    0x6b, // MTrk
    (len >> 24) & 0xff,
    (len >> 16) & 0xff,
    (len >> 8) & 0xff,
    len & 0xff,
  ];
  return new Uint8Array([...header, ...trackHeader, ...trackEvents]);
};

const MIDI_BYTES = buildMinimalMidiBytes();

const PROJECT_ID = '00000000-0000-4000-8000-000000000901';
const CANDIDATE_ID = '00000000-0000-4000-8000-000000000902';
const SESSION_ID_1 = 'session-audit-001';
const SESSION_ID_2 = 'session-audit-002';
const REVISION = '78c9df41a9b2c3d4';

const CLIP_LAYOUTS = {
  'track.drums': [
    { startTick: 0, endTick: 7680 },
    { startTick: 7680, endTick: 15360 },
  ],
  'track.bass': [
    { startTick: 0, endTick: 7680 },
    { startTick: 7680, endTick: 15360 },
  ],
  'track.guitar': [
    { startTick: 1920, endTick: 7680 },
    { startTick: 9600, endTick: 15360 },
  ],
  'track.keys': [
    { startTick: 0, endTick: 9600 },
    { startTick: 9600, endTick: 15360 },
  ],
  'track.strings': [{ startTick: 3840, endTick: 15360 }],
  'track.winds': [{ startTick: 7680, endTick: 13440 }],
};

const buildTrackNotes = (trackId) => {
  const clips = CLIP_LAYOUTS[trackId];
  const notes = [];
  for (const clip of clips) {
    if (trackId === 'track.drums') {
      const pattern = [
        [0, 36, 114],
        [480, 42, 68],
        [960, 38, 102],
        [1440, 42, 74],
        [1920, 36, 108],
        [2400, 46, 82],
        [2880, 38, 106],
        [3360, 42, 70],
      ];
      for (let bar = clip.startTick; bar < clip.endTick; bar += 3840) {
        for (const [offset, pitch, velocity] of pattern) {
          if (bar + offset + 240 <= clip.endTick) {
            notes.push({
              startTick: bar + offset,
              durationTick: 240,
              pitch,
              velocity,
            });
          }
        }
      }
    } else if (trackId === 'track.bass') {
      const bassPitches = [38, 38, 41, 43, 45, 43, 41, 36];
      let idx = 0;
      for (let t = clip.startTick; t + 960 <= clip.endTick; t += 960) {
        notes.push({
          startTick: t,
          durationTick: 780,
          pitch: bassPitches[idx % bassPitches.length],
          velocity: 88 + ((idx * 9) % 24),
        });
        idx += 1;
      }
    } else if (trackId === 'track.guitar') {
      const arp = [62, 65, 69, 72, 69, 65, 67, 70, 74, 70, 67, 64];
      let idx = 0;
      for (let t = clip.startTick; t + 480 <= clip.endTick; t += 480) {
        notes.push({
          startTick: t,
          durationTick: 420,
          pitch: arp[idx % arp.length],
          velocity: 74 + ((idx * 11) % 34),
        });
        idx += 1;
      }
    } else if (trackId === 'track.keys') {
      const chords = [
        [62, 65, 69],
        [60, 64, 67],
        [58, 62, 65],
        [57, 61, 64, 69],
      ];
      let idx = 0;
      for (let t = clip.startTick; t + 1920 <= clip.endTick; t += 1920) {
        for (const pitch of chords[idx % chords.length]) {
          notes.push({
            startTick: t,
            durationTick: 1740,
            pitch,
            velocity: 76 + ((idx * 7) % 22),
          });
        }
        idx += 1;
      }
    } else if (trackId === 'track.strings') {
      const lines = [
        [69, 74],
        [67, 72],
        [65, 70],
        [69, 76],
      ];
      let idx = 0;
      for (let t = clip.startTick; t + 2880 <= clip.endTick; t += 2880) {
        for (const pitch of lines[idx % lines.length]) {
          notes.push({
            startTick: t,
            durationTick: 2720,
            pitch,
            velocity: 82 + ((idx * 8) % 24),
          });
        }
        idx += 1;
      }
    } else {
      const melody = [74, 76, 77, 81, 79, 77, 76, 74];
      let idx = 0;
      for (let t = clip.startTick; t + 720 <= clip.endTick; t += 720) {
        notes.push({
          startTick: t,
          durationTick: 600,
          pitch: melody[idx % melody.length],
          velocity: 80 + ((idx * 10) % 28),
        });
        idx += 1;
      }
    }
  }
  return notes;
};

const buildPlaybackSnapshot = (source) => ({
  projectId: PROJECT_ID,
  revision: source.revision,
  source,
  timeline: {
    schemaVersion: 1,
    totalTicks: TOTAL_TICKS,
    tracks: TRACK_IDS.map((trackId) => ({
      trackId,
      clips: CLIP_LAYOUTS[trackId],
    })),
  },
  compilation: {
    schemaVersion: 1,
    totalTicks: TOTAL_TICKS,
    trackIds: TRACK_IDS,
    tempoMap: [{ tick: 0, bpm: 112 }],
    meterMap: [{ tick: 0, numerator: 4, denominator: 4 }],
    keyMap: [{ tick: 0, tonic: 'D', accidental: '', mode: 'minor' }],
    midiDocument: {
      format: 1,
      ppq: PPQ,
      fileBytes: MIDI_BYTES,
      tracks: TRACK_IDS.map((trackId, index) => ({
        trackId,
        channel: index === 0 ? 9 : index,
        notes: buildTrackNotes(trackId),
      })),
    },
  },
});

const candidateListeners = new Set();
const agentListeners = new Set();
let candidateReady = false;
let candidateSequence = 0;
let activeAgentExecution = null;
let agentExecutionSeq = 0;
const agentSessionSummaries = [
  {
    sessionId: SESSION_ID_1,
    projectId: PROJECT_ID,
    createdAt: '2026-12-12T10:00:00Z',
  },
  {
    sessionId: SESSION_ID_2,
    projectId: PROJECT_ID,
    createdAt: '2026-12-12T11:00:00Z',
  },
];
const agentInitialMessages = [
  {
    role: 'user',
    text: 'Keep the groove tight on Drums and Bass across bars 1–4.',
  },
  {
    role: 'assistant',
    text: 'Locked the drums and bass pocket across bars 1–4 while keeping your Current untouched.',
  },
  {
    role: 'user',
    text: 'Give the Piano chords a warmer voicing in the middle register.',
  },
  {
    role: 'assistant',
    text: 'Shifted the piano voicings closer to middle C for a warmer acoustic balance.',
  },
  {
    role: 'user',
    text: 'Add gentle string swells across bars 2–4 without crowding the guitar.',
  },
  {
    role: 'assistant',
    text: 'Staged a restrained string swell in bars 2–4 so the guitar motif stays clear in front.',
  },
  {
    role: 'user',
    text: 'Add a subtle wind counter-melody entering on bar 3 beat 3.',
  },
  {
    role: 'assistant',
    text: 'Added a soft winds counter-line starting at bar 3 beat 3 that resolves cleanly into bar 4.',
  },
];
let activeSessionId = SESSION_ID_1;
const sessionMessages = new Map([
  [SESSION_ID_1, [...agentInitialMessages]],
  [SESSION_ID_2, []],
]);

const buildCandidateSnapshot = () => ({
  projectId: PROJECT_ID,
  sequence: candidateSequence,
  candidate: candidateReady
    ? {
        candidateId: CANDIDATE_ID,
        projectId: PROJECT_ID,
        baseRevision: REVISION,
        state: 'ready',
      }
    : null,
  task: null,
  candidatePlaybackSnapshot: candidateReady
    ? { candidateId: CANDIDATE_ID, revision: 'cand-rev-0001' }
    : null,
});

const bridge = {
  getServiceSnapshot: async () => ({ core: 'ready', agent: 'ready' }),
  restartService: async () => ({ ok: true }),
  onServiceSnapshot: (listener) => {
    setTimeout(() => listener({ core: 'ready', agent: 'ready' }), 0);
    return () => undefined;
  },
  chooseProjectDirectory: async () => ({
    ok: true,
    cancelled: false,
    path: 'D:\\Projects\\Midnight Sketch',
  }),
  chooseExportPath: async ({ format }) => ({
    ok: true,
    cancelled: false,
    path: `D:\\Exports\\Midnight Sketch.${format}`,
  }),
  dispatchProject: async (command) => {
    if (command.type === 'project.close') {
      return {
        ok: true,
        event: { type: 'project.closed', projectId: PROJECT_ID },
      };
    }
    return {
      ok: true,
      event: {
        type: 'project.opened',
        project: {
          projectId: PROJECT_ID,
          projectPath: command.projectPath || 'D:\\Projects\\Midnight Sketch',
          currentRevision: REVISION,
          state: 'ready',
        },
      },
    };
  },
  switchProject: async ({ projectPath }) => ({
    ok: true,
    event: {
      type: 'project.opened',
      project: {
        projectId: PROJECT_ID,
        projectPath,
        currentRevision: REVISION,
        state: 'ready',
      },
    },
  }),
  dispatchCandidate: async () => ({ ok: true }),
  readCandidateState: async () => ({
    ok: true,
    state: buildCandidateSnapshot(),
  }),
  onCandidateEvent: (listener) => {
    candidateListeners.add(listener);
    return () => candidateListeners.delete(listener);
  },
  readOperationState: async () => ({ ok: true, operation: null }),
  dispatchOperation: async () => ({ ok: true }),
  onOperationEvent: () => () => undefined,
  dispatchAgent: async (command) => {
    if (command.type === 'agent.session.getActive') {
      const session =
        agentSessionSummaries.find((s) => s.sessionId === activeSessionId) ??
        agentSessionSummaries[0];
      return {
        ok: true,
        result: {
          type: 'agent.session.active',
          requestId: command.requestId,
          session,
          messages: [...(sessionMessages.get(session.sessionId) ?? [])],
        },
      };
    }
    if (command.type === 'agent.session.list') {
      return {
        ok: true,
        result: {
          type: 'agent.session.listed',
          requestId: command.requestId,
          sessions: [...agentSessionSummaries],
        },
      };
    }
    if (command.type === 'agent.session.open') {
      const session =
        agentSessionSummaries.find((s) => s.sessionId === command.sessionId) ??
        agentSessionSummaries[0];
      activeSessionId = session.sessionId;
      return {
        ok: true,
        result: {
          type: 'agent.session.opened',
          requestId: command.requestId,
          session,
          messages: [...(sessionMessages.get(session.sessionId) ?? [])],
        },
      };
    }
    if (command.type === 'agent.session.create') {
      const created = {
        sessionId: `00000000-0000-4000-8000-000000000${String(103 + agentSessionSummaries.length)}`,
        projectId: PROJECT_ID,
        createdAt: new Date().toISOString(),
      };
      agentSessionSummaries.push(created);
      sessionMessages.set(created.sessionId, []);
      activeSessionId = created.sessionId;
      return {
        ok: true,
        result: {
          type: 'agent.session.created',
          requestId: command.requestId,
          session: created,
        },
      };
    }
    if (command.type === 'agent.message.send') {
      agentExecutionSeq += 1;
      const executionId = `00000000-0000-4000-8000-0000000009${String(agentExecutionSeq).padStart(2, '0')}`;
      const list = sessionMessages.get(command.sessionId) ?? [];
      list.push({ role: 'user', text: command.text });
      sessionMessages.set(command.sessionId, list);
      activeAgentExecution = {
        projectId: command.projectId,
        sessionId: command.sessionId,
        executionId,
      };
      setTimeout(() => {
        if (
          !activeAgentExecution ||
          activeAgentExecution.executionId !== executionId
        )
          return;
        const steps = [
          {
            callId: 'call-1',
            toolName: 'submitGenerationPlan',
            status: 'succeeded',
            summary: 'Lift guitar melody & warm string swells',
          },
          {
            callId: 'call-2',
            toolName: 'getScopedComposition',
            status: 'succeeded',
            summary: 'Guitar, Strings',
          },
          {
            callId: 'call-3',
            toolName: 'replaceScopedMusic',
            status: 'running',
            summary: 'Guitar, Strings',
          },
        ];
        for (const step of steps) {
          for (const listener of agentListeners) {
            listener({
              type: 'agent.toolStatus',
              projectId: command.projectId,
              sessionId: command.sessionId,
              executionId,
              ...step,
            });
          }
        }
      }, 40);
      return {
        ok: true,
        result: {
          type: 'agent.message.accepted',
          requestId: command.requestId,
          executionId,
        },
      };
    }
    if (command.type === 'agent.execution.cancel') {
      if (activeAgentExecution) {
        const exec = activeAgentExecution;
        activeAgentExecution = null;
        for (const listener of agentListeners) {
          listener({
            type: 'agent.executionCancelled',
            ...exec,
          });
        }
      }
      return {
        ok: true,
        result: {
          type: 'agent.execution.cancelAccepted',
          requestId: command.requestId,
        },
      };
    }
    return { ok: true, result: {} };
  },
  onAgentEvent: (listener) => {
    agentListeners.add(listener);
    return () => agentListeners.delete(listener);
  },
  readCurrentPlayback: async () => null,
  readPlaybackSnapshot: async (_projectId, source) => ({
    ok: true,
    snapshot: buildPlaybackSnapshot(source),
  }),
  prepareCurrentExport: async () => ({ ok: true }),
  writeCurrentExport: async () => ({ ok: true }),
  codexAccount: async () => ({
    status: 'signed-in',
    message: 'Signed in as studio@example.com',
  }),
  readSettings: async () => ({ provider: 'codex' }),
  writeSettings: async () => ({ ok: true }),
};

contextBridge.exposeInMainWorld('agentMusic', bridge);
contextBridge.exposeInMainWorld('__visualAudit', {
  setCandidateReady: (ready) => {
    candidateReady = Boolean(ready);
    candidateSequence += 1;
    const candidate = ready
      ? {
          candidateId: CANDIDATE_ID,
          projectId: PROJECT_ID,
          baseRevision: REVISION,
          state: 'ready',
        }
      : undefined;
    const notification = {
      type: 'candidateState.event',
      protocolVersion: 1,
      projectId: PROJECT_ID,
      event: {
        type: 'candidate.changed',
        requestId: `audit-cand-${candidateSequence}`,
        sequence: candidateSequence,
        ...(candidate === undefined ? {} : { candidate }),
      },
      candidatePlaybackSnapshot: ready
        ? { candidateId: CANDIDATE_ID, revision: 'cand-rev-0001' }
        : null,
    };
    for (const listener of candidateListeners) {
      listener(notification);
    }
  },
  setLiveBuildingDemo: (enabled) => {
    candidateReady = false;
    candidateSequence += 1;
    const snapshot = buildPlaybackSnapshot({
      kind: 'candidate',
      candidateId: CANDIDATE_ID,
      revision: 'draft-2',
    });
    const notification = {
      type: 'candidateState.event',
      protocolVersion: 1,
      projectId: PROJECT_ID,
      event: {
        type: 'candidate.changed',
        requestId: `audit-live-${candidateSequence}`,
        sequence: candidateSequence,
        ...(enabled
          ? {
              candidate: {
                candidateId: CANDIDATE_ID,
                projectId: PROJECT_ID,
                baseRevision: REVISION,
                state: 'active',
              },
            }
          : {}),
      },
      candidatePlaybackSnapshot: null,
      liveDraftPreview: enabled
        ? {
            candidateId: CANDIDATE_ID,
            revision: 'draft-2',
            updatedAt: new Date().toISOString(),
            actionLabel: 'Updated Guitar, Strings',
            changedTrackIds: ['track.guitar', 'track.strings'],
            timeline: snapshot.timeline,
            compilation: snapshot.compilation,
          }
        : null,
    };
    for (const listener of candidateListeners) {
      listener(notification);
    }
  },
  completeAgentTurn: (replyText) => {
    if (!activeAgentExecution) return;
    const exec = activeAgentExecution;
    activeAgentExecution = null;
    const text =
      replyText ||
      'Added a subtle acoustic fingerpicking lift to the guitar track for bars 3–4.';
    const list = sessionMessages.get(exec.sessionId) ?? [];
    list.push({ role: 'assistant', text });
    sessionMessages.set(exec.sessionId, list);
    for (const listener of agentListeners) {
      listener({
        type: 'agent.textDelta',
        ...exec,
        text,
      });
      listener({
        type: 'agent.executionCompleted',
        ...exec,
      });
    }
  },
});
