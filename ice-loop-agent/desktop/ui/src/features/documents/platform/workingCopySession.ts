import { ASPECTS } from "./api";
import type { WorkingCopy } from "./ConflictReview";
import type { Fields } from "./shared";

const prefix = "ice.platform.pending.v1:";

function validFields(fields: Fields | undefined): fields is Fields {
  return Boolean(fields && typeof fields.title === "string" && typeof fields.body === "string"
    && Array.isArray(fields.topics) && fields.topics.every(topic => typeof topic === "string")
    && Array.isArray(fields.images) && fields.images.every(image => image && typeof image.resource_id === "string"
      && typeof image.caption === "string" && ASPECTS.some(aspect => aspect.value === image.aspect)));
}

export function readWorkingCopy(key: string): WorkingCopy | undefined {
  try {
    const raw = window.sessionStorage.getItem(prefix + key);
    if (!raw) return;
    const copy: WorkingCopy | null = JSON.parse(raw);
    if (copy && Number.isSafeInteger(copy.revision) && copy.revision > 0 && validFields(copy.base) && validFields(copy.local)
      && (copy.submitted === undefined || validFields(copy.submitted)))
      return copy;
  } catch { /* A blocked or malformed cache should not prevent editing. */ }
}

export function storeWorkingCopy(key: string, copy?: WorkingCopy) {
  try {
    if (copy) window.sessionStorage.setItem(prefix + key, JSON.stringify(copy));
    else window.sessionStorage.removeItem(prefix + key);
  } catch { /* The mounted renderer keeps its in-memory copy if storage is unavailable. */ }
}
