export const themes = ['midnight', 'paper', 'forest'] as const;
export type ThemeId = typeof themes[number];

export type AccountViewer = {
  id: string;
  login: string | null;
  role: 'owner' | 'member';
  theme: ThemeId | null;
};

export type ManagedAccount = {
  id: string;
  login: string;
  status: 'invited' | 'active' | 'disabled';
  createdAt: string;
  inviteExpiresAt?: string;
  version: number;
};

export type AccountInvitation = { member: ManagedAccount; code: string; expiresAt: string };

export type AlertIntegration = { id:string; name:string; createdAt:string; updatedAt:string; version:number };
export type IssuedAlertIntegration = { integration:AlertIntegration; token:string };
