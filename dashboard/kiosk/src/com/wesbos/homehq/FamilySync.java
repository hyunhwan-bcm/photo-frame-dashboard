package com.wesbos.homehq;

import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Environment;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Set;

/**
 * Keeps a local copy of an iCloud shared album and an iCloud published calendar, so the bundled
 * dashboard can show them offline and without CORS:
 *
 *   adb shell am start -n com.wesbos.homehq/.MainActivity \
 *     --es album 'https://www.icloud.com/sharedalbum/#TOKEN' --es calendar 'webcal://…'
 *
 * Photos go to /sdcard/Pictures/가족사진/ (app-specific storage if that is not writable), scaled
 * to at most MAX_SIDE px, with index.json next to them. The calendar is saved as calendar.ics in
 * the app's files dir. MainActivity serves both under http://127.0.0.1:8765/family/.
 *
 * The shared-album endpoints (webstream, webasseturls) are what icloud.com's own album page uses;
 * they are not a documented API.
 */
final class FamilySync {
  static final String TAG = "HomeHQ.Family";
  static final String PREF_ALBUM = "album";
  static final String PREF_CALENDAR = "calendar";
  static final String PREF_ALBUM_HOST = "album_host";
  static final String PREF_NOTE = "note";
  static final String SHOPPING_FILE = "shopping.json";
  static final String NEWS_FILE = "hn.json";
  static final String SCW_FILE = "scw.xml";
  static final String SCW_URL = "https://spacecityweather.com/feed/";
  /** "lat,lon,label" for the weather, e.g. a ZIP centroid; kept on the frame, not in the repo. */
  static final String PREF_PLACE = "place";
  // Immich server (https://host, no /api) and an API key with asset.read + asset.view. When set,
  // photos come from Immich: only the asset list is kept here; the page loads every image and
  // video straight from the server, so nothing is stored on the frame.
  static final String PREF_IMMICH_URL = "immich_url";
  static final String PREF_IMMICH_KEY = "immich_key";
  static final String IMMICH_FILE = "immich.json";
  static final String PREF_VIDEO_360 = "video_360";
  // Hacker News front page via the node-hnapi service behind hackerwebapp.com.
  static final String NEWS_URL = "https://api.hackerwebapp.com/news";
  static final String FOLDER = "가족사진";
  static final String INDEX = "index.json";
  static final String CALENDAR_FILE = "calendar.ics";
  static final int MAX_SIDE = 1600;
  static final long INTERVAL_MS = 30 * 60 * 1000;
  static final long RETRY_MS = 60 * 1000;
  static final int BATCH = 25;

  private static Thread worker;
  private static final Object kick = new Object();
  private static boolean kicked;

  private FamilySync() {}

  /** Starts the background loop once per process; later calls just wake it for an early sync. */
  static synchronized void start(final Context ctx) {
    final Context app = ctx.getApplicationContext();
    if (worker != null && worker.isAlive()) {
      // A kick during a run (say, new settings arriving) still gets its own run afterwards.
      synchronized (kick) { kicked = true; kick.notifyAll(); }
      return;
    }
    worker = new Thread(new Runnable() {
      @Override
      public void run() {
        while (true) {
          long wait = INTERVAL_MS;
          nextRun = 0;
          synchronized (kick) { kicked = false; }
          try {
            syncOnce(app);
          } catch (Throwable t) {
            Log.w(TAG, "sync failed, retrying in a minute: " + t);
            wait = RETRY_MS; // usually Wi-Fi not up yet right after boot
          }
          nextRun = System.currentTimeMillis() + wait;
          synchronized (kick) {
            if (kicked) { kicked = false; continue; }
            try { kick.wait(wait); } catch (InterruptedException e) { return; }
          }
        }
      }
    }, "family-sync");
    worker.setDaemon(true);
    worker.start();
  }

  static SharedPreferences prefs(Context c) {
    return c.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE);
  }

  static File photoDir(Context c) {
    File pub = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), FOLDER);
    if ((pub.isDirectory() || pub.mkdirs()) && pub.canWrite()) return pub;
    File own = new File(c.getExternalFilesDir(null), FOLDER);
    own.mkdirs();
    return own;
  }

  static File calendarFile(Context c) {
    return new File(c.getFilesDir(), CALENDAR_FILE);
  }

  // ---------------------------------------------------------------- status (Settings screen)

  /** What the last run of each source did; served as /family/status.json. */
  private static final JSONObject STATUS = new JSONObject();
  private static long lastRun, nextRun;
  private static boolean running;
  /** Set by a source while it runs: a short summary for the status screen. */
  private static String detail;

  interface Job { void run() throws Exception; }

  /** Runs one source, recording success or the error. Returns false if it failed. */
  static boolean step(String name, Job job) {
    detail = "";
    long now = System.currentTimeMillis();
    try {
      job.run();
      synchronized (STATUS) {
        JSONObject o = STATUS.optJSONObject(name);
        if (o == null) o = new JSONObject();
        o.put("ok", now).put("detail", detail).remove("error");
        STATUS.put(name, o);
      }
      return true;
    } catch (Throwable t) {
      Log.w(TAG, name + " sync failed: " + t);
      try {
        synchronized (STATUS) {
          JSONObject o = STATUS.optJSONObject(name);
          if (o == null) o = new JSONObject();
          String msg = t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage();
          o.put("error", msg).put("errorAt", now);
          STATUS.put(name, o);
        }
      } catch (Exception ignored) {
      }
      return false;
    }
  }

  static String statusJson() {
    try {
      synchronized (STATUS) {
        return new JSONObject().put("sources", new JSONObject(STATUS.toString()))
            .put("lastRun", lastRun).put("nextRun", nextRun).put("running", running)
            .put("now", System.currentTimeMillis()).toString();
      }
    } catch (Exception e) {
      return "{}";
    }
  }

  /** One pass over every source. Throws if photos failed, so the loop retries in a minute. */
  static void syncOnce(final Context c) throws Exception {
    final SharedPreferences p = prefs(c);
    running = true;
    try {
      final String cal = p.getString(PREF_CALENDAR, null);
      if (cal != null) step("calendar", new Job() { public void run() throws Exception { syncCalendar(c, cal); } });
      final String note = p.getString(PREF_NOTE, null);
      if (note != null) step("shopping", new Job() { public void run() throws Exception { syncNote(c, note); } });
      step("news", new Job() {
        public void run() throws Exception {
          byte[] news = get(NEWS_URL);
          JSONArray list = new JSONArray(new String(news, StandardCharsets.UTF_8)); // only keep a valid list
          writeAtomically(newsFile(c), news);
          detail = list.length() + " stories";
        }
      });
      step("weather", new Job() {
        public void run() throws Exception {
          byte[] scw = get(SCW_URL);
          if (!new String(scw, StandardCharsets.UTF_8).contains("<rss")) throw new IOException("not an RSS feed");
          writeAtomically(scwFile(c), scw);
          detail = "Space City Weather";
        }
      });
      final String immich = p.getString(PREF_IMMICH_URL, null), key = p.getString(PREF_IMMICH_KEY, null);
      final String album = p.getString(PREF_ALBUM, null);
      boolean ok = true;
      if (immich != null && key != null) {
        ok = step("photos", new Job() { public void run() throws Exception { syncImmich(c, immich, key); } });
      } else if (album != null) {
        ok = step("photos", new Job() { public void run() throws Exception { syncAlbum(c, album); } });
      }
      if (!ok) throw new IOException("photo sync failed");
    } finally {
      running = false;
      lastRun = System.currentTimeMillis();
    }
  }

  // ---------------------------------------------------------------- immich

  static File immichFile(Context c) {
    return new File(c.getFilesDir(), IMMICH_FILE);
  }

  /** Writes the timeline's photos and videos (ids and metadata only) to immich.json. */
  static void syncImmich(Context c, String base, String key) throws Exception {
    JSONArray out = new JSONArray();
    int page = 1;
    while (page > 0) {
      JSONObject body = new JSONObject().put("page", page).put("size", 1000)
          .put("withExif", true).put("visibility", "timeline");
      Response r = request(base + "/api/search/metadata", body.toString(), key);
      if (r.code != 200) throw new IOException("immich search HTTP " + r.code);
      JSONObject assets = new JSONObject(r.text()).getJSONObject("assets");
      JSONArray items = assets.getJSONArray("items");
      for (int i = 0; i < items.length(); i++) {
        JSONObject a = items.getJSONObject(i);
        if (a.optBoolean("isTrashed") || a.optBoolean("isOffline")) continue;
        JSONObject exif = a.optJSONObject("exifInfo");
        int w = exif == null ? 0 : exif.optInt("exifImageWidth"), h = exif == null ? 0 : exif.optInt("exifImageHeight");
        String orient = exif == null ? "" : exif.optString("orientation", "");
        // EXIF orientations 5-8 are rotated a quarter turn; the server's previews are upright.
        if (orient.matches("[5-8]")) { int t = w; w = h; h = t; }
        out.put(new JSONObject()
            .put("id", a.getString("id"))
            .put("date", a.optString("localDateTime", a.optString("fileCreatedAt", "")))
            .put("added", a.optString("createdAt", ""))
            .put("w", w).put("h", h)
            .put("video", "VIDEO".equals(a.optString("type")))
            .put("fav", a.optBoolean("isFavorite"))
            .put("caption", exif == null || exif.isNull("city") ? "" : exif.optString("city", "")));
      }
      String next = assets.optString("nextPage", "");
      page = next.isEmpty() || "null".equals(next) ? 0 : Integer.parseInt(next);
    }
    writeAtomically(immichFile(c), out.toString().getBytes(StandardCharsets.UTF_8));
    detail = out.length() + " photos and videos (Immich)";
    Log.i(TAG, "immich: " + out.length() + " assets");
  }

  private static final java.util.Map<String, String> FOCUS = new java.util.concurrent.ConcurrentHashMap<>();

  /**
   * The middle of the faces Immich found in a photo, as fractions of its width and height:
   * {"x":0.5,"y":0.3}, or {} when there are none (or no Immich). Needs the key's face.read.
   */
  static String focus(Context c, String id) {
    String hit = FOCUS.get(id);
    if (hit != null) return hit;
    SharedPreferences p = prefs(c);
    String base = p.getString(PREF_IMMICH_URL, null), key = p.getString(PREF_IMMICH_KEY, null);
    if (base == null || key == null) return "{}";
    String out = "{}";
    try {
      HttpURLConnection h = (HttpURLConnection) new URL(base + "/api/faces?id=" + id).openConnection();
      h.setConnectTimeout(8000);
      h.setReadTimeout(8000);
      h.setRequestProperty("x-api-key", key);
      try {
        if (h.getResponseCode() != 200) return "{}"; // not cached: may work next time
        JSONArray faces = new JSONArray(new String(readAll(h.getInputStream()), StandardCharsets.UTF_8));
        double x1 = 1, y1 = 1, x2 = 0, y2 = 0;
        for (int i = 0; i < faces.length(); i++) {
          JSONObject f = faces.getJSONObject(i);
          double w = f.optDouble("imageWidth", 0), hh = f.optDouble("imageHeight", 0);
          if (w <= 0 || hh <= 0) continue;
          x1 = Math.min(x1, f.optDouble("boundingBoxX1") / w);
          y1 = Math.min(y1, f.optDouble("boundingBoxY1") / hh);
          x2 = Math.max(x2, f.optDouble("boundingBoxX2") / w);
          y2 = Math.max(y2, f.optDouble("boundingBoxY2") / hh);
        }
        if (x2 > x1 && y2 > y1) {
          out = new JSONObject().put("x", (x1 + x2) / 2).put("y", (y1 + y2) / 2).toString();
        }
      } finally {
        h.disconnect();
      }
    } catch (Exception e) {
      return "{}";
    }
    FOCUS.put(id, out);
    return out;
  }

  static Response request(String url, String json, String apiKey) throws IOException {
    HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
    c.setConnectTimeout(20000);
    c.setReadTimeout(60000);
    c.setRequestMethod("POST");
    c.setDoOutput(true);
    c.setRequestProperty("Content-Type", "application/json");
    c.setRequestProperty("Accept", "application/json");
    c.setRequestProperty("x-api-key", apiKey);
    try {
      OutputStream o = c.getOutputStream();
      o.write(json.getBytes(StandardCharsets.UTF_8));
      o.close();
      Response r = new Response();
      r.code = c.getResponseCode();
      InputStream in = r.code >= 400 ? c.getErrorStream() : c.getInputStream();
      r.body = in == null ? new byte[0] : readAll(in);
      return r;
    } finally {
      c.disconnect();
    }
  }

  // ---------------------------------------------------------------- calendar

  static void syncCalendar(Context c, String url) throws IOException {
    if (url.startsWith("webcal://")) url = "https://" + url.substring("webcal://".length());
    byte[] body = get(url);
    String text = new String(body, StandardCharsets.UTF_8);
    if (!text.contains("BEGIN:VCALENDAR")) throw new IOException("not an iCalendar file");
    writeAtomically(calendarFile(c), body);
    detail = (text.split("BEGIN:VEVENT", -1).length - 1) + " events";
    Log.i(TAG, "calendar: " + body.length + " bytes");
  }

  // ---------------------------------------------------------------- shared note (shopping list)

  static File scwFile(Context c) {
    return new File(c.getFilesDir(), SCW_FILE);
  }

  static File newsFile(Context c) {
    return new File(c.getFilesDir(), NEWS_FILE);
  }

  static File shoppingFile(Context c) {
    return new File(c.getFilesDir(), SHOPPING_FILE);
  }

  /**
   * Reads an iCloud Notes note shared as "anyone with the link" and saves its lines as
   * [{section, text, done}]: headings start a section, checklist/bullet lines are items.
   */
  static void syncNote(Context c, String link) throws Exception {
    String id = link.substring(link.lastIndexOf('/') + 1).replaceAll("[#?].*$", "");
    JSONObject req = new JSONObject().put("shortGUIDs", new JSONArray().put(
        new JSONObject().put("value", id).put("shouldFetchRootRecord", true)));
    Response r = post("https://ckdatabasews.icloud.com/database/1/com.apple.notes/production/public/records/resolve",
        req.toString());
    if (r.code != 200) throw new IOException("notes resolve HTTP " + r.code);
    JSONObject res = new JSONObject(r.text()).getJSONArray("results").getJSONObject(0);
    JSONObject fields = res.getJSONObject("rootRecord").getJSONObject("fields");
    byte[] gz = android.util.Base64.decode(
        fields.getJSONObject("TextDataEncrypted").getString("value"), android.util.Base64.DEFAULT);
    byte[] pb = readAll(new java.util.zip.GZIPInputStream(new java.io.ByteArrayInputStream(gz)));
    // NoteStoreProto.document(2).note(3): note_text(2), attribute_run(5)*
    byte[] note = Proto.field(Proto.field(pb, 2), 3);
    String text = new String(Proto.field(note, 2), StandardCharsets.UTF_8);

    JSONArray out = new JSONArray();
    String section = "";
    StringBuilder line = new StringBuilder();
    int style = -1;
    boolean done = false, first = true;
    int pos = 0;
    for (byte[] run : Proto.fields(note, 5)) {
      int len = (int) Proto.varint(run, 1, 0);
      byte[] ps = Proto.field(run, 2);
      int runStyle = ps == null ? -1 : (int) Proto.varint(ps, 1, -1);
      byte[] check = ps == null ? null : Proto.field(ps, 5);
      String piece = text.substring(Math.min(pos, text.length()), Math.min(pos + len, text.length()));
      pos += len;
      for (int i = 0; i < piece.length(); i++) {
        char ch = piece.charAt(i);
        style = runStyle;
        if (check != null) done = Proto.varint(check, 2, 0) == 1;
        if (ch != '\n') { line.append(ch); continue; }
        String t = line.toString().trim();
        if (first) { first = false; } // the note's title
        else if (t.isEmpty()) { /* blank line */ }
        else if (style == 100 || style == 101 || style == 102 || style == 103) {
          out.put(new JSONObject().put("section", section).put("text", t).put("done", style == 103 && done));
        } else {
          section = t.replaceAll("[\\s.:]+$", "");
        }
        line.setLength(0);
        done = false;
      }
    }
    writeAtomically(shoppingFile(c), out.toString().getBytes(StandardCharsets.UTF_8));
    detail = out.length() + " items";
    Log.i(TAG, "note: " + out.length() + " items");
  }

  /** Just enough protobuf reading for the Notes format. */
  static final class Proto {
    static List<byte[]> fields(byte[] b, int want) {
      List<byte[]> out = new ArrayList<>();
      if (b == null) return out;
      int[] i = {0};
      while (i[0] < b.length) {
        long key = read(b, i);
        int f = (int) (key >>> 3), t = (int) (key & 7);
        if (t == 0) { long v = read(b, i); if (f == want) out.add(longBytes(v)); }
        else if (t == 2) {
          int l = (int) read(b, i);
          if (f == want) out.add(java.util.Arrays.copyOfRange(b, i[0], i[0] + l));
          i[0] += l;
        } else if (t == 5) i[0] += 4;
        else if (t == 1) i[0] += 8;
        else throw new IllegalStateException("wire type " + t);
      }
      return out;
    }
    static byte[] field(byte[] b, int want) {
      List<byte[]> l = fields(b, want);
      return l.isEmpty() ? null : l.get(0);
    }
    static long varint(byte[] b, int want, long dflt) {
      byte[] v = field(b, want);
      if (v == null) return dflt;
      long r = 0;
      for (int k = 0; k < 8; k++) r |= (v[k] & 0xffL) << (8 * k);
      return r;
    }
    static long read(byte[] b, int[] i) {
      long r = 0;
      int s = 0;
      while (true) {
        int x = b[i[0]++] & 0xff;
        r |= (long) (x & 0x7f) << s;
        s += 7;
        if (x < 0x80) return r;
      }
    }
    static byte[] longBytes(long v) {
      byte[] o = new byte[8];
      for (int k = 0; k < 8; k++) o[k] = (byte) (v >>> (8 * k));
      return o;
    }
  }

  // ---------------------------------------------------------------- shared album

  static String albumToken(String album) {
    int hash = album.indexOf('#');
    String t = hash >= 0 ? album.substring(hash + 1) : album;
    return t.trim();
  }

  static void syncAlbum(Context c, String album) throws Exception {
    String token = albumToken(album);
    SharedPreferences p = prefs(c);
    String host = p.getString(PREF_ALBUM_HOST, "p23-sharedstreams.icloud.com");

    JSONObject stream = null;
    for (int i = 0; i < 3 && stream == null; i++) {
      Response r = post("https://" + host + "/" + token + "/sharedstreams/webstream", "{\"streamCtag\":null}");
      if (r.code == 330) {
        String next = new JSONObject(r.text()).optString("X-Apple-MMe-Host", null);
        if (next == null || next.equals(host)) throw new IOException("album redirect without a new host");
        host = next;
        p.edit().putString(PREF_ALBUM_HOST, host).apply();
        continue;
      }
      if (r.code != 200) throw new IOException("webstream HTTP " + r.code);
      stream = new JSONObject(r.text());
    }
    if (stream == null) throw new IOException("album host redirects did not settle");

    File dir = photoDir(c);
    // Earlier builds saved 720p videos; drop them once so they come back as 360p.
    if (!p.getBoolean(PREF_VIDEO_360, false)) {
      File[] old = dir.listFiles();
      if (old != null) for (File f : old) if (f.getName().endsWith(".mp4")) f.delete();
      p.edit().putBoolean(PREF_VIDEO_360, true).apply();
    }
    JSONArray photos = stream.optJSONArray("photos");
    if (photos == null) photos = new JSONArray();

    List<JSONObject> wanted = new ArrayList<>();
    Set<String> keep = new HashSet<>();
    keep.add(INDEX);
    keep.add(".nomedia");
    for (int i = 0; i < photos.length(); i++) {
      JSONObject ph = photos.getJSONObject(i);
      String guid = ph.optString("photoGuid");
      if (guid.isEmpty() || !guid.matches("[A-Za-z0-9-]+")) continue;
      wanted.add(ph);
      keep.add(guid + ".jpg");
      if (isVideo(ph)) keep.add(guid + ".mp4");
    }

    // Download the ones we don't have yet, BATCH at a time (asset URLs expire within the hour).
    List<JSONObject> missing = new ArrayList<>();
    for (JSONObject ph : wanted) {
      String guid = ph.getString("photoGuid");
      if (!new File(dir, guid + ".jpg").isFile() || (isVideo(ph) && !new File(dir, guid + ".mp4").isFile())) {
        missing.add(ph);
      }
    }
    detail = wanted.size() + " in iCloud album, " + missing.size() + " downloading";
    Log.i(TAG, "album: " + wanted.size() + " photos, " + missing.size() + " to download into " + dir);
    for (int i = 0; i < missing.size(); i += BATCH) {
      List<JSONObject> batch = missing.subList(i, Math.min(missing.size(), i + BATCH));
      JSONArray guids = new JSONArray();
      for (JSONObject ph : batch) guids.put(ph.getString("photoGuid"));
      JSONObject req = new JSONObject().put("photoGuids", guids);
      Response r = post("https://" + host + "/" + token + "/sharedstreams/webasseturls", req.toString());
      if (r.code != 200) throw new IOException("webasseturls HTTP " + r.code);
      JSONObject items = new JSONObject(r.text()).optJSONObject("items");
      if (items == null) continue;
      for (JSONObject ph : batch) {
        String guid = ph.getString("photoGuid");
        try {
          if (isVideo(ph)) {
            // Poster frame first (it is what the photo tiles show), then the 360p movie (about a
            // third of the 720p size; plenty for a 1280x800 panel), 720p only if there is no 360p.
            String poster = url(items, checksumOf(ph, "PosterFrame"));
            String movie = url(items, checksumOf(ph, "360p"));
            if (movie == null) movie = url(items, checksumOf(ph, "720p"));
            if (poster == null || movie == null) continue;
            saveScaled(get(poster), new File(dir, guid + ".jpg"));
            writeAtomically(new File(dir, guid + ".mp4"), get(movie));
          } else {
            String u = url(items, bestChecksum(ph));
            if (u != null) saveScaled(get(u), new File(dir, guid + ".jpg"));
          }
        } catch (Exception e) {
          Log.w(TAG, "item " + guid + " failed: " + e);
        }
      }
      writeIndex(dir, wanted); // so new photos show up while a large first sync is running
    }

    // Remove photos that were taken out of the album.
    File[] files = dir.listFiles();
    if (files != null) {
      for (File f : files) {
        String n = f.getName();
        if (!keep.contains(n) && (n.endsWith(".jpg") || n.endsWith(".mp4"))) f.delete();
      }
    }
    writeIndex(dir, wanted);
  }

  static boolean isVideo(JSONObject ph) {
    return "video".equals(ph.optString("mediaAssetType"));
  }

  static String checksumOf(JSONObject ph, String derivative) {
    JSONObject d = ph.optJSONObject("derivatives");
    JSONObject v = d == null ? null : d.optJSONObject(derivative);
    return v == null ? null : v.optString("checksum", null);
  }

  static String url(JSONObject items, String checksum) throws Exception {
    JSONObject loc = checksum == null ? null : items.optJSONObject(checksum);
    return loc == null ? null : "https://" + loc.getString("url_location") + loc.getString("url_path");
  }

  /** The largest derivative; we scale it down ourselves. */
  static String bestChecksum(JSONObject ph) throws Exception {
    JSONObject d = ph.optJSONObject("derivatives");
    if (d == null) return null;
    String best = null;
    long bestPx = -1;
    Iterator<String> it = d.keys();
    while (it.hasNext()) {
      JSONObject v = d.getJSONObject(it.next());
      long px = v.optLong("width") * v.optLong("height");
      if (px > bestPx && v.has("checksum")) { bestPx = px; best = v.getString("checksum"); }
    }
    return best;
  }

  static void writeIndex(File dir, List<JSONObject> wanted) throws Exception {
    JSONArray out = new JSONArray();
    for (JSONObject ph : wanted) {
      String file = ph.getString("photoGuid") + ".jpg";
      File f = new File(dir, file);
      if (!f.isFile()) continue;
      String movie = ph.getString("photoGuid") + ".mp4";
      boolean video = isVideo(ph);
      if (video && !new File(dir, movie).isFile()) continue;
      BitmapFactory.Options o = new BitmapFactory.Options();
      o.inJustDecodeBounds = true;
      BitmapFactory.decodeFile(f.getPath(), o);
      out.put(new JSONObject()
          .put("file", file)
          .put("date", ph.optString("dateCreated", ph.optString("batchDateCreated", "")))
          .put("added", ph.optString("batchDateCreated", ""))
          .put("from", ph.optString("contributorFullName", ""))
          .put("caption", ph.optString("caption", ""))
          .put("w", o.outWidth)
          .put("h", o.outHeight)
          .put("video", video ? movie : null));
    }
    writeAtomically(new File(dir, INDEX), out.toString().getBytes(StandardCharsets.UTF_8));
  }

  static void saveScaled(byte[] jpeg, File dest) throws IOException {
    BitmapFactory.Options b = new BitmapFactory.Options();
    b.inJustDecodeBounds = true;
    BitmapFactory.decodeByteArray(jpeg, 0, jpeg.length, b);
    if (b.outWidth <= 0) throw new IOException("not an image");
    int side = Math.max(b.outWidth, b.outHeight);
    if (side <= MAX_SIDE) { writeAtomically(dest, jpeg); return; }
    BitmapFactory.Options o = new BitmapFactory.Options();
    o.inSampleSize = 1;
    while (side / (o.inSampleSize * 2) >= MAX_SIDE) o.inSampleSize *= 2;
    Bitmap bm = BitmapFactory.decodeByteArray(jpeg, 0, jpeg.length, o);
    if (bm == null) throw new IOException("decode failed");
    float k = (float) MAX_SIDE / Math.max(bm.getWidth(), bm.getHeight());
    if (k < 1f) {
      Bitmap s = Bitmap.createScaledBitmap(bm, Math.round(bm.getWidth() * k), Math.round(bm.getHeight() * k), true);
      if (s != bm) bm.recycle();
      bm = s;
    }
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    bm.compress(Bitmap.CompressFormat.JPEG, 85, out);
    bm.recycle();
    writeAtomically(dest, out.toByteArray());
  }

  // ---------------------------------------------------------------- http + files

  static final class Response {
    int code;
    byte[] body;
    String text() { return new String(body, StandardCharsets.UTF_8); }
  }

  static byte[] get(String url) throws IOException {
    HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
    c.setConnectTimeout(20000);
    c.setReadTimeout(60000);
    c.setInstanceFollowRedirects(true);
    try {
      int code = c.getResponseCode();
      if (code != 200) throw new IOException("HTTP " + code + " for " + new URL(url).getHost());
      return readAll(c.getInputStream());
    } finally {
      c.disconnect();
    }
  }

  static Response post(String url, String json) throws IOException {
    HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
    c.setConnectTimeout(20000);
    c.setReadTimeout(60000);
    c.setRequestMethod("POST");
    c.setDoOutput(true);
    c.setRequestProperty("Content-Type", "text/plain");
    try {
      OutputStream o = c.getOutputStream();
      o.write(json.getBytes(StandardCharsets.UTF_8));
      o.close();
      Response r = new Response();
      r.code = c.getResponseCode();
      InputStream in = r.code >= 400 ? c.getErrorStream() : c.getInputStream();
      r.body = in == null ? new byte[0] : readAll(in);
      return r;
    } finally {
      c.disconnect();
    }
  }

  static byte[] readAll(InputStream in) throws IOException {
    try {
      ByteArrayOutputStream out = new ByteArrayOutputStream();
      byte[] buf = new byte[16384];
      int n;
      while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
      return out.toByteArray();
    } finally {
      in.close();
    }
  }

  static void writeAtomically(File dest, byte[] data) throws IOException {
    File tmp = new File(dest.getPath() + ".tmp");
    FileOutputStream o = new FileOutputStream(tmp);
    try {
      o.write(data);
      o.getFD().sync();
    } finally {
      o.close();
    }
    if (!tmp.renameTo(dest)) {
      tmp.delete();
      throw new IOException("rename failed for " + dest.getName());
    }
  }
}
