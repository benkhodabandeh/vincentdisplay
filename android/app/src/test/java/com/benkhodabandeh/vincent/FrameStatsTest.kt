package com.benkhodabandeh.vincent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class FrameStatsTest {

    private fun frame(width: Int, height: Int, r: Int, g: Int, b: Int, rowStride: Int = width): ShortArray {
        val out = ShortArray(rowStride * height)
        for (y in 0 until height) {
            val row = y * rowStride
            for (x in 0 until width step 2) {
                val evenRow = y % 2 == 0
                // RGGB
                out[row + x] = (if (evenRow) r else g).toShort()
                out[row + x + 1] = (if (evenRow) g else b).toShort()
            }
        }
        return out
    }

    @Test
    fun trimmedMeanDropsBothEnds() {
        val v = doubleArrayOf(1.0, 2.0, 3.0, 4.0, 100.0, 0.0, 5.0)
        // Sorted: 0,1,2,3,4,5,100. Drop 0 and 100: mean of 1,2,3,4,5 = 3
        assertEquals(3.0, FrameStats.trimmedMean(v, 1), 1e-12)
    }

    @Test
    fun trimmedMeanWithoutDropIsThePlainMean() {
        val v = doubleArrayOf(2.0, 4.0, 6.0, 8.0)
        assertEquals(5.0, FrameStats.trimmedMean(v, 0), 1e-12)
    }

    @Test
    fun subtractionBlackLevelKeepsChannelOrder() {
        val w = 16
        val h = 16
        val raw = frame(w, h, r = 300, g = 600, b = 900)
        val a = FrameStats.analyse(raw, w, h, w, 1.0, doubleArrayOf(64.0, 64.0, 64.0, 64.0), 1023)
        // (value - 64) / (1023 - 64)
        assertEquals((300 - 64) / 959.0, a.mean[0], 1e-9)
        assertEquals((600 - 64) / 959.0, a.mean[1], 1e-9)
        assertEquals((900 - 64) / 959.0, a.mean[2], 1e-9)
        assertEquals(300.0, a.rawMean[0], 1e-9)
        assertEquals(600.0, a.rawMean[1], 1e-9)
        assertEquals(600.0, a.rawMean[2], 1e-9)
        assertEquals(900.0, a.rawMean[3], 1e-9)
        assertEquals(0.0, a.whiteClipPct, 1e-12)
    }

    @Test
    fun twoGreensAreSeparatedThenAveraged() {
        // Put different values on G1 (row even, col odd) and G2 (row odd, col even).
        val w = 8
        val h = 8
        val raw = ShortArray(w * h)
        for (y in 0 until h) {
            for (x in 0 until w step 2) {
                raw[y * w + x] = 100 // R on even rows, G2 on odd rows
                raw[y * w + x + 1] = if (y % 2 == 0) 200 else 0 // G1 on even rows, B on odd rows
            }
        }
        val a = FrameStats.analyse(raw, w, h, w, 1.0, doubleArrayOf(0.0, 0.0, 0.0, 0.0), 1023)
        // G1 = 200, G2 = 100 -> G = 150
        assertEquals(200.0, a.rawMean[1], 1e-9)
        assertEquals(100.0, a.rawMean[2], 1e-9)
        assertEquals(150.0 / 1023.0, a.mean[1], 1e-9)
    }

    @Test
    fun negativeNoiseIsKeptBelowTheBlackLevel() {
        val w = 8
        val h = 8
        // All pixels read 60 while the black level is 64: the signal is -4 code values.
        val raw = frame(w, h, r = 60, g = 60, b = 60)
        val a = FrameStats.analyse(raw, w, h, w, 1.0, doubleArrayOf(64.0, 64.0, 64.0, 64.0), 1023)
        assertTrue("Negative means must not be clipped to zero", a.mean[0] < 0.0)
        assertEquals((60 - 64) / 959.0, a.mean[0], 1e-9)
    }

    @Test
    fun clipsAreCountedAgainstTheWhiteLevel() {
        val w = 8
        val h = 8
        // R channel clipped, G and B not.
        val raw = frame(w, h, r = 1023, g = 500, b = 200)
        val a = FrameStats.analyse(raw, w, h, w, 1.0, doubleArrayOf(64.0, 64.0, 64.0, 64.0), 1023)
        assertEquals(25.0, a.whiteClipPct, 1e-9)
    }

    @Test
    fun rowStridePaddingIsIgnored() {
        val w = 8
        val h = 8
        val stride = 12
        // RGGB with R=400, G=500, B=600; the stride padding stays at 9999.
        val raw = ShortArray(stride * h) { 9999 }
        for (y in 0 until h) {
            val row = y * stride
            for (x in 0 until w step 2) {
                if (y % 2 == 0) {
                    raw[row + x] = 400
                    raw[row + x + 1] = 500
                } else {
                    raw[row + x] = 500
                    raw[row + x + 1] = 600
                }
            }
            for (x in w until stride) raw[row + x] = 9999
        }
        val a = FrameStats.analyse(raw, w, h, stride, 1.0, doubleArrayOf(0.0, 0.0, 0.0, 0.0), 1023)
        assertEquals(400.0, a.rawMean[0], 1e-9)
        assertEquals(500.0, a.rawMean[1], 1e-9)
        assertEquals(500.0, a.rawMean[2], 1e-9)
        assertEquals(600.0, a.rawMean[3], 1e-9)
        assertEquals(0.0, a.whiteClipPct, 1e-12)
    }

    @Test
    fun onlyTheCentralWindowIsUsed() {
        val w = 32
        val h = 32
        // Center is uniform gray; the outer border is white and clipped.
        val raw = ShortArray(w * h) { 1000 }
        for (y in 8 until 24) {
            for (x in 8 until 24) raw[y * w + x] = 300
        }
        val a = FrameStats.analyse(raw, w, h, w, 0.5, doubleArrayOf(0.0, 0.0, 0.0, 0.0), 1023)
        // A 16 px diameter circle (radius 8) sits completely inside the 8..24 gray square.
        assertEquals(300.0, a.rawMean[0], 1e-9)
        assertEquals(0.0, a.whiteClipPct, 1e-12)
    }

    @Test
    fun readingAreaIsACentreCircleNotASquare() {
        val w = 64
        val h = 64
        // Gray disc of radius 10 px around the centre; everything outside is clipped white.
        val raw = ShortArray(w * h) { 1023 }
        val cx = w / 2.0
        val cy = h / 2.0
        for (y in 0 until h) {
            for (x in 0 until w) {
                val dx = x + 0.5 - cx
                val dy = y + 0.5 - cy
                if (dx * dx + dy * dy <= 100.0) raw[y * w + x] = 300
            }
        }
        // Diameter 16 px (radius 8) stays inside the disc.
        val small = FrameStats.analyse(raw, w, h, w, 0.25, doubleArrayOf(0.0, 0.0, 0.0, 0.0), 1023)
        assertEquals(300.0, small.rawMean[0], 1e-9)
        assertEquals(0.0, small.whiteClipPct, 1e-12)
        // Diameter 32 px (radius 16): a circle sees (1 - 100/256) = 61 % outside the disc.
        // A square of the same size would see 1 - 314/1024 = 69 % and darker corners.
        val big = FrameStats.analyse(raw, w, h, w, 0.5, doubleArrayOf(0.0, 0.0, 0.0, 0.0), 1023)
        assertTrue("clipped fraction was ${big.whiteClipPct}", big.whiteClipPct > 55.0 && big.whiteClipPct < 66.0)
    }

    @Test
    fun hotPixelsAreRejectedByTheTrimmedMean() {
        val w = 64
        val h = 64
        val raw = frame(w, h, r = 400, g = 400, b = 400)
        // 4 hot pixels out of 1024 red samples (0.4 %) -> trimmed at 2 % drops them.
        raw[0] = 1000
        raw[1] = 1000
        val a = FrameStats.analyse(raw, w, h, w, 1.0, doubleArrayOf(0.0, 0.0, 0.0, 0.0), 1023, trimPct = 0.02)
        assertEquals(400.0, a.rawMean[0], 1e-9)
    }

    @Test
    fun frameSeriesAveragesFramesAndReportsStandardError() {
        val s = FrameSeries()
        val values = doubleArrayOf(0.500, 0.502, 0.498, 0.501, 0.499, 0.500)
        for (v in values) s.add(doubleArrayOf(v, v, v))
        val r = s.result()
        assertEquals(6, r.frames)
        assertEquals(0.500, r.mean[0], 1e-9)
        // Standard deviation of the six values is ~0.00141; SE = 0.00141 / sqrt(6) = 0.000576 -> 0.115 %
        assertTrue("std error was ${r.stdErrorPct}", r.stdErrorPct > 0.09 && r.stdErrorPct < 0.15)
    }

    @Test
    fun frameSeriesOnDarkPatchUsesTwoThousandthsFloor() {
        val s = FrameSeries()
        s.add(doubleArrayOf(0.0, 0.0, 0.0))
        s.add(doubleArrayOf(0.0001, 0.0001, 0.0001))
        val r = s.result()
        assertTrue(r.stdErrorPct < 5.0)
    }

    @Test
    fun fractionalBlackLevelIsKept() {
        val w = 16
        val h = 16
        val raw = ShortArray(w * h) { 100.toShort() }
        val a = FrameStats.analyse(raw, w, h, w, 1.0, doubleArrayOf(63.5, 63.5, 63.5, 63.5), 1023)
        // Half a code of black level is about 0.05 % of full scale: it must not be rounded away.
        val expected = (100.0 - 63.5) / (1023.0 - 63.5)
        assertEquals(expected, a.mean[0], 1e-12)
        assertEquals(expected, a.mean[1], 1e-12)
        assertEquals(expected, a.mean[2], 1e-12)
    }
}
