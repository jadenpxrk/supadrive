package com.supadrive.android.documents;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import com.supadrive.android.model.SupadriveModels.FileSpaceSnapshot;
import com.supadrive.android.model.SupadriveModels.RemoteItem;

import org.json.JSONObject;
import org.junit.Test;

import java.nio.charset.StandardCharsets;
import java.util.List;

public final class SpaceContentsTest {
    @Test
    public void buildsFoldersFromControlManifestPaths() throws Exception {
        byte[] data = """
                {"files":[
                  {"fileID":"brief","path":"/Projects/Launch Brief.pdf","logicalSizeBytes":12,"modifiedTime":"2026-08-14T00:00:00Z","type":"application/pdf","key":"objects/brief"}
                ]}
                """.getBytes(StandardCharsets.UTF_8);

        FileSpaceSnapshot snapshot = SpaceContents.fromManifest(SupadriveManifest.parse(data));
        List<RemoteItem> root = snapshot.children(null);

        assertEquals(1, root.size());
        assertTrue(root.get(0).isFolder());
        assertEquals("Projects", root.get(0).name);
        List<RemoteItem> nested = snapshot.children(root.get(0).id);
        assertEquals(1, nested.size());
        assertEquals("Launch Brief.pdf", nested.get(0).name);
        assertEquals("brief", nested.get(0).id);
    }

    @Test
    public void parsesItemsSnapshotChildren() throws Exception {
        JSONObject json = new JSONObject("""
                {"revision":4,"items":[
                  {"id":"folder-1","fileSpaceID":"space-1","kind":"folder","parentItemID":null,"name":"Brand","version":1,"modifiedAt":"2026-08-01T00:00:00Z"},
                  {"id":"file-1","fileSpaceID":"space-1","kind":"file","parentItemID":"folder-1","name":"Logo.svg","version":1,"sizeBytes":24,"contentType":"image/svg+xml","modifiedAt":"2026-08-01T00:00:00Z","objectKey":"objects/logo"}
                ]}
                """);

        FileSpaceSnapshot snapshot = FileSpaceSnapshot.fromJson(json);
        assertEquals(4, snapshot.revision);
        assertEquals("Brand", snapshot.children(null).get(0).name);
        assertEquals("Logo.svg", snapshot.children("folder-1").get(0).name);
    }
}
