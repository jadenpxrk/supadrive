package com.supadrive.android.documents;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

public final class SupadriveManifest {
    public final List<FileEntry> files;

    private SupadriveManifest(List<FileEntry> files) {
        this.files = Collections.unmodifiableList(files);
    }

    public static SupadriveManifest parse(byte[] data) throws IOException {
        try {
            JSONObject manifest = new JSONObject(new String(data, StandardCharsets.UTF_8));
            JSONArray values = manifest.getJSONArray("files");
            Map<String, FileEntry> files = new LinkedHashMap<>();
            for (int index = 0; index < values.length(); index++) {
                JSONObject value = values.getJSONObject(index);
                String path = normalizePath(value.getString("path"));
                if (path.isEmpty() || basename(path).equals(".DS_Store")) {
                    continue;
                }
                JSONArray chunkValues = value.optJSONArray("chunks");
                List<Chunk> chunks = new ArrayList<>();
                if (chunkValues != null) {
                    for (int chunkIndex = 0; chunkIndex < chunkValues.length(); chunkIndex++) {
                        JSONObject chunk = chunkValues.getJSONObject(chunkIndex);
                        chunks.add(new Chunk(
                                chunk.getInt("index"),
                                chunk.getLong("offset"),
                                chunk.getLong("length"),
                                chunk.getString("key"),
                                chunk.optString("status", "available")
                        ));
                    }
                    Collections.sort(chunks, Comparator.comparingLong(chunk -> chunk.offset));
                }
                files.put(path, new FileEntry(
                        value.optString("fileID", ""),
                        path,
                        value.getLong("logicalSizeBytes"),
                        value.optString("modifiedTime", ""),
                        value.optString("type", ""),
                        value.optString("key", ""),
                        chunks
                ));
            }
            return new SupadriveManifest(new ArrayList<>(files.values()));
        } catch (JSONException error) {
            throw new IOException("Supadrive control manifest is invalid", error);
        }
    }

    static String normalizePath(String value) {
        String normalized = value.replace('\\', '/').replaceAll("^/+|/+$", "");
        if (normalized.isEmpty()) {
            return "";
        }
        List<String> parts = new ArrayList<>();
        for (String part : normalized.split("/")) {
            if (part.isEmpty() || part.equals(".")) {
                continue;
            }
            if (part.equals("..")) {
                return "";
            }
            parts.add(part);
        }
        return String.join("/", parts);
    }

    static String basename(String path) {
        int separator = path.lastIndexOf('/');
        return separator < 0 ? path : path.substring(separator + 1);
    }

    public static final class FileEntry {
        public final String fileID;
        public final String path;
        public final long size;
        public final String modifiedTime;
        public final String declaredType;
        public final String key;
        public final List<Chunk> chunks;

        FileEntry(String fileID, String path, long size, String modifiedTime, String declaredType, String key, List<Chunk> chunks) {
            this.fileID = fileID;
            this.path = path;
            this.size = size;
            this.modifiedTime = modifiedTime;
            this.declaredType = declaredType;
            this.key = key;
            this.chunks = Collections.unmodifiableList(new ArrayList<>(chunks));
        }

        public String identity() {
            return fileID.isEmpty() ? "path:" + path : "id:" + fileID;
        }
    }

    public static final class Chunk {
        public final int index;
        public final long offset;
        public final long length;
        public final String key;
        public final String status;

        Chunk(int index, long offset, long length, String key, String status) {
            this.index = index;
            this.offset = offset;
            this.length = length;
            this.key = key;
            this.status = status;
        }

        boolean isAvailable() {
            return status.isEmpty() || status.equals("available");
        }
    }
}
