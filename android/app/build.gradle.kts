import java.security.SecureRandom
import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

val keystorePropsFile = rootProject.file("keystore.properties")
val keystoreProps = Properties().apply {
    if (keystorePropsFile.exists()) {
        keystorePropsFile.inputStream().use { load(it) }
    }
}

val localPropsFile = rootProject.file("local.properties")
val localProps = Properties().apply {
    if (localPropsFile.exists()) {
        localPropsFile.inputStream().use { load(it) }
    }
}

fun signingProp(envKey: String, propKey: String): String? =
    System.getenv(envKey)?.takeIf { it.isNotBlank() }
        ?: keystoreProps.getProperty(propKey)?.takeIf { it.isNotBlank() }

fun endpointProp(envKey: String, propKey: String): String =
    (System.getenv(envKey)?.takeIf { it.isNotBlank() }
        ?: (project.findProperty(propKey) as? String)?.takeIf { it.isNotBlank() }
        ?: localProps.getProperty(propKey)?.takeIf { it.isNotBlank() }
        ?: "").trim().trimEnd('/')

val releaseStorePath = signingProp("CASPIER_KEYSTORE_PATH", "storeFile")
val releaseStorePassword = signingProp("CASPIER_KEYSTORE_PASSWORD", "storePassword")
val releaseKeyAlias = signingProp("CASPIER_KEY_ALIAS", "keyAlias")
val releaseKeyPassword = signingProp("CASPIER_KEY_PASSWORD", "keyPassword")
val hasReleaseSigning = !releaseStorePath.isNullOrBlank() &&
    !releaseStorePassword.isNullOrBlank() &&
    !releaseKeyAlias.isNullOrBlank() &&
    !releaseKeyPassword.isNullOrBlank() &&
    rootProject.file(releaseStorePath).exists()

/**
 * Generates an XOR + index-mixed Kotlin byte-table container at compile time from CI environment
 * secrets so endpoint hosts and bot handles never appear as plaintext literals in git or strings.xml.
 */
val sealedGenDir = layout.buildDirectory.dir("generated/caspier/kotlin")

val generateSealedConfig by tasks.registering {
    val workerUrl = endpointProp("CASPER_WORKER_URL", "caspier.workerUrl")
    val botUsername = endpointProp("TELEGRAM_BOT_USERNAME", "caspier.botUsername").removePrefix("@")
    val platformFallbackUrl = endpointProp("CASPIER_PLATFORM_URL", "caspier.platformUrl")

    inputs.property("wLen", workerUrl.length)
    inputs.property("wHash", workerUrl.hashCode())
    inputs.property("bHash", botUsername.hashCode())
    inputs.property("pHash", platformFallbackUrl.hashCode())
    outputs.dir(sealedGenDir)

    doLast {
        val rng = SecureRandom()
        val pad = ByteArray(32).also { rng.nextBytes(it) }
        val salt = ByteArray(16).also { rng.nextBytes(it) }

        fun sealString(raw: String, domainTag: Int): Pair<String, Int> {
            val bytes = raw.toByteArray(Charsets.UTF_8)
            val encoded = IntArray(bytes.size) { idx ->
                val p = pad[(idx + domainTag) % pad.size].toInt() and 0xFF
                val s = salt[(idx * 7 + domainTag) % salt.size].toInt() and 0xFF
                val mix = (p xor ((idx * 31 + domainTag * 17) and 0xFF) xor s) and 0xFF
                (bytes[idx].toInt() and 0xFF) xor mix
            }
            return encoded.joinToString(", ") to bytes.size
        }

        val padLiteral = pad.joinToString(", ") { (it.toInt() and 0xFF).toString() }
        val saltLiteral = salt.joinToString(", ") { (it.toInt() and 0xFF).toString() }
        val (wArr, _) = sealString(workerUrl, 13)
        val (bArr, _) = sealString(botUsername, 29)
        val (pArr, _) = sealString(platformFallbackUrl, 47)

        val outFile = sealedGenDir.get().file("com/caspier/app/security/SealedRuntimeConfig.kt").asFile
        outFile.parentFile.mkdirs()
        outFile.writeText(
            """
            package com.caspier.app.security

            internal object SealedRuntimeConfig {
                private val a = intArrayOf($padLiteral)
                private val b = intArrayOf($saltLiteral)
                private val d0 = intArrayOf($wArr)
                private val d1 = intArrayOf($bArr)
                private val d2 = intArrayOf($pArr)

                private fun openBytes(enc: IntArray, tag: Int): String {
                    if (enc.isEmpty()) return ""
                    val out = ByteArray(enc.size)
                    for (i in enc.indices) {
                        val p = a[(i + tag) % a.size] and 0xFF
                        val s = b[(i * 7 + tag) % b.size] and 0xFF
                        val mix = (p xor ((i * 31 + tag * 17) and 0xFF) xor s) and 0xFF
                        out[i] = (enc[i] xor mix).toByte()
                    }
                    return String(out, Charsets.UTF_8)
                }

                fun workerBaseUrl(): String = openBytes(d0, 13)
                fun botUsername(): String = openBytes(d1, 29)
                fun platformFallbackUrl(): String = openBytes(d2, 47)
            }
            """.trimIndent(),
            Charsets.UTF_8,
        )
    }
}

android {
    namespace = "com.caspier.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.caspier.app"
        minSdk = 24
        targetSdk = 35
        versionCode = 1
        versionName = "1.0.0"

        resourceConfigurations += listOf("fa", "en")
    }

    sourceSets.getByName("main").kotlin.srcDir(sealedGenDir)

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = rootProject.file(releaseStorePath!!)
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
                enableV1Signing = true
                enableV2Signing = true
                enableV3Signing = true
            }
        }
    }

    buildTypes {
        debug {
            isMinifyEnabled = false
            applicationIdSuffix = ".debug"
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            isDebuggable = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
            if (hasReleaseSigning) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

tasks.configureEach {
    if (name.startsWith("compile") && name.endsWith("Kotlin")) {
        dependsOn(generateSealedConfig)
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.11.00")
    implementation(composeBom)

    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.7")

    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")

    implementation("androidx.security:security-crypto:1.1.0-alpha06")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
}
