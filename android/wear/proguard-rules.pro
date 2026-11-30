# Compose, Tiles, complications and Play services ship their own keep rules, and
# the app reads JSON through Gson's tree API (no reflection on app classes).
# Keep crash reports readable.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile
