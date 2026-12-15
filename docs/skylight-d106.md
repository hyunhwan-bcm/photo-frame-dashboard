# Skylight frame, firmware D106 (Android 7.1 userdebug)

One unit, tested 2026-12-13 from a macOS host. Observations only; nothing was flashed.

## Identify it

| Property | Value |
| --- | --- |
| `ro.build.fingerprint` | `Skylight/D106/D106:7.1.2/NHG47K/D106.N.V0.8:userdebug/test-keys` |
| `ro.board.platform` | `rk3126c` (Rockchip RK3126C, armeabi-v7a), 1 GB RAM |
| Android | 7.1.2 (SDK 25), `userdebug`, `ro.debuggable=1`, `ro.secure=0`, SELinux permissive |
| Display | 1280×800, 160 dpi |
| Stock WebView | `com.android.webview` 52.0.2743.100 |
| Vendor packages | `com.skylight` 26.24.0, `skylight.watchdog`, `skylight.keyboard` |
| USB | micro-USB, enumerates as `rockchip D106` |

## ADB and root

- USB ADB was on out of the box and needed no authorization prompt. `adb shell` is already
  `uid=0(root)` (context `u:r:su:s0`).
- Network ADB (5555) was off; no TCP port other than 53 was open.
- `/system` (ext4, 992 MB, ~430 MB free) remounts read-write with `mount -o rw,remount /system`.
  `mount -o remount,rw /system` (the BIUFRAME script's order) failed with "Device or resource busy".

## WebView 52 → 106

WebView 52 can't run the Vite build (ES modules). The BIUFRAME guide's LineageOS WebView 106
(`e2edc1f8…0580`, see `scripts/biuframe-setup.sh`) works here too:

```sh
adb push webview.apk /data/local/tmp/webview.apk           # + lib/armeabi-v7a/*.so → wvlib/
adb shell 'mount -o rw,remount /system; W=/system/app/webview
  cp $W/webview.apk $W/webview.apk.bak; cp /data/local/tmp/webview.apk $W/webview.apk
  rm -rf $W/oat; mkdir -p $W/lib/arm; cp /data/local/tmp/wvlib/*.so $W/lib/arm/
  chmod 0644 $W/webview.apk $W/lib/arm/*.so; chmod 0755 $W/lib $W/lib/arm
  chown -R 0:0 $W; chcon -R u:object_r:system_file:s0 $W; sync; mount -o ro,remount /system'
adb reboot
```

After reboot `dumpsys package com.android.webview` showed `versionName=106.0.5249.126` and no
library load errors. Undo: copy `webview.apk.bak` back, remove `lib/`, reboot.

## Kiosk

1. Time zone (the system zone was GMT): `adb shell settings put global auto_time_zone 0` then
   `adb shell service call alarm 3 s16 America/Chicago`.
2. Install the kiosk; `cmd package set-home-activity` exists on 7.1 and worked on the first try.
3. Disabling `com.skylight` and `skylight.watchdog` with `pm disable-user` kept the Wi-Fi network
   (it was created by the Skylight app's uid) and the frame rejoined Wi-Fi after reboot. Back up
   `/data/misc/wifi/wpa_supplicant.conf` first anyway.

## iCloud family data (this fork)

`FamilySync.java` in the kiosk keeps local copies of an iCloud shared album (photos and videos),
an iCloud published calendar and a shared iCloud note (shopping list), and serves them to the
bundled dashboard at `http://127.0.0.1:8765/family/`. Links are saved on the frame only:

```sh
adb shell pm grant com.wesbos.homehq android.permission.WRITE_EXTERNAL_STORAGE
adb shell am start -n com.wesbos.homehq/.MainActivity \
  --es album "'https://www.icloud.com/sharedalbum/#<token>'" \
  --es calendar "'webcal://<host>/published/2/<id>'" \
  --es note "'https://www.icloud.com/notes/<id>'" \
  --es place "'<lat>,<lon>,<label>'" \
  --es url "'http://127.0.0.1:8765/'"
```

- Album: needs "Public Website" on; synced every 30 min to `/sdcard/Pictures/가족사진/`, photos
  scaled to 1600 px, videos as the 360p derivative (720p if there is none). Uses the endpoints icloud.com's album page
  uses (undocumented).
- Immich (replaces the album when set): `--es immich_url "'https://<immich-host>'" --es immich_key "'<key>'"`.
  Use a key limited to `asset.read`, `asset.view`, `asset.download` and `face.read` (faces frame tall photos). FamilySync keeps only
  the timeline's asset list (`files/immich.json`); the page loads previews
  (`/api/assets/<id>/thumbnail?size=preview`) and videos (`/video/playback`, the server's H.264
  transcode) straight from the server with `apiKey=`, so no photos are stored on the frame.
  Clear with `--es immich_url "''"`.
- Settings (rail): idle timeouts, night clock hours, slide speed, and a sync status card with
  "sync now" (`/family/status.json`, `/family/sync`).
- Note: must be shared as "anyone with the link"; read-only on the frame (checks are local).
- Calendar: published (public) calendar, expanded with `ical.js`.
- Weather: Open-Meteo for `place` (defaults to central Houston). Tapping the weather opens an
  8-day forecast next to the latest [Space City Weather](https://spacecityweather.com/) post
  (its RSS feed, fetched by the kiosk).
- Hacker News: front page from `api.hackerwebapp.com/news`.

The dashboard bundled with `KIOSK_SITE=dist` builds fine; on the RK3126C a 720p H.264 video (since switched to 360p to save space)
from the album played in WebView 106 through the kiosk's intercepted `/family/` responses.
