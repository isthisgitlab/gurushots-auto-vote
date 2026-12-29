import { causeOf, getDroppedAfter, markDroppedAfter, setSaveDropped } from '../../src/ts/core/settings/saveDropped';
import type { DroppedSaveOps } from '../../src/ts/core/settings/saveDropped';

/** The dropped-save reporting a settings file's transport is wired with. */
export const DROPPED_SAVES: DroppedSaveOps = {
    getAfter: getDroppedAfter,
    markAfter: markDroppedAfter,
    setDropped: setSaveDropped,
    causeOf,
};
