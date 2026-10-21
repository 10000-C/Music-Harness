import { describe, expect, it } from 'vitest';
import { productionEnvironment } from './desktop-driver.js';

describe('production desktop environment', () => {
  it('rejects inherited fake services, dev renderer, and custom Agent entry', () => {
    const env = productionEnvironment('isolated-home', {
      PATH: 'tools',
      ELECTRON_RUN_AS_NODE: '1',
      ELECTRON_RENDERER_URL: 'http://dev',
      AGENT_MUSIC_FAKE_AGENT: '1',
      AGENT_MUSIC_FAKE_SERVICES: '1',
      AGENT_MUSIC_SMOKE: '1',
      AGENT_MUSIC_AGENT_ENTRY: 'fake.js',
    });
    expect(env).toEqual({
      PATH: 'tools',
      AGENT_MUSIC_HOME: 'isolated-home',
      AGENT_MUSIC_DIAGNOSTICS: '1',
    });
  });
});
