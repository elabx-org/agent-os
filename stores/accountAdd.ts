import { proxy } from "valtio";

/**
 * Settings → AI accounts' add flow (Labs' accounts): name it, sign in, done.
 * Kept here, not in the section, because signing in happens in the app's
 * own terminal: Settings closes for it, and the flow is where it was when
 * Settings → AI accounts opens again.
 */
export interface AccountAddState {
  open: boolean;
  step: 1 | 2 | 3;
  /** Made at step 1 (or the signed-out account being signed in again) */
  account: { id: string; label: string } | null;
  /** The sign-in terminal's session id, once opened */
  signInSessionId: string | null;
  /** "Sign in again": no naming step */
  again: boolean;
}

const CLOSED: AccountAddState = {
  open: false,
  step: 1,
  account: null,
  signInSessionId: null,
  again: false,
};

export const accountAddStore = proxy<AccountAddState>({ ...CLOSED });

/** Add account: step 1 */
export function startAddAccount(): void {
  Object.assign(accountAddStore, { ...CLOSED, open: true });
}

/** Sign in again: straight to step 2 for an account that exists */
export function startSignInAgain(account: { id: string; label: string }) {
  Object.assign(accountAddStore, {
    ...CLOSED,
    open: true,
    step: 2,
    account: { id: account.id, label: account.label },
    again: true,
  });
}

export function closeAddAccount(): void {
  Object.assign(accountAddStore, CLOSED);
}
