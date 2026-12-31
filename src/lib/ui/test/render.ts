// Mounts a component into the test page (happy-dom) the way the browser would, and unmounts it after the test.
import { createRawSnippet, flushSync, mount, unmount, type Component, type Snippet } from "svelte";

const mounted: Record<string, unknown>[] = [];

export function render<Props extends Record<string, unknown>>(component: Component<Props>, props: Props) {
  const target = document.createElement("main");
  document.body.append(target);
  const instance = mount(component, { target, props });
  mounted.push(instance);
  flushSync();
  return { target, instance };
}

export function cleanup() {
  for (const instance of mounted.splice(0)) void unmount(instance);
}

/** A snippet that renders fixed HTML (one root element), for snippet props. */
export function html(markup: string): Snippet {
  return createRawSnippet(() => ({ render: () => markup }));
}

/** The element matching `selector`; fails the test when there is none. */
export function find<E extends Element = HTMLElement>(selector: string, root: ParentNode = document): E {
  const element = root.querySelector<E>(selector);
  if (!element) throw new Error(`Nothing matches ${selector}`);
  return element;
}

export function all<E extends Element = HTMLElement>(selector: string, root: ParentNode = document): E[] {
  return [...root.querySelectorAll<E>(selector)];
}

/** Dispatches a keydown on `target` and applies the resulting state changes. */
export function press(target: Element, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  flushSync();
  return event;
}
