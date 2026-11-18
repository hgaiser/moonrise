import { ButtonItem, PanelSection, PanelSectionRow, staticClasses } from "@decky/ui";
import { definePlugin, toaster } from "@decky/api";
import { useState, useSyncExternalStore } from "react";
import { MoonIcon } from "./components/MoonIcon";
import { getAllHosts, getStreamTargets, refreshHosts, subscribeHosts } from "./lib/hosts";
import { launchStream, migrateLegacyShortcuts } from "./lib/launcher";
import { loadSettings } from "./lib/settings";
import { syncLocalPlayTimesOnUpdates } from "./lib/recentPlay";
import { patchGamePage } from "./patches/gamePage";
import { interceptClientCalls } from "./patches/streamingClients";

/** How often host app lists are refreshed in the background. */
const REFRESH_INTERVAL_MS = 10 * 60 * 1000;

function refresh(): Promise<void> {
  return refreshHosts().catch((e) => {
    console.error("[Moonrise] Failed to load hosts", e);
    toaster.toast({ title: "Moonrise", body: "Couldn't load Moonlight hosts.", icon: <MoonIcon /> });
  });
}

const QuickAccess = () => {
  const hosts = useSyncExternalStore(subscribeHosts, getAllHosts);
  const [refreshing, setRefreshing] = useState(false);

  return (
    <PanelSection title="Hosts">
      {hosts.length === 0 && <PanelSectionRow>No paired Moonlight hosts found.</PanelSectionRow>}
      {hosts.map((h) => (
        <PanelSectionRow key={h.uuid}>
          {h.name}: {h.online ? "online" : "offline (cached list)"}, {h.apps.length} apps
        </PanelSectionRow>
      ))}
      <PanelSectionRow>
        <ButtonItem
          layout="below"
          disabled={refreshing}
          onClick={() => {
            setRefreshing(true);
            refresh().finally(() => setRefreshing(false));
          }}
        >
          Refresh
        </ButtonItem>
      </PanelSectionRow>
    </PanelSection>
  );
};

/**
 * Start one feature. A feature that fails to start (e.g. after a Steam update
 * changed something it relies on) is logged and skipped, so the others still
 * work.
 */
function start(name: string, feature: () => () => void): () => void {
  try {
    return feature();
  } catch (e) {
    console.error(`[Moonrise] Couldn't start ${name}`, e);
    return () => {};
  }
}

function onStream(appId: number, hostUuid: string): void {
  const name = appStore.GetAppOverviewByAppID(appId)?.display_name ?? String(appId);
  const target = getStreamTargets(name).find((t) => t.hostUuid === hostUuid);
  const fail = (reason: string) =>
    toaster.toast({ title: "Moonrise", body: `Couldn't stream ${name}: ${reason}`, icon: <MoonIcon /> });
  if (!target) {
    fail("the host no longer has this game");
    return;
  }
  launchStream(appId, name, target).catch((e) => {
    console.error("[Moonrise] Launch failed", e);
    fail(e instanceof Error ? e.message : String(e));
  });
}

export default definePlugin(() => {
  let stops: (() => void)[] = [];
  let timer: ReturnType<typeof setInterval> | undefined;
  let dismounted = false;

  // Everything depends on the settings, so load them first.
  loadSettings()
    .then(() => {
      if (dismounted) {
        return;
      }
      stops = [
        start("game page patch", patchGamePage),
        start("Play from entries", () => interceptClientCalls(onStream)),
        start("shortcut migration", () => {
          migrateLegacyShortcuts();
          return () => {};
        }),
        start("play time sync", syncLocalPlayTimesOnUpdates),
      ];
      refresh();
      timer = setInterval(refresh, REFRESH_INTERVAL_MS);
    })
    .catch((e) => {
      console.error("[Moonrise] Couldn't load settings", e);
      toaster.toast({ title: "Moonrise", body: "Couldn't load settings; Moonrise is inactive.", icon: <MoonIcon /> });
    });

  return {
    name: "Moonrise",
    titleView: <div className={staticClasses.Title}>Moonrise</div>,
    content: <QuickAccess />,
    icon: <MoonIcon />,
    onDismount() {
      dismounted = true;
      clearInterval(timer);
      stops.reverse().forEach((stop) => stop());
    },
  };
});
