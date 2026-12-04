package dev.jarvis.phone

/** The app's versions: Jarvis's own ("2.1.0"), and the versionCode Android compares. */
object Versions {
    /**
     * major * 1 000 000 + minor * 1 000 + patch, so 2.1.0 is 2001000. The same formula as app/build.gradle.kts and
     * scripts/build-android.sh read back from the APK. Null if it isn't x.y.z.
     */
    fun code(version: String): Int? {
        val match = Regex("^v?(\\d+)\\.(\\d+)\\.(\\d+)").find(version.trim()) ?: return null
        val (major, minor, patch) = match.destructured.toList().map { it.toInt() }
        if (minor > 999 || patch > 999) return null
        return major * 1_000_000 + minor * 1_000 + patch
    }

    /** A version name from Jarvis (`welcome`'s `appVersion`, "2.1.0") with its versionCode; null if it isn't one. */
    fun of(name: String?): AppVersion? = name?.let { n -> code(n)?.let { AppVersion(n, it) } }

    /** Whether [newest] (from Jarvis) is newer than the app running ([current], its versionCode). */
    fun isNewer(newest: AppVersion?, current: Int): Boolean = newest != null && newest.versionCode > current
}
