/*
 * Hooks Steam's play button on a game's library page.
 *
 * Decky only lets us hook the route (/library/app/:appid). Steam's play row
 * (the Play button, stats and the small icon buttons) is rendered several
 * components deeper, by a component Steam doesn't export:
 *
 *   route renderFunc(overview, details) -> app page -> overview panel
 *         -> ... -> play section -> ActionRow
 *
 * Discovery: every component on that path receives the app's `overview` and
 * `details` as props. We wrap each such component we encounter in a rendered
 * tree and look at what it renders, until one renders the ActionRow.
 *
 * Patching: that component also re-renders on its own (state changes), and
 * those renders never pass through our wrappers. So once found, we patch the
 * component itself in place (its forwardRef `render`, or a class's
 * `render`). From then on every render of it gets the button, and the
 * wrappers stop doing work.
 *
 * There we swap Steam's play button for MoonrisePlayButton, which adds the
 * Moonlight hosts to its "Play from" menu (see streamingClients.tsx).
 */
import { basicAppDetailsSectionStylerClasses, findInReactTree, Navigation } from "@decky/ui";
import { routerHook } from "@decky/api";
import { ReactElement, ReactNode } from "react";
import { consumeLaunchNavigation, isMoonriseShortcut, steamAppForShortcut } from "../lib/launcher";
import { isMoonrisePlayButton, MoonrisePlayButton } from "./streamingClients";

const ROUTE = "/library/app/:appid";
const FORWARD_REF = Symbol.for("react.forward_ref");
const MEMO = Symbol.for("react.memo");
/** Safety limit for walking one component's output. */
const MAX_VISITS = 2000;

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyElement = ReactElement<any> & { type: any };

/** Minimal shape of Steam's app overview that we rely on. */
interface AppOverview {
  appid: number;
  display_name: string;
  app_type: number;
}

let active = false;
/** Undo functions for in-place patches of the row-rendering component. */
let unpatchRowOwner: (() => void) | null = null;

const wrappers = new WeakMap<object, unknown>();
const wrapperSet = new WeakSet<object>();
const patchedRenderFuncs = new WeakSet<object>();

function isElement(x: unknown): x is AnyElement {
  return typeof x === "object" && x !== null && "props" in x && "type" in x;
}

function isOverview(x: unknown): x is AppOverview {
  const o = x as AppOverview | null | undefined;
  return typeof o?.appid === "number" && typeof o?.display_name === "string";
}

/** Discovery is only needed until the row-rendering component is patched. */
function discovering(): boolean {
  return active && unpatchRowOwner === null;
}

/** Visit every element in a render output, following `props.children` only. */
function forEachElement(node: ReactNode, visit: (el: AnyElement) => boolean | void): void {
  const stack: unknown[] = [node];
  let visits = 0;
  while (stack.length > 0 && visits++ < MAX_VISITS) {
    const cur = stack.pop();
    if (Array.isArray(cur)) {
      stack.push(...cur);
    } else if (isElement(cur)) {
      if (visit(cur) === true) {
        return;
      }
      stack.push(cur.props?.children);
    }
  }
}

function findActionRow(out: ReactNode): AnyElement | null {
  const rowClass = basicAppDetailsSectionStylerClasses.ActionRow;
  let row: AnyElement | null = null;
  forEachElement(out, (el) => {
    if (typeof el.props?.className === "string" && el.props.className.includes(rowClass)) {
      row = el;
      return true;
    }
    return false;
  });
  return row;
}

/**
 * Swap Steam's play button (the element with the streaming selector, inside
 * the ActionRow's play panel) for our wrapper around it.
 */
function injectButton(out: ReactNode, overview: unknown): void {
  if (!active || !isOverview(overview)) {
    return;
  }
  const row = findActionRow(out);
  if (row === null) {
    return;
  }

  forEachElement(row.props.children, (el) => {
    const children = el.props?.children;
    if (!Array.isArray(children)) {
      return false;
    }
    const index = children.findIndex((c) => c?.props?.bShowStreamingSelector === true);
    if (index < 0) {
      return false;
    }
    const button = children[index];
    // Skip buttons already wrapped, also by an earlier copy of the plugin.
    if (!isMoonrisePlayButton(button.type)) {
      // In React 19 `ref` is a regular prop, so spreading props keeps it.
      children[index] = <MoonrisePlayButton key={button.key ?? undefined} {...button.props} inner={button.type} />;
    }
    return true;
  });
}

/**
 * Marks a render function we patched and keeps the one it replaced. Global
 * (Symbol.for), so a reloaded copy of the plugin recognizes patches left by
 * an earlier copy (e.g. one that crashed before it could clean up) and
 * replaces them instead of stacking on top.
 */
const ORIGINAL_RENDER = Symbol.for("moonrise.originalRender");

/** Replace `holder[key]` with a render that injects; returns an undo function. */
function patchRender(holder: any, key: "render", patch: (original: any) => any): () => void {
  const current = holder[key];
  const original = current?.[ORIGINAL_RENDER] ?? current;
  const patched = patch(original);
  patched[ORIGINAL_RENDER] = original;
  holder[key] = patched;
  return () => {
    if (holder[key] === patched) {
      holder[key] = original;
    }
  };
}

/** Patch the component that renders the ActionRow in place. */
function patchRowOwner(type: any): boolean {
  if (type?.$$typeof === MEMO) {
    return patchRowOwner(type.type);
  }

  if (type?.$$typeof === FORWARD_REF && typeof type.render === "function") {
    unpatchRowOwner = patchRender(type, "render", (original) => function (this: unknown, props: any, ref: any) {
      const out = original.call(this, props, ref);
      injectButton(out, props?.overview);
      return out;
    });
    return true;
  }

  if (typeof type === "function" && type.prototype?.isReactComponent) {
    unpatchRowOwner = patchRender(type.prototype, "render", (original) => function (this: any) {
      const out = original.call(this);
      injectButton(out, this.props?.overview);
      return out;
    });
    return true;
  }

  // Plain function components can't be patched in place.
  return false;
}

/**
 * Look at one component's render output (discovery). If it renders the
 * ActionRow, patch that component; otherwise wrap the components in it that
 * carry the app overview so we get to look at their output too.
 */
function processOutput(out: ReactNode, props: any, ownerType: any): ReactNode {
  if (!discovering() || !isOverview(props?.overview)) {
    return out;
  }

  if (findActionRow(out) !== null) {
    if (!patchRowOwner(ownerType)) {
      console.warn("[Moonrise] Play row is rendered by a component that can't be patched in place.");
    }
    injectButton(out, props.overview);
    return out;
  }

  forEachElement(out, (el) => {
    if (isOverview(el.props?.overview) && el.props?.details != null) {
      wrapElement(el);
    }
  });
  return out;
}

/** Return a wrapper for a component type that post-processes its output. */
function wrapType(type: any): any {
  const cached = wrappers.get(type);
  if (cached !== undefined) {
    return cached;
  }

  let wrapper: any = null;
  if (typeof type === "function" && type.prototype?.isReactComponent) {
    wrapper = class extends type {
      render() {
        return processOutput(super.render(), (this as any).props, type);
      }
    };
    Object.defineProperty(wrapper, "name", { value: type.name });
  } else if (typeof type === "function") {
    wrapper = function MoonriseWrapped(props: any, ref: any) {
      return processOutput(type(props, ref), props, type);
    };
    Object.assign(wrapper, type);
  } else if (type?.$$typeof === FORWARD_REF && typeof type.render === "function") {
    wrapper = {
      ...type,
      // Call through `type.render` so an in-place patch of it applies too.
      render: (props: any, ref: any) => processOutput(type.render(props, ref), props, type),
    };
  } else if (type?.$$typeof === MEMO) {
    const inner = wrapType(type.type);
    if (inner !== null) {
      wrapper = { ...type, type: inner };
    }
  }

  if (wrapper !== null) {
    wrappers.set(type, wrapper);
    wrapperSet.add(wrapper);
  }
  return wrapper;
}

function wrapElement(el: AnyElement): void {
  if (typeof el.type === "string" || wrapperSet.has(el.type)) {
    return;
  }
  const wrapper = wrapType(el.type);
  if (wrapper !== null) {
    el.type = wrapper;
  }
}

/** Wrap every element in `node` that carries the app overview. */
function wrapOverviewElements(node: ReactNode): void {
  forEachElement(node, (el) => {
    if (isOverview(el.props?.overview)) {
      wrapElement(el);
    }
  });
}

/**
 * Moonrise shortcuts are hidden. Steam still opens a shortcut's page when it
 * starts one (it does that for every game it launches); show the page of the
 * Steam game it belongs to instead. Returns the overview and details to
 * render with.
 */
function redirectShortcutPage(overview: any, details: any): [any, any] {
  const shortcutId = Number(overview?.appid);
  const steamAppId = steamAppForShortcut(shortcutId);
  if (steamAppId === null) {
    if (isMoonriseShortcut(shortcutId) && consumeLaunchNavigation(shortcutId)) {
      // Streaming a host app without a Steam game: there's no game page to
      // show, so just go back to where the stream was started from.
      setTimeout(() => Navigation.NavigateBack(), 0);
    }
    return [overview, details];
  }
  const steamOverview = appStore.GetAppOverviewByAppID(steamAppId);
  const steamDetails = appDetailsStore.GetAppDetails(steamAppId);
  if (!steamOverview || !steamDetails) {
    return [overview, details];
  }
  if (consumeLaunchNavigation(shortcutId)) {
    // Steam pushed this page because we launched; drop it from history.
    setTimeout(() => Navigation.NavigateBack(), 0);
  }
  return [steamOverview, steamDetails];
}

/** Register the patch. Returns a function that removes it. */
export function patchGamePage(): () => void {
  active = true;
  const routePatch = routerHook.addPatch(ROUTE, (routeProps: any) => {
    // The route's child element gets `renderFunc(overview, details)`, which
    // its loader calls to draw the page once the app's data is available.
    const holder = findInReactTree(routeProps, (x: any) => typeof x?.renderFunc === "function");
    if (holder && !patchedRenderFuncs.has(holder.renderFunc)) {
      const original = holder.renderFunc;
      const patched = function (this: unknown, overview: any, details: any, ...rest: unknown[]) {
        if (!active) {
          return original.call(this, overview, details, ...rest);
        }
        const [o, d] = redirectShortcutPage(overview, details);
        const out = original.call(this, o, d, ...rest);
        if (discovering()) {
          wrapOverviewElements(out);
        }
        return out;
      };
      holder.renderFunc = patched;
      patchedRenderFuncs.add(patched);
    }
    return routeProps;
  });

  return () => {
    active = false;
    unpatchRowOwner?.();
    unpatchRowOwner = null;
    routerHook.removePatch(ROUTE, routePatch);
  };
}
