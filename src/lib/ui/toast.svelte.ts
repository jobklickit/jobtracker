// Short confirmations ("Gespeichert") and flash messages go to the shell's toast corner (ToastHost) instead of a line
// in the page. The rules:
// - A passing toast grows in, stays 10 s, then folds away (600 ms); a click folds it at once.
// - A toast with an action ("Aktualisieren", "Rückgängig") stays until its action or × is used.
// - A new toast replaces all passing ones; action toasts stay. Flash messages from a page load are appended.
// The look and the animations are in src/lib/ui/styles/shell.css (.toast); the timers here mirror them so the toast
// leaves the DOM when its animation has hidden it.

export type ToastKind = "success" | "info" | "error" | "warning";

export interface ToastAction {
  label: string;
  run: () => void;
}

export interface Toast {
  id: number;
  text: string;
  kind: ToastKind;
  action?: ToastAction;
  /** Folding away after a click. */
  leaving: boolean;
}

/** A passing toast's time on screen: 10 s, then the 600 ms fold (shell.css `toast-shrink`). */
export const TOAST_LIFETIME = 10_600;
/** The fold after a click (shell.css `toast-fold`). */
export const TOAST_FOLD = 600;

class ToastStore {
  items = $state<Toast[]>([]);
  #serial = 0;
  #timers = new Map<number, ReturnType<typeof setTimeout>>();

  /** A toast from a component: replaces the passing ones, keeps those with an action. */
  show(text: string, kind: ToastKind = "success", action?: ToastAction) {
    for (const item of this.items) if (!item.action) this.#forget(item.id);
    this.items = [...this.items.filter((item) => item.action), this.#create(text, kind, action)];
  }

  /** Flash messages that came with a page load: appended, nothing is replaced. */
  flash(messages: readonly { text: string; kind: ToastKind }[]) {
    if (!messages.length) return;
    this.items = [...this.items, ...messages.map(({ text, kind }) => this.#create(text, kind))];
  }

  /** Folds a toast away (a click on it); it leaves the DOM when the fold has ended. */
  fold(id: number) {
    const item = this.items.find((toast) => toast.id === id);
    if (!item || item.leaving) return;
    item.leaving = true;
    this.#schedule(id, TOAST_FOLD);
  }

  /** Removes a toast at once (its action or × was used). */
  remove(id: number) {
    this.#forget(id);
    this.items = this.items.filter((toast) => toast.id !== id);
  }

  /** Empties the corner (tests). */
  reset() {
    for (const id of this.#timers.keys()) this.#forget(id);
    this.items = [];
  }

  #create(text: string, kind: ToastKind, action?: ToastAction): Toast {
    const toast: Toast = { id: ++this.#serial, text, kind, action, leaving: false };
    if (!action) this.#schedule(toast.id, TOAST_LIFETIME);
    return toast;
  }

  #schedule(id: number, delay: number) {
    this.#forget(id);
    this.#timers.set(
      id,
      setTimeout(() => this.remove(id), delay),
    );
  }

  #forget(id: number) {
    clearTimeout(this.#timers.get(id));
    this.#timers.delete(id);
  }
}

/** The one toast corner of the page. Only the browser adds to it, so server renders never share toasts. */
export const toasts = new ToastStore();

/** Shows a short confirmation in the toast corner. Does nothing during a server render. */
export function toast(text: string, kind: ToastKind = "success", action?: ToastAction) {
  if (typeof window === "undefined") return;
  toasts.show(text, kind, action);
}
