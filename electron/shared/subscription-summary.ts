export const subscriptionProviders = ['codex', 'claude'] as const;
export type SubscriptionProvider = typeof subscriptionProviders[number];
export const subscriptionNames = { codex: 'Codex', claude: 'Claude Code' } as const;
export type SubscriptionStatus = { ready: boolean; message: string };
export type SubscriptionAvailability = Record<SubscriptionProvider, SubscriptionStatus>;
