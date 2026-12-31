import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import java.io.FileInputStream
import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Release signing credentials are never stored in source control.
// Provide them in android/keystore.properties (gitignored) or as environment
// variables: VINCENT_KEYSTORE_FILE, VINCENT_KEYSTORE_PASSWORD,
// VINCENT_KEY_ALIAS, VINCENT_KEY_PASSWORD. storeFile is resolved relative to
// the android/ directory. Without them, release builds are unsigned.
val keystoreProperties = Properties()
val keystorePropertiesFile = rootProject.file("keystore.properties")
if (keystorePropertiesFile.exists()) {
    FileInputStream(keystorePropertiesFile).use { keystoreProperties.load(it) }
}

fun signingValue(key: String, envName: String): String? =
    (keystoreProperties.getProperty(key) ?: System.getenv(envName))?.trim()?.takeIf { it.isNotEmpty() }

val releaseStoreFile = signingValue("storeFile", "VINCENT_KEYSTORE_FILE")?.let { rootProject.file(it) }
val releaseStorePassword = signingValue("storePassword", "VINCENT_KEYSTORE_PASSWORD")
val releaseKeyAlias = signingValue("keyAlias", "VINCENT_KEY_ALIAS")
val releaseKeyPassword = signingValue("keyPassword", "VINCENT_KEY_PASSWORD")
val hasReleaseSigning = releaseStoreFile?.exists() == true &&
    releaseStorePassword != null && releaseKeyAlias != null && releaseKeyPassword != null
if (!hasReleaseSigning) {
    logger.warn("Release signing is not configured (android/keystore.properties or VINCENT_KEYSTORE_* env vars); release builds will be unsigned.")
}

// Vincent Display for Android — capture companion app (live RAW meter).
// The UI is the Vite page "mobile.html" (built into ../dist). The Kotlin layer
// wraps it in a WebView and exposes the Camera2 RAW engine through a JS bridge.
android {
    namespace = "com.benkhodabandeh.vincent"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.benkhodabandeh.vincent"
        minSdk = 29
        targetSdk = 35
        versionCode = 3
        versionName = "1.0.0"
    }

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = releaseStoreFile
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        debug {
            isMinifyEnabled = false
        }
        release {
            isMinifyEnabled = false
            // Release APKs must not be debuggable. Camera/link diagnostics still
            // go to the app's own log file; WebView remote inspection is
            // debug-only (see MainActivity).
            isDebuggable = false
            signingConfig = if (hasReleaseSigning) signingConfigs.getByName("release") else null
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    packaging {
        resources.excludes += setOf("META-INF/*.kotlin_module")
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.webkit:webkit:1.12.1")
    testImplementation("junit:junit:4.13.2")
}

// Copy the built web UI (repo-root dist/) into the APK assets before every build.
// Run `npm run build` in the repository root first.
val syncWebAssets by tasks.registering(Sync::class) {
    from(rootProject.layout.projectDirectory.dir("../dist")) {
        include("mobile.html")
        include("assets/**")
    }
    into(layout.projectDirectory.dir("src/main/assets/www"))
}

tasks.named("preBuild") {
    dependsOn(syncWebAssets)
}
