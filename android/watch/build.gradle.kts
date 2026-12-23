plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.lianyue.studyguard.watch"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.lianyue.studyguard.watch"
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

// Keep watch JVM tests runnable with the pinned Gradle distribution offline.
dependencies {
    val bundledTests = listOf("junit-4.13.2.jar", "hamcrest-core-1.3.jar")
        .map { gradle.gradleHomeDir!!.resolve("lib/$it") }
    if (gradle.startParameter.isOffline && bundledTests.all { it.isFile }) {
        testImplementation(files(bundledTests))
    } else {
        testImplementation("junit:junit:4.13.2")
    }
}
