#!/bin/sh
# Builds out/XRFCHarness.app. Fujifilm's libraries are symlinked from the
# installed FUJIFILM X RAW STUDIO, never copied into this repository: XRFC
# finds its resources (camera SDK bundle, PTP transport, capability data)
# through the running app's own Resources folder.
set -e
cd "$(dirname "$0")/../.."
XRS="/Applications/FUJIFILM X RAW STUDIO.app/Contents"
APP=out/XRFCHarness.app/Contents
mkdir -p "$APP/MacOS" "$APP/Resources"
cat > "$APP/Info.plist" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>com.fuji-recipe-sync.xrfc-harness</string>
  <key>CFBundleExecutable</key><string>xrfc-harness</string>
  <key>CFBundleName</key><string>XRFCHarness</string>
  <key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
EOF
for f in XGFXAPI.bundle FTLPTP.dylib XRFC.DAT xrfc_settings.ini; do
  ln -sfn "$XRS/Resources/$f" "$APP/Resources/$f"
done
clang -arch arm64 -O2 -Wall -fobjc-arc -framework Foundation -framework ImageCaptureCore \
  -o "$APP/MacOS/xrfc-harness" tools/camera/xrfc-harness.m
echo "built $APP/MacOS/xrfc-harness"
