#!/bin/bash
# From the repository root: bash ios/build.sh [--smoke]
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ $# -gt 1 || ( $# -eq 1 && "$1" != --smoke && "$1" != --sim-only ) ]]; then
    echo "Usage: bash ios/build.sh [--smoke|--sim-only]" >&2
    exit 2
fi

plutil -lint ios/Info.plist
version=$(plutil -extract CFBundleShortVersionString raw ios/Info.plist)
bundle=$(plutil -extract CFBundleIdentifier raw ios/Info.plist)
minimum=$(plutil -extract MinimumOSVersion raw ios/Info.plist)
ipa="BaiLi-$version.ipa"
mkdir -p build
xcodebuild -version
xcrun swiftc --version

# Composite the transparent Android artwork onto white, using only the macOS SDK.
xcrun --sdk macosx swift - <<'SWIFT'
import Foundation
import CoreGraphics
import ImageIO

let input = URL(fileURLWithPath: "android/res/drawable-nodpi/icon.png")
let source = CGImageSourceCreateWithURL(input as CFURL, nil)!
let image = CGImageSourceCreateImageAtIndex(source, 0, nil)!
for scale in [2, 3] {
    let side = 60 * scale
    let frame = CGRect(x: 0, y: 0, width: CGFloat(side), height: CGFloat(side))
    let context = CGContext(data: nil, width: side, height: side, bitsPerComponent: 8,
                            bytesPerRow: side * 4, space: CGColorSpaceCreateDeviceRGB(),
                            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
    context.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
    context.fill(frame)
    context.interpolationQuality = .high
    context.draw(image, in: frame)
    let output = URL(fileURLWithPath: "build/Icon-60@\(scale)x.png")
    let dest = CGImageDestinationCreateWithURL(output as CFURL, "public.png" as CFString, 1, nil)!
    CGImageDestinationAddImage(dest, context.makeImage()!, nil)
    precondition(CGImageDestinationFinalize(dest))
}
SWIFT

build_app() {
    local sdk=$1 platform=$2 triple=$3 app=$4 sdk_path sdk_version
    sdk_path=$(xcrun --sdk "$sdk" --show-sdk-path)
    sdk_version=$(xcrun --sdk "$sdk" --show-sdk-version)
    echo "Building $app ($triple, $sdk $sdk_version)"
    rm -rf "$app"
    mkdir -p "$app"
    cp ios/Info.plist build/Icon-60@2x.png build/Icon-60@3x.png "$app/"
    cp -R web "$app/web"
    plutil -replace CFBundleSupportedPlatforms.0 -string "$platform" "$app/Info.plist"
    plutil -insert DTPlatformName -string "$sdk" "$app/Info.plist"
    plutil -insert DTSDKName -string "$sdk$sdk_version" "$app/Info.plist"
    local -a options=(-O) signing=(--sign -)
    if [[ "$sdk" == iphonesimulator ]]; then
        options=(-Onone -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __entitlements -Xlinker ios/Tests/Simulator.entitlements)
        signing+=(--entitlements ios/Tests/Simulator.entitlements)
    fi
    xcrun --sdk "$sdk" swiftc -swift-version 5 -parse-as-library -module-name BaiLi \
        -sdk "$sdk_path" -target "$triple" "${options[@]}" -o "$app/BaiLi" ios/BaiLi/*.swift
    codesign --force "${signing[@]}" --timestamp=none "$app"
    codesign --verify --strict --verbose "$app"
}

if [[ "${1:-}" != --sim-only ]]; then
build_app iphoneos iPhoneOS "arm64-apple-ios$minimum" build/Payload/BaiLi.app
(
    cd build
    rm -f "$ipa"
    zip -qrX "$ipa" Payload/BaiLi.app
    unzip -tq "$ipa"
)
echo "Built build/$ipa (ad hoc signature; re-sign before installing on iPhone)."
fi
if [[ $# -eq 0 ]]; then exit 0; fi

sim_app=build/Simulator/BaiLi.app
rm -f build/smoke.json build/screenshot.png build/simulator.log
build_app iphonesimulator iPhoneSimulator "$(uname -m)-apple-ios$minimum-simulator" "$sim_app"

# A fresh device keeps the test independent of existing local simulator data.
xcrun simctl list runtimes
device=$(xcrun simctl create "BaiLi smoke $$" com.apple.CoreSimulator.SimDeviceType.iPhone-15-Pro-Max)
finish_simulator() {
    local result=$?
    set +e
    if [[ ! -s build/screenshot.png ]]; then
        xcrun simctl io "$device" screenshot build/screenshot.png
    fi
    xcrun simctl spawn "$device" log show --style compact --last 2m \
        --predicate 'process == "BaiLi" OR eventMessage CONTAINS "cn.baili.ios"' > build/simulator.log 2>&1
    xcrun simctl shutdown "$device"
    xcrun simctl delete "$device"
    exit "$result"
}
trap finish_simulator EXIT
xcrun simctl bootstatus "$device" -b
xcrun simctl install "$device" "$sim_app"
xcrun simctl launch "$device" "$bundle" --smoke
container=$(xcrun simctl get_app_container "$device" "$bundle" data)
report="$container/Documents/smoke.json"
for ((i=0; i<40; i++)); do
    if [[ -s "$report" ]]; then break; fi
    sleep 1
done
if [[ ! -s "$report" ]]; then
    echo "Timed out waiting for Documents/smoke.json." >&2
    if [[ -f "$container/Documents/stage.txt" ]]; then cat "$container/Documents/stage.txt"; fi
    exit 1
fi
cp "$report" build/smoke.json
sleep 2
xcrun simctl io "$device" screenshot build/screenshot.png
xcrun --sdk macosx swift - <<'SWIFT'
import Foundation
struct Smoke: Decodable { let ok: Bool }
let data = try Data(contentsOf: URL(fileURLWithPath: "build/smoke.json"))
print(String(decoding: data, as: UTF8.self))
let report = try JSONDecoder().decode(Smoke.self, from: data)
exit(report.ok ? 0 : 1)
SWIFT
