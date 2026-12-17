import { createRequire } from "node:module";

// The Psychoscript plugin folder is plain CommonJS loaded by the host's Rune runtime rather than by
// a bundler, so the tests load its modules the same way in plain Node. Each declared interface
// repeats one module's `module.exports`, and the tests check those shapes against behavior.
const require = createRequire(import.meta.url);

export type AgentStatus = "running" | "waiting" | "done" | "failed" | "unknown";
type SessionState = "idle" | "busy" | "waiting-permission" | "waiting-question" | "error";
type PillTone = "warning" | "danger" | "success";

interface Money {
  readonly usd: number;
  readonly estimated: boolean;
}

export interface TokenCounts {
  readonly input: number;
  readonly output: number;
  readonly reasoning: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
}

interface TokenStats extends TokenCounts {
  readonly total: number;
  readonly scope: "last-step";
}

interface ModelInfo {
  readonly providerID: string;
  readonly modelID: string;
  readonly providerName: string | undefined;
  readonly name: string | undefined;
  readonly contextLimit: number | undefined;
}

export interface Turn {
  readonly messageID: string;
  readonly role: string;
  readonly text: string;
  readonly timestamp: number;
  readonly completed: boolean;
}

interface FileChange {
  readonly path: string;
  readonly status: string;
  readonly added: number;
  readonly removed: number;
}

interface ChangedFiles {
  readonly files: readonly FileChange[];
  readonly added: number;
  readonly removed: number;
}

export interface MemberData {
  readonly id: string;
  readonly title: string | undefined;
  readonly agentID: string | undefined;
  readonly state: SessionState | undefined;
  readonly busy: boolean;
  readonly lastErrorStatus: number | undefined;
  readonly cost: number | undefined;
  readonly usage: TokenCounts | undefined;
  readonly usageAt: number | undefined;
  readonly created: number | undefined;
  readonly updated: number | undefined;
  readonly version: number | undefined;
  readonly messagesVersion: number | undefined;
  readonly providerID: string | undefined;
  readonly modelID: string | undefined;
  readonly variant: string | undefined;
  readonly model: ModelInfo | undefined;
  readonly turns: readonly Turn[];
  readonly changedFiles: ChangedFiles | undefined;
  readonly estimate: Money | undefined;
}

/** A nested session's share of the family totals: the numbers, never a card. */
interface DescendantData {
  readonly id: string;
  readonly cost: number | undefined;
  readonly usage: TokenCounts | undefined;
  readonly estimate: Money | undefined;
}

export interface FleetData {
  readonly root: MemberData;
  readonly children: readonly MemberData[];
  readonly descendants: readonly DescendantData[];
  readonly currentID: string;
  readonly hasSubagents: boolean;
  readonly familyCost: Money | undefined;
  readonly connected: boolean;
}

interface Prompt {
  readonly text: string;
  readonly line: string | undefined;
  readonly at: number | undefined;
}

export interface Member {
  readonly id: string;
  readonly agentID: string | undefined;
  readonly agentName: string | undefined;
  readonly title: string | undefined;
  readonly model: ModelInfo | undefined;
  readonly effort: string | undefined;
  readonly status: AgentStatus;
  readonly statusLabel: string;
  readonly statusDetail: string | undefined;
  readonly errorKind: string | undefined;
  readonly activityLine: string | undefined;
  readonly lastPrompt: Prompt | undefined;
  readonly lastActivityAt: number | undefined;
  readonly startedAt: number | undefined;
  readonly endedAt: number | undefined;
  readonly usage: TokenStats | undefined;
  readonly cost: Money | undefined;
  readonly context: Readonly<{ used: number; limit: number }> | undefined;
  readonly changedFiles: ChangedFiles | undefined;
  readonly version: number | undefined;
  readonly messagesVersion: number | undefined;
  readonly current: boolean;
}

export interface LaneBlock {
  readonly id: string;
  readonly start: number;
  readonly end: number | undefined;
  readonly status: AgentStatus;
  readonly label: string | undefined;
  readonly text: string | undefined;
}

export interface Lane {
  readonly sessionID: string;
  readonly agent: string | undefined;
  readonly title: string | undefined;
  readonly root: boolean;
  readonly blocks: readonly LaneBlock[];
}

interface Handoff {
  readonly id: string;
  readonly childID: string;
  readonly at: number;
  readonly blockID: string | undefined;
  readonly kind: "delegate" | "followup";
}

interface LanesView {
  readonly lanes: readonly Lane[];
  readonly handoffs: readonly Handoff[];
  readonly from: number | undefined;
}

export interface FleetView {
  readonly root: Member;
  readonly active: readonly Member[];
  readonly inactive: readonly Member[];
  readonly totalCost: Money | undefined;
  readonly latestStepTokens: number | undefined;
  readonly usageScope: "last-step";
  readonly lanes: LanesView;
}

interface PillView {
  readonly label: string;
  readonly icon: string;
  readonly tone: PillTone | undefined;
}

interface Tick {
  readonly key: string;
  readonly x: number;
  readonly label: string;
}

interface BlockBox {
  readonly id: string;
  readonly x: number;
  readonly width: number;
  readonly start: number;
  readonly end: number;
  readonly status: AgentStatus;
  readonly label: string | undefined;
  readonly text: string | undefined;
  readonly labelWidth: number;
  readonly live: boolean;
}

interface LaneBox {
  readonly sessionID: string;
  readonly agent: string | undefined;
  readonly title: string | undefined;
  readonly root: boolean;
  readonly blocks: readonly BlockBox[];
}

interface Connector {
  readonly id: string;
  readonly from: string | undefined;
  readonly to: string;
  readonly kind: "delegate" | "followup";
  readonly live: boolean;
  readonly d: string;
}

interface LanesGeometry {
  readonly scale: "detail" | "fit";
  readonly lanes: readonly LaneBox[];
  readonly ticks: readonly Tick[];
  readonly connectors: readonly Connector[];
  readonly inbound: ReadonlyMap<string, ReadonlySet<string>>;
  readonly sourceAgent: string | undefined;
  readonly width: number;
  readonly height: number;
  readonly span: number;
  readonly nowX: number | undefined;
}

/** A `Session` record as the fakes hand it over: the fields this module reads, nothing more. */
export interface HostSession {
  readonly id?: string;
  readonly version?: number;
  readonly messagesVersion?: number;
  readonly serverId?: string;
  readonly title?: string;
  readonly parentId?: string;
  readonly agent?: string;
  readonly variant?: string;
  readonly busy?: boolean;
  readonly cost?: number;
  readonly usage?: TokenCounts;
  readonly usageProviderId?: string;
  readonly usageModelId?: string;
  readonly usageCreated?: number;
  readonly providerId?: string;
  readonly modelId?: string;
  readonly created?: number;
  readonly updated?: number;
  readonly lastErrorStatus?: number;
  readonly status?: string;
}

/** A `ModelInfo` as the catalog answers it; `null` is the contract's "not listed". */
interface HostModelInfo {
  readonly providerName?: string | null;
  readonly modelName?: string | null;
  readonly contextLimit?: number;
}

/** A `TurnSummary`, every field optional so a test can hand over a half-written turn. */
export interface HostTurn {
  readonly id?: string;
  readonly messageId?: string;
  readonly role?: string;
  readonly text?: string;
  readonly timestamp?: number;
  readonly steps?: number;
  readonly completed?: boolean;
}

/** What the timeline's answer can hold: turns, and the junk a defensive reader must drop. */
type HostTurnEntry = HostTurn | null | string | number;

/** A `DiffFile`, every field optional for the same reason. */
export interface HostFile {
  readonly path?: string;
  readonly status?: string;
  readonly added?: number;
  readonly removed?: number;
}

/** A `DiffSummary`, every field optional so a test can hand over half of one. */
export interface HostDiffSummary {
  readonly sessionId?: string;
  readonly status?: string;
  readonly source?: string;
  readonly files?: number;
  readonly added?: number;
  readonly removed?: number;
  readonly dirty?: boolean;
}

interface SessionsService {
  readonly Routed: () => HostSession | null | undefined;
  readonly List: () => readonly HostSession[] | null;
}

interface ModelsService {
  readonly Get: (providerID: string, modelID: string) => HostModelInfo | null | undefined;
}

export interface TimelineService {
  readonly Turns: (sessionID: string) => readonly HostTurnEntry[] | null;
}

/**
 * The read-only slice of `Diff` this module reads: the session's own diff, never a turn document.
 */
export interface DiffService {
  readonly Summary: (sessionId: string) => HostDiffSummary | null | undefined;
  readonly Files: (sessionId: string) => readonly HostFile[] | null | undefined;
}

export interface PriceSpec {
  readonly providerID: string | undefined;
  readonly modelID: string | undefined;
  readonly usage: TokenCounts | undefined;
}

export interface FleetServices {
  readonly Sessions: SessionsService;
  readonly Models?: ModelsService;
  readonly Timeline?: TimelineService;
  readonly Diff?: DiffService;
  readonly settings?: Readonly<{ agentFleet?: boolean }>;
  readonly price?: (spec: PriceSpec) => number | undefined;
  readonly connected?: boolean;
}

export interface ModelModule {
  readonly buildFleet: (data: FleetData) => FleetView;
  readonly agentName: (agentID: string | undefined) => string | undefined;
  readonly errorKindFor: (lastErrorStatus: number | undefined) => string | undefined;
  readonly sessionTitle: (title: string | undefined) => string | undefined;
  readonly statusLabel: (status: AgentStatus) => string;
}

export interface CollectModule {
  readonly collectFleet: (services: FleetServices) => FleetData | undefined;
}

export interface PillModule {
  readonly pillView: (fleet: FleetView | undefined) => PillView | undefined;
}

export interface FormatModule {
  readonly formatClock: (timestamp: number) => string;
  readonly formatDuration: (milliseconds: number) => string;
  readonly formatElapsed: (
    startedAt: number | undefined,
    endedAt: number | undefined,
    now: number,
    active: boolean,
  ) => string | undefined;
  readonly formatMoney: (money: Money) => string;
  readonly formatTokenMetric: (count: number) => string;
  readonly formatTokens: (count: number) => string;
}

export interface GeometryModule {
  readonly DEFAULT_DETAIL_ZOOM: number;
  readonly DETAIL_ZOOMS: readonly number[];
  readonly LANE_HEIGHT: number;
  readonly fitScale: (from: number, end: number, viewport: number) => (time: number) => number;
  readonly formatTick: (seconds: number) => string;
  readonly handoffPath: (
    start: Readonly<{ x: number; y: number }>,
    target: Readonly<{ x: number; y: number }>,
    right: number,
  ) => string;
  readonly laneGeometry: (
    view: LanesView,
    now: number,
    viewport: number,
    scale?: "detail" | "fit",
    zoom?: number,
  ) => LanesGeometry | undefined;
  readonly stepZoom: (zoom: number, direction: 1 | -1) => number;
}

// SAFETY: these are plain CommonJS modules, so a runtime require is the only loader; each declared
// interface above repeats its module.exports and the tests check it against behavior.
export const model = require("../../../gui/lib/fleet/model.js") as ModelModule;
export const collect = require("../../../gui/lib/fleet/collect.js") as CollectModule;
export const pill = require("../../../gui/lib/fleet/pill.js") as PillModule;
export const format = require("../../../gui/lib/fleet/format.js") as FormatModule;
export const geometry = require("../../../gui/lib/fleet/geometry.js") as GeometryModule;

/** A fixed instant: nothing here reads the wall clock. */
export const T0 = 1_700_000_000_000;
export const MINUTE = 60_000;

const MODEL: ModelInfo = {
  providerID: "anthropic",
  modelID: "claude",
  providerName: "Anthropic",
  name: "Claude",
  contextLimit: 200_000,
};

export const USAGE: TokenCounts = {
  input: 100,
  output: 20,
  reasoning: 5,
  cacheRead: 1_000,
  cacheWrite: 50,
};

export function member(overrides: Partial<MemberData> = {}): MemberData {
  return {
    id: "ses_root",
    title: "Root session",
    agentID: "build",
    state: "idle",
    busy: false,
    lastErrorStatus: undefined,
    cost: undefined,
    usage: undefined,
    usageAt: undefined,
    created: T0,
    updated: T0,
    version: undefined,
    messagesVersion: undefined,
    providerID: MODEL.providerID,
    modelID: MODEL.modelID,
    variant: undefined,
    model: MODEL,
    turns: [],
    changedFiles: undefined,
    estimate: undefined,
    ...overrides,
  };
}

export function data(overrides: Partial<FleetData> = {}): FleetData {
  return {
    root: member(),
    children: [],
    descendants: [],
    currentID: "ses_root",
    hasSubagents: false,
    familyCost: undefined,
    connected: true,
    ...overrides,
  };
}

export function turn(overrides: Partial<Turn> = {}): Turn {
  return {
    messageID: "msg_1",
    role: "user",
    text: "Do the thing",
    timestamp: T0,
    completed: true,
    ...overrides,
  };
}

/** A view-model member for the pill's tests: only the fields the pill reads matter. */
export function view(status: AgentStatus, id: string): Member {
  return {
    id,
    agentID: "build",
    agentName: "Build",
    title: undefined,
    model: undefined,
    effort: undefined,
    status,
    statusLabel: model.statusLabel(status),
    statusDetail: undefined,
    errorKind: undefined,
    activityLine: undefined,
    lastPrompt: undefined,
    lastActivityAt: undefined,
    startedAt: undefined,
    endedAt: undefined,
    usage: undefined,
    cost: undefined,
    context: undefined,
    changedFiles: undefined,
    version: undefined,
    messagesVersion: undefined,
    current: false,
  };
}

export function fleetOf(
  root: Member,
  active: readonly Member[] = [],
  inactive: readonly Member[] = [],
): FleetView {
  return {
    root,
    active,
    inactive,
    totalCost: undefined,
    latestStepTokens: undefined,
    usageScope: "last-step",
    lanes: { lanes: [], handoffs: [], from: undefined },
  };
}

export function lane(sessionID: string, root: boolean, blocks: readonly LaneBlock[]): Lane {
  return { sessionID, agent: root ? "Build" : "Fixer", title: undefined, root, blocks };
}

export function block(overrides: Partial<LaneBlock> = {}): LaneBlock {
  return {
    id: "ses_root:msg_1",
    start: T0,
    end: T0 + MINUTE,
    status: "done",
    label: "Do the thing",
    text: "Do the thing",
    ...overrides,
  };
}
