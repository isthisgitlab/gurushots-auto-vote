import { selectBallot } from '../../src/ts/core/voting/ballotSelector';

const images = [{ id: 'a', ratio: 10 }, { id: 'b' }, { id: 'a', ratio: 99 }, { id: 'c', ratio: 30 }];

test('selects unique candidates in shuffle order and accounts for unusable ratios', () => {
    const random = jest.spyOn(Math, 'random').mockReturnValueOnce(0).mockReturnValueOnce(0.9);
    try {
        expect(selectBallot(images, 5, 100, 2)).toEqual({
            votedImageIds: ['c', 'b'],
            exposure_factor: 35,
            unusableRatios: 1,
            uniqueCount: 3,
            capped: true,
        });
        expect(random).toHaveBeenCalledTimes(2);
    } finally {
        random.mockRestore();
    }
});

test('shuffles even when exposure already meets the default target', () => {
    const random = jest.spyOn(Math, 'random').mockReturnValue(0);
    try {
        expect(selectBallot(images, 100).votedImageIds).toEqual([]);
        expect(random).toHaveBeenCalledTimes(2);
    } finally {
        random.mockRestore();
    }
});
