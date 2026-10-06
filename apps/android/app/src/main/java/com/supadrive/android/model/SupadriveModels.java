package com.supadrive.android.model;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Iterator;
import java.util.List;
import java.util.Map;

public final class SupadriveModels {
    private SupadriveModels() {}

    public static final class Team {
        public final String id;
        public final String name;

        public Team(String id, String name) {
            this.id = id;
            this.name = name;
        }

        JSONObject toJson() throws JSONException {
            return new JSONObject().put("id", id).put("name", name);
        }

        static Team fromJson(JSONObject json) throws JSONException {
            return new Team(json.getString("id"), json.getString("name"));
        }
    }

    public static final class Session {
        public final String email;
        public final String token;
        public final String deviceID;
        public final List<Team> teams;

        public Session(String email, String token, String deviceID, List<Team> teams) {
            this.email = email;
            this.token = token;
            this.deviceID = deviceID;
            this.teams = Collections.unmodifiableList(new ArrayList<>(teams));
        }

        public JSONObject toJson() throws JSONException {
            JSONArray values = new JSONArray();
            for (Team team : teams) {
                values.put(team.toJson());
            }
            return new JSONObject()
                    .put("email", email)
                    .put("token", token)
                    .put("deviceID", deviceID)
                    .put("teams", values);
        }

        public static Session fromJson(JSONObject json) throws JSONException {
            JSONArray values = json.getJSONArray("teams");
            List<Team> teams = new ArrayList<>();
            for (int index = 0; index < values.length(); index++) {
                teams.add(Team.fromJson(values.getJSONObject(index)));
            }
            return new Session(
                    json.getString("email"),
                    json.getString("token"),
                    json.getString("deviceID"),
                    teams
            );
        }
    }

    public static final class Space {
        public final String teamID;
        public final String teamName;
        public final String workspaceID;
        public final String workspaceName;
        public final String fileSpaceID;
        public final String fileSpaceName;
        public final String objectPrefix;

        public Space(
                String teamID,
                String teamName,
                String workspaceID,
                String workspaceName,
                String fileSpaceID,
                String fileSpaceName,
                String objectPrefix
        ) {
            this.teamID = teamID;
            this.teamName = teamName;
            this.workspaceID = workspaceID;
            this.workspaceName = workspaceName;
            this.fileSpaceID = fileSpaceID;
            this.fileSpaceName = fileSpaceName;
            this.objectPrefix = objectPrefix;
        }

        public JSONObject toJson() throws JSONException {
            return new JSONObject()
                    .put("teamID", teamID)
                    .put("teamName", teamName)
                    .put("workspaceID", workspaceID)
                    .put("workspaceName", workspaceName)
                    .put("fileSpaceID", fileSpaceID)
                    .put("fileSpaceName", fileSpaceName)
                    .put("objectPrefix", objectPrefix);
        }

        public static Space fromJson(JSONObject json) throws JSONException {
            return new Space(
                    json.getString("teamID"),
                    json.getString("teamName"),
                    json.getString("workspaceID"),
                    json.getString("workspaceName"),
                    json.getString("fileSpaceID"),
                    json.getString("fileSpaceName"),
                    json.getString("objectPrefix")
            );
        }

        @Override
        public String toString() {
            return fileSpaceName;
        }
    }

    public static final class RemoteItem {
        public final String id;
        public final String kind;
        public final String parentItemID;
        public final String name;
        public final String contentType;
        public final long sizeBytes;
        public final String modifiedAt;
        public final String objectKey;
        public final long version;
        public final String uploadStatus;

        public RemoteItem(
                String id,
                String kind,
                String parentItemID,
                String name,
                String contentType,
                long sizeBytes,
                String modifiedAt,
                String objectKey,
                long version,
                String uploadStatus
        ) {
            this.id = id;
            this.kind = kind;
            this.parentItemID = parentItemID;
            this.name = name;
            this.contentType = contentType;
            this.sizeBytes = sizeBytes;
            this.modifiedAt = modifiedAt;
            this.objectKey = objectKey;
            this.version = version;
            this.uploadStatus = uploadStatus;
        }

        public boolean isFolder() {
            return "folder".equals(kind);
        }

        public static RemoteItem fromJson(JSONObject json) throws JSONException {
            return new RemoteItem(
                    json.getString("id"),
                    json.getString("kind"),
                    json.has("parentItemID") && !json.isNull("parentItemID") ? json.getString("parentItemID") : null,
                    json.getString("name"),
                    json.optString("contentType", ""),
                    json.optLong("sizeBytes", 0),
                    json.optString("modifiedAt", ""),
                    json.optString("objectKey", ""),
                    json.optLong("version", 1),
                    json.optString("uploadStatus", "")
            );
        }
    }

    public static final class FileSpaceSnapshot {
        public final long revision;
        public final List<RemoteItem> items;

        public FileSpaceSnapshot(long revision, List<RemoteItem> items) {
            this.revision = revision;
            this.items = Collections.unmodifiableList(new ArrayList<>(items));
        }

        public static FileSpaceSnapshot fromJson(JSONObject json) throws JSONException {
            JSONArray values = json.getJSONArray("items");
            List<RemoteItem> items = new ArrayList<>();
            for (int index = 0; index < values.length(); index++) {
                items.add(RemoteItem.fromJson(values.getJSONObject(index)));
            }
            return new FileSpaceSnapshot(json.getLong("revision"), items);
        }

        public List<RemoteItem> children(String parentItemID) {
            List<RemoteItem> children = new ArrayList<>();
            for (RemoteItem item : items) {
                boolean matches = parentItemID == null ? item.parentItemID == null : parentItemID.equals(item.parentItemID);
                if (matches) {
                    children.add(item);
                }
            }
            Collections.sort(children, (left, right) -> {
                if (left.isFolder() != right.isFolder()) {
                    return left.isFolder() ? -1 : 1;
                }
                return left.name.compareToIgnoreCase(right.name);
            });
            return children;
        }
    }

    public static final class UploadGrant {
        public final String id;
        public final String method;
        public final String url;
        public final Map<String, String> headers;
        public final String objectKey;

        public UploadGrant(String id, String method, String url, Map<String, String> headers, String objectKey) {
            this.id = id;
            this.method = method;
            this.url = url;
            this.headers = Collections.unmodifiableMap(new java.util.HashMap<>(headers));
            this.objectKey = objectKey;
        }

        public static UploadGrant fromJson(JSONObject json) throws JSONException {
            JSONObject headerJson = json.optJSONObject("headers");
            Map<String, String> headers = new java.util.HashMap<>();
            if (headerJson != null) {
                for (Iterator<String> names = headerJson.keys(); names.hasNext(); ) {
                    String name = names.next();
                    headers.put(name, headerJson.getString(name));
                }
            }
            return new UploadGrant(
                    json.getString("id"),
                    json.getString("method"),
                    json.getString("url"),
                    headers,
                    json.optString("objectKey", "")
            );
        }
    }

    public static final class ItemMutation {
        public final String status;
        public final RemoteItem item;
        public final Long revision;
        public final UploadGrant upload;

        public ItemMutation(String status, RemoteItem item, Long revision, UploadGrant upload) {
            this.status = status;
            this.item = item;
            this.revision = revision;
            this.upload = upload;
        }

        public static ItemMutation fromJson(JSONObject json) throws JSONException {
            JSONObject uploadJson = json.optJSONObject("upload");
            return new ItemMutation(
                    json.optString("status", ""),
                    RemoteItem.fromJson(json.getJSONObject("item")),
                    json.has("revision") && !json.isNull("revision") ? json.getLong("revision") : null,
                    uploadJson == null ? null : UploadGrant.fromJson(uploadJson)
            );
        }
    }
}
