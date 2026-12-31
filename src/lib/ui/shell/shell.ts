import type { ToastKind } from "../toast.svelte.ts";

/** What the (app) layout's load returns as `data.shell`. */
export interface Shell {
  firstName: string;
  isStaff: boolean;
  openSuggestions: number;
  /** The user's invite link, shared by "Freunde einladen"; null: the link opens the settings' invite box. */
  inviteUrl: string | null;
  helpUrl: string;
  /** Notices from the previous request (flash cookie), shown once as toasts. */
  flash: readonly { text: string; kind: ToastKind }[];
}

/** What the (public) layout's load returns as `data.site`. */
export interface Site {
  /** The website (open job search, docs), without a trailing slash. */
  publicSiteUrl: string;
  /** This app's own address, for canonical links. */
  appSiteUrl: string;
  signedIn: boolean;
}
