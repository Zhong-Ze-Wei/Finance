const key = 'finance-expected-workspace';
export const sessionChangeKey = 'finance-session-change';
export const sessionChangedEvent = 'observer:workspace-changed';
let workspace:string|null = null;
try { workspace=sessionStorage.getItem(key); } catch { /* Storage can be unavailable. */ }

export function expectedWorkspace() { return workspace; }

export function setExpectedWorkspace(id: string|null) {
  workspace=id;
  try {
    if(id)sessionStorage.setItem(key,id);
    else sessionStorage.removeItem(key);
  } catch { /* The current page still remembers the validated identity. */ }
}

export function workspacePreference(key: string, id = workspace) {
  return id && id!=='owner' ? `${key}:${id}` : key;
}

export function announceSessionChange() {
  forgetWorkspaceHint();
  try { localStorage.setItem(sessionChangeKey,crypto.randomUUID()); } catch { /* Requests still validate their expected workspace. */ }
}

export function forgetWorkspaceHint() {
  try { sessionStorage.removeItem(key); } catch { /* Reload still clears the in-memory workspace. */ }
}

export function invitationInUrl() {
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  return fragment.get('invite');
}
