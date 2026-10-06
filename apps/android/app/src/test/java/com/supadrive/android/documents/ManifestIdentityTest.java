package com.supadrive.android.documents;

import static org.junit.Assert.assertEquals;

import com.supadrive.android.documents.SupadriveManifest.FileEntry;

import org.junit.Test;

import java.util.Collections;

public final class ManifestIdentityTest {
    @Test
    public void usesManifestFileIDWhenPresent() {
        FileEntry file = new FileEntry("file-123", "old/name.pdf", 1, "", "application/pdf", "object", Collections.emptyList());

        assertEquals("id:file-123", file.identity());
    }

    @Test
    public void fallsBackToNormalizedPathForLegacyManifest() {
        FileEntry file = new FileEntry("", "folder/name.pdf", 1, "", "application/pdf", "object", Collections.emptyList());

        assertEquals("path:folder/name.pdf", file.identity());
    }
}
