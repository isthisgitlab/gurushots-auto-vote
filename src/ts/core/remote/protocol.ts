/**
 * The phone ⇄ desktop protocol: the message shapes, the version handshake and
 * the validation every inbound message passes before dispatch. Dependency-free,
 * so the desktop host (react/api) and the phone's peer bridge (shells/remote)
 * share it.
 *
 * Every message is one JSON object with a `t` tag. `parsePeerMessage` is the
 * only way a raw transport payload becomes a message: it rejects anything that
 * is not one of the shapes below, bounds the size, and answers null — the
 * caller drops an unparsable message, it never throws.
 */

import { isPlainObject } from '../plainObject';
import { isInteger } from '../numbers';

import * as pkg from '../../../../package.json';

import type { AutovoteState, ExecutionMode } from '../autovote/state';
import type { AdmitRefusal, FenceFailure, StopResult, WithdrawalOutcome } from '../autovote/runGate';

/**
 * The app version this build carries. `hello` announces it for the logs; no peer compares it, the link version
 * decides compatibility. It stays on the wire as part of the message envelope.
 */
export const APP_VERSION: string = pkg.version;

/**
 * The link version: the number of the phone ⇄ desktop contract this build speaks, like a versioned API. The phone
 * page is published under `/remote/v<LINK_VERSION>/` and serves every desktop that speaks the same number, whatever
 * app version either side runs. The pinned shapes are `core/remote/contract/v<N>/`, checked by
 * their matching `tests/remote/contractV<N>.test.ts` snapshots.
 *
 * The rule inside one link version: a change may only add — new channels, new optional fields, a channel moving
 * from refused to allowed. The one exception: a channel, an optional field or an error code that only the host sends
 * may be removed when every page released for that version reads its absence, or its refusal, as "nothing to show".
 * A transport compatibility break also requires a new link version. A new value in an existing closed field (a
 * `reason` or a command name), a new enum member of an existing setting, or a change to a channel's spend class needs
 * a new number and a new `contract/v<N>/`. New page code must handle a missing field, a channel an older desktop
 * refuses and an error code it has no wording for.
 *
 * A new link version must not be released until the site serves its page, and the page of every link version that a
 * released build opens must stay on the site.
 */
export const LINK_VERSION = 3 as const;

/** The highest link version a `hello` may carry: a bound on the wire, not a statement of what is published. */
const MAX_LINK_VERSION = 999;

/** Whether `value` is a link version: an integer from 1 to 999. */
export const isLinkVersion = (value: unknown): value is number =>
    isInteger(value) && value >= 1 && value <= MAX_LINK_VERSION;

/**
 * The protocol shape version, frozen at 1. It is sent, never compared; compatibility is the link version.
 */
export const PROTOCOL_VERSION = 1 as const;

/** Longest serialized message a peer may send; anything over it is dropped unlooked at. */
export const MAX_PEER_MESSAGE_BYTES = 2 * 1024 * 1024;

/** The error a host answers when an invoke's result is over MAX_PEER_MESSAGE_BYTES; the phone shows its own translated text for it. */
export const REMOTE_RESULT_TOO_LARGE = 'The result is too large to send to the phone.';

/** The error a host answers when an invoke's result cannot be serialized at all; the phone shows its own translated text for it. */
export const REMOTE_RESULT_UNSENDABLE = "The computer's answer could not be sent.";

/** Longest one string field of a message may be (versions, channel names, error texts). */
export const MAX_PEER_FIELD_LENGTH = 512;

export type AutovoteCommandName = 'start' | 'stop' | 'rearm';

/** Both directions: announces the sender's app version (for the logs), the frozen `protocolVersion`
 * and its link version. The phone speaks first; only the desktop's reply carries `host: true`, which
 * is how a phone tells it from a fellow phone. A peer whose `linkVersion` differs from ours is told,
 * not served; a hello without a valid one is dropped. */
export type HelloMessage = {
    t: 'hello';
    version: string;
    protocolVersion: number;
    /** An integer from 1 to 999. */
    linkVersion: number;
    host: boolean;
};
/**
 * Phone → host: one window.api invoke. `undefinedAt` restores JSON-lost `undefined` arguments (see bridge/web.ts).
 * A scenario change (`scenarioControlTarget`, core/remote/allowlist.ts) carries `requestId`, its identity in the host's control
 * inbox, and `expectedRevision`, the revision of its target the phone last saw: a request that expected an older one is stale.
 */
export type InvokeMessage = {
    t: 'invoke';
    id: number;
    channel: string;
    args: unknown[];
    undefinedAt?: number[];
    requestId?: string;
    expectedRevision?: number;
};
/** What the host's control inbox holds for the request an answer belongs to: its identity, its target and that target's revision. */
export type ControlReport = { requestId: string; target: string; revision: number };
/** Host → phone: the answer to one invoke. `ok: false` carries the handler's error text; `reason` marks the send failure that kept the answer from the phone. */
export type ResultMessage =
    | { t: 'result'; id: number; ok: true; result?: unknown; control?: ControlReport }
    | {
          t: 'result';
          id: number;
          ok: false;
          error: string;
          reason?: 'too-large' | 'unsendable';
          control?: ControlReport;
      };
/** Host → phone: one window.api event (settings-changed, update-*, log-message). */
export type EventMessage = { t: 'event'; channel: string; payload: unknown };
/**
 * Host → phone: the desktop controller's state, on every change. `hostRun` is a random id the desktop's
 * renderer drew when it started, and `n` counts the states it has sent in that run, only upward: the phone
 * ignores a state with the same `hostRun` and a lower `n` than one it applied, so a stale push still draining on
 * the relay cannot overwrite a newer one. A new `hostRun` (the desktop restarted) is always applied. A state
 * without the pair is dropped.
 */
export type AutovoteStateMessage = {
    t: 'autovote-state';
    state: AutovoteState;
    hostRun: string;
    n: number;
    /** Set on the state that follows a phone's command: the host's acknowledgment of it (the state shows what it came to). */
    ack?: CommandAck;
};
/** What the host did with a phone's command: `ran` (the controller ran it; its state says what came of it), `failed`, `duplicate` (the identity was already seen) or `stop-epoch-moved` (a Stop happened since the phone's state). */
export type CommandAck = {
    requestId: string;
    command: AutovoteCommandName;
    outcome: 'ran' | 'failed' | 'duplicate' | 'stop-epoch-moved';
};
/**
 * Phone → host: start/stop/rearm the desktop's own controller. `requestId` is its identity; a `start` or `rearm` also carries
 * `expectedStopEpoch`, the Stop epoch of the state the phone saw, and is refused when a Stop has moved it since. `stop` is a
 * priority full Stop: the host cancels and records the fence on receipt, whatever else it is doing.
 */
export type AutovoteCommandMessage = {
    t: 'autovote-command';
    command: AutovoteCommandName;
    requestId: string;
    expectedStopEpoch?: number;
};
/** Both directions: the sender leaves (a refused peer, the host shutting down). `reason: 'full'` is the
 * host turning a phone away because the peer limit is reached — not an offline desktop. */
export type ByeMessage = { t: 'bye'; reason?: 'full' };

export type PeerMessage =
    | HelloMessage
    | InvokeMessage
    | ResultMessage
    | EventMessage
    | AutovoteStateMessage
    | AutovoteCommandMessage
    | ByeMessage;

const isBoundedString = (value: unknown): value is string =>
    typeof value === 'string' && value.length > 0 && value.length <= MAX_PEER_FIELD_LENGTH;

const isCommandName = (value: unknown): value is AutovoteCommandName =>
    value === 'start' || value === 'stop' || value === 'rearm';

const isControlReport = (value: unknown): value is ControlReport =>
    isPlainObject(value) &&
    isBoundedString(value.requestId) &&
    isBoundedString(value.target) &&
    isInteger(value.revision) &&
    value.revision >= 0;

const isCommandAck = (value: unknown): value is CommandAck =>
    isPlainObject(value) &&
    isBoundedString(value.requestId) &&
    isCommandName(value.command) &&
    (value.outcome === 'ran' ||
        value.outcome === 'failed' ||
        value.outcome === 'duplicate' ||
        value.outcome === 'stop-epoch-moved');

const isIndexList = (value: unknown): value is number[] =>
    Array.isArray(value) && value.every((index) => isInteger(index) && index >= 0);

const EXECUTION_MODES: readonly ExecutionMode[] = ['stopped', 'armed', 'voting'];
const ADMIT_REFUSALS: readonly AdmitRefusal[] = [
    'superseded',
    'stop-not-saved',
    'fence-unreadable',
    'stop-epoch-moved',
    'block-not-cleared',
    'arm-refused',
    'no-armed-cycle',
];
const FENCE_FAILURES: readonly FenceFailure[] = ['unreadable', 'oversize', 'not-saved'];
const WITHDRAWALS: readonly WithdrawalOutcome[] = ['withdrawn', 'none', 'failed', 'no-route'];

const isOneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
    typeof value === 'string' && (list as readonly string[]).includes(value);

/** What a full Stop came to, as the controller reports it: the fence's answer and the withdrawal's, or the remote `requested` arm. */
const isStopResult = (value: unknown): value is StopResult => {
    if (!isPlainObject(value)) return false;
    if (value.outcome === 'requested') return value.durable === false;
    if (!isOneOf(WITHDRAWALS, value.withdrawal)) return false;
    if (value.outcome === 'stopped') return value.durable === true && isInteger(value.epoch) && value.epoch >= 0;
    return (
        value.outcome === 'stopped-locally' &&
        value.durable === false &&
        (value.reason === 'no-fence' || isOneOf(FENCE_FAILURES, value.reason))
    );
};

/** The state a `autovote-state` message carries: a plain object with the reducer's fields. */
const isAutovoteState = (value: unknown): value is AutovoteState =>
    isPlainObject(value) &&
    isOneOf(EXECUTION_MODES, value.executionMode) &&
    (value.stopEpoch === null || (isInteger(value.stopEpoch) && value.stopEpoch >= 0)) &&
    (value.lastStop === null || isStopResult(value.lastStop)) &&
    (value.startRefusal === null || isOneOf(ADMIT_REFUSALS, value.startRefusal)) &&
    typeof value.running === 'boolean' &&
    isInteger(value.cycles) &&
    (value.lastRun === null || typeof value.lastRun === 'string') &&
    (value.nextRunAt === null || isInteger(value.nextRunAt)) &&
    (value.pendingStartAt === null || isInteger(value.pendingStartAt)) &&
    (value.status === 'Stopped' || value.status === 'Running' || value.status === 'Error') &&
    (value.statusClass === 'badge-neutral' ||
        value.statusClass === 'badge-success' ||
        value.statusClass === 'badge-error') &&
    (value.error === null || typeof value.error === 'string');

/** Why a message can or cannot travel to a peer: it fits, it is over the byte limit, or JSON cannot serialize it at all. */
export type PeerSendability = 'within' | 'too-large' | 'unserializable';

export const checkPeerMessageLimit = (message: unknown): PeerSendability => {
    let serialized: string;
    try {
        serialized = JSON.stringify(message) ?? '';
    } catch {
        return 'unserializable';
    }
    return serialized.length <= MAX_PEER_MESSAGE_BYTES ? 'within' : 'too-large';
};

/** Whether a message fits the size a peer accepts; a payload JSON cannot serialize does not fit. */
export const isWithinPeerMessageLimit = (message: unknown): boolean => checkPeerMessageLimit(message) === 'within';

/** Whether a raw payload is one of the protocol messages, within the size and field bounds. */
export const parsePeerMessage = (raw: unknown): PeerMessage | null => {
    if (!isPlainObject(raw)) return null;
    if (!isWithinPeerMessageLimit(raw)) return null;
    switch (raw.t) {
        case 'hello': {
            if (
                !isLinkVersion(raw.linkVersion) ||
                typeof raw.host !== 'boolean' ||
                !isBoundedString(raw.version) ||
                !isInteger(raw.protocolVersion) ||
                raw.protocolVersion < 1
            ) {
                return null;
            }
            const hello: HelloMessage = {
                t: 'hello',
                version: raw.version,
                protocolVersion: raw.protocolVersion,
                linkVersion: raw.linkVersion,
                host: raw.host,
            };
            return hello;
        }
        case 'invoke':
            if (!isInteger(raw.id) || raw.id < 0 || !isBoundedString(raw.channel) || !Array.isArray(raw.args)) {
                return null;
            }
            if (raw.undefinedAt !== undefined && !isIndexList(raw.undefinedAt)) return null;
            if (raw.requestId !== undefined && !isBoundedString(raw.requestId)) return null;
            if (raw.expectedRevision !== undefined && !(isInteger(raw.expectedRevision) && raw.expectedRevision >= 0)) {
                return null;
            }
            return {
                t: 'invoke',
                id: raw.id,
                channel: raw.channel,
                args: raw.args,
                ...(raw.undefinedAt === undefined ? {} : { undefinedAt: raw.undefinedAt }),
                ...(raw.requestId === undefined ? {} : { requestId: raw.requestId }),
                ...(raw.expectedRevision === undefined ? {} : { expectedRevision: raw.expectedRevision }),
            };
        case 'result':
            if (!isInteger(raw.id) || raw.id < 0 || typeof raw.ok !== 'boolean') return null;
            if (raw.control !== undefined && !isControlReport(raw.control)) return null;
            if (raw.ok) {
                return {
                    t: 'result',
                    id: raw.id,
                    ok: true,
                    result: raw.result,
                    ...(raw.control === undefined ? {} : { control: raw.control }),
                };
            }
            // `reason` is the send-failure marker: absent, 'too-large' or 'unsendable' — anything else is
            // not one of the shapes.
            if (raw.reason !== undefined && raw.reason !== 'too-large' && raw.reason !== 'unsendable') return null;
            return isBoundedString(raw.error)
                ? {
                      t: 'result',
                      id: raw.id,
                      ok: false,
                      error: raw.error,
                      ...(raw.reason === undefined ? {} : { reason: raw.reason }),
                      ...(raw.control === undefined ? {} : { control: raw.control }),
                  }
                : null;
        case 'event':
            return isBoundedString(raw.channel) && 'payload' in raw
                ? { t: 'event', channel: raw.channel, payload: raw.payload }
                : null;
        case 'autovote-state':
            if (!isAutovoteState(raw.state)) return null;
            // The pair is read whole: a state without both `hostRun` and `n` is dropped.
            if (raw.ack !== undefined && !isCommandAck(raw.ack)) return null;
            return isBoundedString(raw.hostRun) && isInteger(raw.n) && raw.n >= 0
                ? {
                      t: 'autovote-state',
                      state: raw.state,
                      hostRun: raw.hostRun,
                      n: raw.n,
                      ...(raw.ack === undefined ? {} : { ack: raw.ack }),
                  }
                : null;
        case 'autovote-command':
            if (!isCommandName(raw.command) || !isBoundedString(raw.requestId)) return null;
            if (
                raw.expectedStopEpoch !== undefined &&
                !(isInteger(raw.expectedStopEpoch) && raw.expectedStopEpoch >= 0)
            ) {
                return null;
            }
            return {
                t: 'autovote-command',
                command: raw.command,
                requestId: raw.requestId,
                ...(raw.expectedStopEpoch === undefined ? {} : { expectedStopEpoch: raw.expectedStopEpoch }),
            };
        case 'bye':
            if (raw.reason === undefined) return { t: 'bye' };
            return raw.reason === 'full' ? { t: 'bye', reason: 'full' } : null;
        default:
            return null;
    }
};

/**
 * Whether a join failure is the "the peers saw each other but WebRTC could not establish a direct
 * connection" case is classified in exactly one place, the trystero adapter (core/remote/trystero.ts,
 * `isConnectionFailureJoinError`) — the error texts are that library's.
 */

/** Restores the top-level `undefined` arguments a JSON trip turned into null (see bridge/web.ts). */
export const restoreInvokeArgs = (message: InvokeMessage): unknown[] => {
    if (message.undefinedAt === undefined) return message.args;
    const restored = [...message.args];
    for (const index of message.undefinedAt) {
        if (index >= 0 && index < restored.length) restored[index] = undefined;
    }
    return restored;
};

/**
 * Whether the desktop may send a message to the phone a second time, the relay link's copy and WebRTC's: a `hello` (a repeat
 * changes nothing), a `result` (the phone ignores one for an invoke it already settled) and an `autovote-state` (stamped, so
 * an older count is ignored). An event is not: a repeated `settings-changed` makes the phone refetch, and a log line shows twice.
 */
export const isSafeToSendTwice = (raw: unknown): boolean => {
    const message = parsePeerMessage(raw);
    return message !== null && (message.t === 'hello' || message.t === 'result' || message.t === 'autovote-state');
};
