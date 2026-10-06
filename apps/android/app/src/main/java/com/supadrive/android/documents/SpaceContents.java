package com.supadrive.android.documents;

import com.supadrive.android.documents.SupadriveManifest.FileEntry;
import com.supadrive.android.model.SupadriveModels.FileSpaceSnapshot;
import com.supadrive.android.model.SupadriveModels.RemoteItem;
import com.supadrive.android.model.SupadriveModels.Session;
import com.supadrive.android.model.SupadriveModels.Space;
import com.supadrive.android.network.SupadriveApi;
import com.supadrive.android.network.SupadriveApi.HttpStatusException;
import com.supadrive.android.network.SupadriveApi.StorageClient;

import java.io.IOException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

public final class SpaceContents {
    private SpaceContents() {}

    public static FileSpaceSnapshot load(SupadriveApi api, Session session, Space space) throws IOException {
        try {
            return api.listItems(session, space);
        } catch (HttpStatusException error) {
            if (error.status != 404) {
                throw error;
            }
            byte[] data = new StorageClient(api, session, space).loadControlManifest();
            return fromManifest(SupadriveManifest.parse(data));
        }
    }

    static FileSpaceSnapshot fromManifest(SupadriveManifest manifest) {
        Map<String, RemoteItem> items = new LinkedHashMap<>();
        for (FileEntry file : manifest.files) {
            String parent = "";
            String[] parts = file.path.split("/");
            for (int index = 0; index < parts.length - 1; index++) {
                String path = parent.isEmpty() ? parts[index] : parent + "/" + parts[index];
                if (!items.containsKey("dir:" + path)) {
                    items.put("dir:" + path, new RemoteItem(
                            "dir:" + path,
                            "folder",
                            parent.isEmpty() ? null : "dir:" + parent,
                            parts[index],
                            "",
                            0,
                            file.modifiedTime,
                            "",
                            1,
                            ""
                    ));
                }
                parent = path;
            }
            String id = file.fileID.isEmpty() ? "path:" + file.path : file.fileID;
            items.put(id, new RemoteItem(
                    id,
                    "file",
                    parent.isEmpty() ? null : "dir:" + parent,
                    SupadriveManifest.basename(file.path),
                    file.declaredType,
                    file.size,
                    file.modifiedTime,
                    file.key,
                    1,
                    ""
            ));
        }
        return new FileSpaceSnapshot(0, new ArrayList<>(items.values()));
    }
}
