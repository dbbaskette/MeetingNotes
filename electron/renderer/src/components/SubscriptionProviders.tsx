import { useEffect, useState } from 'react';
import { subscriptionNames, subscriptionProviders, type SubscriptionAvailability, type SubscriptionProvider } from '../../../shared/subscription-summary';
import { api } from '../ipc/client';

export function SubscriptionProviders({ choose }: { choose?: (provider: SubscriptionProvider) => void }) {
  const [status, setStatus] = useState<SubscriptionAvailability>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    void Promise.resolve().then(() => api.meetings.subscriptionStatus()).then(result => {
      if (live) setStatus(result);
    }).catch(() => {
      const error = { ready: false, message: 'Check failed. Try again.' };
      if (live) setStatus({ codex: error, claude: error });
    });
    return () => { live = false; };
  }, [attempt]);
  return (
    <div className="space-y-2">
      {subscriptionProviders.map(provider => {
        const result = status?.[provider];
        return (
          <div className="flex items-center gap-3 border border-surface-border rounded-lg p-3" key={provider}>
            <div className="flex-1 min-w-0">
              <div className="font-medium text-sm">{subscriptionNames[provider]}</div>
              <p className="text-xs text-ink-muted break-words select-text">{result?.message ?? 'Checking CLI and sign-in…'}</p>
            </div>
            {choose && <button type="button" disabled={!result?.ready} onClick={() => choose(provider)}
              className="text-xs font-semibold text-brand-indigo disabled:text-ink-muted disabled:opacity-60 rounded-lg px-2 py-1 hover:bg-surface-sunken">
              Use {subscriptionNames[provider]}
            </button>}
          </div>
        );
      })}
      <button type="button" className="text-xs font-medium text-ink-muted hover:text-ink disabled:opacity-50"
        disabled={!status} onClick={() => { setStatus(undefined); setAttempt(n => n + 1); }}>Check again</button>
    </div>
  );
}
