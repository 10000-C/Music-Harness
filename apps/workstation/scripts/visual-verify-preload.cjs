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
    0x4d, 0x54, 0x68, 0x64, // MThd
    0x00, 0x00, 0x00, 0x06, // length 6
    0x00, 0x01, // format 1
    0x00, 0x01, // 1 track
    (PPQ >> 8) & 0xff, PPQ & 0xff, // PPQ = 960
  ];
  const trackEvents = [
    0x00, 0xff, 0x51, 0x03, 0x08, 0x2a, 0xc3, // Tempo ~112 BPM
    0x00, 0x90, 0x3c, 0x50, // Note On C4 vel 80
    0x8f, 0x00, 0x80, 0x3c, 0x00, // Note Off after 1920 ticks
    0x00, 0xff, 0x2f, 0x00, // End of track
  ];
  const len = trackEvents.length;
  const trackHeader = [
    0x4d, 0x54, 0x72, 0x6b, // MTrk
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
        notes: CLIP_LAYOUTS[trackId].map((clip, clipIdx) => ({
          startTick: clip.startTick,
          durationTick: Math.min(960, clip.endTick - clip.startTick),
          pitch: 48 + index * 4 + clipIdx * 2,
          velocity: 84,
        })),
      })),
    },
  },
});

const candidateListeners = new Set();
const agentListeners = new Set();
let candidateReady = false;
let candidateSequence = 0;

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
    return () => {};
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
  onOperationEvent: () => () => {},
  dispatchAgent: async (command) => {
    if (command.type === 'agent.listSessions') {
      return {
        ok: true,
        result: {
          sessions: [
            {
              sessionId: SESSION_ID_1,
              projectId: PROJECT_ID,
              createdAt: '2026-12-12T10:00:00Z',
              updatedAt: '2026-12-12T10:05:00Z',
            },
            {
              sessionId: SESSION_ID_2,
              projectId: PROJECT_ID,
              createdAt: '2026-12-12T11:00:00Z',
              updatedAt: '2026-12-12T11:05:00Z',
            },
          ],
        },
      };
    }
    if (command.type === 'agent.openSession' || command.type === 'agent.createSession') {
      return {
        ok: true,
        result: {
          session: {
            sessionId: command.sessionId || SESSION_ID_1,
            projectId: PROJECT_ID,
            createdAt: '2026-12-12T10:00:00Z',
            updatedAt: '2026-12-12T10:05:00Z',
          },
          messages: [
            {
              role: 'user',
              text: 'Add warm string swells across bars 2–4 while keeping the bass groove tight.',
            },
            {
              role: 'assistant',
              text: 'I can stage a gentle string swell in bars 2–4 without changing your saved Current. Audition the variation when ready.',
            },
          ],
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
});
