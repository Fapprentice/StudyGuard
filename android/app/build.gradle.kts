import java.security.MessageDigest

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.lianyue.studyguard.mobile"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.lianyue.studyguard.mobile"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}


// The pinned Gradle distribution already contains JUnit 4 + Hamcrest. Use it for
// offline builds when the Maven artifacts are absent; never add these to the APK.
dependencies {
    // JVM contracts use the real JSON implementation, never the mockable android.jar stubs.
    // It is test-only. Android Studio bundles the same published 20240205 jar for offline builds.
    val studioJson = providers.gradleProperty("sgTestJsonJar").orNull?.let { file(it) } ?: 
        file((System.getenv("ProgramFiles") ?: "") + "/Android/Android Studio/plugins/grazie/lib/org.json-json.jar")
    if (gradle.startParameter.isOffline && studioJson.isFile) {
        val hash=MessageDigest.getInstance("SHA-256").digest(studioJson.readBytes()).joinToString(""){"%02x".format(it)}
        require(hash == "fa1a4be14b234ba759b595acecb3fa2adee6f5243ae7b036cd31f31b70b1b4c9"){"Unexpected offline JSON test jar"}
        testImplementation(files(studioJson))
    } else { testImplementation("org.json:json:20240205") }
    val bundledTests = listOf("junit-4.13.2.jar", "hamcrest-core-1.3.jar")
        .map { gradle.gradleHomeDir!!.resolve("lib/$it") }
    if (gradle.startParameter.isOffline && bundledTests.all { it.isFile }) {
        testImplementation(files(bundledTests))
    } else {
        testImplementation("junit:junit:4.13.2")
    }
}
