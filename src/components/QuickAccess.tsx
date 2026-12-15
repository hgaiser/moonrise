import { DialogButton, DropdownItem, Focusable, Navigation, PanelSection, PanelSectionRow } from "@decky/ui";
import { callable, toaster } from "@decky/api";
import { FC, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { chosenClient, ClientId, hasBothClients, installedClients, parseEntryKey, refreshClients, setChosenClient, subscribeClients } from "../lib/client";
import { getAllHosts, Host, normalizeName, subscribeHosts } from "../lib/hosts";
import { launchStream } from "../lib/launcher";
import { getSelectedHost, subscribeSelection } from "../lib/selection";
import { MoonIcon } from "./MoonIcon";

const getBoxart = callable<[hostUuid: string, appId: number], string | null>("get_boxart");

/** Steam's app type for non-Steam shortcuts; those are never match targets. */
const APP_TYPE_SHORTCUT = 0x40000000;
/** Steam's UI origin; cached library art paths are relative to it. */
const STEAM_UI_ORIGIN = "https://steamloopback.host";

interface SteamGame {
  appid: number;
  name: string;
  /** Cover art URLs, best first. */
  covers: string[];
}

interface Tile {
  key: string;
  /** The app's name on the host. */
  name: string;
  hostAppId: number;
  game?: SteamGame;
}

/** Normalized name -> Steam game in the library. */
function steamLibraryIndex(): Map<string, SteamGame> {
  const index = new Map<string, SteamGame>();
  for (const app of appStore.allApps as any[]) {
    if (app.app_type === APP_TYPE_SHORTCUT) {
      continue;
    }
    const key = normalizeName(app.display_name ?? "");
    if (key === "" || index.has(key)) {
      continue;
    }
    const covers: string[] = [];
    try {
      for (const url of (appStore as any).GetCachedVerticalCapsuleURL(app) ?? []) {
        covers.push(url.startsWith("/") ? STEAM_UI_ORIGIN + url : url);
      }
      const online = (appStore as any).GetVerticalCapsuleURLForApp(app);
      if (online) {
        covers.push(online);
      }
    } catch {
      // No art; the tile shows the name instead.
    }
    index.set(key, { appid: app.appid, name: app.display_name, covers });
  }
  return index;
}

function streamHostApp(host: Host, tile: Tile): void {
  Navigation.CloseSideMenus();
  launchStream(null, tile.name, {
    hostUuid: host.uuid,
    hostName: host.name,
    address: host.address,
    appName: tile.name,
  }).catch((e) => {
    console.error("[Moonrise] Launch failed", e);
    toaster.toast({
      title: "Moonrise",
      body: `Couldn't stream ${tile.name}: ${e instanceof Error ? e.message : String(e)}`,
      icon: <MoonIcon />,
    });
  });
}

const STYLES = `
.moonrise-sticky {
  position: sticky; z-index: 4; padding: 8px 0 6px;
  background: rgb(14, 20, 27); box-shadow: 0 8px 8px -4px rgb(14, 20, 27);
}
.moonrise-host-header { display: flex; align-items: center; gap: 8px; }
.moonrise-status-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
.moonrise-status-dot.online { background: #59bf40; box-shadow: 0 0 6px #59bf40aa; }
.moonrise-status-dot.offline { background: #6b7280; }
.moonrise-host-name { font-size: 16px; font-weight: 600; color: #fff; }
.moonrise-host-meta { font-size: 12px; color: #8b929a; margin-left: auto; }
.moonrise-subheading {
  font-size: 11px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase;
  color: #8b929a; padding-top: 6px;
}
.moonrise-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; padding: 8px 0 4px; }
.moonrise-tile {
  position: relative; aspect-ratio: 2 / 3; border-radius: 4px; overflow: hidden;
  background: linear-gradient(160deg, #2a3f5a, #1b2838);
  box-shadow: 0 2px 6px #0008;
  transition: transform 120ms ease, box-shadow 120ms ease, filter 120ms ease;
}
.moonrise-tile img { width: 100%; height: 100%; object-fit: cover; display: block; }
.moonrise-tile.gpfocus { transform: scale(1.06); box-shadow: 0 0 0 2px #fff, 0 6px 16px #000c; z-index: 1; }
.moonrise-tile.other { background: linear-gradient(160deg, #3b2f5c, #1b2838); filter: brightness(0.8); }
.moonrise-tile.other.gpfocus { filter: none; }
.moonrise-tile-placeholder {
  position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
  color: #ffffff30; padding-bottom: 20%;
}
.moonrise-tile-name {
  position: absolute; inset: auto 0 0 0; padding: 18px 6px 6px; font-size: 11px; line-height: 1.2;
  color: #fff; background: linear-gradient(transparent, #000c); text-shadow: 0 1px 2px #000;
}
.moonrise-tile-badge {
  position: absolute; top: 4px; right: 4px; width: 20px; height: 20px; border-radius: 50%;
  display: flex; align-items: center; justify-content: center; font-size: 12px;
  color: #fff; background: #1a9fff; box-shadow: 0 1px 4px #000a;
}
.moonrise-caption { min-height: 18px; font-size: 13px; color: #dcdedf; padding-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.moonrise-dim { color: #8b929a; }
`;

/** Cover art with fallbacks; falls back to the name when no image loads. */
const Cover: FC<{ urls: string[]; name: string }> = ({ urls, name }) => {
  const [index, setIndex] = useState(0);
  if (index >= urls.length) {
    return <div className="moonrise-tile-name">{name}</div>;
  }
  return <img src={urls[index]} alt={name} loading="lazy" onError={() => setIndex((i) => i + 1)} />;
};

/** Host box art from Moonlight's cache, for apps that aren't in the Steam library. */
const HostCover: FC<{ hostUuid: string; appId: number; name: string }> = ({ hostUuid, appId, name }) => {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    getBoxart(hostUuid, appId).then((u) => !cancelled && setUrl(u)).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [hostUuid, appId]);
  return (
    <>
      {url
        ? <img src={url} alt={name} />
        : <div className="moonrise-tile-placeholder"><MoonIcon size="40%" /></div>}
      <div className="moonrise-tile-name">{name}</div>
    </>
  );
};

/** Space kept between the sticky header and a focused tile. */
const FOCUS_GAP = 8;

/**
 * If a focused tile still ends up underneath the sticky header, scroll up
 * by the overlap.
 */
function keepClearOfStickyHeader(tile: HTMLElement): void {
  const check = () => {
    // The host section is the nearest ancestor holding the sticky header.
    let section = tile.parentElement;
    while (section && !section.querySelector(":scope > .moonrise-sticky")) {
      section = section.parentElement;
    }
    const header = section?.querySelector<HTMLElement>(":scope > .moonrise-sticky");
    let scroller = tile.parentElement;
    while (scroller && getComputedStyle(scroller).overflowY !== "auto") {
      scroller = scroller.parentElement;
    }
    if (!header || !scroller) {
      return;
    }
    // Only when actually covered; Steam's own scroll leaves a small gap.
    const overlap = header.getBoundingClientRect().bottom - tile.getBoundingClientRect().top;
    if (overlap > 0) {
      scroller.scrollTop -= overlap + FOCUS_GAP;
    }
  };
  // Normally not needed (see scroll-padding in useStickyTop); a fallback in
  // case Steam scrolled without it. Runs after Steam's scroll animation.
  setTimeout(check, 400);
}

const TileGrid: FC<{ host: Host; tiles: Tile[]; onFocus: (tile: Tile) => void }> = ({ host, tiles, onFocus }) => (
  <Focusable className="moonrise-grid">
    {tiles.map((tile) => {
      const selected = tile.game !== undefined && parseEntryKey(getSelectedHost(tile.game.appid) ?? "").hostUuid === host.uuid;
      return (
        <Focusable
          key={tile.key}
          className={`moonrise-tile${tile.game ? "" : " other"}`}
          noFocusRing
          onGamepadFocus={(e) => {
            onFocus(tile);
            keepClearOfStickyHeader(e.currentTarget as HTMLElement);
          }}
          onActivate={() => {
            if (tile.game) {
              Navigation.Navigate(`/library/app/${tile.game.appid}`);
              Navigation.CloseSideMenus();
            } else {
              streamHostApp(host, tile);
            }
          }}
        >
          {tile.game
            ? <Cover urls={tile.game.covers} name={tile.game.name} />
            : <HostCover hostUuid={host.uuid} appId={tile.hostAppId} name={tile.name} />}
          {selected && <div className="moonrise-tile-badge"><MoonIcon /></div>}
        </Focusable>
      );
    })}
  </Focusable>
);

/** Fallback height of Decky's title bar, which is sticky at the top of the panel. */
const TITLE_BAR_HEIGHT = 40;

/**
 * Where our sticky header should stick: just below Decky's own sticky title
 * bar, which sits at the top of the same scroll container.
 *
 * Also tells Steam how much of the scroll container's top is covered (title
 * bar + our header): Steam's gamepad navigation reads the container's
 * `scroll-padding-top` when scrolling a focused element into view, so tiles
 * stop below the header in one smooth scroll.
 */
function useStickyTop(): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [top, setTop] = useState(TITLE_BAR_HEIGHT);
  useLayoutEffect(() => {
    const el = ref.current;
    let scroller = el?.parentElement ?? null;
    while (scroller && getComputedStyle(scroller).overflowY !== "auto") {
      scroller = scroller.parentElement;
    }
    if (!el || !scroller) {
      return;
    }
    const titleBar = [...scroller.querySelectorAll<HTMLElement>("*")].find((e) =>
      !e.classList.contains("moonrise-sticky") && getComputedStyle(e).position === "sticky");
    const titleHeight = titleBar ? titleBar.getBoundingClientRect().height : TITLE_BAR_HEIGHT;
    setTop(titleHeight);

    const previous = scroller.style.scrollPaddingTop;
    scroller.style.scrollPaddingTop = `${titleHeight + el.getBoundingClientRect().height + FOCUS_GAP}px`;
    return () => {
      scroller.style.scrollPaddingTop = previous;
    };
  }, []);
  return [ref, top];
}

const HostSection: FC<{ host: Host; library: Map<string, SteamGame> }> = ({ host, library }) => {
  useSyncExternalStore(subscribeSelection, () => 0); // re-render on selection changes
  const [focused, setFocused] = useState<Tile | null>(null);
  const [stickyRef, stickyTop] = useStickyTop();

  const [games, others] = useMemo(() => {
    const all: Tile[] = host.apps.map((app) => ({
      key: `${app.id}`,
      name: app.name,
      hostAppId: app.id,
      game: library.get(normalizeName(app.name)),
    }));
    const byName = (a: Tile, b: Tile) => a.name.localeCompare(b.name);
    return [all.filter((t) => t.game).sort(byName), all.filter((t) => !t.game).sort(byName)];
  }, [host, library]);

  return (
    <PanelSection>
      {/* Direct child of the section (not in a row), so it stays stuck while
          scrolling through this host's apps. */}
      <div className="moonrise-sticky" ref={stickyRef} style={{ top: stickyTop }}>
        <div className="moonrise-host-header">
          <div className={`moonrise-status-dot ${host.online ? "online" : "offline"}`} />
          <div className="moonrise-host-name">{host.name}</div>
          <div className="moonrise-host-meta">{host.online ? "online" : "offline"}</div>
        </div>
        <div className="moonrise-caption">
          {focused
            ? focused.game
              ? <>{focused.game.name} <span className="moonrise-dim">· open in library</span></>
              : <>{focused.name} <span className="moonrise-dim">· stream</span></>
            : host.online
              ? <span className="moonrise-dim">{games.length} games in your Steam library</span>
              : <span className="moonrise-dim">Showing the app list Moonlight saved last time.</span>}
        </div>
      </div>
      {games.length > 0 && (
        <PanelSectionRow>
          <TileGrid host={host} tiles={games} onFocus={setFocused} />
        </PanelSectionRow>
      )}
      {others.length > 0 && (
        <>
          <PanelSectionRow>
            <div className="moonrise-subheading">Other apps</div>
          </PanelSectionRow>
          <PanelSectionRow>
            <TileGrid host={host} tiles={others} onFocus={setFocused} />
          </PanelSectionRow>
        </>
      )}
    </PanelSection>
  );
};

/** Moonlight / Nightjar switch; shown only when both are installed. */
const ClientPicker: FC = () => {
  const clients = useSyncExternalStore(subscribeClients, installedClients);
  const [selected, setSelected] = useState<ClientId>(chosenClient);
  useEffect(() => {
    refreshClients().catch((e) => console.error("[Moonrise] Couldn't list clients", e));
  }, []);
  if (!hasBothClients()) {
    return null;
  }
  return (
    <PanelSection title="Streaming client">
      <PanelSectionRow>
        <DropdownItem
          label="Stream with"
          description="Nightjar pairs separately from Moonlight: pair each host in Nightjar too."
          rgOptions={clients.map((c) => ({ data: c.id, label: c.name }))}
          selectedOption={selected}
          onChange={(option) => {
            setSelected(option.data);
            setChosenClient(option.data);
          }}
        />
      </PanelSectionRow>
    </PanelSection>
  );
};

export const QuickAccess: FC<{ onRefresh: () => Promise<void> }> = ({ onRefresh }) => {
  const hosts = useSyncExternalStore(subscribeHosts, getAllHosts);
  const [refreshing, setRefreshing] = useState(false);
  // Rebuilt when the hosts change; the library rarely changes while the panel is open.
  const library = useMemo(steamLibraryIndex, [hosts]);

  return (
    <>
      <style>{STYLES}</style>
      {hosts.length === 0 && (
        <PanelSection>
          <PanelSectionRow>No paired Moonlight hosts found. Pair a host in Moonlight first.</PanelSectionRow>
        </PanelSection>
      )}
      <ClientPicker />
      {hosts.map((host) => <HostSection key={host.uuid} host={host} library={library} />)}
      <PanelSection>
        <PanelSectionRow>
          <DialogButton
            disabled={refreshing}
            onClick={() => {
              setRefreshing(true);
              onRefresh().finally(() => setRefreshing(false));
            }}
          >
            {refreshing ? "Refreshing…" : "Refresh app lists"}
          </DialogButton>
        </PanelSectionRow>
      </PanelSection>
    </>
  );
};
