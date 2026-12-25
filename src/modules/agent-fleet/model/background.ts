import type { JsonValue } from "@opencode/client/promise";

/**
 * What Bastion reads of a host job. Its command, title, output and progress are never read, so
 * nothing here can render them.
 */
export interface JobRef {
  readonly id: string;
  readonly kind: string;
  readonly status: string;
  readonly sessionID: string;
}

type JsonRecord = { readonly [key: string]: JsonValue };

function isRecord(value: JsonValue | undefined): value is JsonRecord {
  return Object.prototype.toString.call(value) === "[object Object]";
}

function isString(value: JsonValue | undefined): value is string {
  return Object.prototype.toString.call(value) === "[object String]";
}

/** One job of the route's answer or of an update event; undefined when it is no job. */
export function jobRef(value: JsonValue | undefined): JobRef | undefined {
  if (!isRecord(value)) return undefined;
  const { id, kind, status, sessionID } = value;
  if (!isString(id) || !isString(kind) || !isString(status) || !isString(sessionID)) {
    return undefined;
  }
  return { id, kind, status, sessionID };
}

/** The running jobs of the route's `{ data }` answer. Anything else is unknown, never empty. */
export function runningJobs(answer: JsonValue | undefined): readonly JobRef[] | undefined {
  if (!isRecord(answer) || !Array.isArray(answer["data"])) return undefined;
  const jobs: JobRef[] = [];
  for (const item of answer["data"]) {
    const job = jobRef(item);
    if (job === undefined) return undefined;
    if (job.status === "running") jobs.push(job);
  }
  return jobs;
}

/** The card a job counts for: the root's direct child above its owner, or the root itself. */
function cardOf(
  sessionID: string,
  rootID: string,
  parentOf: (sessionID: string) => string | undefined,
): string {
  const seen = new Set<string>();
  let current = sessionID;
  while (current !== rootID && !seen.has(current)) {
    seen.add(current);
    const parent = parentOf(current);
    if (parent === rootID) return current;
    if (parent === undefined) break;
    current = parent;
  }
  return rootID;
}

function workLabel(kinds: ReadonlySet<string>, count: number): string {
  const [first] = kinds;
  const noun = kinds.size === 1 && (first === "shell" || first === "subagent") ? first : "job";
  return count === 1 ? `Background ${noun}` : `${count} background ${noun}s`;
}

/** The activity words of each card with running jobs; no entry means no background work. */
export function backgroundWork(
  jobs: readonly JobRef[] | undefined,
  rootID: string,
  parentOf: (sessionID: string) => string | undefined,
): ReadonlyMap<string, string> {
  const cards = new Map<string, { readonly kinds: Set<string>; count: number }>();
  for (const job of jobs ?? []) {
    if (job.status !== "running") continue;
    const id = cardOf(job.sessionID, rootID, parentOf);
    let card = cards.get(id);
    if (card === undefined) {
      card = { kinds: new Set(), count: 0 };
      cards.set(id, card);
    }
    card.kinds.add(job.kind);
    card.count += 1;
  }
  const work = new Map<string, string>();
  for (const [id, card] of cards) work.set(id, workLabel(card.kinds, card.count));
  return work;
}
