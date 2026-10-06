package com.supadrive.android.network;

import com.supadrive.android.model.SupadriveModels.FileSpaceSnapshot;
import com.supadrive.android.model.SupadriveModels.ItemMutation;
import com.supadrive.android.model.SupadriveModels.Session;
import com.supadrive.android.model.SupadriveModels.Space;
import com.supadrive.android.model.SupadriveModels.Team;
import com.supadrive.android.model.SupadriveModels.UploadGrant;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

public final class SupadriveApi {
    public static final String BASE_URL = "https://api.staging.supadrive.app";
    private static final int MAX_JSON_BYTES = 16 * 1024 * 1024;

    public void requestLoginCode(String email) throws IOException {
        postJson("/v1/login/code", object("email", email), null);
    }

    public Session verifyLoginCode(String email, String code, String deviceID) throws IOException {
        JSONObject body = object("email", email, "code", code, "deviceID", deviceID);
        JSONObject response = postJson("/v1/login/verify", body, null);
        String token = response.optString("sessionToken", "");
        if (token.isEmpty()) {
            throw new IOException("Supadrive did not return a session token");
        }
        return parseSession(response, token, deviceID);
    }

    public Session restoreSession(Session session) throws IOException {
        JSONObject response = postJson(
                "/v1/session/restore",
                object("deviceID", session.deviceID),
                session.token
        );
        return parseSession(response, session.token, session.deviceID);
    }

    public List<Space> listSpaces(Session session) throws IOException {
        try {
            Map<String, Space> spaces = new LinkedHashMap<>();
            for (Team team : session.teams) {
                JSONObject state = getJson("/v1/teams/" + encodePath(team.id), session.token);
                Map<String, String> workspaceNames = new HashMap<>();
                JSONArray workspaces = state.optJSONArray("workspaces");
                if (workspaces != null) {
                    for (int index = 0; index < workspaces.length(); index++) {
                        JSONObject workspace = workspaces.getJSONObject(index);
                        workspaceNames.put(workspace.getString("id"), workspace.getString("name"));
                    }
                }
                JSONArray fileSpaces = state.optJSONArray("fileSpaces");
                if (fileSpaces == null) {
                    continue;
                }
                for (int index = 0; index < fileSpaces.length(); index++) {
                    JSONObject fileSpace = fileSpaces.getJSONObject(index);
                    JSONObject config = fileSpace.getJSONObject("appConfig");
                    String workspaceID = fileSpace.getString("workspaceID");
                    String objectPrefix = config.optString("objectPrefix", "");
                    if (objectPrefix.isEmpty()) {
                        continue;
                    }
                    Space space = new Space(
                            team.id,
                            team.name,
                            workspaceID,
                            workspaceNames.getOrDefault(workspaceID, config.optString("workspace", "Workspace")),
                            fileSpace.getString("id"),
                            fileSpace.getString("name"),
                            objectPrefix
                    );
                    spaces.put(space.fileSpaceID, space);
                }
            }
            List<Space> result = new ArrayList<>(spaces.values());
            Collections.sort(result, (left, right) -> left.fileSpaceName.compareToIgnoreCase(right.fileSpaceName));
            return result;
        } catch (JSONException error) {
            throw new IOException("Supadrive returned an invalid Space list", error);
        }
    }

    public FileSpaceSnapshot listItems(Session session, Space space) throws IOException {
        try {
            return FileSpaceSnapshot.fromJson(getJson(scoped(space, "/items"), session.token));
        } catch (JSONException error) {
            throw new IOException("Supadrive returned an invalid file list", error);
        }
    }

    public ItemMutation createItem(
            Session session,
            Space space,
            String kind,
            String parentItemID,
            String name,
            String contentType,
            Long sizeBytes,
            String idempotencyKey,
            long baseRevision
    ) throws IOException {
        try {
            JSONObject body = object(
                    "deviceID", session.deviceID,
                    "idempotencyKey", idempotencyKey,
                    "baseRevision", baseRevision,
                    "kind", kind,
                    "name", name
            );
            body.put("parentItemID", parentItemID == null ? JSONObject.NULL : parentItemID);
            if (contentType != null) {
                body.put("contentType", contentType);
            }
            if (sizeBytes != null) {
                body.put("sizeBytes", sizeBytes);
            }
            return ItemMutation.fromJson(postJson(scoped(space, "/items"), body, session.token));
        } catch (JSONException error) {
            throw new IOException("Supadrive returned an invalid create response", error);
        }
    }

    public ItemMutation finalizeUpload(
            Session session,
            Space space,
            String uploadID,
            String idempotencyKey,
            long baseRevision
    ) throws IOException {
        try {
            JSONObject body = object(
                    "deviceID", session.deviceID,
                    "idempotencyKey", idempotencyKey,
                    "baseRevision", baseRevision
            );
            return ItemMutation.fromJson(postJson(scoped(space, "/uploads/" + encodePath(uploadID) + "/finalize"), body, session.token));
        } catch (JSONException error) {
            throw new IOException("Supadrive returned an invalid finalize response", error);
        }
    }

    public String createItemLink(Session session, Space space, String itemID) throws IOException {
        JSONObject response = postJson(scoped(space, "/items/" + encodePath(itemID) + "/links"), new JSONObject(), session.token);
        String url = response.optString("url", "");
        if (url.isEmpty()) {
            throw new IOException("Supadrive did not return a file link");
        }
        return url;
    }

    public void upload(UploadGrant grant, File file) throws IOException {
        long size = file.length();
        String expected = grant.headers.get("Content-Length");
        if (expected != null && !expected.equals(Long.toString(size))) {
            throw new IOException("The upload size does not match its signed Content-Length.");
        }
        HttpURLConnection connection = open(grant.url, grant.method);
        connection.setDoOutput(true);
        connection.setFixedLengthStreamingMode(size);
        connection.setReadTimeout(0);
        for (Map.Entry<String, String> header : grant.headers.entrySet()) {
            connection.setRequestProperty(header.getKey(), header.getValue());
        }
        try (InputStream input = new FileInputStream(file); OutputStream output = connection.getOutputStream()) {
            byte[] buffer = new byte[64 * 1024];
            int count;
            while ((count = input.read(buffer)) != -1) {
                output.write(buffer, 0, count);
            }
        }
        int status = connection.getResponseCode();
        if (status < 200 || status >= 300) {
            throw responseError(connection, status);
        }
        connection.disconnect();
    }

    public void downloadToFile(StorageGrant grant, File destination) throws IOException {
        HttpURLConnection connection = open(grant.url, grant.method);
        connection.setReadTimeout(0);
        for (Map.Entry<String, String> header : grant.headers.entrySet()) {
            connection.setRequestProperty(header.getKey(), header.getValue());
        }
        int status = connection.getResponseCode();
        if (status < 200 || status >= 300) {
            throw responseError(connection, status);
        }
        try (InputStream input = connection.getInputStream(); OutputStream output = new java.io.FileOutputStream(destination)) {
            byte[] buffer = new byte[64 * 1024];
            int count;
            while ((count = input.read(buffer)) != -1) {
                output.write(buffer, 0, count);
            }
        } finally {
            connection.disconnect();
        }
    }

    public StorageGrant issueStorageGrant(
            Session session,
            Space space,
            String target,
            String operation,
            String relativePath
    ) throws IOException {
        try {
            JSONObject body = object(
                    "teamID", space.teamID,
                    "workspaceID", space.workspaceID,
                    "fileSpaceID", space.fileSpaceID,
                    "deviceID", session.deviceID,
                    "target", target,
                    "operation", operation,
                    "expiresInSeconds", 3600
            );
            if (relativePath != null) {
                body.put("relativePath", relativePath);
            }
            JSONObject response = postJson("/v1/storage/grants", body, session.token);
            JSONObject headerJson = response.optJSONObject("headers");
            Map<String, String> headers = new HashMap<>();
            if (headerJson != null) {
                for (Iterator<String> names = headerJson.keys(); names.hasNext(); ) {
                    String name = names.next();
                    headers.put(name, headerJson.getString(name));
                }
            }
            return new StorageGrant(
                    response.getString("method"),
                    response.getString("url"),
                    headers,
                    Instant.parse(response.getString("expiresAt"))
            );
        } catch (JSONException | java.time.format.DateTimeParseException error) {
            throw new IOException("Supadrive returned an invalid storage grant", error);
        }
    }

    public byte[] readSigned(StorageGrant grant, long offset, int length) throws IOException {
        if (offset < 0 || length < 0) {
            throw new IOException("Invalid object range");
        }
        HttpURLConnection connection = open(grant.url, grant.method);
        for (Map.Entry<String, String> header : grant.headers.entrySet()) {
            connection.setRequestProperty(header.getKey(), header.getValue());
        }
        if (length > 0) {
            connection.setRequestProperty("Range", "bytes=" + offset + "-" + (offset + length - 1));
        }
        int status = connection.getResponseCode();
        if (status < 200 || status >= 300) {
            throw responseError(connection, status);
        }
        try (InputStream input = connection.getInputStream()) {
            if (length <= 0) {
                return readLimited(input, MAX_JSON_BYTES);
            }
            if (status == HttpURLConnection.HTTP_OK && offset > 0) {
                skipFully(input, offset);
            }
            return readAtMost(input, length);
        } finally {
            connection.disconnect();
        }
    }

    private Session parseSession(JSONObject response, String token, String deviceID) throws IOException {
        try {
            JSONObject user = response.getJSONObject("user");
            JSONArray teamValues = response.getJSONArray("teams");
            Map<String, Team> teams = new LinkedHashMap<>();
            for (int index = 0; index < teamValues.length(); index++) {
                JSONObject team = teamValues.getJSONObject(index).getJSONObject("team");
                Team parsed = new Team(team.getString("id"), team.getString("name"));
                teams.put(parsed.id, parsed);
            }
            return new Session(user.getString("email"), token, deviceID, new ArrayList<>(teams.values()));
        } catch (JSONException error) {
            throw new IOException("Supadrive returned an invalid account response", error);
        }
    }

    private JSONObject getJson(String path, String token) throws IOException {
        return requestJson("GET", path, null, token);
    }

    private JSONObject postJson(String path, JSONObject body, String token) throws IOException {
        return requestJson("POST", path, body, token);
    }

    private JSONObject requestJson(String method, String path, JSONObject body, String token) throws IOException {
        HttpURLConnection connection = open(BASE_URL + path, method);
        connection.setRequestProperty("Accept", "application/json");
        if (token != null) {
            connection.setRequestProperty("Authorization", "Bearer " + token);
        }
        if (body != null) {
            connection.setDoOutput(true);
            connection.setRequestProperty("Content-Type", "application/json");
            try (OutputStream output = connection.getOutputStream()) {
                output.write(body.toString().getBytes(StandardCharsets.UTF_8));
            }
        }
        int status = connection.getResponseCode();
        if (status < 200 || status >= 300) {
            throw responseError(connection, status);
        }
        try (InputStream input = connection.getInputStream()) {
            String payload = new String(readLimited(input, MAX_JSON_BYTES), StandardCharsets.UTF_8);
            if (payload.isEmpty()) {
                return new JSONObject();
            }
            return new JSONObject(payload);
        } catch (JSONException error) {
            throw new IOException("Supadrive returned invalid JSON", error);
        } finally {
            connection.disconnect();
        }
    }

    public static String scoped(Space space, String suffix) {
        return "/v1/teams/" + encodePath(space.teamID)
                + "/workspaces/" + encodePath(space.workspaceID)
                + "/file-spaces/" + encodePath(space.fileSpaceID)
                + suffix;
    }

    private static HttpURLConnection open(String url, String method) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        connection.setRequestMethod(method);
        connection.setConnectTimeout(20_000);
        connection.setReadTimeout(30_000);
        connection.setInstanceFollowRedirects(true);
        connection.setUseCaches(false);
        return connection;
    }

    private static IOException responseError(HttpURLConnection connection, int status) throws IOException {
        InputStream error = connection.getErrorStream();
        String detail = error == null ? "" : new String(readLimited(error, 4_096), StandardCharsets.UTF_8).trim();
        connection.disconnect();
        return new HttpStatusException(status, "Supadrive request failed (" + status + ")" + (detail.isEmpty() ? "" : ": " + detail));
    }

    private static byte[] readLimited(InputStream input, int maximum) throws IOException {
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        byte[] buffer = new byte[16_384];
        int total = 0;
        int count;
        while ((count = input.read(buffer)) != -1) {
            total += count;
            if (total > maximum) {
                throw new IOException("Supadrive response was too large");
            }
            output.write(buffer, 0, count);
        }
        return output.toByteArray();
    }

    private static byte[] readAtMost(InputStream input, int maximum) throws IOException {
        ByteArrayOutputStream output = new ByteArrayOutputStream(Math.min(maximum, 64 * 1024));
        byte[] buffer = new byte[Math.min(maximum, 16_384)];
        int remaining = maximum;
        while (remaining > 0) {
            int count = input.read(buffer, 0, Math.min(buffer.length, remaining));
            if (count == -1) {
                break;
            }
            output.write(buffer, 0, count);
            remaining -= count;
        }
        return output.toByteArray();
    }

    private static void skipFully(InputStream input, long count) throws IOException {
        long remaining = count;
        while (remaining > 0) {
            long skipped = input.skip(remaining);
            if (skipped > 0) {
                remaining -= skipped;
            } else if (input.read() == -1) {
                throw new IOException("Object ended before requested range");
            } else {
                remaining--;
            }
        }
    }

    private static String encodePath(String value) {
        return android.net.Uri.encode(value);
    }

    private static JSONObject object(Object... values) throws IOException {
        try {
            JSONObject object = new JSONObject();
            for (int index = 0; index < values.length; index += 2) {
                object.put((String) values[index], values[index + 1]);
            }
            return object;
        } catch (JSONException error) {
            throw new IOException("Could not encode Supadrive request", error);
        }
    }

    public static final class HttpStatusException extends IOException {
        public final int status;

        HttpStatusException(int status, String message) {
            super(message);
            this.status = status;
        }
    }

    public static final class StorageGrant {
        public final String method;
        public final String url;
        public final Map<String, String> headers;
        public final Instant expiresAt;

        StorageGrant(String method, String url, Map<String, String> headers, Instant expiresAt) {
            this.method = method;
            this.url = url;
            this.headers = Collections.unmodifiableMap(new HashMap<>(headers));
            this.expiresAt = expiresAt;
        }
    }

    public static final class StorageClient {
        private final SupadriveApi api;
        private final Session session;
        private final Space space;
        private final ConcurrentHashMap<String, StorageGrant> grants = new ConcurrentHashMap<>();

        public StorageClient(SupadriveApi api, Session session, Space space) {
            this.api = api;
            this.session = session;
            this.space = space;
        }

        public byte[] loadControlManifest() throws IOException {
            StorageGrant grant = api.issueStorageGrant(session, space, "control", "download", null);
            return api.readSigned(grant, 0, 0);
        }

        public byte[] readObject(String fullKey, long offset, int length) throws IOException {
            String relativePath = relativeObjectPath(space.objectPrefix, fullKey);
            StorageGrant grant = grants.get(relativePath);
            if (grant == null || grant.expiresAt.isBefore(Instant.now().plusSeconds(60))) {
                grant = api.issueStorageGrant(session, space, "object", "download", relativePath);
                grants.put(relativePath, grant);
            }
            return api.readSigned(grant, offset, length);
        }

        public static String relativeObjectPath(String objectPrefix, String fullKey) throws IOException {
            String normalizedPrefix = trimSlashes(objectPrefix);
            String normalizedKey = trimSlashes(fullKey);
            String prefix = normalizedPrefix + "/";
            if (!normalizedKey.startsWith(prefix) || normalizedKey.length() == prefix.length()) {
                throw new IOException("Object is outside the selected Space");
            }
            String relative = normalizedKey.substring(prefix.length());
            for (String part : relative.split("/")) {
                if (part.equals("..") || part.isEmpty()) {
                    throw new IOException("Object has an invalid path");
                }
            }
            return relative;
        }

        private static String trimSlashes(String value) {
            return value.replaceAll("^/+|/+$", "");
        }
    }
}
