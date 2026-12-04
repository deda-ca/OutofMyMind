// Jarvis for Android (docs/android.md). The version is Jarvis's own, from the repository's package.json.
plugins {
    id("com.android.application")
}

/** Jarvis's version, e.g. "2.1.0", from the root package.json (scripts/release.sh sets it). */
val jarvisVersion: String = Regex("\"version\"\\s*:\\s*\"([^\"]+)\"")
    .find(rootProject.file("../../package.json").readText())?.groupValues?.get(1)
    ?: throw GradleException("No version in the root package.json")

/**
 * The versionCode Android compares for updates: major * 1 000 000 + minor * 1 000 + patch (2.1.0 → 2001000).
 * The same formula as AppVersion.code in the app; -PversionCode=<n> overrides it.
 */
fun versionCodeOf(version: String): Int {
    val (major, minor, patch) = Regex("^(\\d+)\\.(\\d+)\\.(\\d+)").find(version)?.destructured
        ?: throw GradleException("Not a version: $version")
    return major.toInt() * 1_000_000 + minor.toInt() * 1_000 + patch.toInt()
}

val overrideCode: String? = providers.gradleProperty("versionCode").orNull
val keystorePath: String? = providers.environmentVariable("ANDROID_KEYSTORE").orNull
val keystorePassword: String? = providers.environmentVariable("ANDROID_KEYSTORE_PASSWORD").orNull
val canSign = !keystorePath.isNullOrBlank() && !keystorePassword.isNullOrBlank()

android {
    namespace = "dev.jarvis.phone"
    compileSdk = 36

    defaultConfig {
        applicationId = "dev.jarvis.phone"
        minSdk = 29
        targetSdk = 36
        versionName = jarvisVersion
        versionCode = overrideCode?.toInt() ?: versionCodeOf(jarvisVersion)
        // Every current phone is 64-bit ARM. The app has no native code of its own; this keeps it so.
        ndk { abiFilters += listOf("arm64-v8a") }
    }

    signingConfigs {
        if (canSign) {
            create("release") {
                storeFile = file(keystorePath!!)
                storePassword = keystorePassword
                keyAlias = "jarvis"
                keyPassword = keystorePassword
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            if (canSign) signingConfig = signingConfigs.getByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        buildConfig = true
    }

    testOptions {
        // Android's classes in JVM tests return defaults rather than throw (the tests cover only the pure parts).
        unitTests.isReturnDefaultValues = true
    }
}

// A release build is signed with the release key, or not made at all: an APK signed otherwise couldn't update the
// one on the phone (docs/android.md, The signing key).
val checkReleaseKey = tasks.register("checkReleaseKey") {
    val ok = canSign
    doLast {
        if (!ok) {
            throw GradleException(
                "A release build needs the release key: set ANDROID_KEYSTORE (the .jks file's path) and ANDROID_KEYSTORE_PASSWORD " +
                    "(alias jarvis), or run scripts/build-android.sh <dataDir>. ./gradlew assembleDebug builds without it.",
            )
        }
    }
}
tasks.configureEach { if (name == "preReleaseBuild") dependsOn(checkReleaseKey) }

dependencies {
    // The socket and the HTTP calls (pairing, the version, the update). 5.5 needs API 37 to compile against.
    implementation("com.squareup.okhttp3:okhttp:5.4.0")
    // The page's bridge: WebViewCompat.addWebMessageListener, allowed only for Jarvis's own address.
    implementation("androidx.webkit:webkit:1.18.0")

    testImplementation("junit:junit:4.13.2")
    // Android's org.json is a stub on the JVM: the real one, for the protocol's tests.
    testImplementation("org.json:json:20260814")
}
