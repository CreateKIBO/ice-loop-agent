import * as React from "react";
import { accountStore, flushAllDirty } from "../../../data/client";
import { toast } from "../../../components/toast";
import { useAlive } from "./shared";

export const PLATFORM_DIRTY_PREFIX = "platform-draft:";
let navigationPending = false;

export function usePlatformNavigation() {
  const alive = useAlive();
  const [switching, setSwitching] = React.useState(false);
  const switchAfterSaving = React.useCallback(async (next: () => void) => {
    if (navigationPending) return;
    const owner = accountStore.get();
    navigationPending = true;
    setSwitching(true);
    try {
      await flushAllDirty(key => key.startsWith(PLATFORM_DIRTY_PREFIX));
      if (alive.current && accountStore.get() === owner) next();
    } catch (problem) {
      if (alive.current && accountStore.get() === owner)
        toast.error({ title: "当前平台稿尚未保存", detail: (problem as Error).message });
    } finally {
      navigationPending = false;
      if (alive.current) setSwitching(false);
    }
  }, [alive]);
  return { switching, switchAfterSaving };
}
