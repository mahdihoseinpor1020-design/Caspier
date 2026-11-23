-optimizationpasses 3
-allowaccessmodification
-repackageclasses 'c.s.p'
-mergeinterfacesaggressively

# Strip all Android Log calls from Release bytecode
-assumenosideeffects class android.util.Log {
    public static boolean isLoggable(java.lang.String, int);
    public static int v(...);
    public static int i(...);
    public static int w(...);
    public static int d(...);
    public static int e(...);
    public static int wtf(...);
}

# Preserve Retrofit service definitions and Moshi JSON field names
-keepattributes Signature,RuntimeVisibleAnnotations,AnnotationDefault
-keepclassmembers,allowshrinking,allowobfuscation interface * {
    @retrofit2.http.* <methods>;
}
-keepclassmembers class * {
    @com.squareup.moshi.Json <fields>;
}
-keep @com.squareup.moshi.JsonClass class * { *; }
-keep class com.example.data.*Dto { *; }
-keep class com.example.data.Otp* { *; }
-keep class com.example.data.TelegramSend* { *; }
-keep class com.example.data.CasperWorker* { *; }

# Keep Kotlin reflection metadata required by Moshi KotlinJsonAdapterFactory
-keep class kotlin.Metadata { *; }
-keepclassmembers class kotlin.Metadata { *; }
-dontwarn okhttp3.**
-dontwarn retrofit2.**
-dontwarn org.conscrypt.**
-dontwarn org.bouncycastle.**
-dontwarn org.openjsse.**
