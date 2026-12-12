let cached: Promise<ArrayBuffer> | undefined;

export function loadStudioSoundFont(): Promise<ArrayBuffer> {
  cached ??= fetch(new URL('soundfonts/studio.sf3', document.baseURI))
    .then((response) => {
      if (!response.ok) throw new Error('Could not load the studio SoundFont.');
      return response.arrayBuffer();
    })
    .catch((error: unknown) => {
      cached = undefined;
      throw error;
    });
  return cached;
}
