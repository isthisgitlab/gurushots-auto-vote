/**
 * Link version 4: the contract a phone page and a desktop that speak link version 4 hold each other to, whatever
 * app version either side runs. Type-only; nothing here exists at runtime. See `core/remote/protocol.ts`
 * (LINK_VERSION) for the rule, and `tests/remote/contractV4.test.ts` for the checks that keep the living types
 * inside it.
 */

import type { AppChannelsV4 } from './channelsApp';
import type { PhotosChannelsV4 } from './channelsPhotos';
import type { ScenarioLibraryChannelsV4 } from './channelsScenarioLibrary';
import type { ScenariosChannelsV4 } from './channelsScenarios';
import type { SettingsChannelsV4 } from './channelsSettings';
import type { VotingChannelsV4 } from './channelsVoting';

/** Every channel a desktop serves a phone (allowed or answered by the host): its arguments and its result. */
export type ChannelsV4 = AppChannelsV4 &
    PhotosChannelsV4 &
    ScenarioLibraryChannelsV4 &
    ScenariosChannelsV4 &
    SettingsChannelsV4 &
    VotingChannelsV4;

export type { EventPayloadsV4 } from './events';
export type {
    AutovoteCommandMessageV4,
    CommandAckV4,
    ControlReportV4,
    AutovoteStateMessageV4,
    ByeMessageV4,
    EventMessageV4,
    HelloMessageV4,
    InvokeMessageV4,
    PeerMessageV4,
    ResultMessageV4,
} from './envelope';
export type { SettingValuesV4 } from './settingValues';
export type { AutovoteStateV4 } from './shapesConfig';
