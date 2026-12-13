import { ArrowClockwiseIcon } from '@phosphor-icons/react/ArrowClockwise';
import { ArrowSquareOutIcon } from '@phosphor-icons/react/ArrowSquareOut';
import { DesktopTowerIcon } from '@phosphor-icons/react/DesktopTower';
import { EyeIcon } from '@phosphor-icons/react/Eye';
import { EyeClosedIcon } from '@phosphor-icons/react/EyeClosed';
import { PlugsIcon } from '@phosphor-icons/react/Plugs';
import { ShieldCheckIcon } from '@phosphor-icons/react/ShieldCheck';
import { UserCircleIcon } from '@phosphor-icons/react/UserCircle';
import { XIcon } from '@phosphor-icons/react/X';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type {
  AgentSettings,
  CodexAccountAction,
  CodexAccountResult,
  ProviderSettings,
} from '../../shared/settings-bridge.js';

interface SettingsModalProps {
  readonly initialSettings?: ProviderSettings | undefined;
  readonly onSave: (settings: AgentSettings) => Promise<void>;
  readonly onClose: () => void;
  readonly onAccountStatus: (result: CodexAccountResult) => void;
}

const providers = [
  { id: 'codex', label: 'Account', Icon: UserCircleIcon },
  { id: 'custom', label: 'Custom API', Icon: PlugsIcon },
  { id: 'local', label: 'Local Model', Icon: DesktopTowerIcon },
] as const;

const engines = [
  { id: 'ollama', label: 'Ollama' },
  { id: 'lmstudio', label: 'LM Studio' },
] as const;

const pendingLabels = {
  status: 'Checking account…',
  login: 'Waiting for browser sign-in…',
  cancel: 'Cancelling sign-in…',
  logout: 'Signing out…',
};
const statusLabels = {
  'signed-in': 'Signed in',
  'signed-out': 'Signed out',
  error: 'Account unavailable',
};

type AccountState =
  CodexAccountResult | { status: 'pending'; action: CodexAccountAction };

const useCodexAccount = (
  onAccountStatus: SettingsModalProps['onAccountStatus'],
) => {
  const [account, setAccount] = useState<AccountState>({
    status: 'pending',
    action: 'status',
  });
  const active = useRef<{ action: CodexAccountAction } | null>(null);
  const notify = useRef(onAccountStatus);
  useLayoutEffect(() => {
    notify.current = onAccountStatus;
  }, [onAccountStatus]);

  const run = useCallback(async (action: CodexAccountAction) => {
    const request = { action };
    active.current = request;
    setAccount({ status: 'pending', action });
    let result: CodexAccountResult;
    try {
      const bridge = window.agentMusic;
      result = (await bridge?.codexAccount(action)) ?? {
        status: 'error',
        message: 'Account sign-in is available in the desktop app.',
      };
      // The CLI reports an interrupted login as an error, not an account state.
      if (
        bridge &&
        action === 'cancel' &&
        result.status === 'error' &&
        active.current === request
      ) {
        result = await bridge.codexAccount('status');
      }
    } catch {
      result = {
        status: 'error',
        message: 'Could not reach the Codex CLI. Refresh to try again.',
      };
    }
    // A cancel request supersedes the browser login, even if login finishes last.
    if (active.current !== request) return;
    active.current = null;
    setAccount(result);
    notify.current(result);
  }, []);

  useLayoutEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      void run('status');
    });
    return () => {
      window.cancelAnimationFrame(frame);
      if (active.current?.action === 'login') {
        void window.agentMusic?.codexAccount('cancel').catch(() => undefined);
      }
      active.current = null;
    };
  }, [run]);

  return { account, run };
};

const validateEndpoint = (
  baseUrl: string,
  local: boolean,
): string | undefined => {
  if (!/^https?:\/\//i.test(baseUrl) || !URL.canParse(baseUrl)) {
    return 'Enter a complete HTTP or HTTPS base URL.';
  }
  const url = new URL(baseUrl);
  if (url.username || url.password || url.search || url.hash) {
    return 'Remove credentials, query parameters and fragments from the base URL.';
  }
  if (local && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    return 'Local models require a loopback address such as http://127.0.0.1:11434/v1.';
  }
  return undefined;
};

export const SettingsModal = ({
  initialSettings,
  onSave,
  onClose,
  onAccountStatus,
}: SettingsModalProps) => {
  const dialog = useRef<HTMLDialogElement>(null);
  const { account, run } = useCodexAccount(onAccountStatus);
  const [candidateListening, setCandidateListening] = useState(
    initialSettings?.candidateListening ?? true,
  );
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [provider, setProvider] = useState(
    initialSettings?.provider ?? 'codex',
  );
  const [custom, setCustom] = useState(
    initialSettings?.custom ?? {
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-5.4',
    },
  );
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [engine, setEngine] = useState(
    initialSettings?.local?.engine ?? 'ollama',
  );
  const [locals, setLocals] = useState(() => {
    const drafts = {
      ollama: { baseUrl: 'http://127.0.0.1:11434/v1', model: '' },
      lmstudio: { baseUrl: 'http://127.0.0.1:1234/v1', model: '' },
    };
    if (initialSettings?.local)
      drafts[initialSettings.local.engine] = initialSettings.local;
    return drafts;
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    element
      ?.querySelector<HTMLInputElement>('input[name="provider"]:checked')
      ?.focus();
    return () => element?.close();
  }, []);

  const endpoint = provider === 'local' ? locals[engine] : custom;
  const reuseKey = initialSettings?.custom?.baseUrl === custom.baseUrl.trim();
  const pending = account.status === 'pending' ? account.action : null;
  const canSave =
    !saving &&
    (provider !== 'codex' ||
      (account.status === 'signed-in' && !confirmLogout));

  const updateEndpoint = (change: Partial<typeof endpoint>) => {
    if (provider === 'local') {
      setLocals({ ...locals, [engine]: { ...endpoint, ...change } });
    } else {
      if (change.baseUrl !== undefined && change.baseUrl !== custom.baseUrl) {
        setApiKey('');
        setShowKey(false);
      }
      setCustom({ ...custom, ...change });
    }
  };

  const save = async () => {
    if (!canSave) return;
    let settings: AgentSettings;
    if (provider === 'codex') {
      settings = { provider };
    } else {
      const baseUrl = endpoint.baseUrl.trim();
      const model = endpoint.model.trim();
      const problem = validateEndpoint(baseUrl, provider === 'local');
      if (problem) {
        setError(problem);
        return;
      }
      if (!model) {
        setError('Enter a model name.');
        return;
      }
      if (provider === 'custom' && !reuseKey && !apiKey.trim()) {
        setError('Enter an API key for this base URL.');
        return;
      }
      settings =
        provider === 'local'
          ? { provider, engine, baseUrl, model }
          : { provider, apiKey: apiKey.trim(), baseUrl, model };
    }
    setError('');
    setSaving(true);
    try {
      await onSave({ ...settings, candidateListening });
    } catch (reason) {
      setError(
        reason instanceof Error && reason.message
          ? reason.message
          : 'Could not save settings. Try again.',
      );
      setSaving(false);
    }
  };

  return (
    <dialog
      className="settings-dialog"
      ref={dialog}
      aria-labelledby="settings-dialog-title"
      aria-describedby="settings-privacy"
      onKeyDown={(event) => {
        event.stopPropagation();
      }}
      onCancel={(event) => {
        event.preventDefault();
        if (confirmLogout) setConfirmLogout(false);
        else if (!saving) onClose();
      }}
    >
      <form
        className="settings-form"
        autoComplete="off"
        noValidate
        onChange={() => {
          setError('');
        }}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <header className="settings-dialog__header">
          <div>
            <span className="settings-dialog__eyebrow">Workspace settings</span>
            <h2 id="settings-dialog-title">Model provider</h2>
          </div>
          <button
            type="button"
            className="settings-icon"
            aria-label="Close settings"
            disabled={saving}
            onClick={onClose}
          >
            <XIcon size={18} />
          </button>
        </header>
        <fieldset className="settings-form__body" disabled={saving}>
          <div
            className="settings-choices"
            role="radiogroup"
            aria-label="Model provider"
          >
            {providers.map(({ id, label, Icon }) => (
              <label key={id}>
                <input
                  type="radio"
                  name="provider"
                  value={id}
                  checked={provider === id}
                  onChange={() => {
                    setProvider(id);
                    setConfirmLogout(false);
                    setShowKey(false);
                  }}
                />
                <Icon size={22} weight="duotone" aria-hidden="true" />
                {label}
              </label>
            ))}
          </div>

          {provider === 'codex' ? (
            <div className="settings-account">
              <div className="settings-account__header">
                <strong>Codex account</strong>
                <span role="status" data-status={account.status}>
                  {account.status === 'pending'
                    ? pendingLabels[account.action]
                    : statusLabels[account.status]}
                </span>
                <button
                  type="button"
                  className="settings-icon"
                  disabled={pending !== null || confirmLogout}
                  aria-label="Refresh account status"
                  title="Refresh account status"
                  onClick={() => {
                    void run('status');
                  }}
                >
                  <ArrowClockwiseIcon size={16} />
                </button>
              </div>
              {confirmLogout ? (
                <>
                  <p>
                    Sign out of Music Harness now? You’ll need to sign in again
                    to use this account.
                  </p>
                  <div className="settings-account__actions">
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmLogout(false);
                      }}
                    >
                      Stay signed in
                    </button>
                    <button
                      type="button"
                      className="settings-account__danger"
                      onClick={() => {
                        setConfirmLogout(false);
                        void run('logout');
                      }}
                    >
                      Confirm sign out
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <p>
                    Music Harness uses a separate Codex CLI sign-in. It won’t
                    change your terminal account.
                  </p>
                  {account.status !== 'pending' && account.message && (
                    <p
                      role="status"
                      className={
                        account.status === 'error'
                          ? 'settings-form__error'
                          : undefined
                      }
                    >
                      {account.message}
                    </p>
                  )}
                  <div className="settings-account__actions">
                    {pending === 'login' ? (
                      <button
                        type="button"
                        onClick={() => {
                          void run('cancel');
                        }}
                      >
                        Cancel sign-in
                      </button>
                    ) : account.status === 'signed-in' ? (
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmLogout(true);
                        }}
                      >
                        Sign out
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={pending !== null}
                        onClick={() => {
                          void run('login');
                        }}
                      >
                        Sign in with ChatGPT{' '}
                        <ArrowSquareOutIcon size={15} aria-hidden="true" />
                      </button>
                    )}
                    {pending === 'login'
                      ? 'Complete sign-in in your browser.'
                      : !pending &&
                        account.status !== 'signed-in' &&
                        'Opens your browser'}
                  </div>
                </>
              )}
            </div>
          ) : (
            <div className="settings-fields" key={provider}>
              {provider === 'local' && (
                <div
                  className="settings-choices settings-choices--engine"
                  role="radiogroup"
                  aria-label="Local engine"
                >
                  {engines.map(({ id, label }) => (
                    <label key={id}>
                      <input
                        type="radio"
                        name="engine"
                        value={id}
                        checked={engine === id}
                        onChange={() => {
                          setEngine(id);
                        }}
                      />
                      {label}
                    </label>
                  ))}
                </div>
              )}
              <div className="settings-form__field">
                <label htmlFor="setting-base-url">API Base URL</label>
                <input
                  id="setting-base-url"
                  type="url"
                  required
                  spellCheck={false}
                  value={endpoint.baseUrl}
                  onChange={(event) => {
                    updateEndpoint({ baseUrl: event.target.value });
                  }}
                  aria-describedby="settings-endpoint-note"
                />
                <small id="settings-endpoint-note">
                  {provider === 'local' && 'Loopback only. '}Requires the
                  streaming Responses API (/v1/responses).
                </small>
              </div>
              <div className="settings-form__field">
                <label htmlFor="setting-model">Model Name</label>
                <input
                  id="setting-model"
                  type="text"
                  required
                  spellCheck={false}
                  value={endpoint.model}
                  placeholder={
                    provider === 'local'
                      ? 'Model ID from your local server'
                      : 'gpt-5.4'
                  }
                  onChange={(event) => {
                    updateEndpoint({ model: event.target.value });
                  }}
                />
              </div>
              {provider === 'custom' && (
                <div className="settings-form__field">
                  <label htmlFor="setting-api-key">API Key</label>
                  <div className="settings-form__input-with-icon">
                    <input
                      id="setting-api-key"
                      type={showKey ? 'text' : 'password'}
                      required={!reuseKey}
                      value={apiKey}
                      onChange={(event) => {
                        setApiKey(event.target.value);
                      }}
                      placeholder={
                        reuseKey
                          ? 'Leave blank to keep the saved key'
                          : 'Enter a key for this URL'
                      }
                      autoComplete="new-password"
                      spellCheck={false}
                      aria-describedby="settings-key-note"
                    />
                    <button
                      type="button"
                      className="settings-icon"
                      onClick={() => {
                        setShowKey(!showKey);
                      }}
                      aria-label={showKey ? 'Hide API Key' : 'Show API Key'}
                    >
                      {showKey ? (
                        <EyeClosedIcon size={16} />
                      ) : (
                        <EyeIcon size={16} />
                      )}
                    </button>
                  </div>
                  <small id="settings-key-note">
                    {initialSettings?.custom && !reuseKey
                      ? 'The URL changed. Enter a new key for this address.'
                      : 'Keys are stored in local app settings, not in project files.'}
                  </small>
                </div>
              )}
            </div>
          )}
          <label className="settings-dialog__listening">
            <input
              type="checkbox"
              checked={candidateListening}
              onChange={(event) => {
                setCandidateListening(event.currentTarget.checked);
              }}
              aria-describedby="candidate-listening-note"
            />
            <span>
              Allow Current and Candidate listening
              <small id="candidate-listening-note">
                The agent can send saved Current and ready Candidate clips to
                your model provider when it listens. Clips may remain in chat
                history. Applies to future messages in all projects.
              </small>
            </span>
          </label>
          <p className="settings-dialog__privacy" id="settings-privacy">
            <ShieldCheckIcon size={18} aria-hidden="true" />
            If you switch providers, your next message may share existing chat
            history with the new provider.
          </p>
        </fieldset>
        <footer className="settings-dialog__footer">
          {error && (
            <p role="alert" className="settings-form__error">
              {error}
            </p>
          )}
          <div className="settings-dialog__actions">
            <button type="button" disabled={saving} onClick={onClose}>
              Cancel
            </button>
            <button
              type="submit"
              className="primary-action"
              disabled={!canSave}
            >
              {saving ? 'Saving…' : 'Save Changes'}
            </button>
          </div>
        </footer>
      </form>
    </dialog>
  );
};
