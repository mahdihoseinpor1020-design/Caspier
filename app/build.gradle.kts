import com.google.gms.googleservices.GoogleServicesPlugin.MissingGoogleServicesStrategy
import java.security.SecureRandom
import java.util.Properties

plugins {
  alias(libs.plugins.android.application)
  alias(libs.plugins.kotlin.compose)
  // alias(libs.plugins.google.devtools.ksp)
  alias(libs.plugins.secrets)
  alias(libs.plugins.google.services)
  // alias(libs.plugins.kotlin.serialization)
}

android {
  namespace = "com.example"
  compileSdk { version = release(36) { minorApiLevel = 1 } }

  defaultConfig {
    applicationId = "com.aistudio.casper.kxmpzq"
    minSdk = 24
    targetSdk = 36
    versionCode = 1
    versionName = "1.0"

    testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
  }

  // Do not remove or modify these signingConfigs. They are necessary for building, installing,
  // and updating Android apps in AI Studio.
  signingConfigs {
    create("release") {
      val keystorePath = System.getenv("KEYSTORE_PATH") ?: "${rootDir}/my-upload-key.jks"
      storeFile = file(keystorePath)
      storePassword = System.getenv("STORE_PASSWORD")
      keyAlias = "upload"
      keyPassword = System.getenv("KEY_PASSWORD")
    }
    create("debugConfig") {
      storeFile = file("${rootDir}/debug.keystore")
      storePassword = "android"
      keyAlias = "androiddebugkey"
      keyPassword = "android"
    }
  }

  buildTypes {
    release {
      isCrunchPngs = false
      isMinifyEnabled = true
      isShrinkResources = true
      proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
      // Do not remove or modify this signingConfig assignment. It is necessary for Android apps in
      // AI Studio.
      signingConfig = signingConfigs.getByName("release")
    }
    debug {
      // Do not remove or modify this signingConfig assignment. It is necessary for Android apps in
      // AI Studio.
      signingConfig = signingConfigs.getByName("debugConfig")
    }
  }
  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_11
    targetCompatibility = JavaVersion.VERSION_11
  }
  buildFeatures {
    compose = true
    buildConfig = true
  }
  testOptions { unitTests { isIncludeAndroidResources = true } }
  dependenciesInfo {
    includeInApk = false
    includeInBundle = true
  }
}

// Configure the Secrets Gradle Plugin to use .env and .env.example files
// to match the convention used in Web projects.
secrets {
  propertiesFileName = ".env"
  defaultPropertiesFileName = ".env.example"
  ignoreList.add("FIREBASE_APPCHECK_DEBUG_TOKEN")
  ignoreList.add("SUPABASE_URL")
  ignoreList.add("SUPABASE_KEY")
  ignoreList.add("CASPER_WORKER_URL")
  ignoreList.add("CASPER_BOT_USERNAME")
  ignoreList.add("TELEGRAM_BOT_TOKEN")
}

val casperVaultDir = layout.buildDirectory.dir("generated/source/casperVault/main/kotlin")

val generateCasperSecretVault by tasks.registering {
  val envFile = rootProject.file(".env")
  val exampleFile = rootProject.file(".env.example")
  val outDirProvider = casperVaultDir
  if (exampleFile.exists()) inputs.file(exampleFile)
  if (envFile.exists()) inputs.file(envFile)
  outputs.dir(outDirProvider)

  doLast {
    val props = Properties()
    if (exampleFile.exists()) {
      exampleFile.inputStream().use { stream -> props.load(stream) }
    }
    if (envFile.exists()) {
      envFile.inputStream().use { stream -> props.load(stream) }
    }
    fun resolveSecret(name: String): String {
      val envVal = System.getenv(name)?.trim().orEmpty()
      if (envVal.isNotEmpty()) return envVal
      return props.getProperty(name, "").trim().trim('"', '\'')
    }
    val keys = listOf(
      "SUPABASE_URL",
      "SUPABASE_KEY",
      "CASPER_WORKER_URL",
      "CASPER_BOT_USERNAME",
      "TELEGRAM_BOT_TOKEN",
    )
    val outDir = outDirProvider.get().asFile.resolve("com/example/security")
    outDir.mkdirs()
    val rng = SecureRandom()
    val sb = StringBuilder()
    sb.appendLine("package com.example.security")
    sb.appendLine()
    sb.appendLine("internal object CompiledSecrets {")
    for (key in keys) {
      val rawBytes = resolveSecret(key).toByteArray(Charsets.UTF_8)
      val mask = ByteArray(rawBytes.size.coerceAtLeast(1))
      rng.nextBytes(mask)
      val encoded = IntArray(rawBytes.size) { i ->
        val m = mask[i].toInt() and 0xFF
        val salt = (i * 41 + 23) and 0xFF
        ((rawBytes[i].toInt() and 0xFF) xor m xor salt) and 0xFF
      }
      val maskLiteral = mask.take(rawBytes.size.coerceAtLeast(1)).joinToString(", ") { "${it.toInt() and 0xFF}" }
      val dataLiteral = encoded.joinToString(", ")
      val fnName = key.lowercase().split("_").mapIndexed { idx, part ->
        if (idx == 0) part else part.replaceFirstChar { it.uppercase() }
      }.joinToString("")
      sb.appendLine("    fun $fnName(): String {")
      sb.appendLine("        val m = intArrayOf($maskLiteral)")
      sb.appendLine("        val d = intArrayOf($dataLiteral)")
      sb.appendLine("        if (d.isEmpty()) return \"\"")
      sb.appendLine("        val out = ByteArray(d.size)")
      sb.appendLine("        for (i in d.indices) {")
      sb.appendLine("            val salt = (i * 41 + 23) and 0xFF")
      sb.appendLine("            out[i] = ((d[i] xor m[i] xor salt) and 0xFF).toByte()")
      sb.appendLine("        }")
      sb.appendLine("        return String(out, Charsets.UTF_8)")
      sb.appendLine("    }")
    }
    sb.appendLine("}")
    outDir.resolve("CompiledSecrets.kt").writeText(sb.toString(), Charsets.UTF_8)
  }
}

android.sourceSets.getByName("main").kotlin.directories.add("build/generated/source/casperVault/main/kotlin")
tasks.named("preBuild") {
  dependsOn(generateCasperSecretVault)
}

googleServices { missingGoogleServicesStrategy = MissingGoogleServicesStrategy.WARN }

// Some unused dependencies are commented out below instead of being removed.
// This makes it easy to add them back in the future if needed.
dependencies {
  implementation(platform(libs.androidx.compose.bom))
  // implementation(platform(libs.firebase.bom))
  // implementation(libs.accompanist.permissions)
  implementation(libs.androidx.activity.compose)
  // implementation(libs.androidx.camera.camera2)
  // implementation(libs.androidx.camera.core)
  // implementation(libs.androidx.camera.lifecycle)
  // implementation(libs.androidx.camera.view)
  implementation(libs.androidx.compose.material.icons.core)
  implementation(libs.androidx.compose.material.icons.extended)
  implementation(libs.androidx.compose.material3)
  implementation(libs.androidx.compose.ui)
  implementation(libs.androidx.compose.ui.graphics)
  implementation(libs.androidx.compose.ui.tooling.preview)
  implementation(libs.androidx.core.ktx)
  implementation(libs.androidx.datastore.preferences)
  implementation(libs.androidx.lifecycle.runtime.compose)
  implementation(libs.androidx.lifecycle.runtime.ktx)
  implementation(libs.androidx.lifecycle.viewmodel.compose)
  // implementation(libs.androidx.navigation.compose)
  // implementation(libs.androidx.room.ktx)
  // implementation(libs.androidx.room.runtime)
  // implementation(libs.coil.compose)
  implementation(libs.converter.moshi)
  // implementation(libs.firebase.ai)
  // Uncomment to use Firestore:
  // implementation(libs.firebase.firestore)

  // Uncomment ALL FOUR of the following dependencies together to use Firebase Auth and Google
  // Sign-In via Credential Manager:
  // implementation(libs.firebase.auth)
  // implementation(libs.androidx.credentials)
  // implementation(libs.androidx.credentials.play.services)
  // implementation(libs.googleid)
  // implementation(libs.firebase.appcheck.recaptcha)
  // implementation(libs.firebase.appcheck.debug)
  implementation(libs.kotlinx.coroutines.android)
  implementation(libs.kotlinx.coroutines.core)
  // implementation(libs.kotlinx.serialization.json)
  implementation(libs.logging.interceptor)
  implementation(libs.moshi.kotlin)
  implementation(libs.okhttp)
  // implementation(libs.play.services.location)
  implementation(libs.retrofit)
  testImplementation(libs.androidx.compose.ui.test.junit4)
  testImplementation(libs.androidx.core)
  testImplementation(libs.androidx.junit)
  testImplementation(libs.junit)
  testImplementation(libs.kotlinx.coroutines.test)
  testImplementation(libs.robolectric)
  androidTestImplementation(platform(libs.androidx.compose.bom))
  androidTestImplementation(libs.androidx.compose.ui.test.junit4)
  androidTestImplementation(libs.androidx.espresso.core)
  androidTestImplementation(libs.androidx.junit)
  androidTestImplementation(libs.androidx.runner)
  debugImplementation(libs.androidx.compose.ui.test.manifest)
  debugImplementation(libs.androidx.compose.ui.tooling)
  // "ksp"(libs.androidx.room.compiler)
  // "ksp"(libs.moshi.kotlin.codegen)
}
