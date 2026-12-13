import { expect, it } from 'vitest';
import {
  audioPrompt,
  identifyRecording,
  recordingLibrary,
  selectRecordings,
} from '../src/renderer/core-client/audio-assets.js';

it('mentions the first filename and full content hash for renamed copies, without sending a File', async () => {
  const original = await identifyRecording(new File(['abc'], '原曲.wav'));
  const copy = await identifyRecording(new File(['abc'], 'renamed.wav'));
  const library = recordingLibrary([
    { role: 'assistant', text: 'heard', audioAsset: original.asset },
    { role: 'assistant', text: 'heard', audioAsset: copy.asset },
  ]);
  const selection = selectRecordings(
    library,
    new Set([original.asset.sha256]),
    copy,
  );
  expect(selection).toEqual({
    mentions: [
      {
        name: '原曲.wav',
        sha256:
          'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      },
    ],
  });
  const prompt = audioPrompt('Use the guitar', selection);
  expect(prompt).toContain('原曲.wav');
  expect(prompt).toContain(original.asset.sha256);
  expect(prompt).not.toContain('renamed.wav');
  expect(prompt).toContain('Use the guitar');
});

it('keeps same-name revisions distinct and allows multiple mentions with one new upload', async () => {
  const [one, two, three] = await Promise.all(
    ['a', 'b', 'c'].map((data) =>
      identifyRecording(new File([data], 'loop.mp3')),
    ),
  );
  if (!one || !two || !three) throw new Error('missing fixture');
  const library = recordingLibrary(
    [one, two].map(({ asset }) => ({
      role: 'assistant',
      text: 'done',
      audioAsset: asset,
    })),
  );
  const selection = selectRecordings(library, new Set(library.keys()), three);
  expect(selection.upload?.file).toBe(three.file);
  expect(selection.mentions).toEqual([one.asset, two.asset]);
  const prompt = audioPrompt('compare', selection);
  expect(prompt).toContain(one.asset.sha256);
  expect(prompt).toContain(two.asset.sha256);
  expect(
    selectRecordings(recordingLibrary([]), new Set(library.keys()), one),
  ).toEqual({ mentions: [], upload: one });
});
