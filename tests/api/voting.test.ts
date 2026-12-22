/**
 * Simplified tests for voting.ts
 *
 * Tests the vote images fetching and submission functionality.
 */

const { getVoteImages, submitVotes } = require('../../src/ts/core/api/voting') as typeof votingModule;

// Mock the makePostRequest function
jest.mock('../../src/ts/core/api/api-client', () => ({
    makePostRequest: jest.fn(),
    FORM_CONTENT_TYPE: 'application/x-www-form-urlencoded',
    createCommonHeaders: jest.fn(() => ({ 'x-token': 'test-token' })),
}));

// Create shared mock functions to track calls across categories
const mockInfoFn = jest.fn();
const mockWarningFn = jest.fn();
const mockDebugFn = jest.fn();
const mockErrorFn = jest.fn();
const mockSuccessFn = jest.fn();

// Mock the logger module
jest.mock('../../src/ts/core/logger', () => {
    const mockEndOperationFn = jest.fn();

    return {
        info: jest.fn(),
        warning: jest.fn(),
        debug: jest.fn(),
        error: jest.fn(),
        startOperation: jest.fn(() => 'mock-operation-id'),
        endOperation: jest.fn(),
        withCategory: jest.fn(() => ({
            info: mockInfoFn,
            warning: mockWarningFn,
            debug: mockDebugFn,
            error: mockErrorFn,
            api: jest.fn(),
            apiRequest: jest.fn(),
            startOperation: jest.fn(),
            endOperation: mockEndOperationFn,
            progress: jest.fn(),
            success: mockSuccessFn,
        })),
        challengeTag: (c: { id?: unknown; title?: unknown } | string | null | undefined, t?: string) =>
            c && typeof c === 'object'
                ? `[Challenge ${c.id ?? 'unknown'}: ${c.title ?? 'unknown'}]`
                : `[Challenge ${c ?? 'unknown'}: ${t ?? 'unknown'}]`,
        // Export the mock functions for testing
        __mockEndOperationFn: mockEndOperationFn,
    };
});

// Mock the metadata module
jest.mock('../../src/ts/core/metadata', () => ({
    updateChallengeVoteMetadata: jest.fn(() => true),
}));

const { makePostRequest } = jest.mocked(require('../../src/ts/core/api/api-client') as typeof api_clientModule);
import loggerModule = require('../../src/ts/core/logger');
const logger = jest.mocked(loggerModule);
import type * as votingModule from '../../src/ts/core/api/voting';
import type * as api_clientModule from '../../src/ts/core/api/api-client';
import type * as metadataModule from '../../src/ts/core/metadata';
import type { VoteImage } from '../../src/ts/core/types/gurushots';
import { invalid } from '../helpers/invalid';
const { updateChallengeVoteMetadata } = jest.mocked(require('../../src/ts/core/metadata') as typeof metadataModule);

describe('voting', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockInfoFn.mockClear();
        mockWarningFn.mockClear();
        mockDebugFn.mockClear();
        mockErrorFn.mockClear();
        mockSuccessFn.mockClear();
    });

    describe('getVoteImages', () => {
        test('should fetch vote images successfully', async () => {
            const mockChallenge = { title: 'Test Challenge', url: 'test-url' };
            const mockToken = 'test-token';
            const mockResponse = {
                images: [
                    { id: 'img1', ratio: 25 },
                    { id: 'img2', ratio: 30 },
                ],
            };

            makePostRequest.mockResolvedValueOnce(mockResponse);

            const result = await getVoteImages(invalid(mockChallenge), mockToken);

            expect(makePostRequest).toHaveBeenCalledWith(
                'https://api.gurushots.com/rest_mobile/get_vote_images',
                expect.objectContaining({
                    'content-type': 'application/x-www-form-urlencoded',
                }),
                'limit=100&url=test-url',
            );
            expect(result).toEqual(mockResponse);
        });

        test('percent-encodes the challenge url so a crafted value cannot add form fields', async () => {
            makePostRequest.mockResolvedValueOnce({ images: [] });

            await getVoteImages(invalid({ id: '1', title: 'T', url: 'a&b=c d' }), 'test-token');

            expect(makePostRequest).toHaveBeenCalledWith(
                expect.any(String),
                expect.anything(),
                'limit=100&url=a%26b%3Dc%20d',
            );
        });

        test('an empty pool is a real answer: it comes back as the body', async () => {
            const mockChallenge = { title: 'Test Challenge', url: 'test-url' };
            const mockToken = 'test-token';
            const mockResponse = { images: [] };

            makePostRequest.mockResolvedValueOnce(mockResponse);

            const result = await getVoteImages(invalid(mockChallenge), mockToken);

            expect(result).toEqual(mockResponse);
        });

        test.each([
            ['a failed request', null],
            ['a body that says success: false', { success: false, images: [{ id: 'img1' }] }],
            ['a body without images', { challenge: { id: 1, title: 'T' }, voting: {} }],
            ['a body whose images is not an array', { images: 'nope' }],
        ])('%s gives null, not an empty pool', async (_label, body) => {
            makePostRequest.mockResolvedValueOnce(invalid(body));

            const result = await getVoteImages(invalid({ id: 1, title: 'T', url: 'test-url' }), 'test-token');

            expect(result).toBeNull();
        });
    });

    describe('submitVotes', () => {
        test('should submit votes successfully', async () => {
            const mockVoteImages = {
                challenge: { id: '123', title: 'Test Challenge' },
                voting: { exposure: { exposure_factor: 50 } },
                images: [
                    { id: 'img1', ratio: 25 },
                    { id: 'img2', ratio: 30 },
                    { id: 'img3', ratio: 20 },
                ],
            };
            const mockToken = 'test-token';
            const mockResponse = { success: true };

            makePostRequest.mockResolvedValueOnce(mockResponse);

            const result = await submitVotes(mockVoteImages, mockToken);

            expect(makePostRequest).toHaveBeenCalledWith(
                'https://api.gurushots.com/rest_mobile/submit_vote',
                expect.objectContaining({
                    'content-type': 'application/x-www-form-urlencoded',
                }),
                expect.stringContaining('c_id=123'),
            );
            expect(result).toEqual(mockResponse);
        });

        test('percent-encodes the challenge id in the vote body', async () => {
            makePostRequest.mockResolvedValueOnce({ success: true });

            await submitVotes(
                {
                    challenge: { id: '1&c_id=2', title: 'T' },
                    voting: { exposure: { exposure_factor: 50 } },
                    images: [{ id: 'img1', ratio: 25 }],
                },
                'test-token',
            );

            const body = String(makePostRequest.mock.calls[0][2]);
            expect(body).toMatch(/^c_id=1%26c_id%3D2&/);
            expect(body.match(/c_id=/g)).toHaveLength(1);
        });

        test('should not POST an image-less vote when exposure already meets the target', async () => {
            // Reachable most easily via voteOnNewEntry, which deliberately votes when
            // the challenge-list exposure sits at/above the trigger. If the vote-images
            // endpoint agrees, the selection loop never runs — and submitting anyway
            // would send a vote with no image_ids and log a clean "voted" cycle for
            // zero actual votes, while the caller marks the entry as handled.
            const mockVoteImages = {
                challenge: { id: '123', title: 'Test Challenge' },
                voting: { exposure: { exposure_factor: 100 } },
                images: [{ id: 'img1', ratio: 25 }],
            };

            const result = await submitVotes(mockVoteImages, 'test-token', 90);

            expect(makePostRequest).not.toHaveBeenCalled();
            expect(updateChallengeVoteMetadata).not.toHaveBeenCalled();
            expect(result).toBeUndefined();
            expect(mockWarningFn).toHaveBeenCalledWith(expect.stringContaining('No vote submitted'), null);
        });

        test('should return undefined when no images', async () => {
            const mockVoteImages = {
                challenge: { id: '123', title: 'Test Challenge' },
                voting: { exposure: { exposure_factor: 50 } },
                images: [],
            };
            const mockToken = 'test-token';

            const result = await submitVotes(mockVoteImages, mockToken);

            expect(result).toBeUndefined();
        });

        test('should use custom exposure threshold instead of hardcoded 100', async () => {
            const mockVoteImages = {
                challenge: { id: '123', title: 'Test Challenge' },
                voting: { exposure: { exposure_factor: 50 } },
                images: [
                    { id: 'img1', ratio: 25 },
                    { id: 'img2', ratio: 30 },
                    { id: 'img3', ratio: 20 },
                ],
            };
            const mockToken = 'test-token';
            const customThreshold = 75; // Custom threshold instead of 100
            const mockResponse = { success: true };

            makePostRequest.mockResolvedValueOnce(mockResponse);

            const result = await submitVotes(mockVoteImages, mockToken, customThreshold);

            // The function should continue voting until it reaches the custom threshold (75)
            // Starting at 50, it needs 25 more points to reach 75
            // It should select images until it reaches or exceeds 75
            expect(makePostRequest).toHaveBeenCalledWith(
                'https://api.gurushots.com/rest_mobile/submit_vote',
                expect.objectContaining({
                    'content-type': 'application/x-www-form-urlencoded',
                }),
                expect.stringContaining('c_id=123'),
            );
            expect(result).toEqual(mockResponse);
        });

        test('should handle exposure threshold function parameter', async () => {
            const mockVoteImages = {
                challenge: { id: '123', title: 'Test Challenge' },
                voting: { exposure: { exposure_factor: 50 } },
                images: [
                    { id: 'img1', ratio: 25 },
                    { id: 'img2', ratio: 30 },
                ],
            };
            const mockToken = 'test-token';

            // A function target is not a usable shape — the orchestrator passes a
            // resolved number (see the _getExposureThreshold note in
            // strategies/real/index.ts). `exposure_factor < someFunction` is always
            // false, so no image is ever selected.
            const thresholdFunction = (challengeId: string) => {
                return challengeId === '123' ? 80 : 100;
            };

            const result = await submitVotes(mockVoteImages, mockToken, invalid(thresholdFunction));

            // No vote carrying zero image_ids goes out: sending nothing is the honest
            // outcome for an unusable target.
            expect(makePostRequest).not.toHaveBeenCalled();
            expect(result).toBeUndefined();
            expect(mockWarningFn).toHaveBeenCalledWith(expect.stringContaining('No vote submitted'), null);
        });

        test('should handle insufficient images for target exposure', async () => {
            const mockVoteImages = {
                challenge: { id: '123', title: 'Test Challenge' },
                voting: { exposure: { exposure_factor: 50 } },
                images: [
                    { id: 'img1', ratio: 10 }, // Only one small image available
                ],
            };
            const mockToken = 'test-token';
            const mockResponse = { success: true };
            const targetThreshold = 100; // High threshold that can't be reached

            makePostRequest.mockResolvedValueOnce(mockResponse);

            const result = await submitVotes(mockVoteImages, mockToken, targetThreshold);

            // Should log warning about insufficient images
            expect(mockWarningFn).toHaveBeenCalledWith(
                expect.stringContaining(
                    '[Challenge 123: Test Challenge] Insufficient images to reach 100% exposure (only 1 available)',
                ),
                null,
            );
            expect(result).toEqual(mockResponse);
        });

        test('should handle vote submission failure', async () => {
            const mockVoteImages = {
                challenge: { id: '123', title: 'Test Challenge' },
                voting: { exposure: { exposure_factor: 50 } },
                images: [{ id: 'img1', ratio: 25 }],
            };
            const mockToken = 'test-token';

            makePostRequest.mockResolvedValueOnce(null); // Simulate failure

            const result = await submitVotes(mockVoteImages, mockToken);

            expect(logger.withCategory).toHaveBeenCalledWith('voting');
            expect(mockErrorFn).toHaveBeenCalledWith(
                expect.stringContaining('[Challenge 123: Test Challenge] Vote submission failed'),
                null,
            );
            expect(result).toBeUndefined();
        });

        test('should handle metadata update failure', async () => {
            const mockVoteImages = {
                challenge: { id: '123', title: 'Test Challenge' },
                voting: { exposure: { exposure_factor: 50 } },
                images: [{ id: 'img1', ratio: 25 }],
            };
            const mockToken = 'test-token';
            const mockResponse = { success: true };

            makePostRequest.mockResolvedValueOnce(mockResponse);
            updateChallengeVoteMetadata.mockReturnValueOnce(false); // Simulate metadata update failure

            const result = await submitVotes(mockVoteImages, mockToken);

            expect(mockWarningFn).toHaveBeenCalledWith(
                'Failed to update metadata for [Challenge 123: Test Challenge]',
                null,
            );
            expect(result).toEqual(mockResponse);
        });

        test('should handle metadata update error exception', async () => {
            const mockVoteImages = {
                challenge: { id: '123', title: 'Test Challenge' },
                voting: { exposure: { exposure_factor: 50 } },
                images: [{ id: 'img1', ratio: 25 }],
            };
            const mockToken = 'test-token';
            const mockResponse = { success: true };
            const mockError = new Error('Metadata update error');

            makePostRequest.mockResolvedValueOnce(mockResponse);
            updateChallengeVoteMetadata.mockImplementationOnce(() => {
                throw mockError;
            });

            const result = await submitVotes(mockVoteImages, mockToken);

            expect(mockWarningFn).toHaveBeenCalledWith(
                'Error updating metadata for [Challenge 123: Test Challenge]:',
                mockError,
            );
            expect(result).toEqual(mockResponse);
        });
    });

    // Coverage for the vote-selection loop. It must terminate even when the endpoint repeats
    // an id: a random-sampling loop ending on `uniqueImageIds.size === images.length` never
    // reaches that condition and spins forever, synchronously. A synchronous infinite loop
    // cannot be bounded by Jest's testTimeout (that needs a free event loop), so such a loop
    // would hang the worker rather than fail.
    describe('submitVotes — selection loop', () => {
        const countOccurrences = (haystack: string, needle: string) => haystack.split(needle).length - 1;

        const buildVoteImages = (images: VoteImage[], exposureFactor = 0) => ({
            challenge: { id: '123', title: 'Test Challenge' },
            voting: { exposure: { exposure_factor: exposureFactor } },
            images,
        });

        test('preserves shuffle draws and exact request order with duplicate IDs', async () => {
            const random = jest.spyOn(Math, 'random').mockReturnValueOnce(0).mockReturnValueOnce(0.9);
            makePostRequest.mockResolvedValueOnce({ success: true });
            try {
                await submitVotes(
                    buildVoteImages([
                        { id: 'a &', ratio: 10 },
                        { id: 'b', ratio: 20 },
                        { id: 'a &', ratio: 99 },
                        { id: 'c', ratio: 30 },
                    ]),
                    'test-token',
                    100,
                    2,
                );
                expect(random).toHaveBeenCalledTimes(2);
                expect(makePostRequest.mock.calls[0][2]).toBe(
                    'c_id=123&image_ids[]=c&image_ids[]=b&layout=scroll&viewed_image_ids[]=a%20%26&viewed_image_ids[]=b&viewed_image_ids[]=a%20%26&viewed_image_ids[]=c',
                );
            } finally {
                random.mockRestore();
            }
        });

        test('terminates and votes each id once when the API repeats an image id', async () => {
            makePostRequest.mockResolvedValueOnce({ success: true });

            await submitVotes(
                buildVoteImages([
                    { id: 'img1', ratio: 1 },
                    { id: 'img1', ratio: 1 },
                    { id: 'img2', ratio: 1 },
                ]),
                'test-token',
            );

            expect(makePostRequest).toHaveBeenCalledTimes(1);
            const body = makePostRequest.mock.calls[0][2]!;
            expect(countOccurrences(body, '&image_ids[]=img1')).toBe(1);
            expect(countOccurrences(body, '&image_ids[]=img2')).toBe(1);
        });

        test('does not warn about insufficient images when the target was actually reached', async () => {
            makePostRequest.mockResolvedValueOnce({ success: true });

            // Two images at 60% each overshoot the 100% target on the final one. An
            // exhaustion-based break would warn here anyway, reporting a shortfall that
            // never happened.
            await submitVotes(
                buildVoteImages([
                    { id: 'img1', ratio: 60 },
                    { id: 'img2', ratio: 60 },
                ]),
                'test-token',
            );

            expect(mockWarningFn).not.toHaveBeenCalledWith(
                expect.stringContaining('Insufficient images'),
                expect.anything(),
            );
            expect(mockSuccessFn).toHaveBeenCalledWith(
                expect.stringContaining('2 images, ~100.0% exposure'),
                null,
                expect.any(Number),
            );
        });

        test('keeps voting when an image carries no usable ratio', async () => {
            makePostRequest.mockResolvedValueOnce({ success: true });

            // `exposure_factor += undefined` yields NaN, and `NaN < target` is false — so a
            // naive loop stops after a single image and submits a near-empty ballot silently.
            await submitVotes(buildVoteImages([{ id: 'img1' }, { id: 'img2' }, { id: 'img3' }]), 'test-token');

            const body = makePostRequest.mock.calls[0][2]!;
            expect(countOccurrences(body, '&image_ids[]=')).toBe(3);
            expect(mockWarningFn).toHaveBeenCalledWith(expect.stringContaining('no usable exposure ratio'), null);
        });

        test('still warns when the pool genuinely cannot reach the target', async () => {
            makePostRequest.mockResolvedValueOnce({ success: true });

            await submitVotes(
                buildVoteImages([
                    { id: 'img1', ratio: 1 },
                    { id: 'img2', ratio: 1 },
                ]),
                'test-token',
            );

            expect(mockWarningFn).toHaveBeenCalledWith(expect.stringContaining('Insufficient images'), null);
        });

        describe('maxVotes cap', () => {
            const pool = (count: number, ratio = 1) =>
                buildVoteImages(Array.from({ length: count }, (_, i) => ({ id: `img${i}`, ratio })));
            const votedCount = () => countOccurrences(makePostRequest.mock.calls[0][2]!, '&image_ids[]=');
            const insufficient = expect.stringContaining('Insufficient images');

            test('votes on exactly the cap, never one more, and does not warn', async () => {
                makePostRequest.mockResolvedValueOnce({ success: true });

                await submitVotes(pool(10), 'test-token', 100, 4);

                expect(votedCount()).toBe(4);
                expect(mockWarningFn).not.toHaveBeenCalledWith(insufficient, expect.anything());
            });

            test('the exposure stop wins when the target is reached before the cap', async () => {
                makePostRequest.mockResolvedValueOnce({ success: true });

                await submitVotes(pool(10, 30), 'test-token', 100, 8);

                expect(votedCount()).toBe(4);
                expect(mockWarningFn).not.toHaveBeenCalledWith(insufficient, expect.anything());
            });

            test('still warns when the pool runs out at exactly the cap below the target', async () => {
                makePostRequest.mockResolvedValueOnce({ success: true });

                await submitVotes(pool(3), 'test-token', 100, 3);

                expect(votedCount()).toBe(3);
                expect(mockWarningFn).toHaveBeenCalledWith(insufficient, null);
            });

            test.each([
                ['undefined', undefined],
                ['zero', 0],
                ['negative', -2],
                ['NaN', NaN],
                ['Infinity', Infinity],
            ])('%s means no cap', async (_name, maxVotes) => {
                makePostRequest.mockResolvedValueOnce({ success: true });

                await submitVotes(pool(5), 'test-token', 100, maxVotes);

                expect(votedCount()).toBe(5);
            });

            test('a fractional cap rounds down', async () => {
                makePostRequest.mockResolvedValueOnce({ success: true });

                await submitVotes(pool(5), 'test-token', 100, 2.9);

                expect(votedCount()).toBe(2);
            });
        });
    });
});
