# Aggressive R8 shrinking & obfuscation rules for 100% native Caspier app

-repackageclasses 'c.a'
-allowaccessmodification
-overloadaggressively

# Strip all verbose & debug logging in release builds
-assumenosideeffects class android.util.Log {
    public static boolean isLoggable(java.lang.String, int);
    public static int v(...);
    public static int d(...);
    public static int i(...);
    public static int w(...);
}

# Remove Kotlin debug Intrinsics metadata strings
-assumenosideeffects class kotlin.jvm.internal.Intrinsics {
    public static void checkNotNull(...);
    public static void checkNotNullParameter(...);
    public static void checkExpressionValueIsNotNull(...);
    public static void checkReturnedValueIsNotNull(...);
}

# Keep OkHttp / Tink (security-crypto) cleanly without warnings
-dontwarn okhttp3.**
-dontwarn okio.**
-dontwarn javax.annotation.**
-dontwarn org.conscrypt.**
-dontwarn org.bouncycastle.**
-dontwarn org.openjsse.**
-keepclassmembers class * extends com.google.crypto.tink.shaded.protobuf.GeneratedMessageLite {
    <fields>;
}

# R8 "missing class" fixes (Tink / security-crypto reference compile-time-only annotations)
-dontwarn com.google.errorprone.annotations.**
-dontwarn com.google.errorprone.annotations.concurrent.**
-dontwarn javax.annotation.concurrent.**
-dontwarn org.checkerframework.**
-dontwarn com.google.j2objc.annotations.**
-dontwarn kotlin.Unit
