package com.supadrive.android.network;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;

import com.supadrive.android.network.SupadriveApi.StorageClient;

import org.junit.Test;

import java.io.IOException;

public final class StorageClientTest {
    @Test
    public void derivesRelativePathInsideSelectedSpace() throws Exception {
        assertEquals(
                "device/file.mov.chunk-000001",
                StorageClient.relativeObjectPath(
                        "_supadrive/team/workspace/space/objects",
                        "_supadrive/team/workspace/space/objects/device/file.mov.chunk-000001"
                )
        );
    }

    @Test
    public void refusesSiblingObjectPrefix() {
        assertThrows(IOException.class, () -> StorageClient.relativeObjectPath(
                "_supadrive/team/workspace/space/objects",
                "_supadrive/team/workspace/another/objects/file.mov"
        ));
    }

    @Test
    public void refusesTraversal() {
        assertThrows(IOException.class, () -> StorageClient.relativeObjectPath(
                "_supadrive/team/workspace/space/objects",
                "_supadrive/team/workspace/space/objects/../private"
        ));
    }
}
