package com.benkhodabandeh.vincent

import kotlin.math.sqrt

/**
 * RAW frame statistics for the phone meter (blueprint section 4.2).
 * Pure Kotlin with no Android types, so the JVM unit tests cover it.
 *
 * Rules:
 *  - Use only a small circle at the centre of the frame
 *    radius 0.15 * min(w/2, h/2)).
 *  - Keep the four Bayer positions separate. Group them into R, G1, G2 and B
 *    with the sensor color filter order (RGGB, GRBG, GBRG or BGGR).
 *  - Subtract the black level per Bayer position. Negative noise values stay
 *    negative: nothing is clipped to zero before the mean.
 *  - Use a trimmed mean to reject hot pixels and outliers.
 *  - Count pixels at or above the white level; the caller fails a frame with
 *    too many clipped pixels.
 */
object FrameStats {

    class Analysis(
        /** Normalised R, G, B after black-level subtraction. G is the mean of G1 and G2. */
        val mean: DoubleArray,
        /** Raw code-value means: R, G1, G2, B. */
        val rawMean: DoubleArray,
        val blackLevel: DoubleArray,
        val whiteLevel: Int,
        /** Fraction of pixels at or above the white level, in percent. */
        val whiteClipPct: Double,
        /** Number of Bayer quads used. */
        val quads: Int,
    )

    /**
     * Trimmed mean of a sorted copy of [values]: drop [dropEachSide] values from
     * both ends, then average the rest.
     */
    fun trimmedMean(values: DoubleArray, dropEachSide: Int): Double {
        require(values.isNotEmpty()) { "values is empty" }
        val sorted = values.clone()
        sorted.sort()
        val drop = dropEachSide.coerceIn(0, (sorted.size - 1) / 2)
        var sum = 0.0
        for (i in drop until sorted.size - drop) sum += sorted[i]
        return sum / (sorted.size - 2 * drop)
    }

    private fun trimmedMeanInts(values: IntArray, dropEachSide: Int): Double {
        val sorted = values.clone()
        sorted.sort()
        val drop = dropEachSide.coerceIn(0, (sorted.size - 1) / 2)
        var sum = 0L
        for (i in drop until sorted.size - drop) sum += sorted[i]
        return sum.toDouble() / (sorted.size - 2 * drop)
    }

    /**
     * Analyse the central circle of a RAW16 frame.
     *
     * @param pixels row-major RAW16 data (unsigned 16-bit values held in shorts)
     * @param width frame width in pixels
     * @param height frame height in pixels
     * @param rowStride distance between row starts, in pixels
     * @param windowFraction diameter of the central reading circle as a fraction of
     *   the frame's short side (0.05 .. 1.0). 0.15 uses a small centre spot
     *   Colorimeter RAW path (circle radius 0.15 * min(w/2, h/2)).
     * @param blackLevel black level per Bayer position (fractional values kept), in the pattern order:
     *   (0,0), (1,0), (0,1), (1,1) = top-left, top-right, bottom-left, bottom-right
     * @param whiteLevel code value of full scale
     * @param trimPct fraction dropped from each end as the trimmed mean
     * @param cfa color filter order of the sensor: RGGB (default), GRBG, GBRG or BGGR
     */
    fun analyse(
        pixels: ShortArray,
        width: Int,
        height: Int,
        rowStride: Int,
        windowFraction: Double = 0.15,
        blackLevel: DoubleArray = doubleArrayOf(64.0, 64.0, 64.0, 64.0),
        whiteLevel: Int = 1023,
        trimPct: Double = 0.02,
        cfa: String = "RGGB",
    ): Analysis {
        require(width >= 8 && height >= 8) { "Frame is too small: ${width}x$height" }
        require(rowStride >= width) { "rowStride $rowStride is smaller than width $width" }
        require(blackLevel.size == 4) { "blackLevel needs 4 values" }
        require(whiteLevel > 0) { "whiteLevel must be positive" }

        // Reading area: a circle at the frame centre
        // Colorimeter RAW path. The circle stays away from the bezel, the screen
        // edges and lens-shading falloff, and tolerates a phone that is slightly
        // off-centre. A square of the same size would pull in the darker corners.
        val fraction = windowFraction.coerceIn(0.05, 1.0)
        val radius = 0.5 * fraction * minOf(width, height)
        val cx = width / 2.0
        val cy = height / 2.0
        val r2 = radius * radius
        fun inside(px: Int, py: Int): Boolean {
            val dx = px + 0.5 - cx
            val dy = py + 0.5 - cy
            return dx * dx + dy * dy <= r2
        }

        // Whole 2x2 Bayer quads whose four pixels are all inside the circle.
        val x0 = (maxOf(0, (cx - radius - 1).toInt() / 2) * 2).coerceAtMost(width - 2)
        val y0 = (maxOf(0, (cy - radius - 1).toInt() / 2) * 2).coerceAtMost(height - 2)
        val xEnd = minOf(width, (cx + radius + 1).toInt() + 2)
        val yEnd = minOf(height, (cy + radius + 1).toInt() + 2)
        val lastIndex = (yEnd - 1) * rowStride + (xEnd - 1)
        require(lastIndex < pixels.size) { "Frame buffer is smaller than the window needs" }

        fun quadInside(x: Int, y: Int): Boolean =
            inside(x, y) && inside(x + 1, y) && inside(x, y + 1) && inside(x + 1, y + 1)

        var n = 0
        var y = y0
        while (y < yEnd) {
            var x = x0
            while (x < xEnd) {
                if (quadInside(x, y)) n++
                x += 2
            }
            y += 2
        }
        require(n > 0) { "The central circle holds no Bayer quad" }

        // Positions: A = (0,0), B = (1,0), C = (0,1), D = (1,1) inside each 2x2 quad.
        val a = IntArray(n)
        val b = IntArray(n)
        val c = IntArray(n)
        val d = IntArray(n)
        var idx = 0
        var clipped = 0L
        var total = 0L

        y = y0
        while (y < yEnd) {
            val row0 = y * rowStride
            val row1 = (y + 1) * rowStride
            var x = x0
            while (x < xEnd) {
                if (quadInside(x, y)) {
                    val vA = pixels[row0 + x].toInt() and 0xFFFF
                    val vB = pixels[row0 + x + 1].toInt() and 0xFFFF
                    val vC = pixels[row1 + x].toInt() and 0xFFFF
                    val vD = pixels[row1 + x + 1].toInt() and 0xFFFF
                    a[idx] = vA
                    b[idx] = vB
                    c[idx] = vC
                    d[idx] = vD
                    idx++
                    if (vA >= whiteLevel) clipped++
                    if (vB >= whiteLevel) clipped++
                    if (vC >= whiteLevel) clipped++
                    if (vD >= whiteLevel) clipped++
                    total += 4
                }
                x += 2
            }
            y += 2
        }

        val drop = (n * trimPct.coerceIn(0.0, 0.2)).toInt()
        val mA = trimmedMeanInts(a, drop)
        val mB = trimmedMeanInts(b, drop)
        val mC = trimmedMeanInts(c, drop)
        val mD = trimmedMeanInts(d, drop)

        // Normalise each Bayer position against its own black level and the white level.
        // Negative noise values are kept: no clip to zero here.
        fun norm(m: Double, pos: Int): Double {
            val scale = (whiteLevel - blackLevel[pos]).coerceAtLeast(1.0)
            return (m - blackLevel[pos]) / scale
        }
        val pA = norm(mA, 0)
        val pB = norm(mB, 1)
        val pC = norm(mC, 2)
        val pD = norm(mD, 3)

        // Map the four Bayer positions to R, G1, G2 and B for this sensor.
        val nR: Double
        val nG1: Double
        val nG2: Double
        val nB: Double
        val mR: Double
        val mG1: Double
        val mG2: Double
        val mBl: Double
        when (cfa.uppercase()) {
            "GRBG" -> { nR = pB; nG1 = pA; nG2 = pD; nB = pC; mR = mB; mG1 = mA; mG2 = mD; mBl = mC }
            "GBRG" -> { nR = pC; nG1 = pA; nG2 = pD; nB = pB; mR = mC; mG1 = mA; mG2 = mD; mBl = mB }
            "BGGR" -> { nR = pD; nG1 = pC; nG2 = pB; nB = pA; mR = mD; mG1 = mC; mG2 = mB; mBl = mA }
            else -> { nR = pA; nG1 = pB; nG2 = pC; nB = pD; mR = mA; mG1 = mB; mG2 = mC; mBl = mD }
        }
        val nG = (nG1 + nG2) / 2.0

        return Analysis(
            mean = doubleArrayOf(nR, nG, nB),
            rawMean = doubleArrayOf(mR, mG1, mG2, mBl),
            blackLevel = blackLevel.copyOf(),
            whiteLevel = whiteLevel,
            whiteClipPct = if (total > 0) clipped * 100.0 / total else 0.0,
            quads = n,
        )
    }
}

/**
 * Averages several RAW frames of the same patch (blueprint 4.2 step 6).
 * Reports the mean per channel, the relative standard error and the
 * frame-to-frame noise as a percent of full scale.
 */
class FrameSeries {
    private val means = ArrayList<DoubleArray>()

    val count: Int get() = means.size

    fun clear() = means.clear()

    fun add(mean: DoubleArray) {
        require(mean.size == 3) { "A frame mean needs R, G, B" }
        means.add(doubleArrayOf(mean[0], mean[1], mean[2]))
    }

    class Result(
        val frames: Int,
        val mean: DoubleArray,
        val stdErrorPct: Double,
        /** Largest per-channel standard deviation across frames, in percent of full scale. */
        val noisePct: Double = 0.0,
    )

    fun result(): Result {
        val n = means.size
        require(n > 0) { "No frames were added" }
        val out = DoubleArray(3)
        var worstSePct = 0.0
        var worstSigmaPct = 0.0
        for (c in 0..2) {
            val col = DoubleArray(n) { means[it][c] }
            var sum = 0.0
            for (v in col) sum += v
            val rawMean = sum / n
            val m = FrameStats.trimmedMean(col, if (n >= 6) 1 else 0)
            out[c] = m
            if (n > 1) {
                var ss = 0.0
                for (v in col) ss += (v - rawMean) * (v - rawMean)
                val sigma = sqrt(ss / (n - 1))
                val se = sigma / sqrt(n.toDouble())
                // Relative to the larger of the mean and 2e-3: dark patches have little signal.
                worstSePct = maxOf(worstSePct, se / maxOf(m, 0.002) * 100.0)
                worstSigmaPct = maxOf(worstSigmaPct, sigma * 100.0)
            }
        }
        return Result(n, out, worstSePct, worstSigmaPct)
    }
}
