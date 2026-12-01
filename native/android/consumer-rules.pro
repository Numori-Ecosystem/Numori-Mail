# JNA finds the core's functions and structures by reflection.
-keep class com.sun.jna.** { *; }
-keep class * implements com.sun.jna.** { *; }
-keep class mail.numori.core.** { *; }
-dontwarn java.awt.**
