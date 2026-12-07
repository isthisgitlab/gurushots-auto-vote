package com.isthisgitlab.gurushotsautovote

import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Test

internal object Kotlin25CoverageFixtures {
    enum class Choice { FIRST, SECOND }

    fun exhaustive(choice: Choice, enabled: Boolean): Int = when (choice) {
        Choice.FIRST -> if (enabled) 1 else 2
        Choice.SECOND -> 3
    }

    fun hoistedCoroutine(enabled: Boolean): Int = runBlocking {
        if (enabled) 1 else 2
    }

    fun explicitDefault(value: Int): Int = when (value) {
        1 -> 1
        2 -> 2
        3 -> 3
        else -> error("Explicit default branch")
    }

    fun multipleCoroutineStates(enabled: Boolean): Int = runBlocking {
        yield()
        if (enabled) 1 else 2
    }
}

class Kotlin25CoverageFixturesTest {
    @Test
    fun exhaustiveWhenCoversEachCaseAndLeavesOneRealBranch() {
        assertEquals(1, Kotlin25CoverageFixtures.exhaustive(Kotlin25CoverageFixtures.Choice.FIRST, true))
        assertEquals(3, Kotlin25CoverageFixtures.exhaustive(Kotlin25CoverageFixtures.Choice.SECOND, false))
    }

    @Test
    fun hoistedCoroutineLeavesOneRealBranch() {
        assertEquals(1, Kotlin25CoverageFixtures.hoistedCoroutine(true))
    }

    @Test
    fun lookalikesLeaveRealBranches() {
        assertEquals(1, Kotlin25CoverageFixtures.explicitDefault(1))
        assertEquals(2, Kotlin25CoverageFixtures.explicitDefault(2))
        assertEquals(3, Kotlin25CoverageFixtures.explicitDefault(3))
        assertEquals(1, Kotlin25CoverageFixtures.multipleCoroutineStates(true))
    }
}
