/**
 * Link version 4, frozen: the message envelopes of the phone ⇄ desktop protocol, with their closed unions
 * (`ResultMessage.reason`, `ByeMessage.reason`, the `autovote-command` names).
 *
 * A new value in one of these closed unions would reach an older peer that does not know it, so it needs a new
 * LINK_VERSION and a new `contract/v<N>/` (see protocol.ts for the rule); a new optional field does not.
 * `tests/remote/contractV4.test.ts` checks the living types against this file.
 *
 * `hello.linkVersion`, `autovote-state`'s `hostRun`/`n` and `autovote-command`'s `requestId` are required.
 */

import type { AutovoteStateV4 } from './shapesConfig';

export type HelloMessageV4 = {
    t: 'hello';
    version: string;
    protocolVersion: number;
    linkVersion: number;
    host: boolean;
};

export type InvokeMessageV4 = {
    t: 'invoke';
    id: number;
    channel: string;
    args: unknown[];
    undefinedAt?: number[];
    requestId?: string;
    expectedRevision?: number;
};

export type ControlReportV4 = { requestId: string; target: string; revision: number };

export type ResultMessageV4 =
    | { t: 'result'; id: number; ok: true; result?: unknown; control?: ControlReportV4 }
    | {
          t: 'result';
          id: number;
          ok: false;
          error: string;
          reason?: 'too-large' | 'unsendable';
          control?: ControlReportV4;
      };

export type EventMessageV4 = { t: 'event'; channel: string; payload: unknown };

export type CommandAckV4 = {
    requestId: string;
    command: 'start' | 'stop' | 'rearm';
    outcome: 'ran' | 'failed' | 'duplicate' | 'stop-epoch-moved';
};

export type AutovoteStateMessageV4 = {
    t: 'autovote-state';
    state: AutovoteStateV4;
    hostRun: string;
    n: number;
    ack?: CommandAckV4;
};

export type AutovoteCommandMessageV4 = {
    t: 'autovote-command';
    command: 'start' | 'stop' | 'rearm';
    requestId: string;
    expectedStopEpoch?: number;
};

export type ByeMessageV4 = { t: 'bye'; reason?: 'full' };

export type PeerMessageV4 =
    | HelloMessageV4
    | InvokeMessageV4
    | ResultMessageV4
    | EventMessageV4
    | AutovoteStateMessageV4
    | AutovoteCommandMessageV4
    | ByeMessageV4;
