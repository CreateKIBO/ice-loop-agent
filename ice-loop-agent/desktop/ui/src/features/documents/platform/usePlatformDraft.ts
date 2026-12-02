import * as React from "react";
import { accountStore, dirtyStore, registerDirtyFlush } from "../../../data/client";
import { toast } from "../../../components/toast";
import { docRpc } from "../documentsApi";
import { fieldsOf, sameField, sameFields, selectFields, useAlive, type Fields } from "./shared";
import type { PlatformDraft, SaveResult } from "./api";
import type { WorkingCopy } from "./ConflictReview";
import { PLATFORM_DIRTY_PREFIX } from "./usePlatformNavigation";
import { readWorkingCopy, storeWorkingCopy } from "./workingCopySession";

// Renderer memory handles in-flight saves. The window session also survives a reload.
const pending = new Map<string, WorkingCopy>();
const writes = new Map<string, Promise<void>>();
function remember(key: string, work?: WorkingCopy) {
  if (work) pending.set(key, work);
  else pending.delete(key);
  storeWorkingCopy(key, work);
}

const reviewMessage = "请先核对平台稿修改，再继续操作。";

export function usePlatformDraft(draftId: string, here: () => boolean) {
  const [owner] = React.useState(() => accountStore.get());
  const key = JSON.stringify([owner, draftId]);
  const dirtyKey = PLATFORM_DIRTY_PREFIX + key;
  const alive = useAlive();
  const active = React.useCallback(() => alive.current && here() && owner === accountStore.get(), [alive, here, owner]);
  const [draft, setDraft] = React.useState<PlatformDraft | null>(null);
  const [local, setLocal] = React.useState<Fields | null>(null);
  const [review, setReview] = React.useState<WorkingCopy | null>(null);
  const [error, setError] = React.useState<unknown>(null);
  const [saving, setSaving] = React.useState(false);
  const current = React.useRef<PlatformDraft | null>(null);
  const reviewing = React.useRef(false);
  const timer = React.useRef<number | null>(null);
  const inflight = React.useRef<Promise<void> | null>(null);

  const show = React.useCallback((value: PlatformDraft, work?: WorkingCopy, compare = false) => {
    current.current = value;
    reviewing.current = compare;
    if (compare && timer.current !== null) { window.clearTimeout(timer.current); timer.current = null; }
    if (work) dirtyStore.markDirty(dirtyKey);
    else dirtyStore.markClean(dirtyKey);
    setDraft(value); setLocal(work?.local ?? fieldsOf(value)); setReview(compare && work ? work : null);
  }, [dirtyKey]);
  const accept = React.useCallback((value: PlatformDraft) => {
    if (!active() || (current.current && current.current.revision > value.revision)) return;
    const cached = pending.get(key);
    let work = cached ?? readWorkingCopy(key);
    const saved = fieldsOf(value);
    // A reload can lose the response after the exact submitted snapshot commits.
    // Only rebase when the next revision contains all of that snapshot.
    if (!cached && work?.submitted && value.revision === work.revision + 1 && sameFields(work.submitted, saved)) {
      work = {base:saved, revision:value.revision, local:work.local};
      remember(key, work);
    }
    if (work && !sameFields(work.local, saved)) {
      if (!cached) pending.set(key, work);
      show(value, work, !cached || reviewing.current || !current.current || value.revision !== work.revision);
    } else {
      // A refresh can observe the old base while another save is still in flight.
      if (inflight.current && work) return;
      remember(key); show(value);
    }
  }, [key, show, active]);
  const reload = React.useCallback(async () => {
    setError(null);
    try {
      // A previous mount may still be committing the snapshot it sent before navigation.
      await writes.get(key)?.catch(() => undefined);
      if (active()) accept(await docRpc<PlatformDraft>("channels.draft_get", { draft_id: draftId }));
    }
    catch (problem) { if (active()) setError(problem); }
  }, [accept, draftId, active, key]);
  React.useEffect(() => { void reload(); }, [reload]);
  React.useEffect(() => () => { if (timer.current !== null) window.clearTimeout(timer.current); }, []);

  const save = async () => {
    if (reviewing.current) throw new Error(reviewMessage);
    if (inflight.current) return inflight.current;
    const run = async () => {
      setSaving(true);
      while (active()) {
        const workToSave = pending.get(key);
        if (!workToSave) return;
        if (reviewing.current) throw new Error(reviewMessage);
        const sent = {...workToSave, submitted:workToSave.local};
        remember(key, sent);
        const result = await docRpc<SaveResult>("channels.draft_save", {
          draft_id:draftId, revision:sent.revision, fields:sent.local,
        });
        const latest = pending.get(key);
        if (!latest) return;
        if ("conflict" in result) {
          if (!active()) return;
          const server = current.current && current.current.revision > result.server.revision ? current.current : result.server;
          show(server, latest, true);
          throw new Error(reviewMessage);
        }
        if (active() && current.current && current.current.revision > result.revision) {
          show(current.current, latest, true);
          throw new Error(reviewMessage);
        }
        if (latest === sent) {
          remember(key);
          if (active()) show(result);
          return;
        }
        // Apply only keystrokes made after dispatch over the normalized save result.
        const base = fieldsOf(result);
        const next = selectFields(latest.local, base, name => !sameField(latest.local, sent.local, name));
        if (sameFields(next, base)) {
          remember(key);
          if (active()) show(result);
          return;
        }
        const work = {base, revision:result.revision, local:next};
        remember(key, work);
        if (active()) show(result, work);
      }
    };
    inflight.current = run().finally(() => {
      writes.delete(key); inflight.current = null;
      if (active()) setSaving(false);
    });
    writes.set(key, inflight.current);
    return inflight.current;
  };

  function edit(patch: Partial<Fields> | ((latest: Fields) => Partial<Fields>)) {
    const server = current.current;
    if (!server || !active() || reviewing.current) return false;
    const previous = pending.get(key);
    const base = previous?.base ?? fieldsOf(server);
    const latest = previous?.local ?? base;
    const next = {...latest, ...(typeof patch === "function" ? patch(latest) : patch)};
    remember(key, {base, revision:previous?.revision ?? server.revision, local:next, submitted:previous?.submitted});
    dirtyStore.markDirty(dirtyKey);
    setLocal(next);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      void save().catch(problem => {
        if (active() && !reviewing.current) toast.error({title:"平台稿没有保存", detail:problem.message});
      });
    }, 700);
    return true;
  }
  async function settled() {
    if (timer.current !== null) { window.clearTimeout(timer.current); timer.current = null; }
    await save();
    if (!active() || !current.current) throw new Error("请重新打开原工作区的平台稿。");
    if (reviewing.current || pending.has(key)) throw new Error(reviewMessage);
    return current.current;
  }
  function resolve(fields: Fields) {
    const server = current.current;
    if (!server || !active() || !reviewing.current || inflight.current) return;
    const work = {base:fieldsOf(server), revision:server.revision, local:fields};
    remember(key, work); show(server, work);
    void save().catch(problem => {
      if (active() && !reviewing.current) toast.error({title:"平台稿没有保存", detail:problem.message});
    });
  }
  const flushCurrent = React.useRef(settled);
  React.useLayoutEffect(() => { flushCurrent.current = settled; });
  React.useEffect(() => {
    const unregister = registerDirtyFlush(dirtyKey, async () => { await flushCurrent.current(); });
    return () => { unregister(); dirtyStore.markClean(dirtyKey); };
  }, [dirtyKey]);

  return {draft, local, review, resolve, saving, error, edit, settled, reload, accept};
}
